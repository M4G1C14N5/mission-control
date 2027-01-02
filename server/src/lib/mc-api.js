/* eslint-disable @typescript-eslint/no-require-imports -- CommonJS: also loaded by node scripts on the host */
/**
 * Server side of the thin `mc` CLI and the host watcher (MC task bfe7213d).
 *
 * Mission Control's database lives on the app host (Postgres). Everything on
 * the agent host that used to open the SQLite file (mc-cli.js, the chat relays, the
 * agent-status watcher and its watchdog) now calls these handlers through
 *   POST /api/mc/<action>       mc commands + chat relay storage
 *   POST /api/watcher/<action>  watcher batch writes and named reads
 * Both are gated by INTERNAL_API_SECRET (routes do the auth; this module does not).
 *
 * CommonJS like mission-service.js so node --test can exercise it with a fake prisma.
 * Handlers return { status, body }. A 400 with body.usage = true is a caller mistake
 * (the CLI prints it and exits 2, without paging #alerts).
 */

const { randomUUID } = require("node:crypto");
const {
  createMission,
  claimMission,
  completeMission,
  logAgentActivity,
  notifyLane,
  needsApproval,
  canAgentApprove,
  approverId,
  approveMission,
  rejectMission,
  createIdea,
  submitIdea,
  ownerHint,
  approvalAgent,
  forgetHarnesses,
} = require("./mission-service");
const { setAgentDefaultModel, validateModelForAgent, checkTaskChoice, taskModel, withModelLine, loadAgentModels, LIVE_PREFIX, modelSettable } = require("./agent-model");
const { asks } = require("./agent-harness");
const { dbFields, keepTrust, saveHarnessChange } = require("./agent-admin");
const { validId, validateAgentFields, RECORD_FIELDS } = require("./agent-record");
const { OPEN_STATUSES, editTask, deleteTask, restoreTask, stopTask } = require("./task-admin");
const { addChange, recordChange, taskHistory } = require("./task-history");
const { sendMessage, resumeAnswered, runStopped, conversation, markRead, waitForMessages, conversations } = require("./task-chat");
const { formatNotificationText, appendMissionResult } = require("./notifications");
const { readSettings, hasPassword, checkPassword, newSession } = require("./settings");
const { OWNER, notOwner, notDecider } = require("./owner-proof");

const LANES = ["alerts", "agents", "kanban", "heartbeat", "general"];
const SEVERITIES = ["info", "success", "warn", "error"];
const STATUSES = ["idea", "pending", "active", "blocked", "stopped", "completed", "failed", "deleted"];

const ok = (body) => ({ status: 200, body });
const usage = (error) => ({ status: 400, body: { error, usage: true } });
const notFound = (error) => ({ status: 404, body: { error } });

const str = (v) => (typeof v === "string" ? v : "");
const trimmed = (v) => str(v).trim();

async function knownAgentIds(prisma) {
  const rows = await prisma.agentState.findMany({ select: { id: true }, orderBy: { id: "asc" } });
  return rows.map((r) => r.id);
}

// Commands that change Mission Control need a known acting agent (AGENT_ID on the CLI).
async function actor(prisma, body, action) {
  const id = trimmed(body && body.actor);
  if (!id) {
    return {
      error: usage(
        `mc ${action} needs to know who is acting. Set AGENT_ID to your agent id, ` +
          `e.g. AGENT_ID=claude mc ${action} ... (known agents: ${(await knownAgentIds(prisma)).join(", ")})`,
      ),
    };
  }
  const agent = await prisma.agentState.findUnique({ where: { id } });
  if (!agent) return { error: usage(`Unknown AGENT_ID "${id}". Known agents: ${(await knownAgentIds(prisma)).join(", ")}.`) };
  if (id === (await approverId(prisma))) {
    const no = await notOwner(prisma, body);
    if (no) return { error: no };
  }
  return { id, agent };
}

function missionRow(t) {
  return {
    id: t.id,
    title: t.title,
    description: t.description,
    status: t.status,
    priority: t.priority,
    agentId: t.agentId,
    harness: t.harness ?? null,
    model: taskModel(t),
    approval: t.approval,
    createdBy: t.createdBy,
    createdAt: t.createdAt,
    completedAt: t.completedAt,
    label: t.label ?? null,
    note: t.note ?? null,
  };
}

// Task ids may be given as a unique prefix (8+ chars), like the ids in Discord posts.
// Deleted tasks are only found by the commands that can do something with them.
async function findTask(prisma, raw, { deleted = false } = {}) {
  const id = trimmed(raw);
  if (!id) return { error: usage("task id required") };
  let task = await prisma.mission.findUnique({ where: { id } });
  if (!task && id.length >= 8 && id.length < 36) {
    const rows = await prisma.mission.findMany({ where: { id: { startsWith: id } }, take: 2 });
    if (rows.length > 1) return { error: usage(`Task id prefix ${id} matches more than one task; give more of it.`) };
    task = rows[0] || null;
  }
  if (!task) return { error: notFound(`Mission not found: ${id}`) };
  if (task.status === "deleted" && !deleted) return { error: usage(`Task is deleted; bring it back with mc task restore ${task.id.slice(0, 8)}.`) };
  return { task };
}

async function knownAgent(prisma, id) {
  if (await prisma.agentState.findUnique({ where: { id } })) return null;
  return usage(`Unknown agent "${id}". Known agents: ${(await knownAgentIds(prisma)).join(", ")}.`);
}

// Agents with canApprove = false (or harness 'openclaw', or commands running inside the
// OpenClaw gateway via fromOpenClaw) cannot approve work or edit agent records.
function cannotApprove(who, body) {
  return !canAgentApprove(who && (who.agent || who.id), { fromOpenClaw: Boolean(body && body.fromOpenClaw) });
}

// Resolve who created a task or idea: when fromOpenClaw is true, ensure attribution
// stays on an OpenClaw/untrusted creator even if AGENT_ID was spoofed to a coding agent.
async function resolveCreatedBy(prisma, who, body) {
  if (!body || !body.fromOpenClaw) return who.id;
  if (who.agent && (who.agent.harness === "openclaw" || who.agent.needsApproval === true)) return who.id;
  const oc = await prisma.agentState.findFirst({
    where: { harness: "openclaw" },
    orderBy: { id: "asc" },
    select: { id: true },
  });
  return oc ? oc.id : "openclaw";
}

// Who is acting, for the edit/delete rules (src/lib/task-admin.js). Commands from inside the
// OpenClaw gateway never count as the owner, whatever AGENT_ID says.
async function taskActor(prisma, who, body) {
  const fromOpenClaw = Boolean(body.fromOpenClaw);
  return {
    id: who.id,
    agent: who.agent,
    isOwner: !fromOpenClaw && who.id === (await approverId(prisma)),
    fromOpenClaw,
    createdAs: fromOpenClaw ? await resolveCreatedBy(prisma, who, body) : who.id,
    via: "mc",
  };
}

const adminResult = (res, extra = {}) =>
  res.error ? { status: res.status, body: { error: res.error, usage: true } } : ok({ task: missionRow(res.task), ...extra });

const kanban = (title, task, extra = []) =>
  notifyLane("kanban", { title, severity: "info", fields: [["Task", task.title], ...extra, ["ID", task.id]] });

// Can this task be restarted? null = yes, else why not. Pure; unit-tested.
// Open tasks whose run is over (or never got going), and stopped tasks.
function restartCheck(t) {
  if (!t.agentId) return "Task has no agent; assign one first (mc task reassign <id> --agent <id>).";
  if (t.status === "stopped") return null;
  if (!["pending", "active"].includes(t.status)) return `Task is ${t.status}; only active, pending or stopped tasks can be restarted.`;
  if (t.approval === "needed" || t.approval === "rejected") return `Task is waiting for approval (approval: ${t.approval}); approve it instead.`;
  const info = t.dispatchInfo || "";
  if (!t.dispatchedAt && t.status === "pending") return "Task hasn't been started yet; the dispatcher picks it up on its own.";
  if (/^(run ended|launch failed|stopped:)/.test(info)) return null;
  if (t.status === "active" && !t.dispatchedAt) return null; // claimed by hand, nothing running for it
  return `Task's run looks like it is still going (${info || "starting"}). Stop it first (mc task stop <id>), or wait for the dispatcher to notice it ended.`;
}

function cleanModels(list) {
  if (!Array.isArray(list)) return [];
  return list
    .map((m) => ({ id: typeof m === "string" ? m : m && m.id, label: typeof m === "string" ? m : m && (m.label || m.id) }))
    .filter((m) => typeof m.id === "string" && /^[A-Za-z0-9._-]{2,64}(?:\/[A-Za-z0-9._-]{2,64})?$/.test(m.id) && !m.id.includes(".."))
    .map((m) => ({ id: m.id, label: String(m.label).slice(0, 80) }))
    .slice(0, 200);
}

// A live model list (probed from the harness by `mc agent add` or the watcher).
async function saveModels(prisma, id, list) {
  const models = cleanModels(list);
  if (!models.length) return;
  const key = `${LIVE_PREFIX}${id}`;
  const value = { models, probedAt: Date.now() };
  await prisma.dataStore.upsert({ where: { key }, create: { key, data: value }, update: { data: value } });
}

const OWNER_FIELDS = ["role", "harnessConfig", "unixUser", "extraArgs", "needsApproval", "canApprove"];
const pickRecord = (a) => Object.fromEntries(RECORD_FIELDS.map((f) => [f, a[f] === undefined ? null : a[f]]));

// ---- mc commands -------------------------------------------------------------

const mcActions = {
  // mc sign-in: the settings password for a session, as on the dashboard. With check: is one needed?
  async "sign-in"(prisma, body) {
    if (body.fromOpenClaw) return { status: 403, body: { usage: true, error: "mc sign-in is the owner's; it cannot run from inside the OpenClaw gateway." } };
    if (!(await hasPassword(prisma))) return body.check ? ok({ needed: false }) : usage("No password was chosen yet. Choose one on the Settings page of the dashboard.");
    if (body.check) return ok({ needed: Boolean(await notOwner(prisma, body)) });
    const res = await checkPassword(prisma, str(body.password));
    if (res.error) return usage(res.error);
    const session = await newSession(prisma);
    return ok({ session: session.value, days: Math.round(session.maxAge / 86400) });
  },

  // Known agent ids (the CLI uses it for usage messages).
  async agents(prisma) {
    return ok({ agents: await knownAgentIds(prisma) });
  },

  // mc tasks / mc task view|list [--all|--pending|...]
  async tasks(prisma, body) {
    const statuses = Array.isArray(body.statuses) ? body.statuses.filter((s) => STATUSES.includes(s)) : [];
    const agent = trimmed(body.agent);
    const search = trimmed(body.search);
    const limit = Number.isInteger(body.limit) && body.limit > 0 ? Math.min(body.limit, 1000) : undefined;
    const where = {
      status: statuses.length ? { in: statuses } : { not: "deleted" },
      ...(agent ? { agentId: agent === "none" ? null : agent } : {}),
      ...(search ? { OR: ["title", "description"].map((f) => ({ [f]: { contains: search, mode: "insensitive" } })) } : {}),
    };
    const [tasks, total] = await Promise.all([
      prisma.mission.findMany({ where, orderBy: { createdAt: "desc" }, ...(limit ? { take: limit } : {}) }),
      prisma.mission.count({ where }),
    ]);
    return ok({ tasks: tasks.map(missionRow), total });
  },

  // mc task show <id>: everything about one task, deleted or not.
  async "task-show"(prisma, body) {
    const found = await findTask(prisma, body.taskId, { deleted: true });
    if (found.error) return found.error;
    const t = found.task;
    return ok({
      task: {
        ...missionRow(t),
        result: t.result, approvedBy: t.approvedBy, approvedAt: t.approvedAt, dispatchedAt: t.dispatchedAt, dispatchInfo: t.dispatchInfo,
        deletedAt: t.deletedAt, deletedBy: t.deletedBy, deletedFrom: t.deletedFrom, deleteReason: t.deleteReason,
      },
      history: await taskHistory(prisma, t.id),
    });
  },

  // mc task edit <id> [--title --description --priority --agent --model]
  async "task-edit"(prisma, body) {
    const who = await actor(prisma, body, "task edit");
    if (who.error) return who.error;
    const found = await findTask(prisma, body.taskId);
    if (found.error) return found.error;
    const src = body.fields && typeof body.fields === "object" ? body.fields : {};
    const patch = {};
    for (const k of ["title", "description", "priority", "agentId", "harness", "model"]) {
      if (src[k] === undefined) continue;
      if (typeof src[k] !== "string" && !(src[k] === null && ["agentId", "harness", "model"].includes(k))) return usage(`${k} must be text`);
      patch[k] = src[k];
    }
    if (!Object.keys(patch).length) return usage("nothing to change");
    const res = await editTask(prisma, found.task, patch, await taskActor(prisma, who, body));
    return adminResult(res, { changes: res.changes, approvalReset: Boolean(res.approvalReset), droppedModel: res.droppedModel || null, droppedHarness: res.droppedHarness || null });
  },

  // mc task delete <id>: hides it everywhere; the row stays for mc task restore.
  async "task-delete"(prisma, body) {
    const who = await actor(prisma, body, "task delete");
    if (who.error) return who.error;
    const found = await findTask(prisma, body.taskId, { deleted: true });
    if (found.error) return found.error;
    return adminResult(await deleteTask(prisma, found.task, await taskActor(prisma, who, body), body.reason));
  },

  async "task-restore"(prisma, body) {
    const who = await actor(prisma, body, "task restore");
    if (who.error) return who.error;
    const found = await findTask(prisma, body.taskId, { deleted: true });
    if (found.error) return found.error;
    return adminResult(await restoreTask(prisma, found.task, await taskActor(prisma, who, body)));
  },

  // mc task log <id> "<text>": a line in the task's history, and in the agent's activity.
  async "task-log"(prisma, body) {
    const who = await actor(prisma, body, "task log");
    if (who.error) return who.error;
    const message = trimmed(body.message);
    if (!message) return usage("text required");
    const found = await findTask(prisma, body.taskId);
    if (found.error) return found.error;
    await recordChange(prisma, { taskId: found.task.id, actor: who.id, action: "log", text: message });
    await logAgentActivity(prisma, who.id, message);
    return ok({ task: missionRow(found.task), logged: message });
  },

  // mc task add
  async "task-add"(prisma, body) {
    const title = trimmed(body.title);
    if (!title) return usage("title required");
    const who = await actor(prisma, body, "task add");
    if (who.error) return who.error;
    const assignee = trimmed(body.assignee) || null;
    if (assignee && !(await prisma.agentState.findUnique({ where: { id: assignee } }))) {
      return usage(`Unknown assignee "${assignee}". Known agents: ${(await knownAgentIds(prisma)).join(", ")}.`);
    }
    const wants = { harness: trimmed(body.harness), model: trimmed(body.model) };
    if (!assignee && (wants.harness || wants.model)) return usage(`${wants.harness ? "--harness" : "--model"} requires --agent, so it can be checked for that agent.`);
    const choice = await checkTaskChoice(prisma, assignee ? await prisma.agentState.findUnique({ where: { id: assignee } }) : null, wants);
    if (choice.error) return usage(choice.error);
    const task = await createMission(prisma, {
      title,
      description: str(body.description),
      agentId: assignee,
      harness: choice.harness,
      model: choice.model,
      priority: str(body.priority) || "medium",
      actorAgentId: who.id,
      source: "mc",
      // The CLI tells us when it runs inside the OpenClaw gateway: that work is attributed
      // to the OpenClaw agent whatever AGENT_ID says, so work for coding agents waits for approval.
      createdBy: await resolveCreatedBy(prisma, who, body),
    });
    return ok({ task: missionRow(task) });
  },

  // mc task park <id> [--category]: back to an unassigned idea (same row).
  async "task-park"(prisma, body) {
    const who = await actor(prisma, body, "task park");
    if (who.error) return who.error;
    const found = await findTask(prisma, body.taskId);
    if (found.error) return found.error;
    const t = found.task;
    const label = trimmed(body.category) || t.label || "parked";
    const task = await prisma.mission.update({
      where: { id: t.id },
      data: {
        status: "idea", agentId: null, harness: null, model: null, label, completedAt: null,
        approval: null, approvedBy: null, approvedAt: null, approvalAlertId: null, dispatchedAt: null, dispatchInfo: null,
        note: `Parked by ${who.id} (was ${t.status}${t.agentId ? `, assigned to ${t.agentId}` : ""}).`,
      },
    });
    await recordChange(prisma, { taskId: t.id, actor: who.id, action: "park", text: task.note });
    await notifyLane("kanban", `Moved to Ideas by ${who.id}: ${task.title}`);
    return ok({ task: missionRow(task), idea: { id: task.id } });
  },

  // mc agents: AgentState id, status, statusReason. (The old "agents" action returns
  // bare ids and stays as is for older CLIs.)
  async "agent-list"(prisma) {
    const rows = await prisma.agentState.findMany({
      select: Object.fromEntries(RECORD_FIELDS.map((f) => [f, true])),
      orderBy: { id: "asc" },
    });
    return ok({ agents: rows });
  },

  // mc agent show <id>: the whole record, plus the live model list if one was probed.
  async "agent-get"(prisma, body) {
    const id = trimmed(body.agent);
    const agent = id ? await prisma.agentState.findUnique({ where: { id }, select: Object.fromEntries(RECORD_FIELDS.map((f) => [f, true])) }) : null;
    if (!agent) return knownAgent(prisma, id || "?");
    const models = (await loadAgentModels(prisma))[id] || [];
    return ok({ agent, models });
  },

  // mc agent add (wizard or flags): register an agent with its harness record (MC task
  // 769bc310), or a board-only record (the owner) when no harness is given. Needs no actor:
  // on a fresh install nobody is registered yet. Never from inside the OpenClaw gateway.
  // With a password it is the owner's, except registering the owner (install.sh --owner).
  async "agent-add"(prisma, body) {
    if (body.fromOpenClaw) return { status: 403, body: { usage: true, error: "mc agent add is an operator command; it cannot run from inside the OpenClaw gateway." } };
    const id = trimmed(body.id);
    if (!validId(id)) return usage(`agent id "${id}": lowercase letters, digits, - or _, at most 40 characters, starting with a letter or digit`);
    if (await prisma.agentState.findUnique({ where: { id } })) return usage(`Agent "${id}" already exists.`);
    const f = body.fields && typeof body.fields === "object" ? body.fields : {};
    const checked = validateAgentFields({ name: f.name || id, ...f });
    if (checked.error) return usage(checked.error);
    const data = { ...checked.data };
    const owner = await approverId(prisma);
    const first = !data.harness && (id === owner || (/^owner$/i.test(data.role || "") && !(await prisma.agentState.findUnique({ where: { id: owner } }))));
    const no = first ? null : await notOwner(prisma, body);
    if (no) return no;
    if (data.harness === "openclaw") {
      if (data.needsApproval === undefined) data.needsApproval = true;
      if (data.canApprove === undefined) data.canApprove = false;
    }
    if (trimmed(f.defaultModel)) {
      const check = validateModelForAgent(id, f.defaultModel, { harness: data.harness, models: { [id]: cleanModels(body.models) } });
      if (!check.ok) return usage(check.error);
      data.defaultModel = check.model;
    }
    const agent = await prisma.agentState.create({ data: { id, status: "offline", lastActive: new Date(), recentActivity: [], ...data } });
    await saveModels(prisma, id, body.models);
    forgetHarnesses();
    await notifyLane("agents", `Agent added: ${agent.name} (${id})${agent.harness ? `, ${agent.harness}${agent.unixUser ? ` as ${agent.unixUser}` : ""}` : ""}${agent.role ? ` - ${agent.role}` : ""}`).catch(() => {});
    return ok({ agent: pickRecord(agent) });
  },

  // mc agent set <id> --role ... (and the role field in the UI): change record fields.
  // Restricted to actors allowed to approve/manage records: harness, user and command decide what runs on the agent box.
  async "agent-set"(prisma, body) {
    const owner = await approverId(prisma);
    const actorId = trimmed(body.actor);
    const actorRow = actorId ? await prisma.agentState.findUnique({ where: { id: actorId } }) : null;
    const theirs = "Agent records are the owner's call; this agent can't change them.";
    if (body.fromOpenClaw) return { status: 403, body: { usage: true, error: theirs } };
    // Nobody named: with a password, only the owner can be meant.
    const no = actorId && actorId !== owner ? await notDecider(prisma, { id: actorId, agent: actorRow }, body, theirs) : await notOwner(prisma, body);
    if (no) return no;
    const id = trimmed(body.agent);
    const row = id ? await prisma.agentState.findUnique({ where: { id } }) : null;
    if (!row) return knownAgent(prisma, id || "?");
    const f = body.fields && typeof body.fields === "object" ? body.fields : {};
    const newHarness = f.harness !== undefined && (f.harness || null) !== row.harness;
    if (actorId && (newHarness || f.toolLock !== undefined) && actorId !== owner) {
      return { status: 403, body: { usage: true, error: "Only the owner decides which harnesses an agent uses." } };
    }
    // Who is trusted and what gets run stay the owner's, also when an agent may approve.
    if (actorId && actorId !== owner && OWNER_FIELDS.some((k) => f[k] !== undefined) && (await hasPassword(prisma))) {
      return { status: 403, body: { usage: true, error: `Only the owner changes ${OWNER_FIELDS.filter((k) => f[k] !== undefined).join(", ")}.` } };
    }
    if (newHarness && Array.isArray(row.harnesses) && row.harnesses.length) return usage(`${id} has more than one harness. Pick another default with mc agent harness default ${id} <harness>, or remove the others first.`);
    const checked = validateAgentFields(f);
    if (checked.error) return usage(checked.error);
    const data = { ...checked.data };
    if (!Object.keys(data).length && f.defaultModel === undefined && !Array.isArray(body.models)) return usage("nothing to change");
    const harness = "harness" in data ? data.harness : row.harness;
    const models = Array.isArray(body.models) ? { ...(await loadAgentModels(prisma)), [id]: cleanModels(body.models) } : await loadAgentModels(prisma);
    if (f.defaultModel !== undefined) {
      if (f.defaultModel === null || trimmed(f.defaultModel) === "") data.defaultModel = null;
      else {
        const check = validateModelForAgent(id, f.defaultModel, { harness, models });
        if (!check.ok) return usage(check.error);
        data.defaultModel = check.model;
      }
    } else if ("harness" in data && data.harness !== row.harness) {
      data.defaultModel = null; // a model id of the old harness means nothing to the new one
    }
    if ("harness" in data && data.harness === "openclaw") {
      if (data.needsApproval === undefined && row.needsApproval === null) data.needsApproval = true;
      if (data.canApprove === undefined && row.canApprove === null) data.canApprove = false;
    }
    if (!modelSettable(id, harness)) data.defaultModel = null;
    // Another harness must not make an agent trusted; only its own settings do.
    const trust = newHarness && row.harness && data.harness ? Object.entries(keepTrust(row)).filter(([k]) => data[k] === undefined) : [];
    const agent = await prisma.agentState.update({ where: { id }, data: dbFields({ ...data, ...Object.fromEntries(trust) }) });
    if (Array.isArray(body.models)) await saveModels(prisma, id, body.models);
    forgetHarnesses();
    const changed = Object.keys(data).filter((k) => k !== "defaultModel" || f.defaultModel !== undefined);
    await notifyLane("agents", `${trimmed(body.actor) || "operator"} updated ${id}: ${changed.join(", ") || "model list"}`).catch(() => {});
    return ok({ agent: pickRecord(agent) });
  },

  // mc agent harness add|set|remove|default <id> <harness> ...: which harnesses it may use.
  async "agent-harness"(prisma, body) {
    const who = await actor(prisma, body, "agent harness");
    if (who.error) return who.error;
    const owner = await approverId(prisma);
    if (body.fromOpenClaw || who.id !== owner) return { status: 403, body: { usage: true, error: `Only the owner (${owner}) decides which harnesses an agent uses.` } };
    const id = trimmed(body.agent);
    const bad = await knownAgent(prisma, id || "?");
    if (bad) return bad;
    const fields = body.fields && typeof body.fields === "object" ? body.fields : {};
    const res = await saveHarnessChange(prisma, id, { op: trimmed(body.op), harness: trimmed(body.harness), fields }, who.id);
    return res.error ? usage(res.error) : ok({ agent: pickRecord(res.agent), message: res.message });
  },

  // mc agent model <agent> [<model-id> | --clear]: read, set or clear an agent's default
  // model (MC task 401e8d2b). Reads need no actor; changes do, and require approval permission.
  async "agent-model"(prisma, body) {
    const id = trimmed(body.agent);
    if (!id) return usage("agent id required");
    const model = trimmed(body.model);
    if (!model && !body.clear) {
      const a = await prisma.agentState.findUnique({ where: { id }, select: { id: true, defaultModel: true } });
      if (!a) return knownAgent(prisma, id);
      return ok({ agent: a });
    }
    const who = await actor(prisma, body, "agent model");
    if (who.error) return who.error;
    const no = await notDecider(prisma, who, body, "Default models are the owner's call; this agent can't change them.");
    if (no) return no;
    const res = await setAgentDefaultModel(prisma, id, body.clear ? null : model);
    if (res.error) return { status: res.status, body: { error: res.error, usage: res.status === 400 } };
    await notifyLane("agents", `${who.id} ${res.agent.defaultModel ? `set ${id}'s default model to ${res.agent.defaultModel}` : `cleared ${id}'s default model (harness default)`}`);
    return ok({ agent: res.agent });
  },

  // mc task reassign <id> --agent <id>
  async "task-reassign"(prisma, body) {
    const who = await actor(prisma, body, "task reassign");
    if (who.error) return who.error;
    const found = await findTask(prisma, body.taskId);
    if (found.error) return found.error;
    const target = trimmed(body.agent);
    if (!target) return usage("--agent <id> required");
    const bad = await knownAgent(prisma, target);
    if (bad) return bad;
    const t = found.task;
    if (t.status === "idea") return usage("Ideas stay unassigned until approved; use mc task approve <id> --agent <id>.");
    if (!["pending", "blocked", "stopped", "failed"].includes(t.status)) {
      return usage(`Task is ${t.status}; only pending, blocked, stopped or failed tasks can be reassigned.`);
    }
    const data = { agentId: target };
    if (target !== t.agentId) {
      // Another agent, its own harnesses: back to its default, with the model only if that has it.
      const row = await prisma.agentState.findUnique({ where: { id: target } });
      const keep = t.harness ? {} : await checkTaskChoice(prisma, row, { model: t.model });
      Object.assign(data, { harness: null, model: keep.model || null });
    }
    // A new assignee gets a fresh start from the dispatcher.
    if (t.status === "pending") Object.assign(data, { dispatchedAt: null, dispatchInfo: null });
    // Reassigning must not bypass the owner's approval: an untrusted actor moving work to a
    // dispatchable agent, or a task whose creator needs approval for the new agent, waits for approval again.
    await approverId(prisma); // warm the owner cache needsApproval() reads
    if (approvalAgent(target) && (cannotApprove(who, body) || needsApproval(target, who.id) || (needsApproval(target, t.createdBy) && t.approval !== "approved"))) {
      Object.assign(data, { approval: "needed", approvedBy: null, approvedAt: null, approvalAlertId: null });
    }
    const task = await prisma.mission.update({ where: { id: t.id }, data });
    await recordChange(prisma, { taskId: t.id, actor: who.id, action: "reassign", changes: { agent: { from: t.agentId, to: target } } });
    await kanban("\u{1F500} Task reassigned", task, [["From", t.agentId || "unassigned"], ["To", target], ["By", who.id]]);
    return ok({ task: missionRow(task) });
  },

  // mc task block <id> "reason": waiting on something outside the task.
  async "task-block"(prisma, body) {
    const who = await actor(prisma, body, "task block");
    if (who.error) return who.error;
    const found = await findTask(prisma, body.taskId);
    if (found.error) return found.error;
    const reason = trimmed(body.reason);
    if (!reason) return usage('a reason is required: mc task block <id> "reason"');
    if (!OPEN_STATUSES.includes(found.task.status)) return usage(`Task is ${found.task.status}; only open tasks can be blocked.`);
    const task = await prisma.mission.update({ where: { id: found.task.id }, data: { status: "blocked", note: `Blocked by ${who.id}: ${reason}` } });
    await recordChange(prisma, { taskId: task.id, actor: who.id, action: "block", text: reason });
    await kanban("\u{1F6A7} Task blocked", task, [["By", who.id], ["Reason", reason]]);
    return ok({ task: missionRow(task) });
  },

  // mc task stop <id> ["reason"]: the dispatcher kills the task's run within one pass.
  async "task-stop"(prisma, body) {
    const who = await actor(prisma, body, "task stop");
    if (who.error) return who.error;
    const found = await findTask(prisma, body.taskId);
    if (found.error) return found.error;
    const res = await stopTask(prisma, found.task, { id: who.id, isOwner: false, via: "mc" }, trimmed(body.reason));
    if (res.error) return usage(res.error);
    return ok({ task: missionRow(res.task) });
  },

  // mc task restart <id> (and the Restart button): a task whose run ended without
  // completing (crash, kill, launch failure, mc task stop) goes back to the dispatcher.
  // Clears dispatchedAt / dispatchInfo and keeps the previous run in the note.
  async "task-restart"(prisma, body) {
    const who = await actor(prisma, body, "task restart");
    if (who.error) return who.error;
    const found = await findTask(prisma, body.taskId);
    if (found.error) return found.error;
    const t = found.task;
    const check = restartCheck(t);
    if (check) return usage(check);
    await approverId(prisma);
    if (cannotApprove(who, body) && approvalAgent(t.agentId) && t.approval !== "approved" && t.createdBy !== who.id) {
      return { status: 403, body: { usage: true, error: "This agent can't restart work for that assignee; that's the owner's call." } };
    }
    const prev = t.dispatchInfo || (t.dispatchedAt ? "a run with no recorded outcome" : "no run");
    const at = t.dispatchedAt ? ` (started ${new Date(t.dispatchedAt).toISOString().slice(0, 16).replace("T", " ")} UTC)` : "";
    const task = await prisma.mission.update({
      where: { id: t.id },
      data: {
        status: "pending", dispatchedAt: null, dispatchInfo: null, completedAt: null,
        note: `Restarted by ${who.id}. Previous run${at}: ${prev}`.slice(0, 500),
      },
    });
    await recordChange(prisma, { taskId: t.id, actor: who.id, action: "restart" });
    await kanban("\u{1F504} Task restarted", task, [["By", who.id], ["Agent", task.agentId || "unassigned"], ["Previous run", prev.slice(0, 200)]]);
    return ok({ task: missionRow(task) });
  },

  // mc idea add <title>: a new unassigned idea.
  async "idea-add"(prisma, body) {
    const title = trimmed(body.title);
    if (!title) return usage("title required");
    const who = await actor(prisma, body, "idea add");
    if (who.error) return who.error;
    const task = await createIdea(prisma, {
      title,
      description: str(body.description),
      label: trimmed(body.label) || null,
      priority: str(body.priority) || "medium",
      createdBy: await resolveCreatedBy(prisma, who, body),
    });
    return ok({ task: missionRow(task) });
  },

  // mc task submit <id>: idea -> waiting for the owner's approval.
  async "task-submit"(prisma, body) {
    const who = await actor(prisma, body, "task submit");
    if (who.error) return who.error;
    const found = await findTask(prisma, body.taskId);
    if (found.error) return found.error;
    if (found.task.status !== "idea") return usage(`Task is ${found.task.status}; only ideas can be submitted.`);
    if (found.task.approval === "needed") return usage("Already waiting for the owner's approval.");
    const task = await submitIdea(prisma, found.task.id, { by: who.id });
    if (!task) return usage("Not an idea any more.");
    await recordChange(prisma, { taskId: task.id, actor: who.id, action: "submit" });
    return ok({ task: missionRow(task) });
  },

  // mc task approve <id> [--agent <id>]: owner's decision. Never from an agent with canApprove=false / OpenClaw.
  async "task-approve"(prisma, body) {
    const who = await actor(prisma, body, "task approve");
    if (who.error) return who.error;
    const no = await notDecider(prisma, who, body, "This agent can't approve work; approval is the owner's call (Approve button, #alerts or the phone).");
    if (no) return no;
    const found = await findTask(prisma, body.taskId);
    if (found.error) return found.error;
    const agent = trimmed(body.agent) || null;
    if (agent) {
      const bad = await knownAgent(prisma, agent);
      if (bad) return bad;
    }
    if (found.task.approval !== "needed") return usage(`Task isn't waiting for approval (approval: ${found.task.approval || "none"}, status: ${found.task.status}).`);
    const owner = agent || (found.task.status === "idea" ? ownerHint(found.task.description) : null);
    if (owner) {
      const bad = await knownAgent(prisma, owner);
      if (bad) return usage(`The plan names owner "${owner}", which isn't a known agent; pass --agent <id>.`);
    }
    if (found.task.harness && who.id !== (await approverId(prisma))) {
      const row = await prisma.agentState.findUnique({ where: { id: found.task.agentId || "" } });
      if (asks(row, found.task.harness)) return { status: 403, body: { usage: true, error: `${found.task.agentId} on ${found.task.harness} asks the owner each time; only the owner can approve it.` } };
    }
    const task = await approveMission(prisma, found.task.id, { by: who.id, via: "mc", agentId: agent });
    if (!task) return usage("Not waiting for approval any more.");
    return ok({ task: missionRow(task) });
  },

  // mc task reject <id> "why": an idea goes back to unassigned with the note; a pending task fails.
  async "task-reject"(prisma, body) {
    const who = await actor(prisma, body, "task reject");
    if (who.error) return who.error;
    const no = await notDecider(prisma, who, body, "This agent can't decide approvals; that's the owner's call.");
    if (no) return no;
    const found = await findTask(prisma, body.taskId);
    if (found.error) return found.error;
    const reason = trimmed(body.reason);
    if (!reason) return usage('a reason is required: mc task reject <id> "why"');
    if (found.task.approval !== "needed") return usage(`Task isn't waiting for approval (approval: ${found.task.approval || "none"}, status: ${found.task.status}).`);
    const task = await rejectMission(prisma, found.task.id, { by: who.id, via: "mc", reason });
    if (!task) return usage("Not waiting for approval any more.");
    return ok({ task: missionRow(task) });
  },

  // One-off, idempotent: copy every legacy Idea row into Mission (status idea, unassigned,
  // category -> label). Same id, so running it again changes nothing. The Idea
  // table itself is left in place.
  async "migrate-ideas"(prisma, body) {
    const who = await actor(prisma, body, "migrate-ideas");
    if (who.error) return who.error;
    const ideas = await prisma.idea.findMany({ orderBy: { timestamp: "asc" } });
    const existing = new Set((await prisma.mission.findMany({ where: { id: { in: ideas.map((i) => i.id) } }, select: { id: true } })).map((r) => r.id));
    let created = 0;
    for (const i of ideas) {
      if (existing.has(i.id)) continue;
      const old = i.status && i.status !== "pending" ? `\n\n(Idea was marked ${i.status} before the move to Missions.)` : "";
      await prisma.mission.create({
        data: {
          id: i.id,
          title: i.title,
          description: `${i.description || ""}${old}`.trim(),
          status: "idea",
          agentId: null,
          label: i.category || null,
          createdBy: i.source || null,
          createdAt: i.timestamp,
        },
      });
      created += 1;
    }
    return ok({ ideas: ideas.length, created, alreadyThere: ideas.length - created });
  },

  async claim(prisma, body) {
    const who = await actor(prisma, body, "claim");
    if (who.error) return who.error;
    const taskId = trimmed(body.taskId);
    if (!taskId) return usage("task id required");
    const found = await findTask(prisma, taskId);
    if (found.error) return found.error;
    const task = await claimMission(prisma, found.task.id, who.id);
    return ok({ task: missionRow(task) });
  },

  async complete(prisma, body) {
    const who = await actor(prisma, body, "complete");
    if (who.error) return who.error;
    const taskId = trimmed(body.taskId);
    if (!taskId) return usage("task id required");
    const found = await findTask(prisma, taskId);
    if (found.error) return found.error;
    const task = await completeMission(prisma, found.task.id, who.id);
    return ok({ task: missionRow(task) });
  },

  async log(prisma, body) {
    const who = await actor(prisma, body, "log");
    if (who.error) return who.error;
    const message = str(body.message);
    await logAgentActivity(prisma, who.id, message);
    // Inside a run the CLI sends the run's task, so the line also lands in that task's history.
    const found = trimmed(body.taskId) ? await findTask(prisma, body.taskId) : {};
    if (found.task) await recordChange(prisma, { taskId: found.task.id, actor: who.id, action: "log", text: message });
    return ok({ logged: message, taskId: found.task ? found.task.id : null });
  },

  // mc notify <lane>: saved in the DB first (AgentEvent + Mission.result when tied to a task),
  // then delivered to Discord if configured (optional; Discord failure never drops the record).
  async notify(prisma, body) {
    const lane = str(body.lane);
    if (!LANES.includes(lane)) return usage(`Unknown lane "${lane}". lanes: ${LANES.join(", ")}`);
    const severity = str(body.severity) || "info";
    if (!SEVERITIES.includes(severity)) return usage(`Unknown severity "${severity}".`);
    const message = trimmed(body.message);
    if (!message) return usage("message required");
    const who = await actor(prisma, body, "notify");
    if (who.error) return who.error;

    let task = null;
    if (body.taskId !== undefined && body.taskId !== null) {
      const found = await findTask(prisma, body.taskId);
      if (found.error) return found.error;
      task = found.task;
    } else {
      task = await prisma.mission.findFirst({
        where: { agentId: who.id, status: "active" },
        orderBy: { createdAt: "desc" },
      });
    }

    const title = trimmed(body.title);
    const text = formatNotificationText(title, message);
    const now = new Date();

    const event = await prisma.agentEvent.create({
      data: {
        agentId: who.id,
        ts: now,
        runtime: "mc",
        kind: "notify",
        severity,
        detail: text,
        tool: lane,
        runId: task ? task.id : null,
      },
    });

    if (task) {
      await prisma.mission.update({
        where: { id: task.id },
        data: { result: appendMissionResult(task.result, text) },
      });
      await prisma.taskMessage.create({
        data: { taskId: task.id, sender: who.id, to: await approverId(prisma), kind: task.status === "completed" ? "result" : "update", text },
      });
    }

    const name = `${who.agent.emoji ? who.agent.emoji + " " : ""}${who.agent.name || who.id}`;
    let res = null;
    try {
      res = await notifyLane(lane, { title: title ? `${name}: ${title}` : name, description: message, severity });
    } catch (err) {
      res = { ok: false, lane, error: err && err.message ? err.message : String(err) };
    }
    const delivered = Boolean(res && res.ok);
    const discordSkipped = Boolean(!delivered && (!res || res.skipped));
    const discordError = !delivered && !discordSkipped
      ? String((res && (res.error || (res.status ? `http-${res.status}` : ""))) || "unknown")
      : null;

    return ok({
      lane,
      eventId: event && event.id ? event.id : null,
      taskId: task ? task.id : null,
      saved: true,
      delivered,
      discordSkipped,
      discordError,
      messageId: delivered && res.messageId ? res.messageId : null,
    });
  },

  // mc chat <task-id>: the conversation. An agent reading it inside its own run has seen it.
  async "chat-show"(prisma, body) {
    const found = await findTask(prisma, body.taskId, { deleted: true });
    if (found.error) return found.error;
    const messages = await conversation(prisma, found.task.id);
    const reader = trimmed(body.actor);
    if (body.inRun && reader && !body.fromOpenClaw && messages.length) await markRead(prisma, found.task.id, reader, messages[messages.length - 1].seq);
    return ok({ task: { ...missionRow(found.task), askedAt: found.task.askedAt }, messages });
  },

  // mc chat say | ask <task-id> "<text>"
  async "chat-send"(prisma, body) {
    const who = await actor(prisma, body, "chat");
    if (who.error) return who.error;
    const found = await findTask(prisma, body.taskId);
    if (found.error) return found.error;
    const res = await sendMessage(prisma, found.task, await taskActor(prisma, who, body), body);
    if (res.error) return { status: res.status, body: { error: res.error, usage: true } };
    return ok({ task: missionRow(found.task), message: res.message, started: res.started });
  },

  // mc chat wait <task-id>: one poll of up to 20 s.
  async "chat-wait"(prisma, body) {
    const who = await actor(prisma, body, "chat wait");
    if (who.error) return who.error;
    const found = await findTask(prisma, body.taskId);
    if (found.error) return found.error;
    return ok(await waitForMessages(prisma, found.task, who.id, { timeoutMs: Number.isFinite(body.timeoutMs) ? body.timeoutMs : undefined }));
  },

  async "chat-list"(prisma, body) {
    return ok({ tasks: await conversations(prisma, { waiting: Boolean(body.waiting) }) });
  },

  // Storage for the relay that stays on the agent host (claude-pluto-chat.cjs) and for reading old chats.
  // Only the Chat and Message tables, only these operations.
  async chat(prisma, body) {
    const model = body.model;
    const op = body.op;
    const allowed = { chat: ["create", "update", "findUnique", "findFirst", "findMany"], message: ["create", "findFirst", "findMany"] };
    if (!allowed[model] || !allowed[model].includes(op)) return usage(`chat: ${model}.${op} not allowed`);
    const args = body.args && typeof body.args === "object" ? body.args : {};
    if (op === "findMany" && !(args.take > 0 && args.take <= 200)) args.take = 50;
    try {
      return ok({ result: await prisma[model][op](args) });
    } catch (err) {
      if (err && err.code === "P2025") return notFound(`chat record not found`);
      throw err;
    }
  },
};

// ---- watcher ------------------------------------------------------------------

const MS = (v) => (v === null || v === undefined ? null : v instanceof Date ? v : new Date(v));
const RETENTION_MS = 14 * 24 * 3600 * 1000;
const RETENTION_ROWS = 10000;
const USAGE_RETENTION_MS = 90 * 24 * 3600 * 1000;

const AGENT_FIELDS = ["status", "statusReason", "currentTask", "model", "sessionKey", "runId", "lastEventAt", "lastError", "runtime"];
const AGENT_DATES = new Set(["lastEventAt"]);
const MISSION_FIELDS = ["dispatchInfo", "dispatchedAt", "approvalAlertId", "approval", "approvedBy", "approvedAt", "status", "result"];
const MISSION_DATES = new Set(["dispatchedAt", "approvedAt"]);
const PROJECT_FIELDS = ["name", "path", "description", "status", "coolifyUuid", "hasGit", "branch", "lastCommitAt",
  "lastCommitSubject", "lastCommitAuthor", "dirtyFiles", "ahead", "behind", "repoFullName", "repoUrl",
  "repoPrivate", "defaultBranch", "lastPushAt", "openPrs", "openIssues"];
const PROJECT_DATES = new Set(["lastCommitAt", "lastPushAt"]);
const INTS = (v) => (Number.isFinite(v) ? Math.round(v) : null);

// The watcher was written against SQLite, where Prisma stores DateTime as epoch ms.
// Its reads get the same shape back: every Date becomes a number.
function msRows(rows) {
  const one = (r) => {
    if (!r || typeof r !== "object") return r;
    const out = {};
    for (const [k, v] of Object.entries(r)) out[k] = v instanceof Date ? v.getTime() : v;
    return out;
  };
  return Array.isArray(rows) ? rows.map(one) : one(rows);
}

function pick(src, fields, dates) {
  const data = {};
  for (const k of fields) {
    if (!(k in src)) continue;
    const v = src[k];
    data[k] = dates.has(k) ? MS(v) : v === undefined ? null : v;
  }
  return data;
}

// Write operations; the watcher queues one pass's worth and sends them in one batch.
const watcherOps = {
  async updateAgent(tx, { id, fields = {}, observedAt }) {
    const now = MS(observedAt || Date.now());
    const data = { source: "observed", observedAt: now, ...pick(fields, AGENT_FIELDS, AGENT_DATES) };
    if (fields.lastEventAt) data.lastActive = MS(fields.lastEventAt); // legacy column the UI reads
    await tx.agentState.updateMany({ where: { id }, data });
  },

  async addEvents(tx, { events = [] }) {
    if (!events.length) return;
    const now = new Date();
    await tx.agentEvent.createMany({
      data: events.map((e) => ({
        id: e.id || randomUUID(),
        agentId: e.agentId,
        ts: MS(e.ts || Date.now()),
        runtime: e.runtime,
        kind: e.kind,
        severity: e.severity || "info",
        detail: e.detail ?? null,
        tool: e.tool ?? null,
        model: e.model ?? null,
        sessionKey: e.sessionKey ?? null,
        runId: e.runId ?? null,
        tokensIn: INTS(e.tokensIn),
        tokensOut: INTS(e.tokensOut),
        createdAt: now,
      })),
    });
  },

  async heartbeat(tx, { id, status = "ok", detail = null, version = null, observedAt }) {
    const data = { observedAt: MS(observedAt || Date.now()), status, detail, version };
    await tx.collector.upsert({ where: { id }, create: { id, ...data }, update: data });
  },

  async saveData(tx, { key, value }) {
    if (/^settings/.test(key)) throw new Error("settings are changed on the Settings page");
    await tx.dataStore.upsert({ where: { key }, create: { key, data: value }, update: { data: value } });
  },

  async saveProjects(tx, { rows = [] }) {
    const now = new Date();
    for (const r of rows) {
      const data = { ...pick(r, PROJECT_FIELDS, PROJECT_DATES), observedAt: now };
      await tx.project.upsert({ where: { id: r.id }, create: { id: r.id, ...data }, update: data });
    }
    await tx.project.deleteMany({ where: rows.length ? { id: { notIn: rows.map((r) => r.id) } } : {} });
  },

  async recordUsage(tx, { u }) {
    const hour = new Date(Math.floor(u.ts / 3600000) * 3600000);
    const id = `${u.agentId}|${u.provider}|${u.model}|${hour.getTime()}`;
    const c = {
      calls: u.calls || 0, errors: u.errors || 0, limited: u.limited || 0,
      tokensIn: u.tokensIn || 0, tokensOut: u.tokensOut || 0, cacheRead: u.cacheRead || 0, costUsd: u.costUsd || 0,
    };
    const updatedAt = new Date();
    await tx.usageHourly.upsert({
      where: { id },
      create: { id, agentId: u.agentId, runtime: u.runtime, provider: u.provider, model: u.model, hour, ...c, updatedAt },
      update: Object.fromEntries([...Object.entries(c).map(([k, v]) => [k, { increment: v }]), ["updatedAt", updatedAt]]),
    });
  },

  async saveAuthProfiles(tx, { agentId, runtime, profiles = [] }) {
    const now = new Date();
    for (const p of profiles) {
      const id = `${agentId}|${p.profileId}`;
      const data = {
        provider: p.provider, type: p.type ?? null,
        cooldownUntil: MS(p.cooldownUntil), cooldownReason: p.cooldownReason ?? null,
        disabledUntil: MS(p.disabledUntil), disabledReason: p.disabledReason ?? null, observedAt: now,
      };
      await tx.authProfile.upsert({ where: { id }, create: { id, agentId, runtime, profileId: p.profileId, ...data }, update: data });
    }
    const ids = profiles.map((p) => `${agentId}|${p.profileId}`);
    await tx.authProfile.deleteMany({ where: { agentId, ...(ids.length ? { id: { notIn: ids } } : {}) } });
  },

  // Dispatcher bookkeeping on one task (allowlisted columns only).
  async updateMission(tx, { id, fields = {} }) {
    const data = pick(fields, MISSION_FIELDS, MISSION_DATES);
    await tx.mission.updateMany({ where: { id }, data });
    // A new run has the whole conversation in its brief.
    if (data.dispatchedAt) await tx.mission.updateMany({ where: { id }, data: { askedAt: null, answeredAt: null, listeningAt: null, resume: false } });
    if (data.dispatchedAt) await tx.mission.updateMany({ where: { id, firstStartedAt: null }, data: { firstStartedAt: data.dispatchedAt } });
    const note = (action, text, actor = "dispatcher", via = "dispatcher") => addChange(tx, { taskId: id, actor, via, action, text });
    if (data.dispatchedAt) await note("start", null);
    if (/^(run ended|launch failed|stopped:)/.test(data.dispatchInfo || "")) await note("run", data.dispatchInfo);
    if (/^stopped:/.test(data.dispatchInfo || "")) await runStopped(tx, id, data.dispatchInfo);
    if (data.approval === "approved" || data.approval === "rejected") {
      await note(data.approval === "approved" ? "approve" : "reject", null, data.approvedBy || "owner", "discord");
    }
  },

  // The agent was started with the conversation up to this message in its brief.
  async markConversationRead(tx, { taskId, agentId, upTo }) {
    if (taskId && agentId && Number.isInteger(upTo)) await markRead(tx, taskId, agentId, upTo);
  },

  // Max-run report in the Chat tab (watcher/collectors/max-report.js).
  async addChat(tx, { id, title, sender, content, at }) {
    const when = MS(at || Date.now());
    const chatId = id || randomUUID();
    await tx.chat.create({ data: { id: chatId, title, status: "done", createdAt: when, updatedAt: when } });
    await tx.message.create({ data: { chatId, round: 1, sender, content, createdAt: when } });
  },

  // Keep AgentEvent within 14 days and 10k rows, UsageHourly within 90 days.
  async prune(tx) {
    const now = Date.now();
    await tx.agentEvent.deleteMany({ where: { ts: { lt: new Date(now - RETENTION_MS) } } });
    const edge = await tx.agentEvent.findMany({ orderBy: { ts: "desc" }, skip: RETENTION_ROWS, take: 1, select: { ts: true } });
    if (edge.length) await tx.agentEvent.deleteMany({ where: { ts: { lte: edge[0].ts } } });
    await tx.usageHourly.deleteMany({ where: { hour: { lt: new Date(now - USAGE_RETENTION_MS) } } });
  },
};

const OPEN = ["pending", "active"];

// Named reads. Results use epoch ms for dates (see msRows).
const watcherQueries = {
  async knownAgents(prisma) {
    return knownAgentIds(prisma);
  },
  async getData(prisma, { key }) {
    if (/^settings/.test(key)) return null;
    const row = await prisma.dataStore.findUnique({ where: { key } });
    return row ? row.data : null;
  },
  // What was saved on the Settings page, for the watcher (settings.js, KEYS).
  async settings(prisma) {
    return readSettings(prisma);
  },
  // Insert-if-absent; returns whatever is stored afterwards.
  async getOrInitData(prisma, { key, value }) {
    if (/^settings/.test(key)) return null;
    const row = await prisma.dataStore.upsert({ where: { key }, create: { key, data: value }, update: {} });
    return row.data;
  },
  async maxEventTs(prisma, { agentId, runtime }) {
    const r = await prisma.agentEvent.aggregate({ where: { agentId, runtime }, _max: { ts: true } });
    return r._max.ts ? r._max.ts.getTime() : 0;
  },
  async agents(prisma) {
    return msRows(await prisma.agentState.findMany({
      select: {
        id: true, status: true, statusReason: true, currentTask: true, sessionKey: true, runtime: true, source: true, observedAt: true, lastError: true, lastEventAt: true, defaultModel: true,
        name: true, role: true, harness: true, unixUser: true, workdir: true, extraArgs: true, harnessConfig: true, instructions: true, host: true, needsApproval: true, canApprove: true, harnesses: true, toolLock: true,
      },
    }));
  },
  async collectors(prisma) {
    return msRows(await prisma.collector.findMany({ select: { id: true, status: true, detail: true, observedAt: true } }));
  },
  async eventsSince(prisma, { createdAfter, limit = 1000 }) {
    return msRows(await prisma.agentEvent.findMany({
      where: { createdAt: { gt: new Date(createdAfter || 0) } },
      orderBy: { createdAt: "asc" },
      take: Math.min(Number(limit) || 1000, 1000),
      select: { agentId: true, kind: true, severity: true, detail: true, model: true, createdAt: true },
    }));
  },
  // Also older tasks approved since then (ideas approved later keep their createdAt).
  // `harnesses`: the watcher knows Mission.harness and Mission.model. An older one gets the model
  // as the line it reads, and no task for a harness it would ignore.
  async openMissions(prisma, { createdSince, harnesses }) {
    const since = new Date(createdSince || 0);
    const rows = msRows(await prisma.mission.findMany({
      where: { status: { in: OPEN }, OR: [{ createdAt: { gte: since } }, { approvedAt: { gte: since } }] },
    }));
    if (harnesses) return rows;
    return rows.filter((t) => !t.harness || t.dispatchedAt).map((t) => (t.model ? { ...t, description: withModelLine(t.description, t.model) } : t));
  },
  // The end of a task's conversation, for the brief.
  async taskConversation(prisma, { taskId, take = 40 }) {
    return msRows(await conversation(prisma, String(taskId || ""), Math.min(Number(take) || 40, 200)));
  },
  // Answers from the owner that no run picked up: start those tasks again.
  async resumeAnswered(prisma) {
    return resumeAnswered(prisma);
  },
  // Stopped tasks whose run the dispatcher hasn't stopped yet (MC task 9b986038), also when
  // they were deleted before it got to them.
  async stoppedRuns(prisma) {
    return msRows(await prisma.mission.findMany({
      where: {
        AND: [{ OR: [
          { status: "stopped" },
          { status: "deleted", deletedFrom: { in: ["pending", "stopped"] }, OR: [{ dispatchInfo: null }, { AND: ["run ended", "launch failed"].map((p) => ({ NOT: { dispatchInfo: { startsWith: p } } })) }] },
        ] }],
        dispatchedAt: { not: null },
        OR: [{ dispatchInfo: null }, { NOT: { dispatchInfo: { startsWith: "stopped:" } } }],
      },
      select: { id: true, title: true, agentId: true, dispatchInfo: true, dispatchedAt: true, note: true },
    }));
  },
  // Agents with a dispatched run still in flight (blocks a second start).
  async busyDispatchAgents(prisma, { since }) {
    const rows = await prisma.mission.findMany({
      where: {
        dispatchedAt: { not: null, gt: new Date(since || 0) },
        status: { in: OPEN },
        OR: [
          { dispatchInfo: null },
          { AND: [{ NOT: { dispatchInfo: { startsWith: "launch failed" } } }, { NOT: { dispatchInfo: { startsWith: "run ended" } } }] },
        ],
      },
      select: { agentId: true },
    });
    return [...new Set(rows.map((r) => r.agentId))];
  },
  async dispatchCounts(prisma, { since }) {
    const rows = await prisma.mission.groupBy({ by: ["agentId"], where: { dispatchedAt: { gte: new Date(since || 0) } }, _count: { _all: true } });
    return rows.map((r) => ({ agentId: r.agentId, n: r._count._all }));
  },
  async missionsDispatchedSince(prisma, { agentId, since }) {
    return msRows(await prisma.mission.findMany({ where: { agentId, dispatchedAt: { gte: new Date(since || 0) } } }));
  },
  async missionByIdPrefix(prisma, { prefix }) {
    if (!prefix || String(prefix).length < 6) return null;
    return msRows(await prisma.mission.findFirst({
      where: { id: { startsWith: String(prefix) } },
      select: { status: true, completedAt: true, dispatchedAt: true },
    }));
  },
  async newestHeartbeat(prisma) {
    const r = await prisma.collector.aggregate({ _max: { observedAt: true } });
    return r._max.observedAt ? r._max.observedAt.getTime() : 0;
  },
};

async function watcherBatch(prisma, body) {
  const ops = Array.isArray(body.ops) ? body.ops : [];
  for (const o of ops) if (!o || !watcherOps[o.op]) return usage(`unknown watcher op: ${o && o.op}`);
  if (!ops.length) return ok({ applied: 0 });
  await prisma.$transaction(async (tx) => {
    for (const o of ops) await watcherOps[o.op](tx, o.args || {});
  }, { timeout: 20000, maxWait: 10000 });
  return ok({ applied: ops.length });
}

async function watcherQuery(prisma, body) {
  const fn = watcherQueries[body.name];
  if (!fn) return usage(`unknown watcher query: ${body.name}`);
  return ok({ result: await fn(prisma, body.params || {}) });
}

// owner: the app itself calls, for a browser it knows is signed in.
async function handleMc(prisma, action, body, { owner = false } = {}) {
  const fn = mcActions[action];
  if (!fn) return notFound(`unknown mc action: ${action}`);
  return fn(prisma, { ...body, ...(owner ? { [OWNER]: true } : {}) });
}

async function handleWatcher(prisma, action, body) {
  if (action === "batch") return watcherBatch(prisma, body || {});
  if (action === "query") return watcherQuery(prisma, body || {});
  return notFound(`unknown watcher action: ${action}`);
}

module.exports = { handleMc, handleWatcher, watcherOps, watcherQueries, msRows, LANES, restartCheck, cleanModels };

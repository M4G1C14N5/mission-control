/* eslint-disable @typescript-eslint/no-require-imports -- CommonJS: shared by Next.js and the API handlers */
/**
 * A task's conversation (MC tasks' "mc chat" and the Conversation tab).
 *
 *   - A message is never an approval and never changes one.
 *   - An agent's message never starts another agent: it waits until that agent reads it.
 *   - The owner's answer to a question reaches the agent that asked: through `mc chat wait`
 *     if it is waiting, else by starting the task again with the conversation in the brief.
 *     An agent that is still busy is never interrupted for it.
 *
 * `who` is a task-admin actor: { id, isOwner, fromOpenClaw?, createdAs?, via }.
 */

const { approverId, notifyLane } = require("./mission-service");
const { isRunning } = require("./task-admin");
const { recordChange, addChange } = require("./task-history");
const { redactNotificationText } = require("./notifications");
const mcConfig = require("./mc-config");

const MAX_TEXT = 8000;
const MAX_OPTIONS = 5;
const MAX_OPTION = 200;
const MAX_AGENT_TURNS = 20; // agent-to-agent messages in a row before the owner has to step in
const OPEN = ["pending", "active", "blocked"];
const LISTENING_MS = 45 * 1000; // a poll is at most 20 s, plus the time between two polls
const QUIET_MS = 60 * 1000;
const BUSY = new Set(["tool", "thinking"]);

const refuse = (error, status = 400) => ({ error, status });
const FRESH = { status: "pending", dispatchedAt: null, dispatchInfo: null, completedAt: null, askedAt: null, answeredAt: null, resume: false };

const senderOf = (who) => (who.fromOpenClaw ? who.createdAs : who.id);

// Agent-to-agent messages since the owner last wrote.
async function agentTurns(prisma, taskId, owner) {
  const last = await prisma.taskMessage.findFirst({ where: { taskId, sender: owner }, orderBy: { seq: "desc" }, select: { seq: true } });
  return prisma.taskMessage.count({ where: { taskId, kind: "message", to: { not: owner }, seq: { gt: last ? last.seq : 0 } } });
}

// Can a message start this task again? null = yes, else why not. Pure.
function reopenCheck(t) {
  if (!t.agentId) return "Nobody is assigned to this task; assign an agent first.";
  if (t.status === "idea" || t.status === "deleted") return `Task is ${t.status}; it can't be started.`;
  if (t.approval === "rejected") return "This task was rejected; it can't be started.";
  if (isRunning(t)) return "The task is already running.";
  return null;
}

/**
 * input: { text, to?, kind?: "message" | "question", options?, restart? }
 * Returns { message, started } or { error, status }.
 */
async function sendMessage(prisma, t, who, input) {
  const owner = await approverId(prisma);
  const sender = senderOf(who);
  const text = String(input.text || "").trim();
  if (!text) return refuse("text required");
  if (text.length > MAX_TEXT) return refuse(`A message can be at most ${MAX_TEXT} characters (this one has ${text.length}).`);
  const question = input.kind === "question";
  if (question && who.isOwner) return refuse("mc chat ask is for agents asking the owner; use mc chat say.");
  if (question && !["pending", "active"].includes(t.status)) return refuse(`Task is ${t.status}; only an open task can ask.`);
  const options = Array.isArray(input.options) ? input.options.map((o) => String(o).trim()).filter(Boolean) : [];
  if (options.length > MAX_OPTIONS || options.some((o) => o.length > MAX_OPTION)) return refuse(`At most ${MAX_OPTIONS} options of ${MAX_OPTION} characters.`);

  let to = String(input.to || "").trim() || null;
  if (question) to = owner;
  else if (!to) to = !who.isOwner && sender === t.agentId ? owner : t.agentId;
  if (to && to !== owner && !(await prisma.agentState.findUnique({ where: { id: to }, select: { id: true } }))) return refuse(`Unknown agent "${to}".`);
  if (to && to === sender) return refuse("That message would go to its own sender; name another agent with --to.");
  if (!who.isOwner && to !== owner && (await agentTurns(prisma, t.id, owner)) >= MAX_AGENT_TURNS) {
    return refuse(`${MAX_AGENT_TURNS} messages between agents without the owner; ask the owner how to go on (mc chat ask).`);
  }
  if (input.restart) {
    if (!who.isOwner) return refuse("Only the owner can start a task with a message.", 403);
    const why = reopenCheck(t);
    if (why) return refuse(why);
  }

  const answers = who.isOwner && Boolean(t.askedAt) && to === t.agentId;
  const now = new Date();
  const message = await prisma.$transaction(async (tx) => {
    const m = await tx.taskMessage.create({
      data: {
        taskId: t.id, sender, to, text: redactNotificationText(text, MAX_TEXT),
        kind: question ? "question" : answers ? "answer" : "message",
        ...(question && options.length ? { options } : {}),
      },
    });
    if (question) await tx.mission.update({ where: { id: t.id }, data: { askedAt: now, answeredAt: null } });
    if (answers) await tx.mission.update({ where: { id: t.id }, data: { askedAt: null, answeredAt: now } });
    return m;
  });

  if (question) {
    await notifyLane("alerts", {
      title: `${sender} has a question: ${t.title}`,
      severity: "warn",
      description: `${message.text.slice(0, 1200)}${options.length ? `\n\n${options.map((o) => `- ${o}`).join("\n")}` : ""}\n\nAnswer: ${taskUrl(t.id)} or \`mc chat say ${t.id.slice(0, 8)} "..."\``,
    });
  }
  let started = false;
  if (input.restart) started = hasOpenRun(t) ? await replaceRun(prisma, t, "with the owner's message") : await requeue(prisma, t, who.id, who.via, "with a message");
  else if (answers) started = (await resumeAnswered(prisma, { taskId: t.id })).includes(t.id);
  return { message, started };
}

function taskUrl(id) {
  const base = mcConfig.get("MC_PUBLIC_URL");
  return `${base ? String(base).replace(/\/$/, "") : ""}/missions/${id}#conversation`;
}

// Does this task still have a run that nobody has ended? A finished task's session stays open
// for some minutes, and a stopped one until the dispatcher's next pass.
const hasOpenRun = (t) => Boolean(t.dispatchedAt) && !/^(run ended|launch failed|stopped:)/.test(t.dispatchInfo || "");

// "Stopped" for the moment: the dispatcher ends the runs of stopped tasks, then runStopped()
// starts this one again. Never two runs of one task.
async function replaceRun(prisma, t, why) {
  const { count } = await prisma.mission.updateMany({
    where: { id: t.id, status: t.status, dispatchedAt: t.dispatchedAt, answeredAt: t.answeredAt },
    data: { status: "stopped", resume: true, completedAt: null, note: `Ending the old session, then starting again ${why}.` },
  });
  return count > 0;
}

// Back to the dispatcher, as it is (approval included). False if the task changed meanwhile.
async function requeue(prisma, t, actor, via, text) {
  const { count } = await prisma.mission.updateMany({
    where: { id: t.id, status: t.status, dispatchedAt: t.dispatchedAt },
    data: { ...FRESH, note: `Started again by ${actor} ${text}.` },
  });
  if (count) await recordChange(prisma, { taskId: t.id, actor, via, action: "restart", text });
  return count > 0;
}

// What to do with an answer the agent has not read yet. Pure.
//   "wait"    it is polling, busy, or was a moment ago: leave it alone
//   "start"   its run is over: start the task again
//   "replace" its session is open but idle (it asked and ended its turn): end that run, then start
//   "hold"    nothing Mission Control started, or not allowed to start
function answerPlan(t, agent, now = Date.now()) {
  if (!["pending", "active"].includes(t.status) || t.approval === "needed" || t.approval === "rejected" || !t.agentId) return "hold";
  const ms = (d) => (d ? new Date(d).getTime() : 0);
  if (!isRunning(t)) return "start";
  if (!t.dispatchedAt || !t.dispatchInfo) return "hold";
  if (now - Math.max(ms(t.answeredAt), ms(t.listeningAt)) < LISTENING_MS) return "wait";
  if (agent && (BUSY.has(agent.status) || now - ms(agent.lastEventAt) < QUIET_MS)) return "wait";
  return "replace";
}

// Deliver answers nobody picked up. Runs when the owner answers and on every dispatcher pass.
// Returns the ids of the tasks it started (or is about to, once the old run has ended).
async function resumeAnswered(prisma, { taskId, now = Date.now() } = {}) {
  const tasks = await prisma.mission.findMany({ where: { answeredAt: { not: null }, status: { in: ["pending", "active"] }, ...(taskId ? { id: taskId } : {}) }, take: 50 });
  const done = [];
  for (const t of tasks) {
    const agent = t.agentId ? await prisma.agentState.findUnique({ where: { id: t.agentId }, select: { status: true, lastEventAt: true } }) : null;
    const plan = answerPlan(t, agent, now);
    if (plan === "start") {
      if (await requeue(prisma, t, "dispatcher", "dispatcher", "with the owner's answer")) done.push(t.id);
    } else if (plan === "replace") {
      if (await replaceRun(prisma, t, "with the owner's answer")) done.push(t.id);
    }
  }
  return done;
}

// The dispatcher reported how stopping a run went (inside its transaction).
async function runStopped(tx, id, dispatchInfo) {
  const t = await tx.mission.findUnique({ where: { id }, select: { status: true, resume: true } });
  if (!t || !t.resume || t.status !== "stopped") return;
  if (/still running/.test(dispatchInfo)) {
    await tx.mission.update({ where: { id }, data: { resume: false, note: "The old run could not be ended, so the task was not started again." } });
    return;
  }
  await tx.mission.update({ where: { id }, data: { ...FRESH, note: "Started again with what the owner wrote." } });
  await addChange(tx, { taskId: id, actor: "dispatcher", via: "dispatcher", action: "restart", text: "with what the owner wrote" });
}

const conversation = async (prisma, taskId, take = 500) =>
  (await prisma.taskMessage.findMany({ where: { taskId }, orderBy: { seq: "desc" }, take })).reverse();

// Mark what this agent has now seen.
async function markRead(prisma, taskId, agentId, upTo) {
  const { count } = await prisma.taskMessage.updateMany({ where: { taskId, to: agentId, readAt: null, seq: { lte: upTo } }, data: { readAt: new Date() } });
  if (!count) return;
  const unread = await prisma.taskMessage.count({ where: { taskId, to: agentId, kind: "answer", readAt: null } });
  if (!unread) await prisma.mission.updateMany({ where: { id: taskId, agentId, answeredAt: { not: null } }, data: { answeredAt: null } });
}

// mc chat wait: unread messages for this agent, as soon as there are any. One poll; the CLI repeats it.
async function waitForMessages(prisma, t, agentId, { timeoutMs = 20000, everyMs = 1000 } = {}) {
  const until = Date.now() + Math.max(0, Math.min(timeoutMs, 20000));
  if (t.agentId === agentId) await prisma.mission.updateMany({ where: { id: t.id }, data: { listeningAt: new Date() } });
  for (;;) {
    const messages = await prisma.taskMessage.findMany({ where: { taskId: t.id, to: agentId, readAt: null }, orderBy: { seq: "asc" }, take: 50 });
    if (messages.length) {
      await markRead(prisma, t.id, agentId, messages[messages.length - 1].seq);
      return { messages, status: t.status };
    }
    const now = await prisma.mission.findUnique({ where: { id: t.id }, select: { status: true } });
    if (!now || !OPEN.includes(now.status)) return { messages: [], status: now ? now.status : "deleted", over: true };
    if (Date.now() >= until) return { messages: [], status: now.status };
    await new Promise((r) => setTimeout(r, Math.min(everyMs, Math.max(1, until - Date.now()))));
  }
}

// Tasks with a conversation: waiting for the owner first, then the latest.
async function conversations(prisma, { waiting = false, take = 50 } = {}) {
  const asked = await prisma.mission.findMany({ where: { askedAt: { not: null }, status: { in: OPEN } }, orderBy: { askedAt: "asc" } });
  const groups = await prisma.taskMessage.groupBy({ by: ["taskId"], _count: { _all: true }, _max: { at: true }, orderBy: { _max: { at: "desc" } }, take: 500 });
  const info = new Map(groups.map((g) => [g.taskId, { messages: g._count._all, lastAt: g._max.at }]));
  let tasks = asked;
  if (!waiting) {
    const first = new Set(asked.map((t) => t.id));
    const rest = await prisma.mission.findMany({ where: { id: { in: groups.map((g) => g.taskId).filter((id) => !first.has(id)) }, status: { not: "deleted" } } });
    tasks = [...asked, ...rest.sort((a, b) => info.get(b.id).lastAt - info.get(a.id).lastAt)];
  }
  return tasks.slice(0, take).map((t) => ({ id: t.id, title: t.title, status: t.status, agentId: t.agentId, waiting: Boolean(t.askedAt) && OPEN.includes(t.status), messages: 0, lastAt: null, ...info.get(t.id) }));
}

module.exports = { MAX_TEXT, sendMessage, reopenCheck, answerPlan, resumeAnswered, runStopped, conversation, markRead, waitForMessages, conversations };

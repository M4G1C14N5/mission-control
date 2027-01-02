const { notifyLane: postLane } = require('./lane-notify');
const mcConfig = require('./mc-config');
const { recordChange } = require('./task-history');
const { asks } = require('./agent-harness');

function normalizePriority(priority) {
  return ['low', 'medium', 'high'].includes(priority) ? priority : 'medium';
}

/**
 * Post an event to a Discord lane.
 *
 * `message` is either a plain string (legacy one-liner) or a structured
 * payload: { title, description, fields: [[name, value]], severity }.
 *
 * Delivery is handled in-process by src/lib/lane-notify.js — no shell, no
 * external CLI — so it behaves the same in the Coolify container and locally.
 */
async function notifyLane(lane, message, attempt = 0) {
  if (process.env.MC_DISCORD_NOTIFY === '0') return;
  if (process.env.MC_DISCORD_NOTIFY_DRY_RUN === '1') {
    console.log(`[notify-dry-run] ${lane}: ${typeof message === 'string' ? message : JSON.stringify(message)}`);
    return;
  }
  try {
    return await postLane(lane, message, attempt);
  } catch (error) {
    console.error(`Discord notify failed for ${lane}:`, error.message);
    return { ok: false, lane, error: error.message };
  }
}

// Straight to the database. (It used to POST to this app's own /api/agents/state, which
// overwrote the agent's nickname with its id and dropped the message: MC task 769bc310.)
async function logAgentActivity(prisma, agentId, message, taskName = undefined) {
  if (!agentId) return;
  const existing = await prisma.agentState.findUnique({ where: { id: agentId } });
  const activities = Array.isArray(existing?.recentActivity) ? [...existing.recentActivity] : [];
  activities.unshift({ timestamp: new Date().toISOString(), message: `[${agentId.toUpperCase()}] ${message}` });
  const now = new Date();
  await prisma.agentState.upsert({
    where: { id: agentId },
    create: {
      id: agentId,
      name: agentId,
      status: taskName ? 'working' : 'idle',
      lastActive: now,
      currentTask: taskName ?? null,
      recentActivity: activities.slice(0, 10),
    },
    update: {
      lastActive: now,
      recentActivity: activities.slice(0, 10),
      ...(taskName !== undefined ? { currentTask: taskName } : {}),
      ...(taskName ? { status: 'working' } : {}),
      ...(taskName === null && existing?.status === 'working' ? { status: 'idle' } : {}),
    },
  });
  console.log(`Logged: ${message}`);
}

// The human who approves work. A setting, not a name in code: MC_APPROVER_ID (else
// MC_OWNER_ID) in the app's env; when neither is set, the agent registered with role
// "Owner" (`mc agent add <you> --role Owner`, which install.sh --owner does); else "owner".
const OWNER_CACHE_MS = 60 * 1000;
let ownerCache = { at: 0, id: null };

async function approverId(prisma) {
  await warmHarnesses(prisma);
  const fixed = mcConfig.approverId();
  if (fixed) return fixed;
  if (prisma && prisma.agentState && Date.now() - ownerCache.at > OWNER_CACHE_MS) {
    try {
      const row = await prisma.agentState.findFirst({ where: { role: { equals: 'owner', mode: 'insensitive' } }, orderBy: { id: 'asc' }, select: { id: true } });
      ownerCache = { at: Date.now(), id: row ? row.id : null };
    } catch {
      /* keep the last known owner */
    }
  }
  return ownerCache.id || 'owner';
}

// Sync view for needsApproval(): the configured id, else the last owner approverId() saw.
const approverIdSync = () => mcConfig.approverId() || ownerCache.id || 'owner';

// For tests: forget the cached owner.
function resetApproverCache() {
  ownerCache = { at: 0, id: null };
  harnessCache = { at: 0, map: null };
}

// Agents the dispatcher starts on the owner's behalf: every agent whose record has a
// harness other than openclaw (MC task 769bc310). Work for them that the owner didn't ask
// for directly (created by an OpenClaw agent, the API, intake or an agent with
// needsApproval=true) waits for the owner's approval. Per-agent record settings
// (needsApproval, canApprove) override the harness defaults (MC task ae63371b).
// The id sets are a fail-closed fallback for when the records can't be read (and for
// rows written before harness records existed); they never loosen the rule.
const APPROVAL_AGENTS = new Set(['claude', 'agy', 'max']);
const TRUSTED_AGENTS = new Set(['claude', 'agy']);
const TRUSTED_HARNESSES = new Set(['claude-code', 'antigravity']);
let harnessCache = { at: 0, map: null }; // agent id -> { harness, needsApproval, canApprove, role }

async function warmHarnesses(prisma) {
  if (!prisma || !prisma.agentState || Date.now() - harnessCache.at < OWNER_CACHE_MS) return;
  try {
    const rows = await prisma.agentState.findMany({
      select: { id: true, harness: true, needsApproval: true, canApprove: true, role: true },
    });
    harnessCache = {
      at: Date.now(),
      map: Object.fromEntries(
        rows.map((r) => [
          r.id,
          {
            harness: r.harness || null,
            needsApproval: typeof r.needsApproval === 'boolean' ? r.needsApproval : null,
            canApprove: typeof r.canApprove === 'boolean' ? r.canApprove : null,
            role: r.role || null,
          },
        ]),
      ),
    };
  } catch {
    /* keep the last known map */
  }
}

// For callers that just changed a record (mc agent add/set): re-read on the next check.
// Also who the owner is: that is a record too.
function forgetHarnesses() {
  ownerCache = { at: 0, id: ownerCache.id };
  harnessCache = { at: 0, map: harnessCache.map };
}

const recordOf = (id) => (harnessCache.map && id && id in harnessCache.map ? harnessCache.map[id] : null);
const harnessOf = (id) => {
  const r = recordOf(id);
  return r ? r.harness : null;
};

// Does the dispatcher start this agent on someone's behalf (so its work may need approval)?
function approvalAgent(agentId) {
  if (!agentId) return false;
  const h = harnessOf(agentId);
  return APPROVAL_AGENTS.has(agentId) || Boolean(h && h !== 'openclaw');
}

function trustedCreator(by) {
  if (!by || by === 'openclaw') return false;
  const r = recordOf(by);
  if (r && typeof r.needsApproval === 'boolean') return !r.needsApproval;
  if (r && r.harness === 'openclaw') return false;
  return TRUSTED_AGENTS.has(by) || Boolean(r && TRUSTED_HARNESSES.has(r.harness));
}

// Can this actor approve/reject work or change agent records? Per-agent canApprove setting
// (or harness !== 'openclaw'), never when running inside the OpenClaw gateway (fromOpenClaw).
function canAgentApprove(agentOrId, { fromOpenClaw = false } = {}) {
  if (fromOpenClaw) return false;
  const obj = agentOrId && typeof agentOrId === 'object' ? agentOrId : null;
  const id = obj ? obj.id : agentOrId;
  if (!id || id === 'openclaw') return false;
  const r = recordOf(id);
  const canApprove = obj && typeof obj.canApprove === 'boolean' ? obj.canApprove : r ? r.canApprove : null;
  if (typeof canApprove === 'boolean') return canApprove;
  const harness = (obj && obj.harness) || (r && r.harness) || null;
  if (harness === 'openclaw') return false;
  const needs = obj && typeof obj.needsApproval === 'boolean' ? obj.needsApproval : r ? r.needsApproval : null;
  if (needs === true) return false;
  return true;
}

// Sync: callers warm the caches first with `await approverId(prisma)`.
function needsApproval(agentId, createdBy) {
  const by = createdBy || '';
  if (!approvalAgent(agentId)) return false;
  if (by === 'openclaw') return true;
  const r = recordOf(by);
  if (r && r.needsApproval === true) return true;
  if (by === approverIdSync()) return false;
  return !trustedCreator(by);
}

// Approval for a task on a harness that asks the owner each time: picking it themselves is the
// owner's OK, anybody else's pick waits for it. `base` is what the other rules say. Pure.
function harnessApproval(agent, harness, byOwner, base) {
  if (!asks(agent, harness) || base === 'needed') return { approval: base };
  return byOwner ? { approval: 'approved', approvedBy: approverIdSync(), approvedAt: new Date() } : { approval: 'needed' };
}

// harness / model: already checked with checkTaskChoice (agent-model.js); null = the default.
async function createMission(prisma, { title, agentId = null, harness = null, model = null, priority = 'medium', description = '', actorAgentId = null, source = 'mission-control', createdBy = null }) {
  await approverId(prisma); // warm the owner cache needsApproval() reads
  const agent = harness ? await prisma.agentState.findUnique({ where: { id: agentId } }) : null;
  const task = await prisma.mission.create({
    data: {
      title,
      description,
      priority: normalizePriority(priority),
      status: 'pending',
      agentId: agentId || null,
      createdBy: createdBy || null,
      ...(harness ? { harness } : {}),
      ...(model ? { model } : {}),
      ...harnessApproval(agent, harness, createdBy === approverIdSync(), needsApproval(agentId, createdBy) ? 'needed' : null),
    },
  });

  if (actorAgentId) {
    await logAgentActivity(prisma, actorAgentId, `Added task: ${task.title}`);
  }
  await notifyLane('kanban', {
    title: '\u{1F4CB} New task',
    severity: 'info',
    description: task.description || undefined,
    fields: [
      ['Task', task.title],
      ['Priority', task.priority],
      ['Assignee', task.agentId || 'unassigned'],
      ['Source', source],
      ['Created by', task.createdBy || 'unknown'],
      ['ID', task.id],
    ],
  });
  return task;
}

// Who owns an idea once it's approved: an "Owner: <agent>" line in its description
// (the plan the author writes), like the dispatcher's "Model:" line. Pure; unit-tested.
function ownerHint(description) {
  const m = /^\s*owner\s*:\s*([a-z0-9][a-z0-9_-]{0,40})\s*$/im.exec(description || '');
  return m ? m[1].toLowerCase() : null;
}

// Fields that make a task look new to the dispatcher (ideas re-enter the queue clean).
const FRESH_DISPATCH = { dispatchedAt: null, dispatchInfo: null, approvalAlertId: null };

// The owner (approverId) approves or rejects work that needs their OK (UI button, a reaction in #alerts,
// the phone, or `mc task approve|reject`). Both only act on tasks still waiting for
// approval; anything else is left untouched (returns null), so a stale button or
// double tap can't change a running or finished task.
// A submitted idea (status "idea") becomes a to-do task for the owner named in its plan
// (agentId option first, then an "Owner:" line, else whoever holds it), which the
// dispatcher then starts. Rejecting an idea sends it back to unassigned ideas with the reason.
async function approveMission(prisma, taskId, { by = null, via = 'ui', agentId = null } = {}) {
  by = by || (await approverId(prisma));
  const existing = await prisma.mission.findUnique({ where: { id: taskId } });
  if (!existing || existing.approval !== 'needed' || existing.status === 'deleted') return null;
  const isIdea = existing.status === 'idea';
  const owner = agentId || (isIdea ? ownerHint(existing.description) : null) || existing.agentId;
  const { count } = await prisma.mission.updateMany({
    where: { id: taskId, approval: 'needed' },
    data: {
      approval: 'approved', approvedBy: by, approvedAt: new Date(),
      ...(owner ? { agentId: owner } : {}),
      ...(owner && owner !== existing.agentId ? { harness: null, model: null } : {}),
      ...(isIdea ? { status: 'pending', ...FRESH_DISPATCH } : {}),
    },
  });
  if (!count) return null;
  const task = await prisma.mission.findUnique({ where: { id: taskId } });
  await recordChange(prisma, { taskId, actor: by, via, action: 'approve' });
  await notifyLane('alerts', { title: `Approved: ${task.title}`, severity: 'success', description: `Approved by ${by} via ${via}. ${task.agentId || 'The assignee'} will be started shortly.` });
  if (isIdea) {
    await notifyLane('kanban', { title: '\u2705 Idea approved', severity: 'ok', fields: [['Task', task.title], ['Owner', task.agentId || 'unassigned'], ['Approved by', by], ['ID', task.id]] });
  }
  return task;
}

async function rejectMission(prisma, taskId, { by = null, via = 'ui', reason = '' } = {}) {
  by = by || (await approverId(prisma));
  const existing = await prisma.mission.findUnique({ where: { id: taskId } });
  if (!existing || existing.approval !== 'needed' || existing.status === 'deleted') return null;
  const isIdea = existing.status === 'idea';
  const why = String(reason || '').trim();
  const data = isIdea
    ? { approval: 'rejected', approvedBy: by, approvedAt: new Date(), agentId: null, note: why ? `Rejected by ${by}: ${why}` : `Rejected by ${by}.` }
    : { approval: 'rejected', approvedBy: by, approvedAt: new Date(), status: 'failed', result: `Rejected by ${by} via ${via}; not started.${why ? ` ${why}` : ''}`, ...(why ? { note: `Rejected by ${by}: ${why}` } : {}) };
  const { count } = await prisma.mission.updateMany({ where: { id: taskId, approval: 'needed' }, data });
  if (!count) return null;
  const task = await prisma.mission.findUnique({ where: { id: taskId } });
  await recordChange(prisma, { taskId, actor: by, via, action: 'reject', text: why });
  await notifyLane('alerts', {
    title: `Rejected: ${task.title}`,
    severity: 'info',
    description: isIdea ? `Rejected by ${by} via ${via}; back to unassigned ideas.${why ? ` Why: ${why}` : ''}` : `Rejected by ${by} via ${via}. Nothing was started.`,
  });
  if (isIdea) {
    await notifyLane('kanban', { title: '\u21A9\uFE0F Idea rejected', severity: 'info', fields: [['Task', task.title], ['Why', why || '(no reason)'], ['Back to', 'unassigned'], ['ID', task.id]] });
  }
  return task;
}

// A new idea: a mission with status "idea", unassigned until approved.
async function createIdea(prisma, { title, description = '', label = null, priority = 'medium', createdBy = null, createdAt = undefined, notify = true }) {
  const task = await prisma.mission.create({
    data: {
      title,
      description: description || '',
      priority: normalizePriority(priority),
      status: 'idea',
      agentId: null,
      label: label || null,
      createdBy: createdBy || null,
      ...(createdAt ? { createdAt } : {}),
    },
  });
  if (notify) {
    await notifyLane('kanban', { title: '\u{1F4A1} New idea', severity: 'info', description: task.description || undefined, fields: [['Idea', task.title], ['Label', task.label || '-'], ['Created by', task.createdBy || 'unknown'], ['ID', task.id]] });
  }
  return task;
}

// mc task submit: an idea goes to the owner for approval (the same approval field the
// dispatcher and the Approve button use). Returns null if it isn't an idea.
async function submitIdea(prisma, taskId, { by }) {
  const { count } = await prisma.mission.updateMany({
    where: { id: taskId, status: 'idea' },
    data: { approval: 'needed', approvedBy: null, approvedAt: null, approvalAlertId: null },
  });
  if (!count) return null;
  const task = await prisma.mission.findUnique({ where: { id: taskId } });
  const owner = ownerHint(task.description);
  const ownerLabel = owner || task.agentId || 'unassigned';
  await notifyLane('kanban', { title: '\u{1F4E8} Idea submitted', severity: 'info', fields: [['Idea', task.title], ['Submitted by', by], ['Owner after approval', ownerLabel], ['ID', task.id]] });
  const res = await notifyLane('alerts', {
    title: `Decision needed: approve idea from ${by}?`,
    severity: 'warn',
    description: `**${task.title}**\n${(task.description || '').slice(0, 600)}\n\nOwner after approval: ${ownerLabel}. Approve or reject with the buttons in Mission Control (/missions?filter=approval), or \`mc task approve ${task.id.slice(0, 8)}...\` / \`mc task reject <id> "why"\`.`,
  });
  if (res && res.messageId) await prisma.mission.update({ where: { id: taskId }, data: { approvalAlertId: res.messageId } });
  return task;
}

// Phone approve/reject: the same approveMission/rejectMission the
// Approve button uses, so the dispatcher and the #alerts message behave identically.
// Returns { status, body } for POST /api/missions/{id}/approval (DESIGN 14.5).
async function decideApproval(prisma, taskId, decision, { by = 'phone', via = 'the mobile app' } = {}) {
  if (decision !== 'approve' && decision !== 'reject') {
    return { status: 400, body: { error: 'decision must be approve or reject' } };
  }
  const fn = decision === 'approve' ? approveMission : rejectMission;
  const task = await fn(prisma, taskId, { by, via });
  if (task) return { status: 200, body: { missionId: task.id, approval: task.approval } };
  const existing = await prisma.mission.findUnique({ where: { id: taskId } });
  if (!existing) return { status: 404, body: { error: 'unknown mission' } };
  if (existing.approval === 'approved' || existing.approval === 'rejected') {
    return { status: 409, body: { approval: existing.approval } };
  }
  return { status: 404, body: { error: 'mission has no pending approval' } };
}

async function claimMission(prisma, taskId, agentId, { auto = false, notify = true } = {}) {
  const existing = await prisma.mission.findUnique({ where: { id: taskId } });
  if (!existing) {
    throw new Error(`Mission not found: ${taskId}`);
  }
  if (existing.status === 'deleted') throw new Error('Task is deleted; restore it first.');

  const resolvedAgentId = (typeof agentId === 'string' && agentId.trim()) || existing.agentId || null;
  if (!resolvedAgentId) {
    throw new Error('Cannot claim an unassigned task without an explicit agentId.');
  }
  const task = await prisma.mission.update({ where: { id: taskId }, data: { status: 'active', agentId: resolvedAgentId, ...(existing.harness && existing.agentId !== resolvedAgentId ? { harness: null, model: null } : {}), ...(existing.firstStartedAt ? {} : { firstStartedAt: new Date() }) } });
  await recordChange(prisma, { taskId, actor: resolvedAgentId, via: auto ? 'auto' : 'mc', action: 'claim' });
  const shouldCountClaim = existing.status !== 'active' || existing.agentId !== resolvedAgentId;

  await prisma.agentState.upsert({
    where: { id: resolvedAgentId },
    create: { id: resolvedAgentId, name: resolvedAgentId, status: 'working', tasksCompleted: shouldCountClaim ? 1 : 0, currentTask: task.title },
    update: {
      ...(shouldCountClaim ? { tasksCompleted: { increment: 1 } } : {}),
      status: 'working',
      currentTask: task.title,
    },
  });
  await logAgentActivity(prisma, resolvedAgentId, `${auto ? 'Auto-claimed' : 'Claimed'} task: ${task.title}`, task.title);
  if (notify) {
    const event = {
      title: '\u{1F91D} Task claimed',
      severity: 'info',
      fields: [
        ['Task', task.title],
        ['Agent', resolvedAgentId],
        ['Mode', auto ? 'auto' : 'manual'],
        ['ID', task.id],
      ],
    };
    // Kanban is the single source of truth for task lifecycle events.
    // (Tom's call 2026-10-31: no duplicate copy in #agents.)
    await notifyLane('kanban', event);
  }
  return task;
}

// After a task ends, the agent's next current task: its newest other active task, or null.
async function nextActiveTaskTitle(prisma, agentId, endedTaskId) {
  if (!agentId) return null;
  const next = await prisma.mission.findFirst({
    where: { agentId, status: 'active', id: { not: endedTaskId } },
    orderBy: { createdAt: 'desc' },
    select: { title: true },
  });
  return next?.title ?? null;
}

async function completeMission(prisma, taskId, agentId, { notify = true } = {}) {
  const task = await prisma.mission.update({ where: { id: taskId }, data: { status: 'completed', completedAt: new Date(), askedAt: null, answeredAt: null } });
  await recordChange(prisma, { taskId, actor: agentId, action: 'complete' });
  await logAgentActivity(prisma, agentId, `Completed task: ${task.title}`, await nextActiveTaskTitle(prisma, agentId, task.id));
  if (notify) {
    await notifyLane('kanban', {
      title: '\u2705 Task completed',
      severity: 'ok',
      fields: [
        ['Task', task.title],
        ['Agent', agentId],
        ['ID', task.id],
      ],
    });
  }
  return task;
}

async function failMission(prisma, taskId, agentId, error) {
  const task = await prisma.mission.update({ where: { id: taskId }, data: { status: 'failed', result: String(error || '') } });
  await logAgentActivity(prisma, agentId, `Failed task: ${task.title}`, await nextActiveTaskTitle(prisma, agentId, task.id));
  await notifyLane('alerts', {
    title: '\u{1F6A8} Task failed',
    severity: 'failure',
    fields: [
      ['Task', task.title],
      ['Agent', agentId],
      ['Error', error || 'unknown'],
      ['ID', task.id],
    ],
  });
  return task;
}

module.exports = {
  needsApproval,
  harnessApproval,
  trustedCreator,
  canAgentApprove,
  approverId,
  resetApproverCache,
  ownerHint,
  createIdea,
  submitIdea,
  APPROVAL_AGENTS,
  approvalAgent,
  forgetHarnesses,
  approveMission,
  rejectMission,
  decideApproval,
  createMission,
  claimMission,
  completeMission,
  failMission,
  logAgentActivity,
  notifyLane,
  normalizePriority,
};

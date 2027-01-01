'use strict';
// Idea workflow and the new task verbs (MC task 9b986038) against a real Postgres.
// Same setup as test/mc-api.test.js (skipped without MC_TEST_DATABASE_URL; wipes every table).

const test = require('node:test');
const assert = require('node:assert/strict');

const url = process.env.MC_TEST_DATABASE_URL;
const skip = url ? false : 'MC_TEST_DATABASE_URL not set';
process.env.MC_DISCORD_NOTIFY = '0';

let prisma;
let api;
const TABLES = ['AgentState', 'Mission', 'Idea', 'DataStore', 'Chat', 'Message', 'AgentEvent', 'Claim', 'Collector', 'Project', 'UsageHourly', 'AuthProfile'];

test.before(async () => {
  if (skip) return;
  const { PrismaClient } = require('@prisma/client');
  prisma = new PrismaClient({ datasourceUrl: url });
  api = require('../src/lib/mc-api');
  await prisma.$executeRawUnsafe(`TRUNCATE ${TABLES.map((t) => `"${t}"`).join(', ')} CASCADE`);
  for (const id of ['pluto', 'claude', 'agy', 'tom-laptop']) {
    await prisma.agentState.create({
      data: {
        id,
        name: id,
        status: 'idle',
        statusReason: `${id} ok`,
        ...(id === 'pluto' ? { harness: 'openclaw', needsApproval: true, canApprove: false } : {}),
      },
    });
  }
});

test.after(async () => {
  if (prisma) await prisma.$disconnect();
});

const mc = (action, body) => api.handleMc(prisma, action, body);
const q = async (name, params) => (await api.handleWatcher(prisma, 'query', { name, params })).body.result;

test('idea -> submit -> approve -> pending for the plan owner, eligible for the dispatcher', { skip }, async () => {
  const add = await mc('idea-add', { actor: 'claude', title: 'Dummy idea', description: 'Plan: do it\nOwner: claude', label: 'test' });
  assert.equal(add.status, 200);
  const id = add.body.task.id;
  assert.equal(add.body.task.status, 'idea');
  assert.equal(add.body.task.agentId, null);
  assert.equal(add.body.task.label, 'test');

  // Ideas are never handed to the dispatcher.
  assert.ok(!(await q('openMissions', { createdSince: 0 })).some((t) => t.id === id));

  const sub = await mc('task-submit', { actor: 'pluto', taskId: id.slice(0, 8) });
  assert.equal(sub.status, 200);
  assert.equal(sub.body.task.approval, 'needed');
  assert.equal(sub.body.task.status, 'idea');
  assert.equal((await mc('task-submit', { actor: 'pluto', taskId: id })).status, 400);

  // Pluto can't approve its own idea, from AGENT_ID or from inside the gateway.
  assert.equal((await mc('task-approve', { actor: 'pluto', taskId: id })).status, 403);
  assert.equal((await mc('task-approve', { actor: 'claude', taskId: id, fromOpenClaw: true })).status, 403);

  const app = await mc('task-approve', { actor: 'tom-laptop', taskId: id });
  assert.equal(app.status, 200);
  assert.equal(app.body.task.status, 'pending');
  assert.equal(app.body.task.agentId, 'claude');
  assert.equal(app.body.task.approval, 'approved');
  const open = await q('openMissions', { createdSince: Date.now() - 60000 });
  assert.ok(open.some((t) => t.id === id));
});

test('approve --agent overrides the plan; old ideas approved now still reach the dispatcher', { skip }, async () => {
  const old = await prisma.mission.create({ data: { title: 'old idea', description: 'Owner: claude', status: 'idea', agentId: 'pluto', createdAt: new Date('2026-01-01') } });
  await mc('task-submit', { actor: 'pluto', taskId: old.id });
  const r = await mc('task-approve', { actor: 'claude', taskId: old.id, agent: 'agy' });
  assert.equal(r.body.task.agentId, 'agy');
  const open = await q('openMissions', { createdSince: Date.now() - 60000 });
  assert.ok(open.some((t) => t.id === old.id), 'approvedAt after enable counts');
  assert.equal((await mc('task-approve', { actor: 'claude', taskId: old.id, agent: 'nobody' })).status, 400);
});

test('reject returns an idea to unassigned with the note', { skip }, async () => {
  const { body } = await mc('idea-add', { actor: 'pluto', title: 'Reject me', description: 'Owner: claude' });
  const id = body.task.id;
  assert.equal((await mc('task-reject', { actor: 'claude', taskId: id, reason: 'no' })).status, 400, 'not submitted yet');
  await mc('task-submit', { actor: 'pluto', taskId: id });
  assert.equal((await mc('task-reject', { actor: 'claude', taskId: id })).status, 400, 'reason required');
  assert.equal((await mc('task-reject', { actor: 'pluto', taskId: id, reason: 'x' })).status, 403);
  const r = await mc('task-reject', { actor: 'tom-laptop', taskId: id, reason: 'too vague' });
  assert.equal(r.status, 200);
  assert.equal(r.body.task.status, 'idea');
  assert.equal(r.body.task.agentId, null);
  assert.equal(r.body.task.approval, 'rejected');
  assert.match(r.body.task.note, /too vague/);
  // Any agent can rework and submit it again.
  assert.equal((await mc('task-submit', { actor: 'pluto', taskId: id })).body.task.approval, 'needed');
});

test('block, stop, reassign; stopped runs are listed for the dispatcher once', { skip }, async () => {
  const t = await prisma.mission.create({ data: { title: 'run me', description: '', status: 'active', agentId: 'claude', createdBy: 'tom', dispatchedAt: new Date(), dispatchInfo: 'headless run mc-claude-abcdef12-123' } });
  assert.equal((await mc('task-block', { actor: 'claude', taskId: t.id })).status, 400);
  const b = await mc('task-block', { actor: 'claude', taskId: t.id, reason: 'waiting on Tom' });
  assert.equal(b.body.task.status, 'blocked');
  assert.match(b.body.task.note, /waiting on Tom/);

  const s = await mc('task-stop', { actor: 'claude', taskId: t.id, reason: 'test' });
  assert.equal(s.body.task.status, 'stopped');
  assert.deepEqual((await q('stoppedRuns')).map((x) => x.id), [t.id]);
  await api.handleWatcher(prisma, 'batch', { ops: [{ op: 'updateMission', args: { id: t.id, fields: { dispatchInfo: 'stopped: killed unit x' } } }] });
  assert.deepEqual(await q('stoppedRuns'), []);
  assert.equal((await mc('task-stop', { actor: 'claude', taskId: t.id })).status, 400, 'already stopped');
  assert.ok(!(await q('openMissions', { createdSince: 0 })).some((x) => x.id === t.id));

  // Pluto moving its own task to Claude needs Tom's approval again.
  const p = await prisma.mission.create({ data: { title: 'pluto job', description: '', status: 'pending', agentId: 'pluto', createdBy: 'pluto' } });
  const re = await mc('task-reassign', { actor: 'pluto', taskId: p.id, agent: 'claude' });
  assert.equal(re.body.task.agentId, 'claude');
  assert.equal(re.body.task.approval, 'needed');
  // Work the approver (MC_APPROVER_ID) created moves to Claude/Agy without a new approval.
  process.env.MC_APPROVER_ID = 'tom';
  const tom = await prisma.mission.create({ data: { title: 'tom job', description: '', status: 'pending', agentId: 'pluto', createdBy: 'tom' } });
  assert.equal((await mc('task-reassign', { actor: 'claude', taskId: tom.id, agent: 'agy' })).body.task.approval, null);
  delete process.env.MC_APPROVER_ID;
  assert.equal((await mc('task-reassign', { actor: 'claude', taskId: tom.id, agent: 'ghost' })).status, 400);
  assert.equal((await mc('task-reassign', { actor: 'claude', taskId: tom.id })).status, 400);
});

test('park keeps the same row as an unassigned idea; legacy Idea rows migrate once', { skip }, async () => {
  const t = await prisma.mission.create({ data: { title: 'park me', description: 'd', status: 'pending', agentId: 'claude', dispatchedAt: new Date(), approval: 'approved' } });
  const r = await mc('task-park', { actor: 'claude', taskId: t.id, category: 'later' });
  assert.equal(r.status, 200);
  assert.equal(r.body.idea.id, t.id);
  const row = await prisma.mission.findUnique({ where: { id: t.id } });
  assert.deepEqual([row.status, row.agentId, row.label, row.dispatchedAt, row.approval], ['idea', null, 'later', null, null]);

  await prisma.idea.createMany({ data: [
    { title: 'legacy 1', description: 'x', category: 'music', source: 'pluto', status: 'pending', timestamp: new Date('2026-10-01') },
    { title: 'legacy 2', category: null, source: null, status: 'approved' },
  ] });
  const m1 = await mc('migrate-ideas', { actor: 'claude' });
  assert.deepEqual([m1.body.ideas, m1.body.created], [2, 2]);
  const m2 = await mc('migrate-ideas', { actor: 'claude' });
  assert.deepEqual([m2.body.created, m2.body.alreadyThere], [0, 2]);
  const l1 = await prisma.mission.findFirst({ where: { title: 'legacy 1' } });
  assert.deepEqual([l1.status, l1.agentId, l1.label, l1.createdBy, l1.createdAt.toISOString()], ['idea', null, 'music', 'pluto', '2026-10-01T00:00:00.000Z']);
  const l2 = await prisma.mission.findFirst({ where: { title: 'legacy 2' } });
  assert.match(l2.description, /marked approved/);
});

test('agents lists id, status, statusReason; old agents action unchanged', { skip }, async () => {
  const r = await mc('agent-list', {});
  assert.deepEqual(r.body.agents.map((a) => [a.id, a.status, a.statusReason]).slice(0, 2), [['agy', 'idle', 'agy ok'], ['claude', 'idle', 'claude ok']]);
  assert.deepEqual((await mc('agents', {})).body.agents, ['agy', 'claude', 'pluto', 'tom-laptop']);
});

test('agent default model: read, set, clear; pluto refused; task add --model (401e8d2b)', { skip }, async () => {
  await prisma.agentState.upsert({ where: { id: 'max' }, create: { id: 'max', name: 'max', status: 'idle' }, update: {} });
  assert.deepEqual((await mc('agent-model', { agent: 'max' })).body.agent, { id: 'max', defaultModel: null });
  assert.equal((await mc('agent-model', { agent: 'max', model: 'm1' })).status, 400, 'changes need an actor');
  const set = await mc('agent-model', { actor: 'tom-laptop', agent: 'max', model: 'minimax/MiniMax-M3.1-Flash' });
  assert.equal(set.status, 200);
  assert.equal(set.body.agent.defaultModel, 'minimax/MiniMax-M3.1-Flash');
  assert.equal((await mc('agent-list', {})).body.agents.find((a) => a.id === 'max').defaultModel, 'minimax/MiniMax-M3.1-Flash');
  assert.equal((await q('agents', {})).find((a) => a.id === 'max').defaultModel, 'minimax/MiniMax-M3.1-Flash', 'the dispatcher sees it');
  assert.equal((await mc('agent-model', { actor: 'tom-laptop', agent: 'max', model: 'x; echo' })).status, 400);
  assert.equal((await mc('agent-model', { actor: 'pluto', agent: 'max', model: 'm1' })).status, 403);
  assert.equal((await mc('agent-model', { actor: 'claude', agent: 'max', model: 'm1', fromOpenClaw: true })).status, 403);
  assert.equal((await mc('agent-model', { actor: 'tom-laptop', agent: 'pluto', model: 'm1' })).status, 400);
  assert.equal((await mc('agent-model', { agent: 'nobody' })).status, 400);
  const clr = await mc('agent-model', { actor: 'tom-laptop', agent: 'max', clear: true });
  assert.equal(clr.body.agent.defaultModel, null);

  const t = await mc('task-add', { actor: 'tom-laptop', title: 'model override', description: 'Work.\nModel: old', assignee: 'max', model: 'minimax/MiniMax-M3' });
  assert.equal(t.status, 200);
  assert.equal(t.body.task.model, 'minimax/MiniMax-M3', 'wins over a line in the text');
  assert.equal((await mc('task-add', { actor: 'tom-laptop', title: 'wrong agent model', assignee: 'max', model: 'claude-sonnet-5-5' })).status, 400);
  assert.equal((await mc('task-add', { actor: 'tom-laptop', title: 'retired model', assignee: 'max', model: 'minimax/MiniMax-M2' })).status, 400);
  assert.equal((await mc('task-add', { actor: 'tom-laptop', title: 'bad', model: '../x' })).status, 400);
});

test('approver: MC_APPROVER_ID, else the agent with role Owner, else "owner" (60f65239)', { skip }, async () => {
  const svc = require('../src/lib/mission-service');
  delete process.env.MC_APPROVER_ID;
  delete process.env.MC_OWNER_ID;
  svc.resetApproverCache();
  assert.equal(await svc.approverId(prisma), 'owner');
  await prisma.agentState.create({ data: { id: 'alice', name: 'Alice', role: 'Owner', status: 'idle' } });
  svc.resetApproverCache();
  assert.equal(await svc.approverId(prisma), 'alice');
  // Alice's own task for Claude needs no approval; Pluto's does.
  const own = await svc.createMission(prisma, { title: 'alice job', agentId: 'claude', createdBy: 'alice' });
  assert.equal(own.approval, null);
  const pl = await svc.createMission(prisma, { title: 'pluto job 2', agentId: 'claude', createdBy: 'pluto' });
  assert.equal(pl.approval, 'needed');
  const ok = await svc.approveMission(prisma, pl.id, { via: 'ui' });
  assert.equal(ok.approvedBy, 'alice');
  process.env.MC_APPROVER_ID = 'bob';
  assert.equal(await svc.approverId(prisma), 'bob');
  assert.equal(svc.needsApproval('claude', 'alice'), true, 'the env setting wins over the Owner role');
  delete process.env.MC_APPROVER_ID;
  svc.resetApproverCache();
});

test('clean install without OpenClaw or with an OpenClaw agent not named pluto: task add, approve, claim, complete, alerts', { skip }, async () => {
  const svc = require('../src/lib/mission-service');
  const { stateConditions, step } = require('../../watcher/lib/alerts');
  const { migrateAgentApprovalSettings } = require('../scripts/migrate-agent-approval');

  // 1. Fresh install with NO OpenClaw agent
  await prisma.$executeRawUnsafe(`TRUNCATE ${TABLES.map((t) => `"${t}"`).join(', ')} CASCADE`);
  svc.resetApproverCache();
  assert.equal((await migrateAgentApprovalSettings(prisma)).updated, false, 'migration is a no-op with no pluto record');
  await handleMcSafe('agent-add', { id: 'alex', fields: { name: 'Alex', role: 'Owner' } });
  await handleMcSafe('agent-add', { id: 'ada', fields: { name: 'Ada', harness: 'claude-code', role: 'Backend' } });
  await handleMcSafe('agent-add', { id: 'mo', fields: { name: 'Mo', harness: 'minimax-code', role: 'Worker' } });

  // Owner task for Ada needs no approval; Mo's task for Ada needs approval.
  const tOwner = (await handleMcSafe('task-add', { actor: 'alex', title: 'Owner task', assignee: 'ada' })).task;
  assert.equal(tOwner.approval, null);
  const tMo = (await handleMcSafe('task-add', { actor: 'mo', title: 'Mo task for Ada', assignee: 'ada' })).task;
  assert.equal(tMo.approval, 'needed');
  assert.equal((await mc('task-approve', { actor: 'alex', taskId: tMo.id })).body.task.approval, 'approved');
  assert.equal((await mc('claim', { actor: 'ada', taskId: tMo.id })).body.task.status, 'active');
  assert.equal((await mc('complete', { actor: 'ada', taskId: tMo.id })).body.task.status, 'completed');

  // Alerts work with no OpenClaw agent
  const now = Date.now();
  await api.handleWatcher(prisma, 'batch', {
    ops: [
      { op: 'updateAgent', args: { id: 'ada', fields: { status: 'stuck', runtime: 'claude-code' }, observedAt: now } },
      { op: 'heartbeat', args: { id: 'claude-code', status: 'ok', observedAt: now } },
    ],
  });
  const agents1 = await q('agents');
  const colls1 = await q('collectors');
  const s1 = {};
  step(s1, stateConditions({ agents: agents1, collectors: colls1 }, now), [], now);
  await api.handleWatcher(prisma, 'batch', {
    ops: [
      { op: 'updateAgent', args: { id: 'ada', fields: { status: 'stuck', runtime: 'claude-code' }, observedAt: now + 65000 } },
      { op: 'heartbeat', args: { id: 'claude-code', status: 'ok', observedAt: now + 65000 } },
    ],
  });
  const agents1b = await q('agents');
  const colls1b = await q('collectors');
  assert.deepEqual(step(s1, stateConditions({ agents: agents1b, collectors: colls1b }, now + 65000), [], now + 65000).open, ['stuck:ada']);

  // 2. Fresh install with an OpenClaw agent NOT named pluto (named "nova")
  await handleMcSafe('agent-add', { id: 'nova', fields: { name: 'Nova', harness: 'openclaw', role: 'Assistant' } });
  svc.resetApproverCache();
  const tNova = (await handleMcSafe('task-add', { actor: 'nova', title: 'Nova task for Ada', assignee: 'ada' })).task;
  assert.equal(tNova.approval, 'needed', 'OpenClaw agent work for coding agent requires approval');
  assert.equal((await mc('task-approve', { actor: 'nova', taskId: tNova.id })).status, 403, 'OpenClaw agent cannot approve');
  assert.equal((await mc('task-approve', { actor: 'alex', taskId: tNova.id })).body.task.approval, 'approved');
  assert.equal((await mc('claim', { actor: 'ada', taskId: tNova.id })).body.task.status, 'active');
  assert.equal((await mc('complete', { actor: 'ada', taskId: tNova.id })).body.task.status, 'completed');

  // Gateway down alert keys on nova's openclaw harness
  await api.handleWatcher(prisma, 'batch', {
    ops: [{ op: 'updateAgent', args: { id: 'nova', fields: { status: 'offline', statusReason: 'gateway inactive', runtime: 'openclaw' }, observedAt: now } }],
  });
  const agents2 = await q('agents');
  const conds2 = stateConditions({ agents: agents2, collectors: [] }, now);
  assert.ok(conds2.some((c) => c.key === 'gateway:down' && /Nova can't answer/.test(c.detail)));

  // 3. Tom's live install after migration: pluto record gets needsApproval=true, canApprove=false
  await prisma.agentState.create({ data: { id: 'pluto', name: 'pluto', harness: 'openclaw', status: 'idle' } });
  const mig = await migrateAgentApprovalSettings(prisma);
  assert.equal(mig.updated, true);
  svc.resetApproverCache();
  const tPluto = (await handleMcSafe('task-add', { actor: 'pluto', title: 'Pluto task for Ada', assignee: 'ada' })).task;
  assert.equal(tPluto.approval, 'needed');
  assert.equal((await mc('task-approve', { actor: 'pluto', taskId: tPluto.id })).status, 403);
});

async function handleMcSafe(action, body) {
  const res = await mc(action, body);
  assert.equal(res.status, 200, JSON.stringify(res.body));
  return res.body;
}


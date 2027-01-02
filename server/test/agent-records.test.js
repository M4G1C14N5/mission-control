'use strict';
// Agent records, task restart and harness-based approval (MC task 769bc310). No DB: an
// in-memory fake of the Prisma calls used. Run: node --test test/agent-records.test.js
process.env.MC_DISCORD_NOTIFY = '0';
process.env.MC_APPROVER_ID = 'alex';
const test = require('node:test');
const assert = require('node:assert/strict');

const { slugify, freeId, validateAgentFields, dispatchProblem, agyMode } = require('../src/lib/agent-record');
const { handleMc, restartCheck } = require('../src/lib/mc-api');
const { needsApproval, approverId, resetApproverCache } = require('../src/lib/mission-service');
const { validateModelForAgent, resolveModel, loadAgentModels } = require('../src/lib/agent-model');

function fakePrisma({ agents = [], missions = [], data = [] } = {}) {
  const A = new Map(agents.map((a) => [a.id, { ...a }]));
  const M = new Map(missions.map((m) => [m.id, { ...m }]));
  const D = new Map(data.map((d) => [d.key, { ...d }]));
  const sel = (row, select) => (select ? Object.fromEntries(Object.keys(select).map((k) => [k, row[k] === undefined ? null : row[k]])) : { ...row });
  return {
    A, M, D,
    agentState: {
      async findUnique({ where, select }) { const r = A.get(where.id); return r ? sel(r, select) : null; },
      async findMany({ select } = {}) { return [...A.values()].sort((a, b) => a.id.localeCompare(b.id)).map((r) => sel(r, select)); },
      async findFirst({ where }) {
        const want = where.role && where.role.equals;
        return [...A.values()].find((r) => String(r.role || '').toLowerCase() === want) || null;
      },
      async create({ data: d }) { A.set(d.id, { ...d }); return { ...d }; },
      async update({ where, data: d }) { const r = A.get(where.id); Object.assign(r, d); return { ...r }; },
      async upsert({ where, create: c, update: u }) {
        const r = A.get(where.id);
        if (r) {
          for (const [k, v] of Object.entries(u)) {
            if (v && typeof v === 'object' && 'increment' in v) r[k] = (r[k] || 0) + v.increment;
            else r[k] = v;
          }
          return { ...r };
        }
        A.set(where.id, { ...c });
        return { ...c };
      },
    },
    mission: {
      async findUnique({ where }) { const r = M.get(where.id); return r ? { ...r } : null; },
      async findMany({ where }) { return [...M.values()].filter((m) => !where || !where.id || m.id.startsWith(where.id.startsWith)); },
      async findFirst({ where }) {
        const hits = [...M.values()].filter((m) => m.agentId === where.agentId && m.status === where.status && m.id !== where.id?.not);
        hits.sort((a, b) => b.createdAt - a.createdAt);
        return hits[0] ? { title: hits[0].title } : null;
      },
      async update({ where, data: d }) { const r = M.get(where.id); Object.assign(r, d); return { ...r }; },
      async create({ data: d }) { const r = { id: `m${M.size + 1}`, createdAt: new Date(), ...d }; M.set(r.id, r); return { ...r }; },
    },
    dataStore: {
      async findUnique({ where }) { return D.get(where.key) || null; },
      async findMany({ where }) { return [...D.values()].filter((d) => d.key.startsWith(where.key.startsWith)); },
      async upsert({ where, create, update }) { const r = D.get(where.key); if (r) Object.assign(r, update); else D.set(where.key, { ...create }); return D.get(where.key); },
    },
    agentEvent: { async create() {} },
  };
}

test('slugify / freeId / validateAgentFields', () => {
  assert.equal(slugify('Ada Lovelace!'), 'ada-lovelace');
  assert.equal(slugify('Zoë'), 'zoe');
  assert.equal(slugify('***'), 'agent');
  assert.equal(freeId('ada', ['ada', 'ada-2']), 'ada-3');
  assert.equal(freeId('bo', []), 'bo');
  assert.deepEqual(validateAgentFields({ harness: 'claude-code', unixUser: 'alex', workdir: '/home/alex/my shop/', role: 'Backend' }).data,
    { harness: 'claude-code', unixUser: 'alex', workdir: '/home/alex/my shop', role: 'Backend' });
  assert.match(validateAgentFields({ harness: 'gpt' }).error, /harness: one of/);
  assert.match(validateAgentFields({ workdir: 'relative' }).error, /absolute/);
  assert.match(validateAgentFields({ workdir: '/x; rm -rf /' }).error, /absolute path/);
  assert.match(validateAgentFields({ extraArgs: '--x $(id)' }).error, /plain arguments/);
  assert.match(validateAgentFields({ role: 'two\nlines' }).error, /one line/);
  assert.match(validateAgentFields({ unixUser: 'Root!' }).error, /not a valid user/);
  assert.match(validateAgentFields({ harnessConfig: { evil: 1 } }).error, /unknown key/);
  assert.deepEqual(validateAgentFields({ harnessConfig: { command: 'aider --message {prompt} | tee x' } }).data, { harnessConfig: { command: 'aider --message {prompt} | tee x' } });
  assert.deepEqual(validateAgentFields({ harnessConfig: { headless: true } }).data, { harnessConfig: { headless: true } });
  assert.deepEqual(validateAgentFields({ harnessConfig: { headless: false } }).data, { harnessConfig: null });
  assert.deepEqual(validateAgentFields({ harnessConfig: { mode: 'auto' } }).data, { harnessConfig: { mode: 'auto' } });
  assert.deepEqual(validateAgentFields({ harnessConfig: { mode: 'accept-edits' } }).data, { harnessConfig: { mode: 'accept-edits' } });
  assert.deepEqual(validateAgentFields({ harnessConfig: { mode: 'plan' } }).data, { harnessConfig: { mode: 'plan' } });
  assert.deepEqual(validateAgentFields({ harnessConfig: { mode: '' } }).data, { harnessConfig: null });
  assert.match(validateAgentFields({ harnessConfig: { mode: 'dangerously-skip-permissions' } }).error, /harnessConfig\.mode: one of/);
  assert.match(validateAgentFields({ harnessConfig: { mode: 'bogus' } }).error, /harnessConfig\.mode: one of/);
  assert.equal(agyMode({ harness: 'antigravity' }), 'auto');
  assert.equal(agyMode({ harness: 'antigravity', harnessConfig: { mode: 'accept-edits' } }), 'accept-edits');
  assert.equal(agyMode({ harness: 'antigravity', harnessConfig: { mode: 'plan' } }), 'plan');
  assert.equal(agyMode({ harness: 'antigravity', harnessConfig: { mode: 'invalid' } }), 'auto');
  assert.deepEqual(validateAgentFields({ role: '', harness: null }).data, { role: null, harness: null });
  assert.equal(dispatchProblem({ harness: 'custom' }), 'custom harness without a command template');
  assert.equal(dispatchProblem({ harness: 'claude-code' }), null);
  assert.equal(dispatchProblem({}), 'no harness');
});

test('mc agent add: wizard records with harness fields and live models; board-only records; refusals', async () => {
  const p = fakePrisma({ agents: [{ id: 'alex', name: 'Alex', role: 'Owner' }] });
  const res = await handleMc(p, 'agent-add', {
    id: 'ada',
    fields: { name: 'Ada', role: 'Backend engineer', harness: 'claude-code', unixUser: 'alex', workdir: '/home/alex/shop', host: 'box1', defaultModel: 'sonnet' },
    models: [{ id: 'sonnet', label: 'Sonnet 5.5' }, { id: 'opus', label: 'Opus' }, { id: 'bad id;', label: 'x' }],
  });
  assert.equal(res.status, 200, JSON.stringify(res.body));
  assert.equal(res.body.agent.harness, 'claude-code');
  assert.equal(res.body.agent.defaultModel, 'sonnet');
  assert.equal(p.A.get('ada').unixUser, 'alex');
  assert.deepEqual(p.D.get('agent-models:ada').data.models, [{ id: 'sonnet', label: 'Sonnet 5.5' }, { id: 'opus', label: 'Opus' }]);
  assert.equal((await handleMc(p, 'agent-add', { id: 'ada', fields: {} })).body.error, 'Agent "ada" already exists.');
  const bad = await handleMc(p, 'agent-add', { id: 'bo', fields: { harness: 'claude-code', defaultModel: 'gpt-9' }, models: [{ id: 'sonnet' }] });
  assert.match(bad.body.error, /not allowed for bo/);
  assert.equal((await handleMc(p, 'agent-add', { id: 'Bad Id', fields: {} })).status, 400);
  assert.equal((await handleMc(p, 'agent-add', { id: 'cy', fields: {}, fromOpenClaw: true })).status, 403);
  const board = await handleMc(p, 'agent-add', { id: 'sam', fields: { name: 'Sam', role: 'Reviewer' } });
  assert.equal(board.body.agent.harness, null);
  const got = await handleMc(p, 'agent-get', { agent: 'ada' });
  assert.deepEqual(got.body.models.map((m) => m.id), ['sonnet', 'opus']);
});

test('mc agent set: role and harness changes; a new harness drops the old default model; not from Pluto', async () => {
  const p = fakePrisma({ agents: [{ id: 'ada', name: 'Ada', harness: 'claude-code', defaultModel: 'sonnet' }, { id: 'pluto', name: 'pluto', harness: 'openclaw' }] });
  const r1 = await handleMc(p, 'agent-set', { agent: 'ada', fields: { role: 'Frontend' }, actor: 'alex' });
  assert.equal(r1.status, 200);
  assert.equal(p.A.get('ada').role, 'Frontend');
  assert.equal(p.A.get('ada').defaultModel, 'sonnet');
  await handleMc(p, 'agent-set', { agent: 'ada', fields: { harness: 'minimax-code' } });
  assert.equal(p.A.get('ada').defaultModel, null);
  assert.equal((await handleMc(p, 'agent-set', { agent: 'ada', fields: { role: 'x' }, actor: 'pluto' })).status, 403);
  assert.equal((await handleMc(p, 'agent-set', { agent: 'ada', fields: { role: 'x' }, fromOpenClaw: true })).status, 403);
  assert.equal((await handleMc(p, 'agent-set', { agent: 'nobody', fields: { role: 'x' } })).status, 400);
  assert.match((await handleMc(p, 'agent-set', { agent: 'pluto', fields: { defaultModel: 'x-1' } })).body.error, /OpenClaw/);
});

test('model validation: live lists win, custom agents take any valid id, openclaw and harness-less agents none', async () => {
  const live = { ada: [{ id: 'sonnet', label: 'S' }] };
  assert.deepEqual(validateModelForAgent('ada', 'sonnet', { harness: 'claude-code', models: live }), { ok: true, model: 'sonnet' });
  assert.equal(validateModelForAgent('ada', 'opus', { harness: 'claude-code', models: live }).ok, false);
  assert.equal(validateModelForAgent('cy', 'anything-1', { harness: 'custom' }).ok, true);
  assert.equal(validateModelForAgent('cy', 'rm -rf', { harness: 'custom' }).ok, false);
  assert.match(validateModelForAgent('zed', 'x-1', { harness: 'openclaw' }).error, /OpenClaw/);
  assert.match(validateModelForAgent('sam', 'x-1', {}).error, /no harness/);
  assert.deepEqual(resolveModel({ agentId: 'ada', description: '' }, { ada: { harness: 'claude-code', defaultModel: 'sonnet' } }), { model: 'sonnet', from: 'agent default' });
  assert.deepEqual(resolveModel({ agentId: 'zed', description: '' }, { zed: { harness: 'openclaw', defaultModel: 'x' } }), { model: null, from: 'harness default' });
  const p = fakePrisma({ data: [{ key: 'agent-models:max', data: { models: [{ id: 'minimax/New-1', label: 'New' }] } }] });
  const all = await loadAgentModels(p);
  assert.deepEqual(all.max, [{ id: 'minimax/New-1', label: 'New' }], 'live list replaces the static one');
  assert.ok(all.claude.length > 0, 'static lists stay for agents never probed');
});

test('approval: any coding-agent harness needs approval for work OpenClaw or needsApproval=true creates; per-agent needsApproval and canApprove settings work', async () => {
  resetApproverCache();
  const p = fakePrisma({ agents: [
    { id: 'alex', role: 'Owner' }, { id: 'pluto', harness: 'openclaw' }, { id: 'ada', harness: 'custom' },
    { id: 'cody', harness: 'claude-code' }, { id: 'mo', harness: 'minimax-code' }, { id: 'sam' },
    { id: 'restricted-coder', harness: 'claude-code', needsApproval: true, canApprove: false },
    { id: 'trusted-bot', harness: 'minimax-code', needsApproval: false, canApprove: true },
  ] });
  await approverId(p);
  assert.equal(needsApproval('ada', 'pluto'), true);
  assert.equal(needsApproval('ada', 'api'), true);
  assert.equal(needsApproval('ada', 'alex'), false, 'the owner');
  assert.equal(needsApproval('ada', 'cody'), false, 'claude-code agents are trusted creators by default');
  assert.equal(needsApproval('ada', 'restricted-coder'), true, 'needsApproval=true overrides claude-code default');
  assert.equal(needsApproval('ada', 'mo'), true, 'minimax-code agents are untrusted by default');
  assert.equal(needsApproval('ada', 'trusted-bot'), false, 'needsApproval=false trusts any agent record');
  assert.equal(needsApproval('pluto', 'api'), false, 'openclaw agents are not started on anyone\'s behalf');
  assert.equal(needsApproval('sam', 'pluto'), false, 'board-only records are never started');
  assert.equal(needsApproval('claude', 'pluto'), true, 'legacy ids stay guarded without a record');

  // Claim requires an explicit agent or an existing assignee (no fallback to pluto).
  const unassigned = await p.mission.create({ data: { title: 'Unassigned task', description: '', status: 'pending', agentId: null } });
  const { claimMission } = require('../src/lib/mission-service');
  await assert.rejects(claimMission(p, unassigned.id, null), /Cannot claim an unassigned task/);
  const claimed = await claimMission(p, unassigned.id, 'ada');
  assert.equal(claimed.agentId, 'ada');

  // Migration sets needsApproval=true, canApprove=false on the pluto record and is a no-op without pluto.
  const { migrateAgentApprovalSettings } = require('../scripts/migrate-agent-approval');
  const mig = await migrateAgentApprovalSettings(p);
  assert.equal(mig.updated, true);
  assert.equal(p.A.get('pluto').needsApproval, true);
  assert.equal(p.A.get('pluto').canApprove, false);
  assert.equal((await migrateAgentApprovalSettings(p)).updated, false, 'idempotent second run');
  const cleanP = fakePrisma({ agents: [{ id: 'alex', role: 'Owner' }, { id: 'ada', harness: 'claude-code' }] });
  assert.equal((await migrateAgentApprovalSettings(cleanP)).updated, false, 'no-op on clean install without pluto');

  resetApproverCache();
});

test('task restart: ended, failed and stopped runs go back to pending with the previous run in the note', async () => {
  const at = new Date('2026-11-27T10:00:00Z');
  const mk = (id, extra) => ({ id, title: `T ${id}`, agentId: 'ada', status: 'active', approval: null, dispatchedAt: at, dispatchInfo: null, ...extra });
  const p = fakePrisma({
    agents: [{ id: 'alex', role: 'Owner' }, { id: 'ada', harness: 'claude-code' }, { id: 'pluto', harness: 'openclaw' }],
    missions: [
      mk('ended-00000000', { dispatchInfo: 'run ended without completing (the run\'s unit is failed)' }),
      mk('stopped-0000000', { status: 'stopped', dispatchInfo: 'stopped: killed unit mc-ada-x-1' }),
      mk('running-0000000', { dispatchInfo: 'headless run mc-ada-runnin-1 as alex' }),
      mk('done-000000000', { status: 'completed' }),
      mk('waiting-0000000', { status: 'pending', approval: 'needed', dispatchedAt: null }),
      mk('fresh-000000000', { status: 'pending', dispatchedAt: null }),
    ],
  });
  const r = await handleMc(p, 'task-restart', { actor: 'alex', taskId: 'ended-00000000' });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  const t = p.M.get('ended-00000000');
  assert.equal(t.status, 'pending');
  assert.equal(t.dispatchedAt, null);
  assert.equal(t.dispatchInfo, null);
  assert.match(t.note, /^Restarted by alex\. Previous run \(started 2026-11-27 10:00 UTC\): run ended without completing/);
  assert.equal((await handleMc(p, 'task-restart', { actor: 'alex', taskId: 'stopped-0000000' })).status, 200);
  assert.equal(p.M.get('stopped-0000000').status, 'pending');
  assert.match((await handleMc(p, 'task-restart', { actor: 'alex', taskId: 'running-0000000' })).body.error, /still going/);
  assert.match((await handleMc(p, 'task-restart', { actor: 'alex', taskId: 'done-000000000' })).body.error, /completed/);
  assert.match((await handleMc(p, 'task-restart', { actor: 'alex', taskId: 'waiting-0000000' })).body.error, /approval/);
  assert.match((await handleMc(p, 'task-restart', { actor: 'alex', taskId: 'fresh-000000000' })).body.error, /hasn't been started/);
  assert.equal((await handleMc(p, 'task-restart', { taskId: 'ended-00000000' })).status, 400, 'needs an actor');
  assert.equal(restartCheck({ agentId: null, status: 'active' }).startsWith('Task has no agent'), true);
  assert.equal(restartCheck({ agentId: 'a', status: 'active', dispatchedAt: null, dispatchInfo: null }), null, 'claimed by hand, nothing running');
  assert.equal(restartCheck({ agentId: 'a', status: 'pending', dispatchedAt: 1, dispatchInfo: 'launch failed: x' }), null);
});

test('activity logging: task-add, claim, log and complete preserve agent nicknames and record recentActivity', async () => {
  const p = fakePrisma({
    agents: [
      { id: 'alex', name: 'Alex', role: 'Owner', status: 'idle', currentTask: null, recentActivity: [] },
      { id: 'robo', name: 'Robo', role: 'Helper', harness: 'custom', harnessConfig: { command: 'x' }, status: 'offline', currentTask: null, recentActivity: [] },
    ],
  });
  const added = await handleMc(p, 'task-add', { actor: 'alex', title: 'Ship widget', assignee: 'robo' });
  assert.equal(added.status, 200);
  const taskId = added.body.task.id;
  assert.equal(p.A.get('alex').name, 'Alex', 'owner nickname kept');
  assert.equal(p.A.get('alex').status, 'idle', 'owner stays idle when adding a task');
  assert.equal(p.A.get('alex').currentTask, null);
  assert.match(p.A.get('alex').recentActivity[0].message, /^\[ALEX\] Added task: Ship widget$/);

  assert.equal((await handleMc(p, 'claim', { actor: 'robo', taskId })).status, 200);
  assert.equal(p.A.get('robo').name, 'Robo', 'agent nickname kept on claim');
  assert.equal(p.A.get('robo').status, 'working');
  assert.equal(p.A.get('robo').currentTask, 'Ship widget');

  assert.equal((await handleMc(p, 'log', { actor: 'robo', message: 'Halfway there' })).status, 200);
  assert.equal(p.A.get('robo').name, 'Robo', 'agent nickname kept on log');
  assert.equal(p.A.get('robo').currentTask, 'Ship widget');

  assert.equal((await handleMc(p, 'complete', { actor: 'robo', taskId })).status, 200);
  assert.equal(p.A.get('robo').name, 'Robo', 'agent nickname kept on complete');
  assert.equal(p.A.get('robo').status, 'idle', 'custom agent returns to idle on complete');
  assert.equal(p.A.get('robo').currentTask, null);
  assert.deepEqual(
    p.A.get('robo').recentActivity.map((e) => e.message),
    ['[ROBO] Completed task: Ship widget', '[ROBO] Halfway there', '[ROBO] Claimed task: Ship widget'],
  );
});

test('activity logging: completing one of several active tasks keeps the agent working on the other', async () => {
  const p = fakePrisma({
    agents: [{ id: 'robo', name: 'Robo', role: 'Helper', status: 'idle', currentTask: null, recentActivity: [] }],
  });
  const a = (await handleMc(p, 'task-add', { actor: 'robo', title: 'Task A', assignee: 'robo' })).body.task.id;
  const b = (await handleMc(p, 'task-add', { actor: 'robo', title: 'Task B', assignee: 'robo' })).body.task.id;
  assert.equal((await handleMc(p, 'claim', { actor: 'robo', taskId: a })).status, 200);
  assert.equal((await handleMc(p, 'claim', { actor: 'robo', taskId: b })).status, 200);
  assert.equal(p.A.get('robo').currentTask, 'Task B');

  assert.equal((await handleMc(p, 'complete', { actor: 'robo', taskId: b })).status, 200);
  assert.equal(p.A.get('robo').status, 'working', 'still has Task A');
  assert.equal(p.A.get('robo').currentTask, 'Task A');
  assert.equal(p.A.get('robo').name, 'Robo');

  assert.equal((await handleMc(p, 'complete', { actor: 'robo', taskId: a })).status, 200);
  assert.equal(p.A.get('robo').status, 'idle', 'no active tasks left');
  assert.equal(p.A.get('robo').currentTask, null);
});

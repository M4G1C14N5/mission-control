'use strict';
// Real dispatcher passes against recorded task rows. Launching, unit state and everything that
// ends processes is replaced: this must never touch the sessions of the machine it runs on.

process.env.MC_DISCORD_NOTIFY = '0';
process.env.MC_OWNER_ID = 'alex';
process.env.MC_OWNER_NAME = 'Alex';
process.env.MC_TIMEZONE = 'UTC';
process.env.MC_DISPATCH_AGENTS = '';

const test = require('node:test');
const assert = require('node:assert/strict');
const harnesses = require('../lib/harnesses');
const { DispatcherCollector } = require('../collectors/dispatcher');

const now = Date.now();
const MIN = 60 * 1000;
const agent = { id: 'ada', name: 'Ada', harness: 'claude-code', status: 'idle', lastEventAt: now - 60 * MIN };
const task = (more) => ({
  id: 'abcdef12-3456-7890-abcd-ef1234567890', title: 'Fix the login page', description: '', agentId: 'ada', status: 'active', approval: null, approvedAt: null,
  createdAt: now - 90 * MIN, dispatchedAt: now - 60 * MIN, dispatchInfo: 'tmux session mc-ada-abcdef12-99 as alex', askedAt: null, answeredAt: null, ...more,
});

async function pass(t, { unit = 'active', answers = {}, launch = async () => 'tmux session mc-ada-abcdef12-100 as alex' } = {}) {
  const calls = [];
  const writes = [];
  const logs = [];
  const mc = {
    async query(name) {
      calls.push(name);
      if (answers[name] instanceof Error) throw answers[name];
      if (name in answers) return answers[name];
      return { getOrInitData: { enabledAt: now - 24 * 60 * MIN }, openMissions: [t], agents: [agent] }[name] || [];
    },
    async exec(ops) {
      writes.push(...ops);
    },
    heartbeat() {},
  };
  const d = new DispatcherCollector(mc, (l) => logs.push(l));
  d.probeHarnesses = () => {};
  d.reapAgySessions = async () => {};
  d.stopRuns = async () => {};
  const real = { launch: harnesses.launch, unitState: harnesses.unitState, endReason: harnesses.endReason };
  const launched = [];
  const as = [];
  harnesses.launch = async (a, x) => {
    launched.push(x);
    as.push(a);
    return launch(a, x);
  };
  harnesses.unitState = async () => unit;
  harnesses.endReason = async () => ({ reason: 'its session ended' });
  try {
    await d.pass();
    await d.pass();
    await new Promise((r) => setTimeout(r, 20));
  } finally {
    Object.assign(harnesses, real);
  }
  const info = writes.filter((w) => w.op === 'updateMission' && w.args.fields.dispatchInfo).map((w) => w.args.fields.dispatchInfo);
  return { calls, writes, logs, launched, as, info };
}

test('a quiet session is reported as stalled, unless it waits for the owner', async () => {
  assert.match((await pass(task())).info[0], /stalled, alerted/);
  assert.deepEqual((await pass(task({ askedAt: now - 50 * MIN }))).info, []);
  assert.deepEqual((await pass(task({ answeredAt: now - 1000 }))).info, []);
});

test('a run that ended after a question waits for the answer; any other is reported', async () => {
  assert.equal((await pass(task({ askedAt: now - 50 * MIN }), { unit: 'inactive' })).info[0], 'run ended without completing (waiting for an answer)');
  assert.equal((await pass(task(), { unit: 'inactive' })).info[0], 'run ended without completing (its session ended)');
});

test('a start carries the conversation and marks it as read', async () => {
  const conversation = [{ seq: 7, at: now, sender: 'alex', to: 'ada', kind: 'answer', text: 'Blue' }];
  const r = await pass(task({ status: 'pending', dispatchedAt: null, dispatchInfo: null }), { answers: { taskConversation: conversation } });
  assert.deepEqual(r.launched[0].conversation, conversation);
  assert.deepEqual(r.writes.find((w) => w.op === 'markConversationRead').args, { taskId: task().id, agentId: 'ada', upTo: 7 });
  assert.ok(r.calls.indexOf('resumeAnswered') < r.calls.indexOf('openMissions'), 'an answered task starts in the same pass');
});

test('a failed launch leaves the messages unread', async () => {
  const r = await pass(task({ status: 'pending', dispatchedAt: null, dispatchInfo: null }), {
    answers: { taskConversation: [{ seq: 7, at: now, sender: 'alex', to: 'ada', kind: 'answer', text: 'Blue' }] },
    launch: async () => { throw new Error('no such binary'); },
  });
  assert.match(r.info[0], /^launch failed: no such binary/);
  assert.equal(r.writes.some((w) => w.op === 'markConversationRead'), false);
});

test('an older app without conversations: tasks still start, one log line', async () => {
  const unknown = new Error('unknown query');
  const r = await pass(task({ status: 'pending', dispatchedAt: null, dispatchInfo: null }), { answers: { resumeAnswered: unknown, taskConversation: unknown } });
  assert.ok(r.launched.length);
  assert.equal(r.logs.filter((l) => /^answers:/.test(l)).length, 1);
});

// Several harnesses per agent.
const two = (start, more) => ({ agents: [{ ...agent, unixUser: 'robin', harnesses: [{ harness: 'antigravity', start, defaultModel: 'gemini-pro' }], ...more }] });
const todo = (more) => task({ status: 'pending', dispatchedAt: null, dispatchInfo: null, ...more });

test('a task on another harness starts there, with that harness\'s own settings', async () => {
  const r = await pass(todo({ harness: 'antigravity' }), { answers: two('auto') });
  assert.deepEqual([r.as[0].harness, r.as[0].unixUser, r.as[0].name, r.launched[0].model], ['antigravity', null, 'Ada', 'gemini-pro']);
  const d = await pass(todo({ harness: null }), { answers: two('auto') });
  assert.deepEqual([d.as[0].harness, d.as[0].unixUser, d.launched[0].model], ['claude-code', 'robin', null]);
});

test('a harness that asks: nothing starts without an approval, even one the app never asked for', async () => {
  const r = await pass(todo({ harness: 'antigravity' }), { answers: two('ask') });
  assert.equal(r.launched.length, 0);
  assert.ok(r.writes.some((w) => w.args.fields && w.args.fields.approval === 'needed'));
  assert.equal((await pass(todo({ harness: 'antigravity', approval: 'approved' }), { answers: two('ask') })).as[0].harness, 'antigravity');
  assert.equal((await pass(todo({ harness: 'antigravity' }), { answers: two('auto', { toolLock: true }) })).launched.length, 0, 'a tool lock asks too');
});

test('a harness taken away since: reported, never run on the default instead', async () => {
  const r = await pass(todo({ harness: 'minimax-code' }), { answers: two('auto') });
  assert.equal(r.launched.length, 0);
  assert.match(r.info[0], /^launch failed: ada may not use minimax-code any more/);
});

test('harness checks: every harness of an agent, again every 6 h, and at once when one is new or back', async () => {
  const seen = [];
  const keys = [];
  const real = { detect: harnesses.detect, listModels: harnesses.listModels };
  harnesses.detect = async (h) => { seen.push(h); return { installed: true, loggedIn: true }; };
  harnesses.listModels = async () => ({ models: [{ id: 'm-1', label: 'M' }] });
  const d = new DispatcherCollector({ exec: async (ops) => keys.push(...ops.map((o) => o.args.key)) }, () => {});
  const check = async (records, at) => {
    seen.length = 0;
    d.probeHarnesses(records, at);
    await new Promise((r) => setTimeout(r, 20));
    return [...seen];
  };
  const both = two('auto').agents;
  try {
    assert.deepEqual(await check(both, now), ['claude-code', 'antigravity']);
    assert.deepEqual(keys, ['agent-health:ada', 'agent-models:ada', 'agent-health:ada@antigravity', 'agent-models:ada@antigravity']);
    assert.deepEqual(await check(both, now + MIN), []);
    await check([{ ...both[0], harnesses: [] }], now + 2 * MIN);
    assert.deepEqual(await check(both, now + 3 * MIN), ['antigravity'], 'removed and added back');
    assert.deepEqual(await check(both, now + 361 * MIN), ['claude-code']);
  } finally {
    Object.assign(harnesses, real);
  }
});

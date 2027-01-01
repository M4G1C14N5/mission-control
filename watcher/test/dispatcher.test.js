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
  harnesses.launch = async (a, x) => {
    launched.push(x);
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
  return { calls, writes, logs, launched, info };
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

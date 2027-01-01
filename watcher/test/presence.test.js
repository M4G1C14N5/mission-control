'use strict';
// Status of agents no detailed collector covers: lib/presence.js, on recorded tmux output.

process.env.MC_DISCORD_NOTIFY = '0';
process.env.MC_DISPATCH_AGENTS = '';

const test = require('node:test');
const assert = require('node:assert/strict');
const os = require('node:os');
const p = require('../lib/presence');
const { DispatcherCollector, dispatchable } = require('../collectors/dispatcher');

const now = 1798829300000;
const MIN = 60 * 1000;
const me = os.userInfo().username;
const agent = (id, more) => ({ id, harness: 'claude-code', harnessConfig: null, host: null, unixUser: null, ...more });
const task = (more) => ({ id: 'abcdef12-3456-7890-abcd-ef1234567890', title: 'Fix the login page', agentId: 'bo', status: 'active', dispatchedAt: now - 30 * MIN, dispatchInfo: `tmux session mc-bo-abcdef12-99 as ${me}`, askedAt: null, ...more });
const agents = [agent('ada'), agent('bo'), agent('cy', { harness: 'custom', harnessConfig: { command: 'aider {prompt}' } }), agent('gem', { harness: 'antigravity' }), agent('gem2', { harness: 'antigravity' }),
  agent('gate', { harness: 'openclaw' }), agent('far', { host: 'elsewhere' }), agent('sam', { harness: null })];
// Recorded: tmux -L mc list-windows -a -F '#{session_name} #{window_activity}'
const tmux = (secondsAgo) => ({ code: 0, stdout: `mc-other-11111111-5 1798829000\nmc-bo-abcdef12-99 ${now / 1000 - secondsAgo}\n`, stderr: '' });
const see = async (t, reply, more = {}) => {
  const calls = [];
  const exec = async (...a) => {
    calls.push(a);
    return reply;
  };
  const rows = await p.observe({ agents, tasks: t ? [t] : [], now, dispatchable, collectors: [], exec, ...more });
  return { bo: (rows.find((r) => r.id === 'bo') || {}).fields, ids: rows.map((r) => r.id), calls };
};

test('covers every agent this watcher starts, except those a detailed collector writes', async () => {
  assert.deepEqual((await see()).ids, ['bo', 'cy', 'gem2']);
  assert.deepEqual((await see(null, null, { collectors: ['host', 'dispatcher'] })).ids, ['ada', 'bo', 'cy', 'gem', 'gem2'], 'without the detailed collectors, the main agents too');
});

test('an agent with nothing to do is ready, not stale, and costs no process', async () => {
  const r = await see();
  assert.deepEqual([r.bo.status, r.bo.statusReason, r.bo.runtime], ['idle', 'no run going', 'claude-code']);
  assert.equal('lastEventAt' in r.bo, false, 'keeps when it last worked');
  assert.equal(r.calls.length, 0);
  for (const info of ['run ended without completing (x)', 'launch failed: x', 'stopped: killed x', 'relay chat 9']) assert.equal((await see(task({ dispatchInfo: info }))).bo.status, 'idle', info);
});

test('a tmux run: working, quiet, waiting for the owner, ended', async () => {
  let r = await see(task(), tmux(3));
  assert.deepEqual([r.bo.status, r.bo.currentTask, r.bo.lastEventAt], ['thinking', 'Fix the login page', now - 3000]);
  r = await see(task(), tmux(25 * 60));
  assert.deepEqual([r.bo.status, r.bo.statusReason, r.bo.lastEventAt], ['idle', 'session open, quiet for 25 min', now - 25 * MIN]);
  assert.equal((await see(task({ askedAt: now - MIN }), tmux(3))).bo.status, 'waiting');
  const none = { code: 1, stdout: '', stderr: 'no server running on /tmp/tmux-1000/mc' };
  assert.deepEqual([(await see(task(), none)).bo.status, (await see(task(), none)).bo.statusReason], ['idle', 'its run has ended']);
  assert.equal((await see(task(), { code: 0, stdout: 'mc-bo-abcdef12-100 1798829299\n', stderr: '' })).bo.statusReason, 'its run has ended', "another run's session is not this one");
});

test("another user's sessions, Antigravity links, headless units, and what can't be checked", async () => {
  let r = await see(task({ dispatchInfo: 'tmux session mc-bo-abcdef12-99 as robin' }), tmux(3));
  assert.deepEqual(r.calls[0].slice(0, 2), ['sudo', ['-n', '-u', 'robin', 'tmux', '-L', 'mc', 'list-windows', '-a', '-F', '#{session_name} #{window_activity}']]);
  r = await see(task({ dispatchInfo: 'tmux session mc-bo-abcdef12-99 as robin' }), { code: 1, stdout: '', stderr: 'sudo: a password is required' });
  assert.deepEqual([r.bo.status, r.bo.statusReason], ['degraded', 'could not check its run: sudo: a password is required'], 'never "ready" on a guess');
  assert.equal((await see(task({ dispatchInfo: 'https://antigravity.google.com/r/x (model y)' }), { code: 0, stdout: `mc-abcdef12 ${now / 1000}\n`, stderr: '' })).bo.status, 'thinking');
  const head = task({ dispatchInfo: `headless run mc-bo-abcdef12-99 as ${me}` });
  assert.equal((await see(head, { code: 0, stdout: 'active\n', stderr: '' })).bo.status, 'thinking');
  assert.equal((await see(head, { code: 3, stdout: 'inactive\n', stderr: '' })).bo.status, 'idle');
  assert.equal((await see(task({ dispatchInfo: null, dispatchedAt: now - 5000 }))).bo.statusReason, 'starting');
});

test('in the dispatcher: on its own timer, one log line per problem, never throws', async () => {
  const logs = [];
  const updates = [];
  let fail = true;
  const mc = {
    query: async (name) => {
      if (fail) throw new Error('API down');
      return name === 'agents' ? [agent('ada'), agent('bo')] : [];
    },
    updateAgent: (id, f) => updates.push([id, f.status]),
    observedElsewhere() {},
  };
  const d = new DispatcherCollector(mc, (l) => logs.push(l));
  await d.watchAgents(now);
  await d.watchAgents(now + 5000);
  await d.watchAgents(now + 11000);
  assert.deepEqual(logs, ['agent status: API down']);
  fail = false;
  await d.watchAgents(now + 22000);
  assert.ok(updates.some(([id, s]) => id === 'bo' && s === 'idle'));
});

// Several harnesses per agent. ada has the claude-code collector, gem the antigravity one.
const AGY = 'https://antigravity.google.com/r/x';
const multi = agents.map((a) => (a.id === 'ada' ? { ...a, harnesses: [{ harness: 'antigravity', start: 'auto', defaultModel: 'gemini-pro' }] } : a));
const both = { agents: multi, claudeUser: me };
const live = { code: 0, stdout: `mc-abcdef12 ${now / 1000 - 3}\n`, stderr: '' };
const observe = async (t, reply, more) => Object.fromEntries((await p.observe({ tasks: t, now, dispatchable, collectors: [], exec: async () => reply, ...both, ...more })).map((r) => [r.id, r]));

test("an agent on another of its harnesses: shown there, and not as the other harness's own agent", async () => {
  const on = [task({ agentId: 'ada', harness: 'antigravity', dispatchInfo: AGY })];
  let r = await observe(on, live);
  assert.deepEqual([r.ada.fields.status, r.ada.fields.runtime, r.ada.fields.model, r.ada.standIn], ['thinking', 'antigravity', 'gemini-pro', null]);
  assert.deepEqual([r.gem.fields.status, r.gem.standIn], ['idle', 'ada'], "ada's work is not gem's");
  r = await observe(on, { code: 0, stdout: '', stderr: '' });
  assert.deepEqual([r.ada, r.gem], [undefined, undefined], 'once it ended the collectors are right again');
  r = await observe([task({ agentId: 'ada' })], { code: 0, stdout: `mc-bo-abcdef12-99 ${now / 1000}\n`, stderr: '' });
  assert.equal(r.ada, undefined, 'on its default harness its collector knows more');
});

test("a collector's status waits while the dispatcher knows better; Antigravity usage goes to who ran", () => {
  const { McDb } = require('../lib/mcdb');
  const sent = [];
  const mc = new McDb({ call: async (_, b) => { sent.push(...(b.ops || [])); return {}; } });
  mc.known = new Set(['ada', 'gem']);
  mc.observedElsewhere([{ id: 'gem', standIn: 'ada' }, { id: 'ada', standIn: null }]);
  assert.equal(mc.updateAgent('gem', { status: 'tool' }), false);
  assert.equal(mc.updateAgent('gem', { status: 'idle' }, 'dispatcher'), true);
  mc.recordUsage({ agentId: 'gem', runtime: 'antigravity', calls: 1 });
  mc.recordUsage({ agentId: 'gem', runtime: 'claude-code', calls: 1 });
  mc.addEvents([{ agentId: 'gem', runtime: 'antigravity', kind: 'tool' }]);
  mc.observedElsewhere([]);
  assert.equal(mc.updateAgent('gem', { status: 'tool' }), true);
  assert.deepEqual(sent.filter((o) => o.op === 'recordUsage').map((o) => o.args.u.agentId), ['ada', 'gem']);
  assert.equal(sent.find((o) => o.op === 'addEvents').args.events[0].agentId, 'ada');
});

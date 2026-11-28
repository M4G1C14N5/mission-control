'use strict';
// Run: node --test cli/test/doctor.test.js
const test = require('node:test');
const assert = require('node:assert');
const { runDoctor } = require('../doctor');

const NOW = 1_800_000_000_000;
const env = (vals) => ({ get: (k) => vals[k] || '', where: (k) => (vals[k] ? 'repo .env' : null), REPO_ENV: '/repo/.env', USER_ENV: '~/.config/mc/env' });
const descriptors = [{ name: 'host', requires: [] }, { name: 'dispatcher', requires: ['MC_OWNER_ID'] }, { name: 'alerts', requires: [] }];
const collectorLib = { loadCollectors: () => descriptors, missingConfig: require('../../watcher/lib/collector').missingConfig };
const lanes = (o = {}) => ({ resolveWebhook: () => o.webhook || '', resolveBotToken: () => o.token || '', resolveChannel: () => o.channel || '', notifyLane: async () => ({ ok: true, path: 'webhook' }) });
const fetchOk = async (url) => ({ status: 200, json: async () => (url.endsWith('/api/health') ? { ok: true, db: 'connected' } : { id: 'w1', channel_id: 'c1' }) });
const rows = (ages, status = {}) => Object.entries(ages).map(([id, age]) => ({ id, status: status[id] || 'ok', observedAt: NOW - age, detail: null }));
const run = (o) => {
  const lines = [];
  return runDoctor({
    cfg: env({ MC_API_URL: 'http://mc:3100', INTERNAL_API_SECRET: 's', MC_OWNER_ID: 'owner', ...o.env }),
    client: { call: o.call || (async () => ({ result: rows({ host: 20_000, dispatcher: 5_000, alerts: 5_000 }) })) },
    lanes: lanes(o.lanes || { webhook: 'https://discord.example/api/webhooks/1/x' }),
    detect: o.detect || (async () => ({ installed: true, loggedIn: true, version: '1.0', user: 'alex', detail: '' })), hostname: 'box1',
    collectorLib, staleMs: (id) => (id === 'host' ? 120_000 : 60_000), fetchFn: o.fetchFn || fetchOk, now: NOW, out: (l) => lines.push(l), argv: o.argv || [],
  }).then((r) => ({ ...r, lines, level: (name) => (r.results.find((x) => x.name === name) || {}).level }));
};

test('doctor: a healthy setup passes every check, read-only', async () => {
  const r = await run({});
  assert.equal(r.ok, true, r.lines.join('\n'));
  for (const n of ['config', 'api', 'secret', 'heartbeat', 'host', 'dispatcher', 'alerts', 'delivery']) assert.equal(r.level(n), 'ok', n);
  assert.match(r.lines.at(-1), /all checks passed/);
});

test('doctor: missing config fails and skips the API checks', async () => {
  const r = await run({ env: { MC_API_URL: '', INTERNAL_API_SECRET: '' } });
  assert.equal(r.ok, false);
  assert.equal(r.level('config'), 'fail');
  assert.match(r.results[0].detail, /MC_API_URL, INTERNAL_API_SECRET not set/);
  assert.equal(r.level('api'), 'skip');
});

test('doctor: unreachable API and a rejected secret are named', async () => {
  const down = await run({ fetchFn: async () => { throw Object.assign(new Error('fetch failed'), { cause: { code: 'ECONNREFUSED' } }); } });
  assert.equal(down.level('api'), 'fail');
  assert.match(down.results.find((x) => x.name === 'api').detail, /ECONNREFUSED/);
  const bad = await run({ call: async () => { throw Object.assign(new Error('unauthorized'), { status: 401 }); } });
  assert.equal(bad.level('secret'), 'fail');
  assert.match(bad.results.find((x) => x.name === 'secret').detail, /rejected \(401\)/);
});

test('doctor: stale, errored, missing heartbeats and missing collector config fail', async () => {
  const r = await run({ env: { MC_OWNER_ID: '' }, call: async () => ({ result: rows({ host: 300_000, alerts: 5_000 }, { alerts: 'error' }) }) });
  assert.equal(r.level('host'), 'fail');
  assert.equal(r.level('dispatcher'), 'fail'); // never heartbeated
  assert.equal(r.level('alerts'), 'fail');
  assert.ok(r.results.some((x) => x.name === 'collectors' && /dispatcher needs MC_OWNER_ID/.test(x.detail)));
  const dead = await run({ call: async () => ({ result: rows({ host: 600_000 }) }) });
  assert.match(dead.results.find((x) => x.name === 'heartbeat').detail, /is the watcher running/);
});

test('doctor: alert delivery checks the webhook without posting; --send posts', async () => {
  const gone = await run({ fetchFn: async (url) => (url.endsWith('/api/health') ? fetchOk(url) : { status: 404, json: async () => ({}) }) });
  assert.equal(gone.level('delivery'), 'fail');
  const none = await run({ lanes: {} });
  assert.equal(none.level('delivery'), 'warn');
  const sent = await run({ argv: ['--send'] });
  assert.match(sent.results.find((x) => x.name === 'delivery').detail, /test message delivered/);
});

const withAgents = (agents) => async (route) => (route === 'mc/agent-list' ? { agents } : { result: rows({ host: 20_000, dispatcher: 5_000, alerts: 5_000 }) });

test('doctor: only the owner registered -> "Next steps: mc agent add" (a warning, not a failure)', async () => {
  const r = await run({ call: withAgents([{ id: 'owner', role: 'Owner', harness: null }]) });
  assert.equal(r.ok, true, r.lines.join('\n'));
  assert.equal(r.level('agents'), 'warn');
  assert.match(r.results.find((x) => x.name === 'agents').detail, /registered: owner\)\. Next steps: mc agent add/);
});

test('doctor: agents of this box are checked; a missing or logged-out harness fails with the fix', async () => {
  const agents = [
    { id: 'ada', harness: 'claude-code', unixUser: null, host: 'box1', defaultModel: 'sonnet' },
    { id: 'mo', harness: 'minimax-code', host: null },
    { id: 'far', harness: 'antigravity', host: 'other-box' },
  ];
  const detect = async (h) => (h === 'minimax-code' ? { installed: true, loggedIn: false, user: 'alex', detail: 'not logged in. As alex: mcode login' } : { installed: true, loggedIn: true, version: '2.1', user: 'alex', detail: '' });
  const r = await run({ call: withAgents(agents), detect });
  assert.equal(r.ok, false);
  assert.equal(r.level('agent ada'), 'ok');
  assert.match(r.results.find((x) => x.name === 'agent ada').detail, /claude-code 2\.1 as alex, logged in, model sonnet/);
  assert.equal(r.level('agent mo'), 'fail');
  assert.match(r.results.find((x) => x.name === 'agent mo').detail, /logged out for alex: .*mcode login/);
  assert.ok(!r.results.some((x) => x.name === 'agent far'), 'other boxes check their own agents');
  const missing = await run({ call: withAgents([agents[0]]), detect: async () => ({ installed: false, user: 'alex', detail: 'claude not found for alex. Install: ...' }) });
  assert.equal(missing.level('agent ada'), 'fail');
});

test('doctor: agents here but the dispatcher collector off fails', async () => {
  const lines = [];
  const r = await runDoctor({
    cfg: env({ MC_API_URL: 'http://mc:3100', INTERNAL_API_SECRET: 's' }),
    client: { call: async (route) => (route === 'mc/agent-list' ? { agents: [{ id: 'ada', harness: 'claude-code' }] } : { result: rows({ host: 5_000, alerts: 5_000 }) }) },
    lanes: lanes({ webhook: 'https://discord.example/api/webhooks/1/x' }),
    collectorLib: { loadCollectors: () => descriptors.filter((d) => d.name !== 'dispatcher'), missingConfig: collectorLib.missingConfig },
    staleMs: () => 120_000, fetchFn: fetchOk, now: NOW, out: (l) => lines.push(l), detect: async () => ({ installed: true, loggedIn: true, user: 'alex' }), hostname: 'box1',
  });
  assert.ok(r.results.some((x) => x.name === 'agents' && x.level === 'fail' && /need the dispatcher collector/.test(x.detail)));
});

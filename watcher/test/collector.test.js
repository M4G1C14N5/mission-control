'use strict';
// Run: node --test watcher/test/collector.test.js
const test = require('node:test');
const assert = require('node:assert');
const path = require('node:path');
const { loadCollectors, missingConfig, instantiate, runPass, DEFAULT } = require('../lib/collector');

const { createSettings, thisBox } = require('../lib/settings');
const { eligible } = require('../collectors/dispatcher');
const cfg = require('../../server/src/lib/mc-config');

const fake = (name, extra = {}) => ({ collector: { name, create: () => ({ tick: () => `${name} ran` }), ...extra } });
const loader = (file) => fake(path.basename(file).replace(/\.js$/, ''), path.basename(file) === 'alerts' ? { last: true } : {});

test('collectors: default is every built-in, alerts last', () => {
  const names = loadCollectors('', { load: loader }).map((d) => d.name);
  assert.deepEqual(names, DEFAULT);
  assert.equal(names[names.length - 1], 'alerts');
  assert.ok(!names.includes('custom'), 'an external module is not a built-in');
});

test('collectors: MC_COLLECTORS picks a subset, keeps order, moves alerts last, dedupes', () => {
  const names = loadCollectors('alerts, host,claude-code,host', { load: loader }).map((d) => d.name);
  assert.deepEqual(names, ['host', 'claude-code', 'alerts']);
});

test('collectors: an unknown name fails fast with the list of built-ins', () => {
  assert.throws(() => loadCollectors('host,hots', { load: loader }), (e) => e.name === 'ConfigError' && /unknown collector "hots"/.test(e.message) && /built-in: openclaw/.test(e.message));
});

test('collectors: a path entry loads an external module relative to the repo root', () => {
  const seen = [];
  const d = loadCollectors('examples/collectors/custom.js', { load: (f) => (seen.push(f), fake('custom')) });
  assert.equal(d[0].name, 'custom');
  assert.equal(seen[0], path.resolve(__dirname, '../..', 'examples/collectors/custom.js'));
  assert.throws(() => loadCollectors('./x.js', { load: () => ({}) }), /does not export a collector descriptor/);
});

test('collectors: the real modules all export descriptors', () => {
  const all = loadCollectors(DEFAULT.join(','));
  assert.deepEqual(all.map((d) => d.name), [...DEFAULT.filter((n) => n !== 'alerts'), 'alerts']);
  assert.equal(all.find((d) => d.name === 'host').every, 6);
  assert.deepEqual(all.find((d) => d.name === 'dispatcher').requires, ['MC_OWNER_ID']);
});

test('collectors: missingConfig names each collector and key', () => {
  const ds = [{ name: 'dispatcher', requires: ['A', 'B'] }, { name: 'host', requires: [] }];
  assert.deepEqual(missingConfig(ds, (k) => (k === 'A' ? 'x' : '')), [{ name: 'dispatcher', missing: ['B'] }]);
});

test('collectors: instantiate gives the shared interface', async () => {
  const beats = [];
  const mc = { heartbeat: (...a) => beats.push(a) };
  let started = 0;
  const c = instantiate({ name: 'x', every: 3, create: () => ({ tick: async () => 'polled', start: () => started++ }) }, mc, () => {});
  assert.equal(c.name, 'x');
  assert.equal(c.every, 3);
  assert.equal(await c.poll(), 'polled');
  c.start();
  c.stop(); // no stop(): a no-op
  c.heartbeat('error', 'boom');
  assert.equal(started, 1);
  assert.deepEqual(beats, [['x', 'error', 'boom', undefined]]);
});

test('a pass: own beat, one failure stops nobody, off ones only say so', async () => {
  const did = [];
  const c = (name, every, poll) => ({ name, every, poll: async () => { did.push(name); if (poll) poll(); }, heartbeat: (status) => did.push(`${name}=${status}`) });
  const all = [c('host', 2), c('limits', 1, () => { throw new Error('no'); }), c('dispatcher', 1), c('alerts', 1)];
  await runPass(all, 0);
  assert.deepEqual(did.splice(0), ['host', 'limits', 'limits=error', 'dispatcher', 'alerts']);
  await runPass(all, 1, { off: ['host', 'limits', 'dispatcher'] });
  assert.deepEqual(did.splice(0), ['limits=off', 'dispatcher', 'alerts'], 'the dispatcher has its own switch: it also ends runs');
  await runPass(all, 2, { off: ['host'] });
  assert.equal(did[0], 'host=off');
});

test('settings: pulled now and then; Mission Control being away or older changes nothing', async () => {
  let t = 0;
  let calls = 0;
  let answer = async () => ({ MC_STARTS_PAUSED: '1', MC_API_URL: 'http://wrong' });
  const logged = [];
  const s = createSettings({ query: async (name) => { assert.equal(name, 'settings'); calls++; return answer(); } }, (m) => logged.push(m), () => t);
  await s.pull();
  await s.pull();
  assert.equal(calls, 1, 'at most every 10 s');
  assert.equal(cfg.get('MC_STARTS_PAUSED'), '1');
  assert.equal(cfg.override('MC_API_URL'), undefined, 'never where the API is');
  answer = async () => { throw new Error('HTTP 400: unknown watcher query: settings'); };
  for (let i = 0; i < 3; i++) { t += 20000; await s.pull(); }
  assert.equal(calls, 4);
  assert.equal(cfg.get('MC_STARTS_PAUSED'), '1', 'the last ones stay');
  assert.equal(logged.length, 1, 'said once');
  cfg.setOverrides({});
  assert.deepEqual(Object.keys(thisBox(['host'])), ['host', 'user', 'version', 'checkout', 'collectors']);
});

test('dispatcher: starting can be paused and the daily limit changed from Settings', () => {
  const day = { enabledAt: 0, agents: { ada: { id: 'ada', harness: 'claude-code', status: 'idle' } }, active: new Set(), canStart: () => true };
  const task = [{ id: 't', agentId: 'ada', status: 'pending', createdAt: 1 }];
  const starts = (n) => eligible(task, { ...day, startedToday: { ada: n } }).length;
  try {
    cfg.setOverrides({});
    assert.deepEqual([starts(9), starts(10)], [1, 0], 'without a setting: 10');
    cfg.setOverrides({ DISPATCH_DAILY_CAP: '3' });
    assert.deepEqual([starts(2), starts(3)], [1, 0]);
    cfg.setOverrides({ MC_STARTS_PAUSED: '1' });
    assert.equal(starts(0), 0);
  } finally {
    cfg.setOverrides({});
  }
});

test('watchdog: keeps the settings for when Mission Control is away, readable by this user only', async () => {
  const fs = require('node:fs');
  const { useSettings } = require('../watchdog');
  const dir = fs.mkdtempSync(path.join(require('node:os').tmpdir(), 'mc-wd-'));
  const file = path.join(dir, 'state', 's.json');
  const away = async () => { throw new Error('fetch failed'); };
  try {
    cfg.setOverrides({});
    await useSettings(away, file);
    assert.equal(cfg.override('DISCORD_WEBHOOK_ALERTS'), undefined, 'nothing kept yet');
    await useSettings(async () => ({ DISCORD_WEBHOOK_ALERTS: 'https://hook' }), file);
    assert.equal(fs.statSync(file).mode & 0o777, 0o600);
    cfg.setOverrides({});
    await useSettings(away, file);
    assert.equal(cfg.override('DISCORD_WEBHOOK_ALERTS'), 'https://hook');
    await useSettings(async () => ({}), file);
    assert.equal(cfg.override('DISCORD_WEBHOOK_ALERTS'), undefined, 'cleared again');
  } finally {
    cfg.setOverrides({});
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

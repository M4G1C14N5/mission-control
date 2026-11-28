'use strict';
// Run: node --test watcher/test/collector.test.js
const test = require('node:test');
const assert = require('node:assert');
const path = require('node:path');
const { loadCollectors, missingConfig, instantiate, DEFAULT } = require('../lib/collector');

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

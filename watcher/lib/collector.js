'use strict';
// The one interface every watcher collector shares, and the loader that picks them from
// the config (MC_COLLECTORS, deploy/.env.example). See docs/WATCHER_CONTRACT.md.
//
// A collector module exports `collector`, a descriptor:
//   { name,            // heartbeat id in Mission Control (Collector row), e.g. 'host'
//     every = 1,       // run on every Nth watcher pass (5 s each by default)
//     requires = [],   // config keys that must be set, checked before the first pass
//     last = false,    // run after the others (alerts reads what they wrote)
//     create(mc, log) } // returns an object with tick() (one pass), optional start()/stop()
//
// The watcher wraps each one into { name, every, poll(), heartbeat(status, detail), start(), stop() }.
// Collectors that throttle themselves (every 15 s, 2 min, ...) keep every = 1.

const path = require('node:path');
const cfg = require('../../server/src/lib/mc-config');

const REPO = path.resolve(__dirname, '../..');

// Built-in collectors, in pass order. Custom collectors can be loaded by listing
// their module path in MC_COLLECTORS.
const BUILTIN = {
  openclaw: '../collectors/openclaw',
  antigravity: '../collectors/antigravity',
  'claude-code': '../collectors/claude-code',
  'minimax-code': '../collectors/minimax-code',
  host: '../collectors/host',
  projects: '../collectors/projects',
  dispatcher: '../collectors/dispatcher',
  limits: '../collectors/limits',
  alerts: '../collectors/alerts',
};
const DEFAULT = Object.keys(BUILTIN);

// Static requires for the built-ins, so a bundler (the single `mc` binary, cli/build-binary.sh)
// can see and include them. Keyed by the resolved path modulePath() returns.
const STATIC = {
  openclaw: () => require('../collectors/openclaw'),
  antigravity: () => require('../collectors/antigravity'),
  'claude-code': () => require('../collectors/claude-code'),
  'minimax-code': () => require('../collectors/minimax-code'),
  host: () => require('../collectors/host'),
  projects: () => require('../collectors/projects'),
  dispatcher: () => require('../collectors/dispatcher'),
  limits: () => require('../collectors/limits'),
  alerts: () => require('../collectors/alerts'),
};
const BUILTIN_BY_PATH = Object.fromEntries(Object.keys(BUILTIN).map((n) => [path.join(__dirname, BUILTIN[n]), STATIC[n]]));

// Load a collector module: a built-in through its static require, anything else from disk
// (createRequire also works inside the single binary, where plain require only has builtins).
function defaultLoad(file) {
  if (BUILTIN_BY_PATH[file]) return BUILTIN_BY_PATH[file]();
  return require('node:module').createRequire(file)(file);
}

// Resolve one MC_COLLECTORS entry to a module path: a built-in name, or a file path
// (absolute, or relative to the repo root; for the single binary relative to ~/.config/mc)
// of a module that exports `collector`.
function modulePath(entry) {
  if (BUILTIN[entry]) return path.join(__dirname, BUILTIN[entry]);
  if (/[/\\]|\.c?js$/.test(entry)) return path.resolve(cfg.isBinary() ? path.dirname(cfg.USER_ENV) : REPO, entry);
  return null;
}

// The enabled collector descriptors, from a spec string (MC_COLLECTORS; default all
// built-ins). Unknown names and bad modules throw: a typo must not silently drop one.
function loadCollectors(spec = cfg.get('MC_COLLECTORS'), { load = defaultLoad } = {}) {
  const entries = spec ? spec.split(',').map((s) => s.trim()).filter(Boolean) : DEFAULT;
  const out = [];
  const seen = new Set();
  for (const entry of entries) {
    const file = modulePath(entry);
    if (!file) throw new cfg.ConfigError(`MC_COLLECTORS: unknown collector "${entry}" (built-in: ${DEFAULT.join(', ')}; or a path to a module exporting \`collector\`)`, ['MC_COLLECTORS']);
    const mod = load(file);
    const d = mod && mod.collector;
    if (!d || !d.name || typeof d.create !== 'function') throw new cfg.ConfigError(`MC_COLLECTORS: ${entry} does not export a collector descriptor { name, create }`, ['MC_COLLECTORS']);
    if (seen.has(d.name)) continue;
    seen.add(d.name);
    out.push({ every: 1, requires: [], last: false, ...d, entry });
  }
  // Collectors marked last (alerts) run after the others whatever the listed order.
  return [...out.filter((d) => !d.last), ...out.filter((d) => d.last)];
}

// Config keys the enabled collectors need but don't have, as [{ name, missing: [...] }].
function missingConfig(descriptors, get = cfg.get) {
  return descriptors
    .map((d) => ({ name: d.name, missing: (d.requires || []).filter((k) => !get(k)) }))
    .filter((x) => x.missing.length);
}

// The shared runtime shape: { name, every, poll, heartbeat, start, stop }.
function instantiate(d, mc, log) {
  const impl = d.create(mc, log);
  return {
    name: d.name,
    every: d.every || 1,
    poll: () => impl.tick(),
    heartbeat: (status, detail, version) => mc.heartbeat(d.name, status, detail, version),
    start: () => (typeof impl.start === 'function' ? impl.start() : undefined),
    stop: () => (typeof impl.stop === 'function' ? impl.stop() : undefined),
    impl,
  };
}

// One pass over the collectors: each on its own beat, and one that fails never stops the others.
// `off` names the ones turned off on the Settings page; they only say so.
async function runPass(collectors, n, { off = [], log = () => {} } = {}) {
  for (const c of collectors) {
    if (n % c.every !== 0) continue;
    try {
      if (off.includes(c.name) && c.name !== 'dispatcher') c.heartbeat('off', 'turned off in Settings');
      else await c.poll();
    } catch (err) {
      log(`${c.name}: ${err.stack || err.message}`);
      try {
        c.heartbeat('error', err.message);
      } catch {
        /* the DB itself may be the problem */
      }
    }
  }
}

module.exports = { runPass, BUILTIN, DEFAULT, loadCollectors, missingConfig, instantiate, modulePath };

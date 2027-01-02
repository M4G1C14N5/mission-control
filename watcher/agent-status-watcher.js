#!/usr/bin/env node
'use strict';
// Agent status watcher: observes every agent on this host and writes what it sees into
// Mission Control (contract: docs/WATCHER_CONTRACT.md). Runs on the host as the systemd
// user unit deploy/systemd/agent-status-watcher.service. Mission Control itself runs
// elsewhere; everything goes through its internal API (lib/mcdb.js).
//
// Which collectors run comes from MC_COLLECTORS (deploy/.env.example; default: every
// built-in). Missing config fails fast: the watcher logs what to set and exits with 78
// (EX_CONFIG), which the unit does not restart.

const { McDb } = require('./lib/mcdb');
const { loadCollectors, missingConfig, instantiate, runPass } = require('./lib/collector');
const { createSettings, thisBox } = require('./lib/settings');
const cfg = require('../server/src/lib/mc-config');

const TICK_MS = Number(process.env.WATCHER_TICK_MS || 5000);
const EX_CONFIG = 78;

const log = (msg) => console.log(`[watcher] ${msg}`);

function configure() {
  cfg.apiUrl();
  cfg.apiSecret();
  const descriptors = loadCollectors();
  const missing = missingConfig(descriptors);
  if (missing.length) {
    const keys = [...new Set(missing.flatMap((m) => m.missing))];
    throw new cfg.ConfigError(`missing config: ${missing.map((m) => `${m.name} needs ${m.missing.join(', ')}`).join('; ')}. ` +
      `Set ${keys.join(', ')} in ${cfg.REPO_ENV || cfg.USER_ENV} (see deploy/.env.example), or drop the collector from MC_COLLECTORS.`, keys);
  }
  return descriptors;
}

let descriptors;
try {
  descriptors = configure();
} catch (err) {
  console.error(`[watcher] ${err.message}`);
  process.exit(err instanceof cfg.ConfigError ? EX_CONFIG : 1);
}

const mc = new McDb();
const collectors = descriptors.map((d) => instantiate(d, mc, log));
const settings = createSettings(mc, log);
const box = thisBox(collectors.map((c) => c.name));
const BOX_EVERY = 6; // passes

let n = 0;
let running = false;
async function tick() {
  if (running) return; // never overlap passes
  running = true;
  await settings.pull();
  mc.begin(); // all writes of this pass go out in one short transaction
  await runPass(collectors, n, { off: cfg.list('MC_COLLECTORS_OFF'), log });
  if (n % BOX_EVERY === 0) mc.saveData(`box:${box.host}`, { ...box, at: Date.now() });
  try {
    await mc.flush();
  } catch (err) {
    log(`write: ${err.message}`);
  }
  try {
    await mc.prune();
  } catch (err) {
    log(`prune: ${err.message}`);
  }
  n++;
  running = false;
}

let timer = null;
async function start() {
  // Mission Control's API must answer before the first pass (known agents, dispatcher state).
  for (let attempt = 1; ; attempt++) {
    try {
      await mc.init();
      break;
    } catch (err) {
      log(`waiting for the Mission Control API (${err.message})`);
      await new Promise((r) => setTimeout(r, Math.min(60000, 5000 * attempt)));
    }
  }
  for (const c of collectors) c.start();
  log(`started, tick ${TICK_MS} ms, collectors: ${collectors.map((c) => c.name).join(', ')}`);
  tick();
  timer = setInterval(tick, TICK_MS);
}
start();

for (const sig of ['SIGTERM', 'SIGINT']) {
  process.on(sig, () => {
    clearInterval(timer);
    for (const c of collectors) {
      try {
        c.stop();
      } catch {
        /* stopping anyway */
      }
    }
    try {
      mc.close();
    } catch {
      /* closing anyway */
    }
    log(`stopped (${sig})`);
    process.exit(0);
  });
}

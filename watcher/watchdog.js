#!/usr/bin/env node
'use strict';
// Watchdog for the watcher itself: the alerts run inside the watcher, so they can't report
// that the watcher is down. A systemd user timer runs this every minute. It reads the
// newest Collector heartbeat (through the MC API) and posts to #alerts when it is older than
// 2 minutes, then a "recovered" message when heartbeats are fresh again.
// State (one incident) lives in ~/.local/state/agent-status-watchdog.json.
// Mission Control lives on the app host, so a single failed API call (a network blip) is
// expected now and then: "unreachable" only opens after failures held for UNREACHABLE_FOR_MS
// (two consecutive failed passes) and clears on the first healthy pass after that.

const fs = require('node:fs');
const path = require('node:path');
const { step, openMessage, recoveredMessage } = require('./lib/alerts');
const { notifyLane } = require('../server/src/lib/lane-notify.js');

const { call } = require('../server/src/lib/mc-client');
const { apply } = require('../server/src/lib/settings');
const STATE = path.join(require('node:os').homedir(), '.local/state/agent-status-watchdog.json');
// Settings page values, kept for when Mission Control can't be asked (that is when this has to post).
const KEPT = path.join(path.dirname(STATE), 'agent-status-settings.json');
const MIN = 60 * 1000;
const DOWN_MS = 2 * MIN;
const UNREACHABLE_FOR_MS = MIN;
const UNREACHABLE_CLEAR_MS = MIN;

// Newest Collector heartbeat, read through Mission Control's API.
async function newestHeartbeat() {
  const r = await call('watcher/query', { name: 'newestHeartbeat' }, { timeoutMs: 20000 });
  return r.result || 0;
}

// Use what was saved on the Settings page: fresh when ask() answers, else the last copy. It can
// hold a webhook or bot token, so the file is for this user only.
async function useSettings(ask, file = KEPT) {
  try {
    const values = await ask();
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(`${file}.new`, JSON.stringify(values || {}), { mode: 0o600 });
    fs.renameSync(`${file}.new`, file);
    apply(values);
  } catch {
    try {
      apply(JSON.parse(fs.readFileSync(file, 'utf8')));
    } catch {
      /* none yet: this box's own config counts */
    }
  }
}

// One pass's conditions: { heartbeat } when the API answered, { error } when it did not.
function watchdogConditions(now, { heartbeat, error }) {
  if (error) {
    return [{ key: 'watcher', title: 'Agent status watcher: Mission Control unreachable', detail: String(error.message || error).slice(0, 200), severity: 'error', forMs: UNREACHABLE_FOR_MS, clearMs: UNREACHABLE_CLEAR_MS }];
  }
  const age = now - (heartbeat || 0);
  if (age > DOWN_MS) return [{ key: 'watcher', title: 'Agent status watcher down', detail: `no collector heartbeat for ${Math.round(age / 60000)} min; Mission Control cards are stale and no other alerts will fire. Check: journalctl --user -u agent-status-watcher`, severity: 'error', forMs: 0, clearMs: 0 }];
  return [];
}

async function main() {
  const now = Date.now();
  let state = {};
  try {
    state = JSON.parse(fs.readFileSync(STATE, 'utf8'));
  } catch {
    state = {};
  }
  await useSettings(async () => (await call('watcher/query', { name: 'settings' }, { timeoutMs: 10000 })).result);
  let conds;
  try {
    conds = watchdogConditions(now, { heartbeat: await newestHeartbeat() });
  } catch (err) {
    conds = watchdogConditions(now, { error: err });
  }
  const { open, recovered } = step(state, conds, [], now);
  for (const key of open) {
    const res = await notifyLane('alerts', openMessage(state.incidents[key]));
    if (res && res.ok) state.incidents[key].alertedAt = now;
  }
  for (const key of recovered) {
    const res = await notifyLane('alerts', recoveredMessage(state.incidents[key], now));
    if (res && res.ok) delete state.incidents[key];
  }
  fs.mkdirSync(path.dirname(STATE), { recursive: true });
  fs.writeFileSync(STATE, JSON.stringify(state));
}

module.exports = { watchdogConditions, useSettings, UNREACHABLE_FOR_MS, main };

if (require.main === module) {
  main().catch((err) => {
    console.error(`[watchdog] ${err.message}`);
    process.exit(1);
  });
}

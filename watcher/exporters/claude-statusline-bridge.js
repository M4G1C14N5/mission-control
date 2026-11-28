#!/usr/bin/env node
'use strict';
// Claude Code status line bridge (same idea as deskhub's statusline_bridge.py).
//
// Claude Code runs the status line command with a JSON description of the session
// on stdin. On Pro/Max plans that JSON carries `rate_limits` (five_hour and
// seven_day: used percentage and reset time). This script saves just those numbers
// to /var/lib/agent-status/claude-code/rate-limits.json, where the watcher
// reads them for Mission Control's usage limits. Then it prints a status line:
// the output of a wrapped command if given, else the model name.
//
//   node claude-statusline-bridge.js [--wrap "<previous status line command>"]
//
// It never runs the claude CLI and never reads Claude's credentials: the only input
// is the stdin JSON Claude Code hands every status line command. Nothing but the
// limits, the model name and a timestamp is written (no prompts, paths or ids).
// Installed as claude's `statusLine` in Claude's ~/.claude/settings.json.

const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

const OUT = process.env.CLAUDE_LIMITS_FILE || '/var/lib/agent-status/claude-code/rate-limits.json';
const WINDOWS = ['five_hour', 'seven_day'];

// stdin JSON -> the record to save, or null when there are no limits. Pure; tested.
function limitsRecord(data, now = Date.now()) {
  const rl = data && typeof data === 'object' ? data.rate_limits : null;
  if (!rl || typeof rl !== 'object') return null;
  const out = {};
  for (const k of WINDOWS) {
    const v = rl[k];
    if (!v || typeof v !== 'object') continue;
    const pct = Number(v.used_percentage);
    out[k] = {
      used_percentage: Number.isFinite(pct) ? pct : null,
      resets_at: typeof v.resets_at === 'number' || typeof v.resets_at === 'string' ? v.resets_at : null,
    };
  }
  if (!Object.keys(out).length) return null;
  const model = data.model && typeof data.model === 'object' ? data.model : {};
  return {
    updated: now,
    rate_limits: out,
    model: typeof model.display_name === 'string' ? model.display_name.slice(0, 60) : '',
  };
}

function save(rec, file = OUT) {
  const tmp = path.join(path.dirname(file), `.rate-limits.${process.pid}.tmp`);
  fs.writeFileSync(tmp, JSON.stringify(rec), { mode: 0o640 });
  fs.chmodSync(tmp, 0o640); // watcher group reads it (setgid dir); umask may have dropped g+r
  fs.renameSync(tmp, file);
}

function main() {
  let raw = Buffer.alloc(0);
  try {
    raw = fs.readFileSync(0);
  } catch {
    /* no stdin */
  }
  let data = null;
  try {
    data = JSON.parse(raw.toString('utf8'));
    const rec = limitsRecord(data);
    if (rec) save(rec);
  } catch {
    /* never break the status line over this */
  }
  const i = process.argv.indexOf('--wrap');
  const wrapped = i > 0 ? process.argv[i + 1] : null;
  if (wrapped) {
    const r = spawnSync('/bin/sh', ['-c', wrapped], { input: raw, timeout: 10000 });
    if (r.stdout) process.stdout.write(r.stdout);
    return;
  }
  const name = data && data.model && typeof data.model.display_name === 'string' ? data.model.display_name : '';
  process.stdout.write(`${name}\n`);
}

if (require.main === module) main();

module.exports = { limitsRecord };

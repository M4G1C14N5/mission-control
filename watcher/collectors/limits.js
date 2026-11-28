'use strict';
// Usage limits collector: 5-hour and weekly limits per subscription, stored in
// Mission Control as DataStore key `usage-limits` (contract: docs/WATCHER_CONTRACT.md,
// "Usage limits"). Every minute.
//
//   claude   rate-limits.json from the Claude Code status line bridge
//            (watcher/exporters/claude-statusline-bridge.js, runs as claude). The
//            watcher never runs the claude CLI and never reads its credentials.
//   minimax  MiniMax token plan quota API with the `minimax-global-key` from the
//            vault (bw-get.sh), cached for an hour; the key is never logged or stored.
//   google   Antigravity has no quota source yet: state "unavailable".
//
// Subscriptions and their providers come from server/src/lib/usage-summary.js, which the
// website uses to add today / last 7 days / models from UsageHourly.

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFile } = require('node:child_process');
const { SUBSCRIPTIONS } = require('../../server/src/lib/usage-summary');
const { redact } = require('../lib/redact');

const HOME = process.env.HOME || os.homedir();
const BW_GET = process.env.BW_GET_PATH || path.join(HOME, '.openclaw/bin/bw-get.sh');
const CLAUDE_FILE = process.env.CLAUDE_LIMITS_FILE || '/var/lib/agent-status/claude-code/rate-limits.json';
const MINIMAX_KEY_ID = process.env.MINIMAX_QUOTA_KEY_ID || 'minimax-global-key';
const MINIMAX_URLS = (process.env.MINIMAX_QUOTA_URLS
  || 'https://www.minimax.io/v1/token_plan/remains,https://api.minimax.io/v1/api/openplatform/coding_plan/remains')
  .split(',').map((s) => s.trim()).filter(Boolean);
const STORE_KEY = 'usage-limits';
const EVERY_MS = 60 * 1000;
const KEY_TTL_MS = 60 * 60 * 1000;
const HTTP_TIMEOUT_MS = 15000;
// Claude's numbers only move while an interactive session renders its status line.
const CLAUDE_STALE_MS = 15 * 60 * 1000;
const MINIMAX_STALE_MS = 5 * 60 * 1000;

const round1 = (n) => Math.round(n * 10) / 10;
const clampPct = (n) => (Number.isFinite(n) ? round1(Math.max(0, Math.min(100, n))) : null);

// Epoch seconds, epoch ms or an ISO string -> epoch ms, else null.
function toMs(v) {
  if (typeof v === 'number' && Number.isFinite(v) && v > 0) return v < 1e12 ? v * 1000 : v;
  if (typeof v === 'string' && v) {
    if (/^\d+(\.\d+)?$/.test(v)) return toMs(Number(v));
    const t = Date.parse(v);
    return Number.isFinite(t) ? t : null;
  }
  return null;
}

const iso = (ms) => (ms ? new Date(ms).toISOString() : null);

// A window whose reset time has passed says nothing about the new window: drop the
// percentage rather than show the old one as current.
function window(pct, resetsAtMs, now) {
  if (resetsAtMs && resetsAtMs <= now) return { pct: null, resetsAt: null, rolledOver: true };
  return { pct: clampPct(pct), resetsAt: iso(resetsAtMs) };
}

// Bridge file -> limits. Pure; tested.
function claudeLimits(rec, now) {
  const base = { source: 'claude-statusline', observedAt: null, block: null, week: null, error: null };
  if (!rec || typeof rec !== 'object' || !rec.rate_limits) {
    return { ...base, state: 'unavailable', error: 'no status line data yet (needs an interactive Claude Code session)' };
  }
  const observedAt = toMs(rec.updated);
  const rl = rec.rate_limits;
  const five = rl.five_hour || null;
  const seven = rl.seven_day || null;
  const block = five ? window(Number(five.used_percentage), toMs(five.resets_at), now) : null;
  const week = seven ? window(Number(seven.used_percentage), toMs(seven.resets_at), now) : null;
  const stale = !observedAt || now - observedAt > CLAUDE_STALE_MS;
  return {
    ...base,
    observedAt: iso(observedAt),
    state: stale ? 'stale' : 'ok',
    error: stale ? 'no Claude Code status line update recently' : null,
    block,
    week,
  };
}

// One MiniMax quota entry -> {pct used, resetsAt ms} for a window. The API reports
// what is left: `*_remaining_percent` on newer plans, else total and remaining
// counts (`*_usage_count` is the remaining count, despite the name).
function minimaxWindow(e, kind, now) {
  const f = kind === 'block'
    ? { left: 'current_interval_remaining_percent', total: 'current_interval_total_count', rem: 'current_interval_usage_count', end: 'end_time', remains: 'remains_time' }
    : { left: 'current_weekly_remaining_percent', total: 'current_weekly_total_count', rem: 'current_weekly_usage_count', end: 'weekly_end_time', remains: 'weekly_remains_time' };
  let pct = null;
  const leftPct = Number(e[f.left]);
  const total = Number(e[f.total]);
  const rem = Number(e[f.rem]);
  if (e[f.left] !== undefined && e[f.left] !== null && Number.isFinite(leftPct)) pct = 100 - leftPct;
  else if (Number.isFinite(total) && total > 0 && Number.isFinite(rem)) pct = ((total - rem) / total) * 100;
  let resetsAt = toMs(e[f.end]);
  const remainsMs = Number(e[f.remains]);
  if (!resetsAt && Number.isFinite(remainsMs) && remainsMs > 0) resetsAt = now + remainsMs;
  if (pct === null && !resetsAt) return null;
  return window(pct, resetsAt, now);
}

// Quota API body -> limits. Picks the text-model entry (image/video entries only
// have a weekly window). Pure; tested.
function minimaxLimits(body, now) {
  const base = { source: 'minimax-quota-api', observedAt: iso(now), error: null };
  const code = body?.base_resp?.status_code;
  if (code !== undefined && code !== 0) {
    return { ...base, state: 'unavailable', block: null, week: null, error: redact(`MiniMax: ${body.base_resp.status_msg || `status ${code}`}`, 120) };
  }
  const list = Array.isArray(body?.model_remains) ? body.model_remains : Array.isArray(body?.data?.model_remains) ? body.data.model_remains : [];
  if (!list.length) return { ...base, state: 'unavailable', block: null, week: null, error: 'MiniMax: no quota entries' };
  const isMedia = (e) => /image|video|speech|music|hailuo|audio/i.test(String(e.model_name || ''));
  const hasBlock = (e) => e.current_interval_remaining_percent != null || Number(e.current_interval_total_count) > 0;
  const entry = list.find((e) => !isMedia(e) && hasBlock(e)) || list.find((e) => !isMedia(e)) || list[0];
  return {
    ...base,
    state: 'ok',
    model: typeof entry.model_name === 'string' ? entry.model_name.slice(0, 60) : null,
    block: minimaxWindow(entry, 'block', now),
    week: minimaxWindow(entry, 'week', now),
  };
}

// The stored record: one entry per subscription. Pure; tested.
function buildRecord(perSub, now) {
  return {
    v: 1,
    updatedAt: iso(now),
    subscriptions: SUBSCRIPTIONS.map((s) => ({
      id: s.id,
      label: s.label,
      plan: s.plan,
      providers: s.providers,
      limits: perSub[s.id] || { state: 'unavailable', source: null, observedAt: null, block: null, week: null, error: 'no quota source yet' },
    })),
  };
}

class LimitsCollector {
  constructor(mc, log) {
    this.mc = mc;
    this.log = log;
    this.lastRun = 0;
    this.busy = false;
    this.key = null;
    this.keyAt = 0;
    this.minimaxLast = null; // last good MiniMax limits, kept while the API fails
  }

  tick() {
    if (this.busy || Date.now() - this.lastRun < EVERY_MS) return;
    this.busy = true;
    this.lastRun = Date.now();
    this.pass()
      .catch((err) => {
        this.log(`limits: ${redact(err.message, 200)}`);
        this.mc.heartbeat('limits', 'error', redact(err.message, 200), 'limits-v1');
      })
      .finally(() => {
        this.busy = false;
      });
  }

  readClaude(now) {
    let rec = null;
    try {
      rec = JSON.parse(fs.readFileSync(CLAUDE_FILE, 'utf8'));
    } catch {
      /* not written yet */
    }
    return claudeLimits(rec, now);
  }

  async minimaxKey() {
    if (this.key && Date.now() - this.keyAt < KEY_TTL_MS) return this.key;
    const key = await new Promise((resolve, reject) => {
      const child = execFile(BW_GET, [], { timeout: 20000, maxBuffer: 1024 * 1024 }, (err, stdout) => {
        if (err) return reject(new Error('bw-get failed'));
        try {
          const v = JSON.parse(stdout)?.values?.[MINIMAX_KEY_ID];
          if (!v) return reject(new Error(`${MINIMAX_KEY_ID} is not in the vault`));
          resolve(String(v));
        } catch {
          reject(new Error('bw-get output was not JSON'));
        }
      });
      child.stdin.on('error', () => {});
      child.stdin.end(JSON.stringify({ protocolVersion: 1, provider: 'bw', ids: [MINIMAX_KEY_ID] }));
    });
    this.key = key;
    this.keyAt = Date.now();
    return key;
  }

  async readMinimax(now) {
    try {
      const key = await this.minimaxKey();
      let lastErr = 'no quota URL';
      for (const url of MINIMAX_URLS) {
        const res = await fetch(url, {
          headers: { Authorization: `Bearer ${key}`, Accept: 'application/json', 'Content-Type': 'application/json' },
          signal: AbortSignal.timeout(HTTP_TIMEOUT_MS),
        });
        if (res.status === 401) this.key = null; // rotated: resolve again next pass
        if (!res.ok) {
          await res.body?.cancel();
          lastErr = `MiniMax quota API answered ${res.status}`;
          continue;
        }
        const out = minimaxLimits(await res.json(), now);
        if (out.state === 'ok') {
          this.minimaxLast = out;
          return out;
        }
        lastErr = out.error;
      }
      throw new Error(lastErr);
    } catch (err) {
      const error = redact(err.name === 'TimeoutError' ? 'MiniMax quota API timed out' : err.message, 120);
      const last = this.minimaxLast;
      if (last && now - Date.parse(last.observedAt) <= MINIMAX_STALE_MS) return { ...last, state: 'stale', error };
      return { source: 'minimax-quota-api', observedAt: last?.observedAt || null, state: 'unavailable', block: null, week: null, error };
    }
  }

  async pass() {
    const now = Date.now();
    const perSub = { claude: this.readClaude(now), minimax: await this.readMinimax(now) };
    const rec = buildRecord(perSub, now);
    this.mc.saveData(STORE_KEY, rec);
    const states = `claude ${perSub.claude.state}, minimax ${perSub.minimax.state}`;
    this.mc.heartbeat('limits', perSub.claude.state === 'ok' || perSub.minimax.state === 'ok' ? 'ok' : 'degraded', states, 'limits-v1');
  }
}

// Throttles itself to every 60 s.
const collector = { name: 'limits', every: 1, create: (mc, log) => new LimitsCollector(mc, log) };

module.exports = { LimitsCollector, collector, claudeLimits, minimaxLimits, buildRecord, toMs, STORE_KEY };

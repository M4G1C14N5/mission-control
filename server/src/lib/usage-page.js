/* eslint-disable @typescript-eslint/no-require-imports -- CommonJS: shared by Next.js and the tests */
'use strict';
// Rules of the Usage page: how long a subscription lasts at this pace, and the bars per time range.
// Pure, tested (test/usage-page.test.js).

const { dayKey } = require('./usage-summary');

const HOUR = 3600 * 1000;
const DAY = 24 * HOUR;
const BLOCK_MS = 5 * HOUR;
const WEEK_MS = 7 * DAY;
const RANGES = ['24 hours', '7 days', '30 days', '90 days'];

/**
 * A limit window ({ pct, resetsAt }) of `length` ms: where an even pace would be by now (percent),
 * and when it runs out at the pace so far. null without a reading; runsOut is null when it lasts.
 */
function pace(w, length, now) {
  if (!w || typeof w.pct !== 'number' || !w.resetsAt) return null;
  const resets = Date.parse(w.resetsAt);
  if (!(resets > now)) return null;
  const gone = Math.min(length, Math.max(0, now - (resets - length)));
  const even = Math.round((gone / length) * 100);
  const empty = w.pct >= 100;
  // In the first twentieth of a window the pace says nothing yet.
  const early = gone < length / 20;
  const end = empty ? now : w.pct > 0 && !early ? now + ((100 - w.pct) / w.pct) * gone : Infinity;
  return { pct: w.pct, even, early, empty, resets, runsOut: end < resets ? end : null };
}

// Days between two YYYY-MM-DD keys.
const daysBetween = (a, b) => Math.round((Date.parse(b) - Date.parse(a)) / DAY);

/**
 * Bars per range, oldest first, each with its tokens per agent, and the numbers per model.
 * rows: UsageHourly rows of the last 90 days. Days are local days in timeZone.
 */
function usageRanges(rows, { now, timeZone }) {
  const fmt = (o) => new Intl.DateTimeFormat('en-US', { timeZone, ...o });
  const hour = fmt({ hour: 'numeric' });
  const wday = fmt({ weekday: 'short' });
  const date = fmt({ month: 'short', day: 'numeric' });
  const today = dayKey(now, timeZone);
  const cur = Math.floor(now / HOUR) * HOUR;
  const dayMs = (ago) => now - ago * DAY;
  const bar = (label, full) => ({ label, full, byAgent: {} });
  const out = {
    '24 hours': { bars: Array.from({ length: 24 }, (_, i) => cur - (23 - i) * HOUR).map((t) => bar(hour.format(t), `${wday.format(t)} ${hour.format(t)}`)), at: (h) => 23 - Math.round((cur - h) / HOUR) },
    '7 days': { bars: [6, 5, 4, 3, 2, 1, 0].map((d) => bar(d ? wday.format(dayMs(d)) : 'Today', d ? `${wday.format(dayMs(d))}, ${date.format(dayMs(d))}` : 'Today')), at: (h, ago) => 6 - ago },
    '30 days': { bars: Array.from({ length: 30 }, (_, i) => 29 - i).map((d) => bar(d ? date.format(dayMs(d)) : 'Today', d ? date.format(dayMs(d)) : 'Today')), at: (h, ago) => 29 - ago },
    '90 days': { bars: Array.from({ length: 13 }, (_, i) => 12 - i).map((k) => bar(date.format(dayMs(k * 7 + 6)), `Week of ${date.format(dayMs(k * 7 + 6))}`)), at: (h, ago) => 12 - Math.floor(ago / 7) },
  };
  const models = Object.fromEntries(RANGES.map((r) => [r, new Map()]));
  for (const r of rows) {
    const h = r.hour instanceof Date ? r.hour.getTime() : Number(r.hour);
    const ago = daysBetween(dayKey(h, timeZone), today);
    const tokens = (r.tokensIn || 0) + (r.tokensOut || 0);
    for (const name of RANGES) {
      const { bars, at } = out[name];
      const b = bars[at(h, ago)];
      if (!b) continue;
      b.byAgent[r.agentId] = (b.byAgent[r.agentId] || 0) + tokens;
      const key = `${r.agentId}|${r.provider}|${r.model}`;
      const m = models[name].get(key) || { agentId: r.agentId, provider: r.provider, model: r.model, calls: 0, errors: 0, limited: 0, tokensIn: 0, tokensOut: 0, cacheRead: 0, costUsd: 0 };
      for (const k of ['calls', 'errors', 'limited', 'tokensIn', 'tokensOut', 'cacheRead', 'costUsd']) m[k] += r[k] || 0;
      models[name].set(key, m);
    }
  }
  return Object.fromEntries(RANGES.map((r) => [r, { bars: out[r].bars, models: [...models[r].values()].sort((a, b) => b.tokensIn + b.tokensOut - a.tokensIn - a.tokensOut) }]));
}

module.exports = { RANGES, BLOCK_MS, WEEK_MS, pace, usageRanges };

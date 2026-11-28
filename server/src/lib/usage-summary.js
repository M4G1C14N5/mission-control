'use strict';
// Usage per subscription: the 5-hour / weekly limits the watcher stores in DataStore
// `usage-limits` (watcher/collectors/limits.js) plus today, the last 7 days and the
// models used today, summed from UsageHourly. One entry per subscription, so a view
// can show one card set per subscription. Served by GET /api/usage/limits (the
// voice-bridge hub publishes it to the phone) and shown on /usage.
//
// Plain CommonJS so the watcher and `node --test` can use it too.

// Tom's subscriptions and the UsageHourly providers billed to each. `plan` is the
// label shown next to TODAY; override per subscription with USAGE_PLAN_<ID>
// (e.g. USAGE_PLAN_CLAUDE="Claude Max 20x") in the website's environment.
const SUBSCRIPTIONS = [
  { id: 'claude', label: 'Claude', plan: 'Claude Pro', providers: ['anthropic', 'claude-cli'] },
  { id: 'minimax', label: 'MiniMax', plan: 'MiniMax Plus', providers: ['minimax'] },
  { id: 'google', label: 'Antigravity', plan: 'Google AI Pro', providers: ['antigravity'] },
];

const DEFAULT_TZ = 'America/Toronto';
const HOUR = 3600 * 1000;
const DAY_MS = 24 * HOUR;

function dayKey(ms, timeZone) {
  // en-CA formats as YYYY-MM-DD.
  return new Intl.DateTimeFormat('en-CA', { timeZone, year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date(ms));
}

function weekday(ms, timeZone) {
  return new Intl.DateTimeFormat('en-US', { timeZone, weekday: 'short' }).format(new Date(ms));
}

// "claude-opus-5-5" -> "Opus 5.5", "MiniMax-M3.1-Flash" -> "M3.1 Flash".
function modelLabel(model) {
  const m = String(model || '');
  const c = /^claude-(opus|sonnet|haiku|fable)-(\d+)(?:-(\d+))?/i.exec(m);
  if (c) return `${c[1][0].toUpperCase()}${c[1].slice(1).toLowerCase()} ${c[2]}${c[3] ? `.${c[3]}` : ''}`;
  return m.replace(/^MiniMax-/i, '').replace(/-/g, ' ') || 'unknown';
}

const tokensOf = (r) => (r.tokensIn || 0) + (r.tokensOut || 0);
const hourMs = (r) => (r.hour instanceof Date ? r.hour.getTime() : typeof r.hour === 'number' ? r.hour : Date.parse(r.hour));

function emptyLimits() {
  return { state: 'unavailable', source: null, observedAt: null, block: null, week: null, error: 'no quota source yet' };
}

// rows: UsageHourly rows (at least the last 8 days); limitsRecord: DataStore
// `usage-limits` data (or null); env: for USAGE_PLAN_<ID>. Pure; tested.
function summarizeUsage(rows, limitsRecord, { now = Date.now(), timeZone = DEFAULT_TZ, env = {} } = {}) {
  const todayKey = dayKey(now, timeZone);
  // The last 7 local days, oldest first, ending today. Noon steps avoid DST edges.
  const days = [];
  for (let i = 6; i >= 0; i--) {
    const ms = now - i * DAY_MS;
    days.push({ date: dayKey(ms, timeZone), day: i === 0 ? 'Today' : weekday(ms, timeZone) });
  }
  const dayIndex = new Map(days.map((d, i) => [d.date, i]));
  const curHour = Math.floor(now / HOUR) * HOUR;
  // Rolling last 60 min from hourly buckets: the current bucket plus the part of the
  // previous one still inside the window.
  const prevWeight = 1 - (now - curHour) / HOUR;
  const limitsById = new Map((limitsRecord?.subscriptions || []).map((s) => [s.id, s.limits]));

  const subscriptions = SUBSCRIPTIONS.map((s) => {
    const mine = rows.filter((r) => s.providers.includes(r.provider));
    const today = { tokens: 0, tokensIn: 0, output: 0, cacheRead: 0, messages: 0, lastHour: 0, costUsd: 0 };
    const perDay = days.map(() => 0);
    const models = new Map();
    for (const r of mine) {
      const h = hourMs(r);
      if (!Number.isFinite(h)) continue;
      const t = tokensOf(r);
      const k = dayKey(h, timeZone);
      const di = dayIndex.get(k);
      if (di !== undefined) perDay[di] += t;
      if (h === curHour) today.lastHour += t;
      else if (h === curHour - HOUR) today.lastHour += t * prevWeight;
      if (k !== todayKey) continue;
      today.tokens += t;
      today.tokensIn += r.tokensIn || 0;
      today.output += r.tokensOut || 0;
      today.cacheRead += r.cacheRead || 0;
      today.messages += r.calls || 0;
      today.costUsd += r.costUsd || 0;
      if (t > 0) {
        const label = modelLabel(r.model);
        const m = models.get(label) || { label, models: [], tokens: 0 };
        if (!m.models.includes(r.model)) m.models.push(r.model);
        m.tokens += t;
        models.set(label, m);
      }
    }
    today.lastHour = Math.round(today.lastHour);
    today.costUsd = Math.round(today.costUsd * 100) / 100;
    const envPlan = env[`USAGE_PLAN_${s.id.toUpperCase()}`];
    return {
      id: s.id,
      label: s.label,
      plan: envPlan || s.plan,
      providers: s.providers,
      limits: limitsById.get(s.id) || emptyLimits(),
      today,
      last7Days: days.map((d, i) => ({ date: d.date, day: d.day, tokens: perDay[i] })),
      modelsToday: [...models.values()].sort((a, b) => b.tokens - a.tokens),
    };
  });

  return {
    v: 1,
    generatedAt: new Date(now).toISOString(),
    timeZone,
    limitsUpdatedAt: limitsRecord?.updatedAt || null,
    subscriptions,
  };
}

module.exports = { SUBSCRIPTIONS, DEFAULT_TZ, summarizeUsage, modelLabel, dayKey };

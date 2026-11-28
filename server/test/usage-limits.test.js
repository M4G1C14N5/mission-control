'use strict';
// node --test test/  -- usage limits: status line bridge, limits collector, summary
const test = require('node:test');
const assert = require('node:assert');
const { limitsRecord } = require('../../watcher/exporters/claude-statusline-bridge');
const { claudeLimits, minimaxLimits, buildRecord, toMs } = require('../../watcher/collectors/limits');
const { summarizeUsage, modelLabel } = require('../src/lib/usage-summary');

const NOW = Date.parse('2026-11-22T20:30:00Z'); // 15:30 in Toronto

test('bridge keeps only five_hour/seven_day, model name and a timestamp', () => {
  const rec = limitsRecord({
    session_id: 'secret-ish', cwd: '/home/agent/x', transcript_path: '/x.jsonl',
    model: { id: 'claude-opus-5-5', display_name: 'Opus 5.5' },
    rate_limits: { five_hour: { used_percentage: 23.5, resets_at: 1795430000, extra: 1 }, seven_day: { used_percentage: 61, resets_at: 1795900000 }, other: {} },
  }, 123);
  assert.deepStrictEqual(rec, {
    updated: 123,
    rate_limits: { five_hour: { used_percentage: 23.5, resets_at: 1795430000 }, seven_day: { used_percentage: 61, resets_at: 1795900000 } },
    model: 'Opus 5.5',
  });
  assert.strictEqual(limitsRecord({ model: { display_name: 'x' } }), null);
  assert.strictEqual(limitsRecord(null), null);
});

test('toMs: epoch seconds, ms, ISO', () => {
  assert.strictEqual(toMs(1795430000), 1795430000000);
  assert.strictEqual(toMs(1795430000000), 1795430000000);
  assert.strictEqual(toMs('2026-11-22T21:00:00Z'), Date.parse('2026-11-22T21:00:00Z'));
  assert.strictEqual(toMs(null), null);
});

test('claude limits: fresh, stale, rolled-over window, missing', () => {
  const resetBlock = (NOW + 2 * 3600e3) / 1000;
  const resetWeek = (NOW + 3 * 86400e3) / 1000;
  const rec = { updated: NOW - 60e3, rate_limits: { five_hour: { used_percentage: 38.04, resets_at: resetBlock }, seven_day: { used_percentage: 61, resets_at: resetWeek } } };
  const ok = claudeLimits(rec, NOW);
  assert.strictEqual(ok.state, 'ok');
  assert.deepStrictEqual(ok.block, { pct: 38, resetsAt: new Date(resetBlock * 1000).toISOString() });
  assert.strictEqual(ok.week.pct, 61);

  const stale = claudeLimits({ ...rec, updated: NOW - 3600e3 }, NOW);
  assert.strictEqual(stale.state, 'stale');

  const rolled = claudeLimits({ ...rec, rate_limits: { five_hour: { used_percentage: 90, resets_at: (NOW - 1000) / 1000 } } }, NOW);
  assert.deepStrictEqual(rolled.block, { pct: null, resetsAt: null, rolledOver: true });

  assert.strictEqual(claudeLimits(null, NOW).state, 'unavailable');
});

test('minimax limits: remaining percent, counts (usage_count = remaining), text entry, API error', () => {
  const end = NOW + 3600e3;
  const pctBody = { base_resp: { status_code: 0 }, model_remains: [
    { model_name: 'video', current_weekly_remaining_percent: 10 },
    { model_name: 'MiniMax-M', current_interval_remaining_percent: 75, end_time: end, current_weekly_remaining_percent: 40, weekly_remains_time: 86400e3 },
  ] };
  const a = minimaxLimits(pctBody, NOW);
  assert.strictEqual(a.state, 'ok');
  assert.strictEqual(a.model, 'MiniMax-M');
  assert.deepStrictEqual(a.block, { pct: 25, resetsAt: new Date(end).toISOString() });
  assert.deepStrictEqual(a.week, { pct: 60, resetsAt: new Date(NOW + 86400e3).toISOString() });

  const countBody = { base_resp: { status_code: 0 }, model_remains: [
    { model_name: 'MiniMax-M', current_interval_total_count: 1500, current_interval_usage_count: 1200, remains_time: 600e3, current_weekly_total_count: 15000, current_weekly_usage_count: 15000 },
  ] };
  const b = minimaxLimits(countBody, NOW);
  assert.strictEqual(b.block.pct, 20);
  assert.strictEqual(b.block.resetsAt, new Date(NOW + 600e3).toISOString());
  assert.strictEqual(b.week.pct, 0);

  const err = minimaxLimits({ base_resp: { status_code: 1004, status_msg: 'invalid api key' } }, NOW);
  assert.strictEqual(err.state, 'unavailable');
  assert.match(err.error, /invalid api key/);
});

test('record: one entry per subscription, google unavailable by default', () => {
  const r = buildRecord({ claude: { state: 'ok', block: { pct: 1 } } }, NOW);
  assert.deepStrictEqual(r.subscriptions.map((s) => s.id), ['claude', 'minimax', 'google']);
  assert.strictEqual(r.subscriptions[0].limits.state, 'ok');
  assert.strictEqual(r.subscriptions[2].limits.state, 'unavailable');
});

test('modelLabel', () => {
  assert.strictEqual(modelLabel('claude-opus-5-5'), 'Opus 5.5');
  assert.strictEqual(modelLabel('claude-haiku-5-5-20261001'), 'Haiku 5.5');
  assert.strictEqual(modelLabel('MiniMax-M3.1-Flash'), 'M3.1 Flash');
  assert.strictEqual(modelLabel('Gemini 4 Neon (High)'), 'Gemini 4 Neon (High)');
});

test('summary: per-subscription today, local days, last hour, models merged by label', () => {
  const H = 3600e3;
  const cur = Math.floor(NOW / H) * H; // 20:00Z
  const row = (provider, model, hour, tin, tout, calls = 1) => ({ provider, model, hour: new Date(hour), calls, tokensIn: tin, tokensOut: tout, cacheRead: 0, costUsd: 0 });
  const rows = [
    row('anthropic', 'claude-opus-5-5', cur, 1000, 100),          // now
    row('claude-cli', 'claude-opus-5-5', cur - H, 2000, 0, 0),     // previous hour, half in window
    row('anthropic', 'claude-sonnet-5-5', cur - 3 * H, 500, 0),
    row('anthropic', 'claude-opus-5-5', Date.parse('2026-11-22T04:00:00Z'), 7000, 0), // 23:00 Nov 21 Toronto: yesterday
    row('minimax', 'MiniMax-M3', cur, 50, 5),
    row('anthropic', 'claude-opus-5-5', NOW - 30 * 86400e3, 9, 9), // too old
  ];
  const limits = { updatedAt: 'x', subscriptions: [{ id: 'claude', limits: { state: 'ok', block: { pct: 38 } } }] };
  const s = summarizeUsage(rows, limits, { now: NOW, env: { USAGE_PLAN_CLAUDE: 'Claude Max 20x' } });
  const c = s.subscriptions.find((x) => x.id === 'claude');
  assert.strictEqual(c.plan, 'Claude Max 20x');
  assert.strictEqual(c.limits.block.pct, 38);
  assert.deepStrictEqual(c.today, { tokens: 3600, tokensIn: 3500, output: 100, cacheRead: 0, messages: 2, lastHour: 2100, costUsd: 0 });
  assert.strictEqual(c.last7Days.length, 7);
  assert.strictEqual(c.last7Days[6].day, 'Today');
  assert.strictEqual(c.last7Days[6].date, '2026-11-22');
  assert.strictEqual(c.last7Days[6].tokens, 3600);
  assert.strictEqual(c.last7Days[5].tokens, 7000);
  assert.deepStrictEqual(c.modelsToday.map((m) => [m.label, m.tokens]), [['Opus 5.5', 3100], ['Sonnet 5.5', 500]]);
  const m = s.subscriptions.find((x) => x.id === 'minimax');
  assert.strictEqual(m.today.tokens, 55);
  assert.strictEqual(m.limits.state, 'unavailable');
  assert.strictEqual(s.subscriptions.find((x) => x.id === 'google').today.tokens, 0);
});

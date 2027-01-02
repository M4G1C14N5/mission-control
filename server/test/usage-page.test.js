const { test } = require("node:test");
const assert = require("node:assert/strict");
const { WEEK_MS, pace, usageRanges } = require("../src/lib/usage-page");

const H = 3600 * 1000;
const D = 24 * H;
const now = Date.parse("2026-06-10T15:30:00Z"); // a Wednesday

test("how long a limit lasts at this pace", () => {
  const w = (pct, left) => pace({ pct, resetsAt: new Date(now + left).toISOString() }, WEEK_MS, now);
  assert.deepEqual({ ...w(50, 2 * D), resets: 0 }, { pct: 50, even: 71, early: false, empty: false, resets: 0, runsOut: null }, "under the even pace: it lasts");
  const fast = w(80, 3.5 * D);
  assert.equal(fast.even, 50);
  assert.equal(fast.runsOut, now + 3.5 * D * 0.25, "a quarter of the time so far is left");
  assert.equal(w(5, 6.9 * D).early, true);
  assert.equal(w(5, 6.9 * D).runsOut, null, "too early to say");
  assert.equal(w(100, 2 * D).empty, true);
  assert.equal(w(100, 2 * D).runsOut, now);
  assert.equal(w(0, 2 * D).runsOut, null);
  assert.equal(pace({ pct: 10, resetsAt: new Date(now - H).toISOString() }, WEEK_MS, now), null, "an old window says nothing");
  assert.equal(pace({ pct: null, resetsAt: null }, WEEK_MS, now), null);
  assert.equal(pace(null, WEEK_MS, now), null);
});

test("bars per range use local days and keep the agents apart", () => {
  const row = (agentId, hour, t, more) => ({ agentId, provider: "anthropic", model: "claude-opus-5-5", hour: new Date(hour), calls: 1, errors: 0, limited: 0, tokensIn: t, tokensOut: 1, cacheRead: 0, costUsd: 0.5, ...more });
  const r = usageRanges([
    row("ada", "2026-06-10T15:00:00Z", 99),
    row("bo", "2026-06-10T02:00:00Z", 49), // still June 9 in Toronto
    row("ada", "2026-06-03T12:00:00Z", 9), // 7 days ago
    row("ada", "2026-03-14T12:00:00Z", 4), // 88 days ago
    row("ada", "2026-01-01T12:00:00Z", 1000), // too old for any of them
  ], { now, timeZone: "America/Toronto" });
  const at = (range) => r[range].bars.flatMap((b, i) => (Object.keys(b.byAgent).length ? [[i, b.byAgent]] : []));
  assert.equal(r["24 hours"].bars.length, 24);
  assert.deepEqual(at("24 hours"), [[10, { bo: 50 }], [23, { ada: 100 }]]);
  assert.deepEqual(at("7 days"), [[5, { bo: 50 }], [6, { ada: 100 }]]);
  assert.deepEqual(r["7 days"].bars.map((b) => b.label), ["Thu", "Fri", "Sat", "Sun", "Mon", "Tue", "Today"]);
  assert.deepEqual(at("30 days"), [[22, { ada: 10 }], [28, { bo: 50 }], [29, { ada: 100 }]]);
  assert.deepEqual(at("90 days"), [[0, { ada: 5 }], [11, { ada: 10 }], [12, { bo: 50, ada: 100 }]]);
  assert.deepEqual(r["30 days"].models.map((m) => [m.agentId, m.calls, m.costUsd]), [["ada", 2, 1], ["bo", 1, 0.5]]);
});

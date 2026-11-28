'use strict';
// node --test test/  -- GET /api/agents/events query parsing and wire shape
const test = require('node:test');
const assert = require('node:assert');
const { parseEventsQuery, toWire, sortEvents } = require('../src/lib/agent-events');

const q = (s) => parseEventsQuery(new URLSearchParams(s));

test('defaults: no since, per-agent 100, model_call left out', () => {
  assert.deepStrictEqual(q(''), { since: null, agents: null, exclude: ['model_call'], perAgent: 100, limit: 500 });
});

test('since accepts epoch ms and ISO, rejects junk', () => {
  assert.strictEqual(q('since=1795433227727').since, 1795433227727);
  assert.strictEqual(q('since=2026-11-23T10:00:00Z').since, Date.parse('2026-11-23T10:00:00Z'));
  assert.deepStrictEqual(q('since=yesterday'), { error: 'since must be epoch ms or ISO-8601' });
});

test('agents list is trimmed, deduped and filtered to safe ids', () => {
  assert.deepStrictEqual(q('agents=pluto, claude,pluto,bad id,x;y').agents, ['pluto', 'claude']);
  assert.strictEqual(q('agents=,,').agents, null);
});

test('limits are clamped; include brings model_call back', () => {
  assert.strictEqual(q('perAgent=5000').perAgent, 200);
  assert.strictEqual(q('perAgent=0').perAgent, 100);
  assert.strictEqual(q('limit=-3').limit, 500);
  assert.strictEqual(q('limit=99999').limit, 1000);
  assert.deepStrictEqual(q('include=model_call').exclude, []);
  assert.strictEqual(parseEventsQuery({ limit: '7' }).limit, 7);
});

test('wire shape and stable oldest-first order', () => {
  const e = toWire({ id: 'b', agentId: 'claude', ts: new Date(1795433227727), runtime: 'claude-code', kind: 'tool', severity: 'info', detail: 'Bash', tool: 'Bash', model: null, sessionKey: 's', runId: 'r' });
  assert.deepStrictEqual(e, { id: 'b', agentId: 'claude', ts: '2026-11-23T11:27:07.727Z', runtime: 'claude-code', kind: 'tool', severity: 'info', detail: 'Bash', tool: 'Bash', model: null });
  const a = { ...e, id: 'a' };
  const older = { ...e, id: 'z', ts: '2026-11-23T11:00:00.000Z' };
  assert.deepStrictEqual(sortEvents([e, a, older]).map((x) => x.id), ['z', 'a', 'b']);
});

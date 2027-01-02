'use strict';
// Run: node --test watcher/test/watcher.test.js
// Deployment config the collectors read at load time (normally from the repo .env).
process.env.MC_OPENCLAW_AGENTS = 'main=pluto,epsilon';
const test = require('node:test');
const assert = require('node:assert');
const { redact } = require('../lib/redact');
const { parseGatewayLine, agentFromSessionKey } = require('../collectors/openclaw');
const { parseStep } = require('../collectors/antigravity');
const { parseSummary, parseRemote } = require('../collectors/projects');
const { statusFromSession } = require('../collectors/claude-code');
const { summarize } = require('../exporters/claude-code-exporter');
const { eligible, localDayStart, modelHint, briefFor, headlessUnit, stopPlan } = require('../collectors/dispatcher');
const { parseMessageRow, parseUsageRow, statusFromMcode } = require('../collectors/minimax-code');

test('redact removes credential shapes and keeps ids', () => {
  const fake = 'sk-cp-' + 'a1B2c3D4e5F6g7H8i9J0k1L2m3N4o5P6';
  const out = redact(`resolved: {'minimax-global-key': '${fake}'} errors: {}`);
  assert.ok(!out.includes(fake), out);
  assert.match(redact('Authorization: Bearer abcdefghijklmnopqrstuvwxyz123456'), /Bearer \[redacted\]|\[redacted\]/);
  assert.ok(!redact('token=' + 'abcdef1234567890ghij').includes('abcdef1234567890ghij'));
  assert.ok(!redact('ghp_' + 'A'.repeat(36)).includes('A'.repeat(36)));
  assert.ok(!redact('https://' + 'user:hunter22@example.com/x').includes('hunter22'));
  assert.ok(!redact('x '.repeat(10) + 'Q'.repeat(60)).includes('Q'.repeat(60)));
  // Session keys, UUIDs and paths survive.
  assert.equal(redact('agent:main:discord:direct:123456789012345678'), 'agent:main:discord:direct:123456789012345678');
  assert.equal(redact('621bebdf-ac6a-46e9-a807-dfb02284f76c'), '621bebdf-ac6a-46e9-a807-dfb02284f76c');
  assert.ok(redact('y'.repeat(500)).length <= 200);
});

test('agentFromSessionKey maps OpenClaw ids to MC ids', () => {
  assert.equal(agentFromSessionKey('agent:main:claude-code-5'), 'pluto');
  assert.equal(agentFromSessionKey('agent:epsilon:x'), 'epsilon');
  assert.equal(agentFromSessionKey('nope'), null);
});

// Real gateway lines from 2026-10-31 / 11-01 (tokens and ids shortened).
test('parseGatewayLine recognises the incidents from the outage', () => {
  const p = parseGatewayLine;
  assert.deepEqual(p('[agent/embedded] [trace:embedded-run] prep stages: runId=52b0a475 sessionId=e855999e phase=stream-ready pid=1'),
    { type: 'run_start', runId: '52b0a475', sessionId: 'e855999e' });
  const fail = p('[diagnostic] lane task error: lane=session:agent:main:claude-code-5 durationMs=1516684 error="agent run aborted" errorName=AbortError taskKind=turn sessionKey=agent:main:claude-code-5 runId=52b0a475');
  assert.equal(fail.type, 'run_failed');
  assert.equal(fail.sessionKey, 'agent:main:claude-code-5');
  assert.equal(fail.runId, '52b0a475');
  assert.equal(p('[diagnostic] lane task error: lane=main durationMs=1 error="x" errorName=AbortError taskKind=turn sessionKey=agent:main:a runId=r'), null,
    'only the session lane line counts, to avoid duplicates');
  const q = p('[provider-transport-fetch] [model-fetch] response provider=minimax api=anthropic-messages model=MiniMax-M3 status=429 elapsedMs=190');
  assert.deepEqual(q, { type: 'model_call', provider: 'minimax', modelId: 'MiniMax-M3', model: 'minimax/MiniMax-M3', status: 429 });
  assert.equal(p('Embedded agent failed before reply: All models failed (2): minimax/MiniMax-M3: 429: The Token Plan usage limit has been reached').type, 'quota');
  assert.equal(p('Embedded agent failed before reply: Secret owner account:["x","minimax:global"] is configured but unavailable (secret reference was not materialized by the active runtime).').type, 'secret');
  assert.equal(p('[gateway] draining active work before stop: queueSize=2 pendingReplies=1').state, 'draining');
  assert.equal(p('[gateway] received SIGTERM; shutting down').state, 'stopping');
  assert.equal(p('[gateway] starting channels and sidecars...').state, 'ready');
  const end = p('[agent/embedded] embedded run agent end: runId=d5997b8c isError=true model=MiniMax-M3 provider=minimax error=The Token Plan usage limit has been reached');
  assert.equal(end.type, 'run_end');
  assert.equal(end.isError, true);
  assert.equal(end.model, 'minimax/MiniMax-M3');
  assert.equal(p('[model-fallback/decision] model fallback decision: decision=candidate_failed requested=minimax/MiniMax-M3 candidate=minimax/MiniMax-M3 reason=rate_limit next=x').type, 'failover');
  assert.equal(p('[reload] config hot reload applied (plugins.deny)').detail, 'config reloaded: plugins.deny');
  assert.equal(p('[discord] ingress: Channel ingress claim→adoption stalled for event 1 after 300000ms').type, 'channel');
  assert.deepEqual(p('[ws] ⇄ res ✓ agent 295ms runId=0b6f21c6 conn=74a5c67c id=2:71762d3d'), { type: 'run_start', runId: '0b6f21c6', sessionId: null });
  const ok = p('[agents/agent-command] [agent] run 0b6f21c6 ended with stopReason=stop');
  assert.equal(ok.type, 'run_end');
  assert.equal(ok.isError, false);
  assert.equal(p('[agents/agent-command] [agent] run x ended with stopReason=error').isError, true);
  assert.equal(p('just some unrelated line'), null);
});

test('parseStep keeps only allowed Antigravity fields', () => {
  const line = JSON.stringify({
    step_index: 5, source: 'MODEL', type: 'PLANNER_RESPONSE', status: 'DONE', created_at: '2026-11-02T12:29:49Z',
    input_tokens: 6148, output_tokens: 293, cache_read_tokens: 9621, content: 'SECRET CONTENT', thinking: 'private',
    tool_calls: [{ id: '1', name: 'run_command', args: { CommandLine: 'cat secret', toolSummary: 'Inspect directories' } }],
  });
  const s = parseStep(line);
  assert.equal(s.type, 'PLANNER_RESPONSE');
  assert.equal(s.tokensIn, 6148);
  assert.deepEqual(s.tools, [{ name: 'run_command', summary: 'Inspect directories' }]);
  assert.ok(!JSON.stringify(s).includes('SECRET'));
  assert.ok(!JSON.stringify(s).includes('cat secret'));
  assert.equal(parseStep('not json'), null);
});

test('parseSummary reads description, status and Coolify UUID', () => {
  const s = parseSummary('# pluto-live\n\nVoice transport for OpenClaw, a new\nchannel adapter.\n\n## Stack\n\n- **Status:** in flight\n- Coolify app UUID: `abcdefghijklmnopqrstuvwx`\n');
  assert.equal(s.description, 'Voice transport for OpenClaw, a new channel adapter.');
  assert.equal(s.status, 'in flight');
  assert.equal(s.coolifyUuid, 'abcdefghijklmnopqrstuvwx');
  assert.deepEqual(parseSummary(''), { description: null, status: null, coolifyUuid: null });
});

test('parseRemote keeps owner/name and drops credentials', () => {
  assert.deepEqual(parseRemote('https://' + 'x-access-token:SECRET@github.com/example-org/StackMap.git'),
    { fullName: 'example-org/StackMap', url: 'https://github.com/example-org/StackMap' });
  assert.equal(parseRemote('git@github.com:corebunch/instatic.git').fullName, 'corebunch/instatic');
  assert.equal(parseRemote('https://gitlab.com/a/b.git'), null);
});

test('Claude Code exporter keeps summaries only', () => {
  const tool = summarize({ type: 'assistant', timestamp: '2026-11-02T12:00:00Z', sessionId: 's1', cwd: '/home/agent/mc',
    message: { model: 'claude-opus-5-5', stop_reason: 'tool_use', usage: { input_tokens: 10, cache_read_input_tokens: 90, output_tokens: 5 },
      content: [{ type: 'text', text: 'PRIVATE REPLY' }, { type: 'tool_use', name: 'Bash', input: { command: 'cat secret.txt', description: 'Read config token=' + 'abcdef1234567890' } }] } });
  assert.equal(tool.kind, 'tool');
  assert.equal(tool.project, 'mc');
  assert.equal(tool.tokensIn, 100);
  assert.equal(summarize({ type: 'assistant', requestId: 'r9', message: { id: 'msg_1', content: [] } }).msgId, 'msg_1');
  assert.deepEqual(tool.tools.map((t) => t.name), ['Bash']);
  const out = JSON.stringify(tool);
  assert.ok(!out.includes('PRIVATE REPLY') && !out.includes('cat secret.txt') && !out.includes('abcdef1234567890'), out);
  const user = summarize({ type: 'user', timestamp: '2026-11-02T12:00:01Z', sessionId: 's1', message: { content: 'my secret prompt' } });
  assert.equal(user.kind, 'user');
  assert.ok(!JSON.stringify(user).includes('secret prompt'));
  assert.equal(summarize({ type: 'user', timestamp: 't', sessionId: 's', message: { content: [{ type: 'tool_result', is_error: true }] } }).isError, true);
  assert.equal(summarize({ type: 'assistant', message: { stop_reason: 'end_turn', content: [{ type: 'text', text: 'x' }] } }).kind, 'reply');
  assert.equal(summarize({ type: 'assistant', message: { model: '<synthetic>', stop_reason: null, content: [{ type: 'text', text: 'usage limit' }] } }).kind, 'reply');
});

test('statusFromSession maps exporter state to board statuses', () => {
  const now = Date.parse('2026-11-02T12:00:30Z');
  const at = (s) => Date.parse('2026-11-02T12:00:30Z') - s * 1000;
  assert.equal(statusFromSession({ lastKind: 'tool', lastAt: at(10), tool: 'Bash', toolLabel: 'Run tests', project: 'mc' }, now).status, 'tool');
  assert.equal(statusFromSession({ lastKind: 'tool', lastAt: at(10), tool: 'Bash', toolLabel: 'Run tests' }, now).currentTask, 'Run tests');
  assert.equal(statusFromSession({ lastKind: 'tool_result', lastAt: at(120) }, now).status, 'thinking');
  assert.equal(statusFromSession({ lastKind: 'reply', lastAt: at(5) }, now).status, 'idle');
  assert.equal(statusFromSession({ lastKind: 'thinking', model: '<synthetic>', lastAt: at(20 * 60), project: 'tmp' }, now).status, 'idle');
  assert.equal(statusFromSession({ lastKind: 'thinking', lastAt: at(20 * 60) }, now).status, 'stuck');
  assert.equal(statusFromSession(null, now).status, 'idle');
});

test('dispatcher eligibility guardrails', () => {
  const base = { status: 'pending', approval: null, dispatchedAt: null, createdAt: 2000 };
  const rec = (id, harness, extra = {}) => ({ id, harness, status: 'idle', ...extra });
  const ctx = { enabledAt: 1000, agents: { claude: rec('claude', 'claude-code'), agy: rec('agy', 'antigravity'), pluto: rec('pluto', 'openclaw'), epsilon: { id: 'epsilon', status: 'idle' } }, active: new Set(), startedToday: {} };
  const ids = (ts, c = ctx) => eligible(ts, c).map((t) => t.id);
  assert.deepEqual(ids([{ ...base, id: 'a', agentId: 'claude' }]), ['a']);
  assert.deepEqual(ids([{ ...base, id: 'b', agentId: 'claude', approval: 'needed' }]), [], 'waits for approval');
  assert.deepEqual(ids([{ ...base, id: 'c', agentId: 'claude', approval: 'approved' }]), ['c']);
  assert.deepEqual(ids([{ ...base, id: 'd', agentId: 'claude', createdAt: 500 }]), [], 'backlog before enable is skipped');
  assert.deepEqual(ids([{ ...base, id: 'e', agentId: 'epsilon' }]), [], 'only agents with a harness');
  assert.deepEqual(ids([{ ...base, id: 'e2', agentId: 'nobody' }]), [], 'unknown agents never');
  assert.deepEqual(ids([{ ...base, id: 'e3', agentId: 'ada' }], { ...ctx, agents: { ada: rec('ada', 'custom') } }), [], 'custom harness needs a command');
  assert.deepEqual(ids([{ ...base, id: 'e4', agentId: 'ada' }], { ...ctx, agents: { ada: rec('ada', 'custom', { harnessConfig: { command: 'x {prompt}' } }) } }), ['e4'], 'any agent with a harness');
  assert.deepEqual(ids([{ ...base, id: 'e5', agentId: 'ada' }], { ...ctx, agents: { ada: rec('ada', 'claude-code', { host: 'some-other-box' }) } }), [], 'agents of another host are left to its watcher');
  assert.deepEqual(ids([{ ...base, id: 'f', agentId: 'agy' }, { ...base, id: 'g', agentId: 'agy', createdAt: 3000 }]), ['f'], 'one per agent per pass, oldest first');
  assert.deepEqual(ids([{ ...base, id: 'h', agentId: 'agy' }], { ...ctx, active: new Set(['agy']) }), [], 'one open dispatched task per agent');
  assert.deepEqual(ids([{ ...base, id: 'i', agentId: 'claude' }], { ...ctx, agents: { claude: rec('claude', 'claude-code', { status: 'tool' }) } }), [], 'not while busy');
  assert.deepEqual(ids([{ ...base, id: 'j', agentId: 'pluto' }], { ...ctx, startedToday: { pluto: 10 } }), [], 'daily cap');
  assert.deepEqual(ids([{ ...base, id: 'k', agentId: 'pluto', dispatchedAt: 5 }]), [], 'never twice');
  for (const status of ['idea', 'blocked', 'stopped']) {
    assert.deepEqual(ids([{ ...base, id: status, agentId: 'pluto', status }]), [], `never ${status}`);
  }
  assert.deepEqual(ids([{ ...base, id: 'l', agentId: 'pluto' }]), ['l'], 'pending pluto tasks still go');
  assert.deepEqual(ids([{ ...base, id: 'm', agentId: 'claude', createdAt: 500, approval: 'approved', approvedAt: 1500 }]), ['m'], 'old idea approved after enable');
  const t = Date.parse('2026-11-02T17:30:00Z'); // 12:30 EST
  assert.equal(new Date(localDayStart(t, 'America/New_York')).toISOString(), '2026-11-02T05:00:00.000Z');
});

test('dispatcher stopPlan: what a stopped task kills', () => {
  const now = 10 * 60 * 1000;
  const id = 'abcdef12-0000-0000-0000-000000000000';
  const claude = stopPlan({ id, agentId: 'claude', dispatchInfo: 'headless run mc-claude-abcdef12-4242', dispatchedAt: 1 }, now);
  assert.deepEqual(claude.cmds, [['sudo', ['-n', 'systemctl', 'stop', 'mc-claude-abcdef12-4242']]]);
  assert.deepEqual(claude.check, ['systemctl', ['is-active', 'mc-claude-abcdef12-4242']]);
  const max = stopPlan({ id, agentId: 'max', dispatchInfo: 'headless run mc-max-abcdef12-7 (model x)', dispatchedAt: 1 }, now);
  assert.deepEqual(max.cmds, [['systemctl', ['--user', 'stop', 'mc-max-abcdef12-7']]]);
  const agy = stopPlan({ id, agentId: 'agy', dispatchInfo: 'https://antigravity.google.com/r/xyz', dispatchedAt: 1 }, now);
  assert.deepEqual(agy.cmds[0], ['tmux', ['-L', 'mc', 'kill-session', '-t', 'mc-abcdef12']]);
  assert.deepEqual(stopPlan({ id, agentId: 'claude', dispatchInfo: null, dispatchedAt: now - 1000 }, now), { wait: true });
  assert.ok(stopPlan({ id, agentId: 'claude', dispatchInfo: null, dispatchedAt: 1 }, now).none);
  assert.ok(stopPlan({ id, agentId: 'pluto', dispatchInfo: 'relay chat 1', dispatchedAt: 1 }, now).none);
  assert.ok(stopPlan({ id, agentId: 'claude', dispatchInfo: 'launch failed: x', dispatchedAt: 1 }, now).none);
});

const { stateConditions, eventCondition, step } = require('../lib/alerts');

test('alerts: stuck agent opens after 1 min, once, then recovers', () => {
  const MIN = 60000;
  const t0 = 1_800_000_000_000;
  const card = (status, now) => ({ agents: [{ id: 'pluto', runtime: 'openclaw', source: 'observed', observedAt: now, status, statusReason: 'turn in flight, no transcript event for 6 min' }], collectors: [] });
  const s = {};
  const at = (dt, status) => step(s, stateConditions(card(status, t0 + dt), t0 + dt), [], t0 + dt);
  assert.deepEqual(at(0, 'stuck').open, []);
  const r1 = at(MIN, 'stuck');
  assert.deepEqual(r1.open, ['stuck:pluto']);
  s.incidents['stuck:pluto'].alertedAt = t0 + MIN;
  assert.deepEqual(at(2 * MIN, 'stuck').open, []); // one message per incident
  assert.deepEqual(at(2 * MIN + 1000, 'idle').recovered, []); // must stay clear for 1 min
  assert.deepEqual(at(3 * MIN + 1000, 'idle').recovered, ['stuck:pluto']);
});

test('alerts: a blip that clears before its hold time is never posted', () => {
  const t0 = 1_800_000_000_000;
  const s = {};
  const down = { agents: [{ id: 'pluto', harness: 'openclaw', source: 'observed', observedAt: t0, status: 'offline', statusReason: 'gateway inactive' }], collectors: [] };
  assert.deepEqual(step(s, stateConditions(down, t0), [], t0).open, []);
  const r = step(s, [], [], t0 + 30000);
  assert.deepEqual(r, { open: [], recovered: [] });
  assert.deepEqual(s.incidents, {});
});

test('alerts: gateway down/degraded and long turns key on openclaw harness/runtime, not agent id', () => {
  const now = 1_800_000_000_000;
  const keys = (agents) => stateConditions({ agents, collectors: [] }, now).map((c) => c.key);
  assert.deepEqual(keys([{ id: 'nova', harness: 'openclaw', source: 'observed', observedAt: now, status: 'offline' }]), ['gateway:down']);
  assert.deepEqual(keys([{ id: 'nova', harness: 'openclaw', source: 'observed', observedAt: now, status: 'degraded' }]), ['gateway:degraded']);
  assert.deepEqual(keys([{ id: 'ada', harness: 'claude-code', source: 'observed', observedAt: now, status: 'offline' }]), []);
  assert.deepEqual(keys([{ id: 'pluto', runtime: 'openclaw', source: 'observed', observedAt: now, status: 'tool' }]), ['long:pluto']);
  assert.deepEqual(keys([{ id: 'claude', runtime: 'claude-code', source: 'observed', observedAt: now, status: 'tool' }]), []);
  assert.deepEqual(keys([{ id: 'pluto', runtime: 'openclaw', source: 'observed', observedAt: now - 120000, status: 'stuck' }]), []);
  assert.deepEqual(keys([{ id: 'agy', runtime: 'antigravity', source: 'observed', observedAt: now, status: 'error' }]), []);
  assert.deepEqual(keys([{ id: 'pluto', runtime: 'openclaw', source: 'observed', observedAt: now, status: 'timed_out' }]), ['error:pluto']);
});

test('alerts: collectors down, failing, and Bitwarden locked', () => {
  const now = 1_800_000_000_000;
  const keys = stateConditions({ agents: [], collectors: [
    { id: 'openclaw', status: 'ok', observedAt: now - 5 * 60000 },
    { id: 'projects', status: 'error', detail: 'gh failed', observedAt: now },
    { id: 'host', status: 'ok', detail: 'fine', observedAt: now - 90000 }, // host heartbeats every 30 s; 90 s is fine
    { id: 'host', status: 'degraded', detail: 'gateway active, bitwarden locked, disk 15%', observedAt: now },
    { id: 'alerts', status: 'ok', observedAt: 0 },
  ] }, now).map((c) => c.key);
  assert.deepEqual(keys, ['collector:openclaw', 'collector:projects', 'secrets:bitwarden']);
});

test('alerts: event rules for quota, secrets and guard', () => {
  assert.equal(eventCondition({ agentId: 'pluto', kind: 'model_call', detail: 'openai/gpt-5 returned HTTP 429', model: 'openai/gpt-5' }).key, 'quota:pluto:openai');
  assert.equal(eventCondition({ agentId: 'pluto', kind: 'error', detail: 'provider usage limit reached' }).key, 'quota:pluto:provider');
  assert.equal(eventCondition({ agentId: 'pluto', kind: 'failover', detail: 'candidate_failed: x/y (billing)', model: 'x/y' }).key, 'quota:pluto:x');
  assert.equal(eventCondition({ agentId: 'pluto', kind: 'error', detail: 'a configured credential is unavailable in the running gateway' }).key, 'secrets:pluto');
  assert.equal(eventCondition({ agentId: 'pluto', kind: 'guard', detail: 'blocked claude' }).key, 'guard');
  assert.equal(eventCondition({ agentId: 'pluto', kind: 'model_call', detail: 'x returned HTTP 500' }), null);
  const cool = eventCondition({ agentId: 'pluto', kind: 'cooldown', severity: 'warn', detail: 'minimax profile minimax:global in cooldown until 18:05 UTC (rate_limit)' });
  assert.equal(cool.key, 'quota:pluto:minimax');
  assert.equal(cool.severity, 'warn');
  assert.equal(eventCondition({ agentId: 'pluto', kind: 'cooldown', severity: 'info', detail: 'minimax profile minimax:global cooldown ended' }), null);
  assert.equal(eventCondition({ agentId: 'pluto', kind: 'tool', detail: 'HTTP 429 docs' }), null);
});

test('alerts: event incidents group repeats and recover after 30 quiet min', () => {
  const MIN = 60000;
  const t0 = 1_800_000_000_000;
  const s = {};
  const hit = { agentId: 'pluto', kind: 'model_call', detail: 'a/b returned HTTP 429', model: 'a/b' };
  assert.deepEqual(step(s, [], [hit], t0).open, ['quota:pluto:a']);
  s.incidents['quota:pluto:a'].alertedAt = t0;
  assert.deepEqual(step(s, [], [hit, hit], t0 + 5 * MIN).open, []);
  assert.equal(s.incidents['quota:pluto:a'].count, 3);
  assert.deepEqual(step(s, [], [], t0 + 20 * MIN).recovered, []);
  assert.deepEqual(step(s, [], [], t0 + 35 * MIN).recovered, ['quota:pluto:a']);
});

test('alerts: a failed post is retried on the next pass', () => {
  const s = {};
  const hit = { agentId: 'pluto', kind: 'guard', detail: 'blocked agy' };
  assert.deepEqual(step(s, [], [hit], 1000).open, ['guard']);
  assert.deepEqual(step(s, [], [], 16000).open, ['guard']); // not marked alerted -> retry
});

const { usageFromMessage, profilesFromState, profileBlock } = require('../collectors/openclaw');
const { McDb } = require('../lib/mcdb');

test('usage: model-fetch lines carry provider, model and status', () => {
  const r = parseGatewayLine('[model-fetch] response provider=minimax api=anthropic-messages model=MiniMax-M3 status=429');
  assert.deepEqual([r.type, r.provider, r.modelId, r.status], ['model_call', 'minimax', 'MiniMax-M3', 429]);
});

test('usage: tokens and cost from an OpenClaw transcript message', () => {
  // Shape of a real Pluto reply on 2026-11-02 (content dropped).
  const msg = { role: 'assistant', provider: 'minimax', model: 'MiniMax-M3', stopReason: 'stop', content: [],
    usage: { input: 693, output: 128, cacheRead: 13421, cacheWrite: 0, totalTokens: 14242, cost: { total: 0.00233352 } } };
  assert.deepEqual(usageFromMessage(msg), { provider: 'minimax', model: 'MiniMax-M3', tokensIn: 14114, tokensOut: 128, cacheRead: 13421, costUsd: 0.00233352 });
  assert.equal(usageFromMessage({ role: 'user', usage: { input: 5 } }), null);
  assert.equal(usageFromMessage({ role: 'assistant', usage: { input: 0, output: 0 } }), null);
});

test('usage: auth profiles and cooldowns from the agent DB state', () => {
  const now = Date.parse('2026-11-02T18:00:00Z');
  const store = { version: 1, profiles: {
    'minimax:global': { type: 'api_key', provider: 'minimax', keyRef: { source: 'exec', provider: 'bw', id: 'secret-id' } },
    'openrouter:default': { type: 'api_key', provider: 'openrouter' },
  } };
  const state = { version: 1, lastGood: { minimax: 'minimax:global' }, usageStats: {
    'minimax:global': { lastUsed: now - 1000, errorCount: 2, cooldownUntil: now + 30 * 60000, cooldownReason: 'rate_limit' },
    'openrouter:default': { disabledUntil: '2026-11-03T00:00:00Z', disabledReason: 'billing' },
    'openai:default': { cooldownUntil: Date.parse('2026-06-30T00:04:16Z'), cooldownReason: 'rate_limit' },
  } };
  const list = profilesFromState(store, state);
  assert.deepEqual(list.map((p) => p.profileId), ['minimax:global', 'openai:default', 'openrouter:default']);
  assert.ok(!JSON.stringify(list).includes('secret-id')); // key references are never copied
  assert.equal(list[1].provider, 'openai');
  assert.deepEqual(profileBlock(list[0], now), { until: now + 30 * 60000, reason: 'rate_limit' });
  assert.equal(profileBlock(list[1], now), null); // expired cooldown
  assert.equal(profileBlock(list[2], now).reason, 'disabled: billing');
  assert.deepEqual(profilesFromState(null, null), []);
});

// In-memory stand-in for the Mission Control API (src/lib/mc-client.js): records batches,
// answers a few named queries. The server side of these ops is tested in test/mc-api.test.js.
function fakeApi(known = ['pluto']) {
  const api = { batches: [], data: {}, chats: [] };
  api.call = async (route, body) => {
    if (route === 'watcher/query') {
      if (body.name === 'knownAgents') return { result: known };
      if (body.name === 'getData') return { result: api.data[body.params.key] ?? null };
      if (body.name === 'getOrInitData') {
        if (!(body.params.key in api.data)) api.data[body.params.key] = body.params.value;
        return { result: JSON.parse(JSON.stringify(api.data[body.params.key])) };
      }
      throw new Error(`unexpected query ${body.name}`);
    }
    if (route === 'watcher/batch') {
      api.batches.push(body.ops);
      for (const o of body.ops) {
        if (o.op === 'saveData') api.data[o.args.key] = JSON.parse(JSON.stringify(o.args.value));
        if (o.op === 'addChat') api.chats.push(o.args);
      }
      return { applied: body.ops.length };
    }
    throw new Error(`unexpected route ${route}`);
  };
  return api;
}

test('usage: McDb buckets usage by hour, redacts, and sends one batch per pass', async () => {
  const api = fakeApi();
  const mc = new McDb(api);
  await mc.init();
  const t = Date.parse('2026-11-02T18:10:00Z');
  mc.begin();
  mc.recordUsage({ agentId: 'pluto', runtime: 'openclaw', provider: 'minimax', model: 'MiniMax-M3', ts: t, calls: 1 });
  mc.recordUsage({ agentId: 'pluto', runtime: 'openclaw', provider: 'minimax', model: 'MiniMax-M3', ts: t + 3600000, calls: 1, errors: -3 });
  assert.equal(mc.recordUsage({ agentId: 'ghost', runtime: 'x', provider: 'p', model: 'm', calls: 1 }), false);
  assert.equal(mc.updateAgent('ghost', { status: 'idle' }), false);
  mc.updateAgent('pluto', { status: 'working', lastError: 'failed with api_key=' + 'abcdef1234567890', lastEventAt: new Date(t) });
  mc.addEvents([{ agentId: 'pluto', ts: t, runtime: 'openclaw', kind: 'tool', detail: 'token sk-ant-abcdefghijklmnopqrstuvwx' }, { agentId: 'ghost', kind: 'tool' }]);
  mc.saveAuthProfiles('pluto', 'openclaw', [{ profileId: 'b:1', provider: 'b', cooldownUntil: t }]);
  mc.heartbeat('openclaw', 'ok', 'fine');
  assert.equal(api.batches.length, 0); // nothing sent before flush
  await mc.flush();
  assert.equal(api.batches.length, 1);
  const ops = api.batches[0];
  assert.deepEqual(ops.map((o) => o.op), ['recordUsage', 'recordUsage', 'updateAgent', 'addEvents', 'saveAuthProfiles', 'heartbeat']);
  assert.equal(ops[0].args.u.ts, Date.parse('2026-11-02T18:00:00Z'));
  assert.equal(ops[1].args.u.errors, 0);
  assert.equal(ops[2].args.fields.lastEventAt, t);
  assert.ok(!ops[2].args.fields.lastError.includes('abcdef1234567890'));
  assert.equal(ops[3].args.events.length, 1);
  assert.ok(!ops[3].args.events[0].detail.includes('sk-ant-abcdefghijklmnopqrstuvwx'));
  await mc.flush();
  assert.equal(api.batches.length, 1); // empty pass sends nothing
});

test('modelHint reads a plain Model: line only', () => {
  assert.equal(modelHint('Do the audit.\nModel: gemini-3.8-flash-medium\nThanks'), 'gemini-3.8-flash-medium');
  assert.equal(modelHint('model:claude-sonnet-5-5'), 'claude-sonnet-5-5');
  assert.equal(modelHint('Model: minimax/MiniMax-M3.1-Flash'), 'minimax/MiniMax-M3.1-Flash');
  assert.equal(modelHint('Model: x; echo hi'), null, 'no shell characters');
  assert.equal(modelHint('Model: ../bad'), null, 'no path traversal');
  assert.equal(modelHint('no hint here'), null);
});

test('model precedence: task Model line > agent default > harness default (401e8d2b)', () => {
  const { resolveModel, withModelLine, validModelId } = require('../../server/src/lib/agent-model');
  const agents = { max: { defaultModel: 'minimax/MiniMax-M3.1-Flash' }, claude: { defaultModel: null }, pluto: { defaultModel: 'should-be-ignored' } };
  assert.deepEqual(resolveModel({ agentId: 'max', description: 'Model: other-model' }, agents), { model: 'other-model', from: 'task' });
  assert.deepEqual(resolveModel({ agentId: 'max', description: 'just work' }, agents), { model: 'minimax/MiniMax-M3.1-Flash', from: 'agent default' });
  assert.deepEqual(resolveModel({ agentId: 'claude', description: '' }, agents), { model: null, from: 'harness default' });
  assert.deepEqual(resolveModel({ agentId: 'agy', description: null }, {}), { model: null, from: 'harness default' });
  assert.deepEqual(resolveModel({ agentId: 'pluto', description: '' }, agents), { model: null, from: 'harness default' }, 'pluto never gets a default');
  assert.deepEqual(resolveModel({ agentId: 'max', description: '' }, { max: { defaultModel: 'x; rm -rf /' } }), { model: null, from: 'harness default' }, 'a bad stored id is ignored');
  assert.equal(withModelLine('Do it.\nModel: old-one\nThanks', 'new-one'), 'Do it.\nThanks\nModel: new-one');
  assert.equal(withModelLine('', 'm1'), 'Model: m1');
  assert.equal(validModelId(' claude-sonnet-5-5 '), 'claude-sonnet-5-5');
  assert.equal(validModelId('a/b/c'), null);
  assert.equal(validModelId('$(id)'), null);
});

test('minimax-code collector parsers and status classifier', () => {
  const userEvs = parseMessageRow({
    session_id: 'mvs_1',
    role: 'user',
    created_at_ms: 1000,
    data_json: JSON.stringify({ role: 'user', content: [{ type: 'text', text: 'SECRET PROMPT' }] }),
  }, '/home/agent/ai-workspace/mission-control');
  assert.equal(userEvs.length, 1);
  assert.equal(userEvs[0].kind, 'run_start');
  assert.equal(userEvs[0].detail, 'turn started (mission-control)');
  assert.ok(!JSON.stringify(userEvs).includes('SECRET PROMPT'));

  const asstEvs = parseMessageRow({
    session_id: 'mvs_1',
    role: 'assistant',
    created_at_ms: 2000,
    data_json: JSON.stringify({
      role: 'assistant',
      finish_reason: 'stop',
      content: 'PRIVATE REPLY',
      tool_calls: [{
        tool_name: 'Bash',
        tool_call_status: 'success',
        tool_call_args: JSON.stringify({ command: 'cat /etc/shadow', description: 'Run unit tests' }),
      }],
    }),
  }, '/home/agent/ai-workspace/mission-control');
  assert.deepEqual(asstEvs.map((e) => e.kind), ['tool', 'run_end']);
  assert.equal(asstEvs[0].tool, 'Bash');
  assert.equal(asstEvs[0].detail, 'Bash: Run unit tests');
  assert.ok(!JSON.stringify(asstEvs).includes('PRIVATE REPLY'));
  assert.ok(!JSON.stringify(asstEvs).includes('/etc/shadow'));

  const u = parseUsageRow({
    session_id: 'mvs_1',
    model: 'minimax/MiniMax-M3.1-Flash',
    ts: 3000,
    input_tokens: 100,
    cache_read_tokens: 400,
    cache_write_tokens: 50,
    output_tokens: 30,
    reasoning_tokens: 20,
    cost_usd: 0.0012,
  });
  assert.equal(u.provider, 'minimax');
  assert.equal(u.model, 'MiniMax-M3.1-Flash');
  assert.equal(u.tokensIn, 550);
  assert.equal(u.tokensOut, 50);
  assert.equal(u.cacheRead, 400);

  const now = 1_800_000_000_000;
  assert.equal(statusFromMcode({ installed: false, now }).status, 'offline');
  assert.equal(statusFromMcode({
    installed: true,
    procs: [{ pid: 123 }],
    latestSession: { status: 'running', workspace_dir: '/home/agent/mc', updated_at_ms: now - 5000 },
    queryState: { processing_started_at_ms: now - 5000, processing_finished_at_ms: null, updated_at_ms: now - 5000 },
    lastAssistant: { created_at_ms: now - 5000, lastTool: 'Bash', lastToolSummary: 'Bash: Run tests' },
    now,
  }).status, 'tool');
  assert.equal(statusFromMcode({
    installed: true,
    procs: [],
    latestSession: { status: 'idle', workspace_dir: '/home/agent/mc', updated_at_ms: now - 60_000 },
    queryState: { processing_started_at_ms: now - 70_000, processing_finished_at_ms: now - 60_000, updated_at_ms: now - 60_000 },
    now,
  }).status, 'idle');

  // Dispatcher supports max
  const eligibleMax = eligible(
    [{ id: 'm1', agentId: 'max', status: 'pending', approval: null, dispatchedAt: null, createdAt: 2000 }],
    { enabledAt: 1000, agents: { max: { id: 'max', harness: 'minimax-code', status: 'idle' } }, active: new Set(), startedToday: {} }
  );
  assert.deepEqual(eligibleMax.map((t) => t.id), ['m1']);
  assert.match(briefFor({ id: 'm1', agentId: 'max', title: 'Test max', priority: 'medium' }, { id: 'max', name: 'Max', harness: 'minimax-code' }), /AGENT_ID=max/);
});

test('headlessUnit finds the unit of a headless run', () => {
  // Rows from before harness records: Max ran as a user unit, Claude as a system unit.
  assert.deepEqual(headlessUnit('headless run mc-max-3dc06e28-69735'), { unit: 'mc-max-3dc06e28-69735', agent: 'max', system: false, user: null });
  assert.deepEqual(headlessUnit('headless run mc-claude-28f7f978-1234 (model claude-sonnet-5-5)'), { unit: 'mc-claude-28f7f978-1234', agent: 'claude', system: true, user: null });
  // Since: "as <user>" says which manager; agent ids may contain dashes.
  const me = require('node:os').userInfo().username;
  assert.deepEqual(headlessUnit(`headless run mc-ada-love-28f7f978-1 as ${me}`), { unit: 'mc-ada-love-28f7f978-1', agent: 'ada-love', system: false, user: me });
  assert.deepEqual(headlessUnit('headless run mc-claude-28f7f978-1 as zz-other (model x)'), { unit: 'mc-claude-28f7f978-1', agent: 'claude', system: true, user: 'zz-other' });
  assert.equal(headlessUnit('relay chat abc'), null);
  assert.equal(headlessUnit('run ended without completing (x)'), null);
});

const maxReport = require('../collectors/max-report');

test('parseMaxOutput reads the exec.result line or the raw failure text', () => {
  const ok = maxReport.parseMaxOutput('noise\n{"type":"exec.result","status":"succeeded","output":"Done.","durationMs":120000}\n');
  assert.equal(ok.status, 'succeeded');
  assert.equal(ok.output, 'Done.');
  const failed = maxReport.parseMaxOutput('{"type":"exec.result","status":"failed","error":{"message":"Request timed out."}}\nmcode exec failed: The run failed: Request timed out.');
  assert.equal(failed.status, 'failed');
  assert.equal(failed.error, 'Request timed out.');
  const raw = maxReport.parseMaxOutput('mcode exec failed: --model must use provider/model');
  assert.equal(raw.status, 'failed');
  assert.match(raw.error, /--model must use/);
  assert.equal(maxReport.parseMaxOutput('').status, 'no output');
});

test('artifactsFrom keeps PRs first and drops query strings and credentials', () => {
  const a = maxReport.artifactsFrom('See https://github.com/o/r/pull/42). Also https://x.example.org/a?token=abc and https://user:pw@h.example/x and https://github.com/o/r/pull/42 again', 'https://app.example.org.');
  assert.deepEqual(a, ['https://github.com/o/r/pull/42', 'https://x.example.org/a', 'https://app.example.org']);
  assert.ok(!a.some((u) => /token|pw@/.test(u)));
});

test('buildReport covers completed and failed runs', () => {
  const task = { id: '5335edad-b726', title: 'Strata 4/4', status: 'completed', result: null };
  const out = 'Strata is live.\n\n## Open items\n\n- strata PR #3 needs a merge\n\n## Deliverables\n\n- PR: https://github.com/o/strata/pull/3';
  const ok = maxReport.buildReport(task, { status: 'succeeded', output: out, error: null, durationMs: 900000 });
  assert.equal(ok.ok, true);
  assert.match(ok.title, /Max finished: Strata 4\/4/);
  assert.match(ok.description, /Outcome:\*\* completed \(15 min\)/);
  assert.match(ok.description, /Summary:\*\* Strata is live\./);
  assert.match(ok.description, /https:\/\/github\.com\/o\/strata\/pull\/3/);
  assert.match(ok.description, /strata PR #3 needs a merge/);
  assert.doesNotMatch(ok.description, /Deliverables|PR: https/);

  const bad = maxReport.buildReport({ ...task, status: 'failed', result: 'Blocked: token is read-only (api_key=abcdef123456)' }, { status: 'failed', output: '', error: 'Request timed out.' });
  assert.equal(bad.ok, false);
  assert.equal(bad.severity, 'warn');
  assert.match(bad.title, /did not finish/);
  assert.match(bad.description, /task marked failed/);
  assert.match(bad.description, /Request timed out\./);
  assert.match(bad.description, /api_key=\[redacted\]/);

  const left = maxReport.buildReport({ ...task, status: 'active' }, { status: 'no output', output: '', error: null });
  assert.match(left.description, /run ended, task left active/);
  assert.match(left.description, /none reported/);
});

test('dueReports reports each ended Max run once', () => {
  const now = 10_000_000;
  const base = { agentId: 'max', status: 'active', dispatchedAt: now - 60000, completedAt: null };
  const tasks = [
    { ...base, id: 'running', dispatchInfo: 'headless run mc-max-aaaa-1' },
    { ...base, id: 'ended', dispatchInfo: 'headless run mc-max-bbbb-2' },
    { ...base, id: 'crashed', dispatchInfo: 'run ended without completing (status failed)' },
    { ...base, id: 'nolaunch', dispatchInfo: 'launch failed: boom' },
    { ...base, id: 'launching', dispatchInfo: null },
    { ...base, id: 'done-long-ago', status: 'completed', completedAt: now - 6 * 60000, dispatchInfo: 'headless run mc-max-cccc-3' },
    { ...base, id: 'flaky', dispatchInfo: 'headless run mc-max-dddd-4' },
    { ...base, id: 'already', dispatchInfo: 'run ended without completing (x)' },
    { ...base, id: 'old', dispatchedAt: 10, dispatchInfo: 'run ended without completing (x)' },
    { ...base, id: 'claude', agentId: 'claude', dispatchInfo: 'run ended without completing (x)' },
  ];
  const states = { 'mc-max-aaaa-1': 'active', 'mc-max-bbbb-2': 'inactive', 'mc-max-cccc-3': 'active', 'mc-max-dddd-4': 'unknown' };
  const due = maxReport.dueReports(tasks, { since: 1000, reported: { already: 1 }, unitState: (u) => states[u], now, headlessUnit });
  assert.deepEqual(due.map((t) => t.id), ['ended', 'crashed', 'nolaunch', 'done-long-ago']);
});

test('max report state and chat log round-trip through the API', async () => {
  const mc = new McDb(fakeApi());
  const s = await maxReport.loadState(mc, 500);
  assert.equal(s.since, 500);
  const week = 7 * 24 * 3600 * 1000;
  s.reported.x = week + 500;
  s.reported.stale = 1;
  await maxReport.saveState(mc, s, week + 1000);
  assert.deepEqual(Object.keys((await maxReport.loadState(mc, 900)).reported), ['x']);
  const chatId = await maxReport.logChat(mc, { title: 'Max finished: t', description: 'd' }, 700);
  const m = mc.api.chats.find((c) => c.id === chatId);
  assert.equal(m.sender, 'max');
  assert.match(m.content, /Max finished: t\n\nd/);
});

test('watchdog: one failed pass to Mission Control does not alert; a minute of failures does', () => {
  const { watchdogConditions } = require('../watchdog');
  const { recoveredMessage } = require('../lib/alerts');
  const t0 = 1_800_000_000_000;
  const err = Object.assign(new Error('fetch failed'), { code: 'UND_ERR_CONNECT_TIMEOUT' });
  const pass = (s, dt, ok) => step(s, watchdogConditions(t0 + dt, ok ? { heartbeat: t0 + dt - 5000 } : { error: err }), [], t0 + dt);

  // A blip: one failed pass, healthy a minute later -> nothing posted, no leftover incident.
  const blip = {};
  assert.deepEqual(pass(blip, 0, false), { open: [], recovered: [] });
  assert.deepEqual(pass(blip, 60_000, true), { open: [], recovered: [] });
  assert.deepEqual(blip.incidents, {});

  // Sustained: failing passes open the incident once failures have held for 60 s.
  const s = {};
  assert.deepEqual(pass(s, 0, false).open, []);
  assert.deepEqual(pass(s, 30_000, false).open, []);
  assert.deepEqual(pass(s, 60_000, false).open, ['watcher']);
  assert.match(s.incidents.watcher.title, /Mission Control unreachable/);
  s.incidents.watcher.alertedAt = t0 + 60_000;
  assert.deepEqual(pass(s, 120_000, false), { open: [], recovered: [] });
  // First healthy pass a minute after the last failure sends the recovered message.
  assert.deepEqual(pass(s, 180_000, true), { open: [], recovered: ['watcher'] });
  assert.match(recoveredMessage(s.incidents.watcher, t0 + 180_000).title, /^Recovered: .*unreachable/);
});

test('watchdog: a stale heartbeat still alerts on the first pass', () => {
  const { watchdogConditions } = require('../watchdog');
  const now = 1_800_000_000_000;
  assert.deepEqual(step({}, watchdogConditions(now, { heartbeat: now - 3 * 60_000 }), [], now).open, ['watcher']);
  assert.deepEqual(watchdogConditions(now, { heartbeat: now - 30_000 }), []);
});

test('alerts: opening and closing one is written to the activity log, also without Discord', async () => {
  const { AlertsCollector } = require('../collectors/alerts');
  const saved = [];
  let agents = [];
  const mc = {
    query: async (what) => (what === 'agents' ? agents : []),
    exec: async (ops) => { saved.push(...ops.filter((o) => o.op === 'addEvents').flatMap((o) => o.args.events)); },
    heartbeat() {},
  };
  const c = new AlertsCollector(mc, () => {}, async () => ({ ok: false, skipped: true }));
  const gateway = (status) => [{ id: 'nova', name: 'Nova', harness: 'openclaw', source: 'observed', observedAt: Date.now(), status, lastError: 'all models failed' }];
  agents = gateway('error');
  await c.pass();
  await c.pass();
  assert.deepEqual(saved.map((e) => [e.agentId, e.kind, e.severity, e.detail]), [['watcher', 'alert', 'error', 'Agent error: nova. all models failed']], 'once');
  agents = gateway('idle');
  c.state.incidents['error:nova'].lastTrue -= 2 * 60 * 1000;
  await c.pass();
  assert.deepEqual(saved.slice(1).map((e) => [e.kind, e.severity, e.detail]), [['recovered', 'info', 'Agent error: nova']]);
  await new AlertsCollector(mc, () => {}, async () => ({ ok: false, error: 'http-500' })).pass();
  assert.equal(saved.length, 2, 'nothing new');
  for (const e of saved) assert.equal(eventCondition(e), null, 'its own lines never raise an alert');
  c.state.incidents['error:nova'] = { type: 'state', title: 'Agent error: nova', severity: 'error', since: 0, lastTrue: 0, alertedAt: 1, muted: true };
  await c.pass();
  assert.equal(saved[2].kind, 'recovered', 'also one that was too many for Discord');
});

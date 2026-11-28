'use strict';
// Alert rules and debouncing (docs/WATCHER_CONTRACT.md, "Alerts"). Pure: no I/O, unit-tested.
//
// Two kinds of rules:
//   - state rules look at the current AgentState / Collector rows ("agent is stuck").
//     They open after the condition has held for `forMs` and recover once it has been
//     false for `clearMs`.
//   - event rules look at new AgentEvent rows ("HTTP 429", "guard"). The first hit opens
//     the incident; it recovers after `quietMs` without another hit.
// One message per incident, then one "recovered" message. Conditions that clear before
// they were alerted are dropped silently.

const MIN = 60 * 1000;
const BUSY = new Set(['thinking', 'tool', 'waiting', 'stuck']);
const LONG_TURN_MS = Number(process.env.ALERT_LONG_TURN_MIN || 30) * MIN;
const STALE_MS = 60 * 1000;
// Collectors that heartbeat less often than every pass (host every 30 s, projects every 5 min).
const COLLECTOR_STALE_MS = { host: 2 * MIN, projects: 12 * MIN, limits: 3 * MIN };
const collectorStaleMs = (id) => COLLECTOR_STALE_MS[id] || STALE_MS;

// State rules: snapshot -> [{ key, title, detail, severity, forMs, clearMs }]
function stateConditions({ agents = [], collectors = [], self = 'alerts' }, now) {
  const out = [];
  const add = (c) => out.push({ clearMs: MIN, ...c });
  for (const a of agents) {
    // A card nobody refreshed is the collector's problem (reported below), not the agent's.
    if (a.source !== 'observed' || !a.observedAt || now - a.observedAt > STALE_MS) continue;
    const where = [a.currentTask && `task: ${a.currentTask}`, a.sessionKey && `session: ${a.sessionKey}`].filter(Boolean).join(', ');
    const reason = [a.statusReason, where].filter(Boolean).join('; ');
    if (a.status === 'stuck') {
      add({ key: `stuck:${a.id}`, title: `Stuck turn: ${a.id}`, detail: reason || 'turn in flight with no activity for over 5 min', severity: 'warn', forMs: MIN });
    }
    // Long turns: only OpenClaw. Claude and Agy sessions with the owner legitimately run for hours.
    const isOpenClaw = a.harness === 'openclaw' || a.runtime === 'openclaw';
    if (isOpenClaw && BUSY.has(a.status)) {
      add({ key: `long:${a.id}`, title: `Long turn: ${a.id}`, detail: `busy for over ${Math.round(LONG_TURN_MS / MIN)} min${reason ? `; ${reason}` : ''}`, severity: 'warn', forMs: LONG_TURN_MS });
    }
    // Errors: OpenClaw only (all models failed, lock timeout, run failure). Agy marks every
    // failed tool step as error, which is routine and would be noise.
    if (isOpenClaw && (a.status === 'error' || a.status === 'timed_out')) {
      add({ key: `error:${a.id}`, title: `${a.status === 'timed_out' ? 'Turn timed out' : 'Agent error'}: ${a.id}`, detail: a.lastError || a.statusReason || a.status, severity: 'error', forMs: 0 });
    }
    if (isOpenClaw && a.status === 'offline') {
      add({ key: 'gateway:down', title: 'OpenClaw gateway down', detail: `${a.statusReason || 'gateway not active'}; ${a.name || a.id} can't answer`, severity: 'error', forMs: MIN });
    }
    if (isOpenClaw && a.status === 'degraded') {
      add({ key: 'gateway:degraded', title: 'OpenClaw gateway degraded', detail: a.statusReason || 'gateway unhealthy', severity: 'warn', forMs: 2 * MIN });
    }
  }
  for (const c of collectors) {
    if (c.id === self) continue;
    const age = now - (c.observedAt || 0);
    if (age > collectorStaleMs(c.id)) {
      add({ key: `collector:${c.id}`, title: `Collector down: ${c.id}`, detail: `no heartbeat for ${Math.round(age / 1000)} s; its cards in Mission Control are stale`, severity: 'error', forMs: MIN });
    } else if (c.status === 'error') {
      add({ key: `collector:${c.id}`, title: `Collector failing: ${c.id}`, detail: c.detail || 'error', severity: 'error', forMs: 2 * MIN });
    } else if (c.status === 'degraded' && c.id === 'claude-code') {
      add({ key: `collector:${c.id}`, title: 'Collector degraded: claude-code', detail: c.detail || 'exporter output missing or stale', severity: 'warn', forMs: 5 * MIN });
    }
    if (c.id === 'host') {
      const m = /bitwarden (locked|unauthenticated|unknown)/.exec(c.detail || '');
      if (m) add({ key: 'secrets:bitwarden', title: `Bitwarden ${m[1]}: secrets won't resolve`, detail: 'SecretRefs (provider keys, Discord token) fail until the vault is unlocked', severity: 'error', forMs: m[1] === 'unknown' ? 10 * MIN : 0 });
    }
  }
  return out;
}

// Event rules: one AgentEvent row -> { key, title, detail, severity, quietMs } or null.
function eventCondition(e) {
  const d = e.detail || '';
  const quietMs = 30 * MIN;
  if (e.kind === 'guard') {
    return { key: 'guard', title: 'Blocked a forbidden launch', detail: d || 'an OpenClaw agent tried to start Claude Code or Antigravity', severity: 'error', quietMs };
  }
  const quota = (e.kind === 'model_call' && /HTTP (429|402)\b/.test(d)) ||
    (e.kind === 'error' && /usage limit|quota|rate.?limit/i.test(d)) ||
    (e.kind === 'failover' && /\((billing|rate_limit|quota|usage_limit)\)/.test(d));
  if (quota) {
    const provider = (e.model || '').split('/')[0] || 'provider';
    return { key: `quota:${e.agentId}:${provider}`, title: `Quota / rate limit: ${provider} (${e.agentId})`, detail: d, severity: 'error', quietMs };
  }
  // An auth profile entering cooldown (the "ended" event is info and doesn't alert).
  if (e.kind === 'cooldown' && e.severity === 'warn') {
    const provider = (/^(\S+) profile /.exec(d) || [])[1] || 'provider';
    return { key: `quota:${e.agentId}:${provider}`, title: `Quota / rate limit: ${provider} (${e.agentId})`, detail: d, severity: 'warn', quietMs };
  }
  if (e.kind === 'error' && /credential|secret|SecretRef|unresolved/i.test(d)) {
    return { key: `secrets:${e.agentId}`, title: `Secret failure: ${e.agentId}`, detail: d, severity: 'error', quietMs };
  }
  return null;
}

function fmtDuration(ms) {
  const m = Math.round(ms / MIN);
  if (m < 1) return 'under a minute';
  if (m < 90) return `${m} min`;
  return `${(m / 60).toFixed(1)} h`;
}

// Advance the incident table. Mutates `state.incidents`; returns messages to post.
// state: { incidents: { [key]: { type, since, lastTrue, alertedAt, title, detail, severity, forMs, clearMs, quietMs, count } } }
function step(state, conds, events, now) {
  const inc = (state.incidents = state.incidents || {});
  const open = [];
  const recovered = [];
  const seen = new Set();

  for (const c of conds) {
    seen.add(c.key);
    const i = inc[c.key] || (inc[c.key] = { type: 'state', since: now, count: 0 });
    Object.assign(i, { lastTrue: now, title: c.title, detail: c.detail, severity: c.severity, forMs: c.forMs, clearMs: c.clearMs });
  }
  for (const e of events) {
    const c = eventCondition(e);
    if (!c) continue;
    const i = inc[c.key] || (inc[c.key] = { type: 'event', since: now, count: 0 });
    Object.assign(i, { lastTrue: now, title: c.title, detail: c.detail, severity: c.severity, quietMs: c.quietMs });
    i.count++;
  }
  for (const [key, i] of Object.entries(inc)) {
    // Not posted yet (or the last post failed): events open at once, states after their hold time.
    if (!i.alertedAt && (i.type === 'event' || (seen.has(key) && now - i.since >= (i.forMs || 0)))) {
      open.push(key);
      continue;
    }
    if (i.type === 'state' && !seen.has(key)) {
      if (!i.alertedAt) delete inc[key];
      else if (now - i.lastTrue >= (i.clearMs || MIN)) recovered.push(key);
    } else if (i.type === 'event' && now - i.lastTrue >= (i.quietMs || 30 * MIN)) {
      if (!i.alertedAt) delete inc[key];
      else recovered.push(key);
    }
  }
  return { open, recovered };
}

// Discord payloads for an open / recovered incident.
function openMessage(i) {
  return { title: i.title, severity: i.severity === 'error' ? 'error' : 'warn', description: i.detail || '' };
}

function recoveredMessage(i, now) {
  const what = i.type === 'event'
    ? `No new occurrence for ${fmtDuration(now - i.lastTrue)} (${i.count} in total).`
    : 'Condition cleared.';
  return { title: `Recovered: ${i.title}`, severity: 'success', description: `${what} Lasted about ${fmtDuration(i.lastTrue - i.since)}.` };
}

module.exports = { collectorStaleMs, stateConditions, eventCondition, step, openMessage, recoveredMessage, fmtDuration, LONG_TURN_MS };

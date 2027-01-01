'use strict';
// Writer for Mission Control's database. Since MC task bfe7213d the database is Postgres
// on the app host and the watcher reaches it only through the internal API
// (POST /api/watcher/batch and /api/watcher/query, server/src/lib/mc-api.js).
// Rules (docs/WATCHER_CONTRACT.md): never create agent rows, one batch per pass, redact first.
// Redaction stays here on the host, so raw agent text never leaves the agent host.

const { redact } = require('./redact');

const HOUR_MS = 3600 * 1000;
const KNOWN_REFRESH_MS = 5 * 60 * 1000;

const STATE_FIELDS = [
  'status', 'statusReason', 'currentTask', 'model', 'sessionKey', 'runId',
  'lastEventAt', 'lastError', 'runtime',
];
const REDACTED_FIELDS = new Set(['statusReason', 'currentTask', 'lastError']);
const ms = (v) => (v instanceof Date ? v.getTime() : v);

class McDb {
  // api: { call(route, body) } (server/src/lib/mc-client.js); injectable for tests.
  constructor(api = require('../../server/src/lib/mc-client')) {
    this.api = api;
    this.known = new Set();
    this.knownAt = 0;
    this.lastPrune = 0;
    this.queue = null; // when set, writes are queued and sent together by flush()
    this.pending = new Set(); // unqueued writes in flight
    this.elsewhere = new Map(); // agent id -> who really runs there, or null (observedElsewhere)
  }

  // Each detailed collector reports one harness as one agent. While that agent runs on another
  // harness, or another agent runs on this one, the dispatcher knows better (lib/presence.js).
  // rows: [{ id, standIn }]; a collector's status for these ids is dropped until the next call.
  observedElsewhere(rows) {
    this.elsewhere = new Map(rows.map((r) => [r.id, r.standIn || null]));
  }

  // Whose work an event or a model call is. Only Antigravity's collector never replays old
  // ones after a restart, so only its can change hands without being counted twice.
  workOf(id, runtime) {
    return (runtime === 'antigravity' && this.elsewhere.get(id)) || id;
  }

  // Load the known agent ids. Call once before the first pass; flush() refreshes them.
  async init() {
    const ids = await this.query('knownAgents');
    this.known = new Set(ids);
    this.knownAt = Date.now();
  }

  async query(name, params = {}) {
    const r = await this.api.call('watcher/query', { name, params });
    return r.result;
  }

  // Send write ops now (outside a pass's batch), e.g. from the dispatcher.
  async exec(ops) {
    if (!ops.length) return;
    await this.api.call('watcher/batch', { ops });
  }

  // Queue every write of one watcher pass and send them in a single batch.
  begin() {
    this.queue = [];
  }

  async flush() {
    const q = this.queue || [];
    this.queue = null;
    await Promise.allSettled([...this.pending]);
    if (q.length) await this.exec(q);
    if (Date.now() - this.knownAt > KNOWN_REFRESH_MS) await this.init().catch(() => {});
  }

  write(op, args) {
    if (this.queue) {
      this.queue.push({ op, args });
      return;
    }
    const p = this.exec([{ op, args }]).catch((err) => console.log(`[watcher] write ${op}: ${err.message}`));
    this.pending.add(p);
    p.finally(() => this.pending.delete(p));
  }

  knownAgent(id) {
    return this.known.has(id);
  }

  // Update the observed fields of an existing agent card. Unknown ids are ignored.
  updateAgent(id, fields, by = 'collector') {
    if (!this.known.has(id)) return false;
    if (by === 'collector' && this.elsewhere.has(id)) return false;
    const out = {};
    for (const k of STATE_FIELDS) {
      if (!(k in fields)) continue;
      let v = ms(fields[k]);
      if (typeof v === 'string' && REDACTED_FIELDS.has(k)) v = redact(v);
      out[k] = v === undefined ? null : v;
    }
    this.write('updateAgent', { id, fields: out, observedAt: Date.now() });
    return true;
  }

  addEvents(events) {
    const rows = [];
    for (const e of events) {
      if (!this.known.has(e.agentId)) continue;
      rows.push({
        agentId: this.workOf(e.agentId, e.runtime), ts: ms(e.ts) || Date.now(), runtime: e.runtime, kind: e.kind, severity: e.severity || 'info',
        detail: e.detail ? redact(e.detail) : null,
        tool: e.tool ? redact(e.tool, 80) : null,
        model: e.model ? redact(e.model, 80) : null,
        sessionKey: e.sessionKey || null, runId: e.runId || null,
        tokensIn: Number.isFinite(e.tokensIn) ? e.tokensIn : null,
        tokensOut: Number.isFinite(e.tokensOut) ? e.tokensOut : null,
      });
    }
    if (rows.length) this.write('addEvents', { events: rows });
    return rows.length;
  }

  heartbeat(id, status = 'ok', detail = null, version = null) {
    this.write('heartbeat', { id, status, detail: detail ? redact(detail) : null, version, observedAt: Date.now() });
  }

  // Upsert one DataStore key with a JSON value (the website reads it via Prisma).
  saveData(key, value) {
    this.write('saveData', { key, value });
  }

  // Replace the Project table's contents with the latest scan (one row per folder).
  saveProjects(rows) {
    const clean = rows.map((r) => {
      const v = { ...r };
      for (const f of ['description', 'lastCommitSubject', 'status']) if (v[f]) v[f] = redact(v[f], f === 'description' ? 400 : 200);
      for (const f of ['lastCommitAt', 'lastPushAt']) v[f] = ms(v[f]) ?? null;
      for (const f of ['hasGit', 'repoPrivate']) if (typeof v[f] === 'number') v[f] = Boolean(v[f]);
      if (v.hasGit === undefined || v.hasGit === null) v.hasGit = false;
      return v;
    });
    this.write('saveProjects', { rows: clean });
  }

  // Add model usage to its hourly bucket (UsageHourly). u: { agentId, runtime, provider,
  // model, ts, calls, errors, limited, tokensIn, tokensOut, cacheRead, costUsd }; counters default to 0.
  recordUsage(u) {
    if (!this.known.has(u.agentId)) return false;
    const n = (v) => (Number.isFinite(v) && v > 0 ? v : 0);
    const ts = ms(u.ts) || Date.now();
    this.write('recordUsage', {
      u: {
        agentId: this.workOf(u.agentId, u.runtime), runtime: u.runtime,
        provider: redact(u.provider || 'unknown', 60), model: redact(u.model || 'unknown', 80),
        ts: Math.floor(ts / HOUR_MS) * HOUR_MS,
        calls: Math.round(n(u.calls)), errors: Math.round(n(u.errors)), limited: Math.round(n(u.limited)),
        tokensIn: Math.round(n(u.tokensIn)), tokensOut: Math.round(n(u.tokensOut)), cacheRead: Math.round(n(u.cacheRead)),
        costUsd: n(u.costUsd),
      },
    });
    return true;
  }

  // Replace one agent's auth profiles (AuthProfile) with the latest listing.
  saveAuthProfiles(agentId, runtime, profiles) {
    if (!this.known.has(agentId)) return;
    this.write('saveAuthProfiles', {
      agentId, runtime,
      profiles: profiles.map((p) => ({
        provider: redact(p.provider || 'unknown', 60), profileId: redact(p.profileId, 80),
        type: p.type ? redact(p.type, 40) : null,
        cooldownUntil: p.cooldownUntil || null, cooldownReason: p.cooldownReason ? redact(p.cooldownReason, 80) : null,
        disabledUntil: p.disabledUntil || null, disabledReason: p.disabledReason ? redact(p.disabledReason, 80) : null,
      })),
    });
  }

  // Keep AgentEvent within 14 days and 10k rows, UsageHourly 90 days. At most hourly.
  async prune() {
    const now = Date.now();
    if (now - this.lastPrune < HOUR_MS) return;
    this.lastPrune = now;
    await this.exec([{ op: 'prune', args: {} }]);
  }

  close() {}
}

module.exports = { McDb };

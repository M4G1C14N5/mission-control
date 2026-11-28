'use strict';
// OpenClaw collector: reports under whichever agent record has harness 'openclaw' (none = skip),
// or the MC_OPENCLAW_AGENTS mapping when explicitly configured.
// Sources (docs/WATCHER_CONTRACT.md, appendix section 4): the gateway journal (live) and the agent
// SQLite databases (read-only). Stores tool names and short labels, never content.

const { spawn, spawnSync } = require('node:child_process');
const readline = require('node:readline');
const { DatabaseSync } = require('node:sqlite');
const zlib = require('node:zlib');
const fs = require('node:fs');
const path = require('node:path');

const cfg = require('../../server/src/lib/mc-config');
const { agentIdFor } = require('../lib/agent-ids');
const HOME = require('node:os').homedir();
// OpenClaw agent id -> Mission Control agent id, from MC_OPENCLAW_AGENTS
// ("main=<id>,epsilon": an entry without "=" keeps the same id).
function parseAgentMap(spec) {
  const out = {};
  for (const e of String(spec || '').split(',').map((x) => x.trim()).filter(Boolean)) {
    const [oc, mcId] = e.split('=').map((x) => x.trim());
    if (oc) out[oc] = mcId || oc;
  }
  return out;
}

function configuredAgents() {
  const spec = cfg.get('MC_OPENCLAW_AGENTS', '');
  return spec ? parseAgentMap(spec) : null;
}

const STICKY_MS = 10 * 60 * 1000;
const STUCK_MS = 5 * 60 * 1000;
const ACTIVE_MS = 60 * 1000;
const RUN_MAX_MS = 2 * 3600 * 1000;
const AUTH_EVERY_MS = 15 * 1000;

function agentFromSessionKey(key, map = configuredAgents() || parseAgentMap('main')) {
  const m = /^agent:([^:]+):/.exec(key || '');
  return m && map ? map[m[1]] || null : null;
}

// Parse one gateway log message into a normalized record (or null). Pure; unit-tested.
function parseGatewayLine(msg) {
  let m;
  if ((m = /\[trace:embedded-run\] prep stages: runId=(\S+) sessionId=(\S+)/.exec(msg))) {
    return { type: 'run_start', runId: m[1], sessionId: m[2] };
  }
  // Relay / API turns (openclaw agent): start and end lines.
  if ((m = /\[ws\] \S+ res \S+ agent \d+ms runId=(\S+)/.exec(msg))) {
    return { type: 'run_start', runId: m[1], sessionId: null };
  }
  if ((m = /\[agent\] run (\S+) ended with stopReason=(\S+)/.exec(msg))) {
    const ok = /^(stop|end_turn|completed?)$/.test(m[2]);
    return { type: 'run_end', runId: m[1], isError: !ok, model: null, error: ok ? null : `stopReason=${m[2]}` };
  }
  if ((m = /agent turn milestone runId=(\S+) sessionId=(\S+) sessionKey=(\S+)/.exec(msg))) {
    return { type: 'run_session', runId: m[1], sessionId: m[2], sessionKey: m[3] };
  }
  if ((m = /embedded run agent end: runId=(\S+) isError=(true|false) model=(\S+) provider=(\S+)(?: error=(.*))?/.exec(msg))) {
    return { type: 'run_end', runId: m[1], isError: m[2] === 'true', model: `${m[4]}/${m[3]}`, error: m[5] || null };
  }
  if ((m = /lane task error: lane=session:\S+ durationMs=(\d+) error="([^"]*)" errorName=(\S+).*?sessionKey=(\S+) runId=(\S+)/.exec(msg))) {
    return { type: 'run_failed', durationMs: +m[1], error: m[2], errorName: m[3], sessionKey: m[4], runId: m[5] };
  }
  if ((m = /\[model-fetch\] response provider=(\S+) .*?model=(\S+) status=(\d+)/.exec(msg))) {
    return { type: 'model_call', provider: m[1], modelId: m[2], model: `${m[1]}/${m[2]}`, status: +m[3] };
  }
  if ((m = /model fallback decision: decision=(candidate_failed|fallback_model|skip_candidate) requested=(\S+) candidate=(\S+) reason=(\S+)/.exec(msg))) {
    return { type: 'failover', decision: m[1], requested: m[2], candidate: m[3], reason: m[4] };
  }
  if (/usage limit has been reached/i.test(msg)) return { type: 'quota', detail: 'provider usage limit reached' };
  if (/not materialized by the active runtime|is configured but unavailable/.test(msg)) {
    return { type: 'secret', detail: 'a configured credential is unavailable in the running gateway' };
  }
  if (/\[gateway\] received SIG(TERM|USR2)/.test(msg)) return { type: 'gateway', state: 'stopping', detail: 'gateway received a stop/restart signal' };
  if (/\[gateway\] draining active work before stop/.test(msg)) return { type: 'gateway', state: 'draining', detail: 'gateway draining active work before stop' };
  if (/\[shutdown\] completed/.test(msg)) return { type: 'gateway', state: 'stopped', detail: 'gateway shut down' };
  if (/\[gateway\] starting\.\.\./.test(msg)) return { type: 'gateway', state: 'starting', detail: 'gateway starting' };
  if (/\[gateway\] starting channels and sidecars/.test(msg)) return { type: 'gateway', state: 'ready', detail: 'gateway up' };
  if ((m = /\[reload\] config hot reload applied \(([^)]*)\)/.exec(msg))) return { type: 'config', detail: `config reloaded: ${m[1]}` };
  if (/\[discord\].*ingress.*stalled/.test(msg)) return { type: 'channel', severity: 'warn', detail: 'Discord message handling stalled' };
  if (/\[discord\] \[default\] starting provider/.test(msg)) return { type: 'channel', severity: 'info', detail: 'Discord channel starting' };
  return null;
}

// Token usage of one assistant transcript message, or null. Pure; unit-tested.
// OpenClaw stores { input, output, cacheRead, cacheWrite, cost: { total } } per response.
function usageFromMessage(msg) {
  const u = msg && msg.role === 'assistant' ? msg.usage : null;
  if (!u || typeof u !== 'object') return null;
  const num = (v) => (Number.isFinite(v) && v > 0 ? v : 0);
  const cacheRead = num(u.cacheRead);
  const tokensIn = num(u.input) + cacheRead + num(u.cacheWrite);
  const tokensOut = num(u.output);
  if (!tokensIn && !tokensOut) return null;
  return {
    provider: msg.provider || 'unknown',
    model: msg.model || msg.responseModel || 'unknown',
    tokensIn, tokensOut, cacheRead,
    costUsd: u.cost && Number.isFinite(u.cost.total) ? u.cost.total : 0,
  };
}

// Auth profiles and their cooldowns from an agent DB's auth_profile_store / auth_profile_state
// (the data behind `openclaw models auth list`) -> [{ profileId, provider, type, cooldownUntil,
// cooldownReason, disabledUntil, disabledReason }], times in epoch ms. Only ids, types and
// providers are read from the store, never key references. Pure; unit-tested.
function profilesFromState(store, state) {
  const t = (v) => {
    const ms = typeof v === 'number' ? v : v ? Date.parse(v) : NaN;
    return Number.isFinite(ms) && ms > 0 ? ms : null;
  };
  const defs = (store && store.profiles) || {};
  const stats = (state && state.usageStats) || {};
  const ids = [...new Set([...Object.keys(defs), ...Object.keys(stats)])].sort();
  return ids.map((id) => {
    const d = defs[id] || {};
    const u = stats[id] || {};
    return {
      profileId: id,
      provider: typeof d.provider === 'string' ? d.provider : id.split(':')[0],
      type: typeof d.type === 'string' ? d.type : null,
      cooldownUntil: t(u.cooldownUntil),
      cooldownReason: typeof u.cooldownReason === 'string' ? u.cooldownReason : null,
      disabledUntil: t(u.disabledUntil),
      disabledReason: typeof u.disabledReason === 'string' ? u.disabledReason : null,
    };
  });
}

// Is the profile unusable right now? -> { until, reason } or null.
function profileBlock(p, now) {
  if (p.disabledUntil && p.disabledUntil > now) return { until: p.disabledUntil, reason: `disabled: ${p.disabledReason || 'unknown'}` };
  if (p.cooldownUntil && p.cooldownUntil > now) return { until: p.cooldownUntil, reason: p.cooldownReason || 'cooldown' };
  return null;
}

// Read-only view of one agent database's transcript events.
class AgentDb {
  constructor(id) {
    this.id = id;
    this.file = path.join(HOME, '.openclaw/agents', id, 'agent/openclaw-agent.sqlite');
    this.db = null;
    this.lastSeq = new Map(); // sessionId -> last seq seen
  }

  open() {
    if (this.db) return true;
    if (!fs.existsSync(this.file)) return false;
    this.db = new DatabaseSync(this.file, { readOnly: true });
    this.db.exec('PRAGMA busy_timeout = 1000');
    return true;
  }

  // Raw auth profile store and state (JSON objects), or null if this DB has none.
  authState() {
    if (!this.open()) return null;
    const get = (sql) => {
      const r = this.db.prepare(sql).get();
      return r ? JSON.parse(r.j) : null;
    };
    const store = get("SELECT store_json AS j FROM auth_profile_store WHERE store_key = 'primary'");
    const state = get("SELECT state_json AS j FROM auth_profile_state WHERE state_key = 'primary'");
    return store || state ? { store, state } : null;
  }

  sessions() {
    return this.db.prepare('SELECT session_key AS key, current_session_id AS sid FROM session_nodes').all();
  }

  // New transcript rows since the last poll. The first poll only records positions,
  // so a restart doesn't replay history into the event feed.
  poll(first) {
    const out = { lastEventAt: 0, latest: null, tools: [], starts: [], usage: [], sessionKeyBySid: new Map() };
    if (!this.open()) return out;
    for (const { key, sid } of this.sessions()) {
      out.sessionKeyBySid.set(sid, key);
      const top = this.db.prepare('SELECT MAX(seq) AS seq FROM transcript_events WHERE session_id = ?').get(sid);
      if (!top || top.seq === null) continue;
      const last = this.lastSeq.get(sid);
      const from = first || last === undefined ? top.seq : last + 1;
      const rows = this.db.prepare(
        'SELECT seq, created_at AS ts, event_json AS j, event_zstd AS z FROM transcript_events WHERE session_id = ? AND seq >= ? ORDER BY seq LIMIT 500'
      ).all(sid, from);
      this.lastSeq.set(sid, top.seq);
      for (const r of rows) {
        if (r.ts > out.lastEventAt) out.lastEventAt = r.ts;
        let ev;
        try {
          ev = JSON.parse(r.j !== null ? r.j : zlib.zstdDecompressSync(r.z).toString('utf8'));
        } catch {
          continue;
        }
        const msg = ev.message || ev;
        const role = msg.role;
        let kind = role || ev.type || 'event';
        let tool = null;
        let label = null;
        // A new user message (a person, a relay, or a system notice) starts a turn.
        if (role === 'user' && !first) out.starts.push({ ts: r.ts, sessionKey: key });
        if (!first) {
          const u = usageFromMessage(msg);
          if (u) out.usage.push({ ts: r.ts, ...u });
        }
        if (role === 'assistant' && Array.isArray(msg.content)) {
          const call = msg.content.find((p) => p && (p.type === 'toolCall' || p.type === 'tool_use'));
          kind = 'reply'; // assistant text with no tool call ends a turn
          if (call) {
            kind = 'tool';
            tool = call.name || 'tool';
            const args = call.arguments || call.input || {};
            label = args.title || args.description || null;
            if (!first) out.tools.push({ ts: r.ts, sessionKey: key, tool, label });
          }
        }
        if (!out.latest || r.ts >= out.latest.ts) out.latest = { ts: r.ts, kind, tool, label, sessionKey: key };
      }
    }
    return out;
  }
}

class OpenClawCollector {
  constructor(mc, log) {
    this.mc = mc;
    this.log = log;
    this.dbs = new Map(); // ocId -> AgentDb
    this.runs = new Map(); // runId -> { agent, sessionKey, start, end }
    this.sidToKey = new Map();
    this.sticky = new Map(); // agent -> { until, reason }
    this.latest = new Map(); // agent -> latest transcript event
    this.lastEventAt = new Map();
    this.gatewayPhase = null; // draining | stopping | null
    this.pending = [];
    this.first = true;
    this.followers = [];
    this.usage = []; // usage from journal lines, written on the next pass
    this.auth = new Map(); // OpenClaw agent id -> { at, blocked: Map(profileId -> { until, reason, provider }) }
  }

  // The active OpenClaw agent id -> MC agent id map. Reports under whichever agent record
  // has harness 'openclaw' (none = skip), plus any explicit MC_OPENCLAW_AGENTS mapping.
  agentMap() {
    const recordId = agentIdFor(this.mc, 'openclaw', null, null);
    const explicit = configuredAgents();
    if (explicit) {
      const out = { ...explicit };
      if (recordId && (!out.main || !this.mc || !this.mc.knownAgent || !this.mc.knownAgent(out.main))) {
        out.main = recordId;
      }
      return out;
    }
    return recordId ? { main: recordId } : {};
  }

  primaryAgent() {
    const map = this.agentMap();
    return map.main || Object.values(map)[0] || null;
  }

  dbFor(ocId) {
    let adb = this.dbs.get(ocId);
    if (!adb) {
      adb = new AgentDb(ocId);
      this.dbs.set(ocId, adb);
    }
    return adb;
  }

  start() {
    // Prime the agent-ids cache before journal lines arrive.
    agentIdFor(this.mc, 'openclaw', null, null);
    // Replay the last 30 minutes so in-flight runs are known, then follow.
    this.follow(['--user', '-u', 'openclaw-gateway', '-o', 'json', '-f', '--since', '-30min'], (msg, ts, replay) => this.onLine(msg, ts, replay));
    // Forbidden-launch guard entries (openclaw-guard stubs log via logger).
    this.follow(['-t', 'openclaw-guard', '-o', 'json', '-f', '--since', '-10min'], (msg, ts, replay) => {
      if (replay) return;
      const agentId = this.primaryAgent();
      if (agentId) this.pending.push({ agentId, ts, runtime: 'openclaw', kind: 'guard', severity: 'error', detail: msg });
    });
  }

  follow(args, onMessage) {
    const child = spawn('journalctl', args, { stdio: ['ignore', 'pipe', 'ignore'] });
    this.followers.push(child);
    const startedAt = Date.now();
    readline.createInterface({ input: child.stdout }).on('line', (line) => {
      try {
        const j = JSON.parse(line);
        const ts = Math.floor(Number(j.__REALTIME_TIMESTAMP) / 1000) || Date.now();
        const msg = typeof j.MESSAGE === 'string' ? j.MESSAGE : '';
        onMessage(msg, ts, ts < startedAt - 1000);
      } catch {
        /* ignore malformed lines */
      }
    });
    child.on('exit', (code) => {
      if (this.stopped) return;
      this.log(`journalctl ${args.slice(0, 4).join(' ')} exited (${code}); restarting in 10s`);
      // On restart only pick up the last minute, so history isn't replayed twice.
      const again = args.map((a, i) => (args[i - 1] === '--since' ? '-1min' : a));
      setTimeout(() => this.follow(again, onMessage), 10000);
    });
  }

  agentForRun(runId, sessionKey) {
    const run = this.runs.get(runId);
    return agentFromSessionKey(sessionKey, this.agentMap()) || (run && run.agent) || this.primaryAgent();
  }

  // replay = line from before the watcher started: rebuild state, don't re-emit events.
  onLine(msg, ts, replay = false) {
    const rec = parseGatewayLine(msg);
    if (!rec) return;
    const map = this.agentMap();
    const primary = this.primaryAgent();
    const ev = (agentId, kind, severity, detail, extra = {}) => {
      if (!replay && agentId) this.pending.push({ agentId, ts, runtime: 'openclaw', kind, severity, detail, ...extra });
    };
    switch (rec.type) {
      case 'run_start': {
        const key = this.sidToKey.get(rec.sessionId) || null;
        const agent = agentFromSessionKey(key, map) || primary;
        // State only: turn starts are recorded from the transcript (not every path logs this line).
        this.runs.set(rec.runId, { agent, sessionKey: key, start: ts, end: null });
        break;
      }
      case 'run_session': {
        const run = this.runs.get(rec.runId) || { start: ts, end: null };
        run.sessionKey = rec.sessionKey;
        run.agent = agentFromSessionKey(rec.sessionKey, map) || primary;
        this.runs.set(rec.runId, run);
        this.sidToKey.set(rec.sessionId, rec.sessionKey);
        break;
      }
      case 'run_end': {
        const run = this.runs.get(rec.runId);
        const agent = (run && run.agent) || primary;
        if (run) run.end = ts;
        ev(agent, 'run_end', rec.isError ? 'error' : 'info', rec.isError ? `run failed: ${rec.error || 'error'}` : 'run finished',
          { runId: rec.runId, model: rec.model || undefined, sessionKey: run && run.sessionKey });
        if (rec.isError && agent) this.sticky.set(agent, { until: ts + STICKY_MS, reason: rec.error || 'run failed', status: 'error' });
        break;
      }
      case 'run_failed': {
        const agent = this.agentForRun(rec.runId, rec.sessionKey);
        const run = this.runs.get(rec.runId);
        if (run) run.end = ts;
        const restart = /restart/i.test(rec.error) || rec.errorName === 'AbortError';
        ev(agent, 'run_end', restart ? 'warn' : 'error', `run ended: ${rec.error} (${Math.round(rec.durationMs / 60000)} min)`,
          { runId: rec.runId, sessionKey: rec.sessionKey });
        if (!restart && agent) this.sticky.set(agent, { until: ts + STICKY_MS, reason: rec.error, status: 'error' });
        break;
      }
      case 'model_call':
        // Every response counts toward usage (tokens come from the transcripts). The gateway
        // line names no agent; attribute to the primary OpenClaw agent when one is registered.
        if (!replay && primary) {
          this.usage.push({ agentId: primary, runtime: 'openclaw', provider: rec.provider, model: rec.modelId, ts,
            calls: 1, errors: rec.status >= 400 ? 1 : 0, limited: rec.status === 429 || rec.status === 402 ? 1 : 0 });
        }
        if (rec.status >= 200 && rec.status < 300) break; // successes only count; too frequent for the event feed
        ev(primary, 'model_call', rec.status === 429 || rec.status === 402 ? 'error' : 'warn', `${rec.model} returned HTTP ${rec.status}`, { model: rec.model });
        break;
      case 'failover':
        ev(primary, 'failover', 'warn', `${rec.decision}: ${rec.candidate} (${rec.reason})`, { model: rec.candidate });
        break;
      case 'quota':
      case 'secret':
        ev(primary, 'error', 'error', rec.detail);
        if (primary) this.sticky.set(primary, { until: ts + STICKY_MS, reason: rec.detail, status: 'error' });
        break;
      case 'gateway':
        this.gatewayPhase = rec.state === 'draining' || rec.state === 'stopping' ? rec.state : null;
        ev(primary, 'gateway', rec.state === 'ready' || rec.state === 'starting' ? 'info' : 'warn', rec.detail);
        if (rec.state === 'stopped' || rec.state === 'starting') {
          for (const run of this.runs.values()) if (!run.end) run.end = ts; // runs don't survive a restart
        }
        break;
      case 'config':
        ev(primary, 'config', 'info', rec.detail);
        break;
      case 'channel':
        ev(primary, 'channel', rec.severity, rec.detail);
        break;
    }
  }

  // Read each agent's auth profiles (read-only, every 15 s) into AuthProfile, and emit a
  // `cooldown` event when a profile enters or leaves cooldown.
  pollAuth(now, map) {
    const hhmm = (ms) => new Date(ms).toISOString().slice(11, 16);
    for (const [ocId, agent] of Object.entries(map)) {
      const adb = this.dbFor(ocId);
      const st = this.auth.get(adb.id) || { at: 0, blocked: null };
      this.auth.set(adb.id, st);
      if (now - st.at < AUTH_EVERY_MS) continue;
      st.at = now;
      let raw;
      try {
        raw = adb.authState();
      } catch (err) {
        this.log(`auth state ${adb.id}: ${err.message}`);
        continue;
      }
      if (!raw) continue;
      const profiles = profilesFromState(raw.store, raw.state);
      this.mc.saveAuthProfiles(agent, 'openclaw', profiles);
      const blocked = new Map();
      for (const p of profiles) {
        const b = profileBlock(p, now);
        if (b) blocked.set(p.profileId, { ...b, provider: p.provider });
      }
      if (st.blocked) {
        for (const [id, b] of blocked) {
          if (st.blocked.has(id)) continue;
          this.pending.push({ agentId: agent, ts: now, runtime: 'openclaw', kind: 'cooldown', severity: 'warn',
            detail: `${b.provider} profile ${id} in cooldown until ${hhmm(b.until)} UTC (${b.reason})` });
        }
        for (const [id, b] of st.blocked) {
          if (blocked.has(id)) continue;
          this.pending.push({ agentId: agent, ts: now, runtime: 'openclaw', kind: 'cooldown', severity: 'info',
            detail: `${b.provider} profile ${id} cooldown ended` });
        }
      }
      // The first read only records state, so a watcher restart doesn't repeat alerts.
      st.blocked = blocked;
    }
  }

  gatewayState() {
    const r = spawnSync('systemctl', ['--user', 'is-active', 'openclaw-gateway.service'], { encoding: 'utf8' });
    return (r.stdout || '').trim() || 'unknown';
  }

  tick() {
    const now = Date.now();
    const map = this.agentMap();
    const entries = Object.entries(map);
    if (!entries.length) {
      this.usage.length = 0;
      this.pending.length = 0;
      this.mc.heartbeat('openclaw', 'ok', 'no openclaw agent registered; skipped', 'openclaw-v1');
      return;
    }
    // Transcript databases: tool activity and last-activity times.
    for (const [ocId, agent] of entries) {
      const adb = this.dbFor(ocId);
      let res;
      try {
        res = adb.poll(this.first);
      } catch (err) {
        this.log(`agent db ${adb.id}: ${err.message}`);
        continue;
      }
      for (const [sid, key] of res.sessionKeyBySid) this.sidToKey.set(sid, key);
      if (res.lastEventAt) this.lastEventAt.set(agent, Math.max(this.lastEventAt.get(agent) || 0, res.lastEventAt));
      if (res.latest && (!this.latest.get(agent) || res.latest.ts >= this.latest.get(agent).ts)) this.latest.set(agent, res.latest);
      for (const s of res.starts) {
        this.pending.push({ agentId: agent, ts: s.ts, runtime: 'openclaw', kind: 'run_start', detail: `turn started (${s.sessionKey})`, sessionKey: s.sessionKey });
      }
      for (const t of res.tools) {
        this.pending.push({ agentId: agent, ts: t.ts, runtime: 'openclaw', kind: 'tool', tool: t.tool, detail: t.label || t.tool, sessionKey: t.sessionKey });
      }
      // Tokens and cost only; calls are counted from the gateway's model-fetch lines.
      for (const u of res.usage) {
        this.mc.recordUsage({ agentId: agent, runtime: 'openclaw', provider: u.provider, model: u.model, ts: u.ts,
          tokensIn: u.tokensIn, tokensOut: u.tokensOut, cacheRead: u.cacheRead, costUsd: u.costUsd });
      }
    }
    this.first = false;

    // Forget old runs. The gateway logs no line when a turn succeeds, so a run ends when
    // the transcript shows a plain assistant reply newer than the run's start.
    for (const [id, run] of this.runs) {
      const l = this.latest.get(run.agent);
      if (!run.end && l && l.kind === 'reply' && l.ts >= run.start) run.end = l.ts;
      if (now - run.start > RUN_MAX_MS) this.runs.delete(id);
    }

    const gw = this.gatewayState();
    this.pollAuth(now, map);
    for (const agent of Object.values(map)) {
      const lastEventAt = this.lastEventAt.get(agent) || null;
      const latest = this.latest.get(agent);
      const inflight = [...this.runs.entries()].filter(([, r]) => r.agent === agent && !r.end);
      const sticky = this.sticky.get(agent);
      const fields = { runtime: 'openclaw', lastEventAt, currentTask: null, statusReason: null, lastError: null };
      fields.runId = null;
      fields.sessionKey = latest ? latest.sessionKey : null;
      if (inflight.length) {
        const [runId, run] = inflight[inflight.length - 1];
        fields.runId = runId;
        fields.sessionKey = run.sessionKey || fields.sessionKey;
      }
      if (gw !== 'active' && gw !== 'deactivating' && gw !== 'reloading') {
        fields.status = 'offline';
        fields.statusReason = `gateway ${gw}`;
      } else if (gw === 'deactivating' || this.gatewayPhase) {
        fields.status = 'degraded';
        fields.statusReason = `gateway ${this.gatewayPhase || 'stopping'}`;
      } else if (sticky && sticky.until > now) {
        fields.status = sticky.status;
        fields.statusReason = sticky.reason;
        fields.lastError = sticky.reason;
      } else {
        // The transcript decides: a plain reply means the turn is over; a tool call,
        // tool result or user message means a turn is in progress.
        const age = lastEventAt ? now - lastEventAt : Infinity;
        const midTurn = latest && latest.kind !== 'reply';
        if (midTurn && age < ACTIVE_MS && latest.kind === 'tool') {
          fields.status = 'tool';
          fields.currentTask = latest.label || latest.tool;
        } else if (midTurn && age < STUCK_MS && (inflight.length || age < ACTIVE_MS)) {
          fields.status = 'thinking';
        } else if (midTurn && inflight.length) {
          fields.status = 'stuck';
          fields.statusReason = `turn in flight, no transcript event for ${Math.round(age / 60000)} min`;
        } else {
          fields.status = 'idle';
        }
      }
      this.mc.updateAgent(agent, fields);
    }

    for (const u of this.usage.splice(0)) this.mc.recordUsage(u);
    const events = this.pending.splice(0);
    this.mc.addEvents(events);
    this.mc.heartbeat('openclaw', gw === 'active' ? 'ok' : 'degraded', `gateway ${gw}, ${[...this.runs.values()].filter((r) => !r.end).length} run(s) in flight`, 'openclaw-v1');
  }

  stop() {
    this.stopped = true;
    for (const c of this.followers) c.kill();
  }
}

const collector = { name: 'openclaw', every: 1, create: (mc, log) => new OpenClawCollector(mc, log) };

module.exports = { OpenClawCollector, collector, parseAgentMap, parseGatewayLine, agentFromSessionKey, usageFromMessage, profilesFromState, profileBlock };

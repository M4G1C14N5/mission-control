'use strict';
const { agentIdFor } = require('../lib/agent-ids');
// Claude Code collector. The watcher runs as its own user and can't read Claude's home by
// design. Claude's own exporter (watcher/exporters/claude-code-exporter.js, running as
// `claude`) publishes summaries to /var/lib/agent-status/claude-code/; this collector
// reads those. If they're missing or stale it falls back to process and CPU level.

const { spawnSync } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');

const DIR = process.env.CLAUDE_EXPORT_DIR || '/var/lib/agent-status/claude-code';
const STALE_MS = 30 * 1000;
const ACTIVE_MS = 60 * 1000;
const STUCK_MS = 15 * 60 * 1000; // Claude often waits on long builds/deploys; be patient
const BUSY_CPU_PCT = 2;

function claudePids() {
  const r = spawnSync('ps', ['-u', require('../../server/src/lib/mc-config').claudeUser(), '-o', 'pid=,comm='], { encoding: 'utf8' });
  return (r.stdout || '').split('\n').map((l) => l.trim().split(/\s+/))
    .filter(([pid, comm]) => pid && /^claude(\.exe)?$/.test(comm || ''))
    .map(([pid]) => Number(pid));
}

function cpuTicks(pid) {
  try {
    const f = fs.readFileSync(`/proc/${pid}/stat`, 'utf8');
    const parts = f.slice(f.lastIndexOf(')') + 2).split(' ');
    return Number(parts[11]) + Number(parts[12]);
  } catch {
    return null;
  }
}

function readExport() {
  try {
    const state = JSON.parse(fs.readFileSync(path.join(DIR, 'state.json'), 'utf8'));
    let events = [];
    try {
      events = fs.readFileSync(path.join(DIR, 'events.jsonl'), 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l));
    } catch {
      /* no events yet */
    }
    return { state, events };
  } catch {
    return null;
  }
}

// Status from the exporter's latest session. Pure; unit-tested.
function statusFromSession(s, now) {
  if (!s) return { status: 'idle', statusReason: 'no recent Claude Code session' };
  const age = now - s.lastAt;
  const where = s.project ? ` in ${s.project}` : '';
  if (s.model === '<synthetic>') return { status: 'idle', statusReason: `stopped (usage limit)${where}` };
  if (s.lastKind === 'reply') return { status: 'idle', statusReason: `turn finished${where}` };
  if (age > STUCK_MS) return { status: 'stuck', statusReason: `mid-turn, no log activity for ${Math.round(age / 60000)} min${where}` };
  if (s.lastKind === 'tool' && age < ACTIVE_MS) return { status: 'tool', statusReason: `working${where}`, currentTask: s.toolLabel || s.tool };
  return { status: 'thinking', statusReason: `working${where}` };
}

class ClaudeCodeCollector {
  // The agent record with the claude-code harness on this box (legacy id 'claude').
  agentId() {
    return agentIdFor(this.mc, 'claude-code', 'claude', require('../../server/src/lib/mc-config').claudeUser());
  }

  constructor(mc, log) {
    this.mc = mc;
    this.log = log;
    this.prev = new Map();
    this.lastBusyAt = null;
    this.wasRunning = null;
    this.seen = { startedAt: null, id: 0 };
  }

  async tick() {
    const now = Date.now();
    const pids = claudePids();
    const running = pids.length > 0;
    const exp = readExport();
    const fresh = exp && now - exp.state.updatedAt < STALE_MS;

    if (fresh) {
      const st = exp.state;
      const latest = st.sessions[0] || null;
      const s = statusFromSession(latest, now);
      const busy = st.sessions.filter((x) => x.lastKind !== 'reply' && now - x.lastAt < ACTIVE_MS).length;
      this.mc.updateAgent(this.agentId(), {
        runtime: 'claude-code',
        status: running || s.status === 'idle' ? s.status : 'offline',
        statusReason: running ? s.statusReason + (busy > 1 ? ` (+${busy - 1} more session${busy > 2 ? 's' : ''})` : '') : 'no Claude Code session running',
        currentTask: s.currentTask || null,
        model: latest ? latest.model : null,
        sessionKey: latest ? latest.sessionId : null,
        lastEventAt: latest ? latest.lastAt : null,
        lastError: null,
        runId: null,
      });
      // New exporter events since last pass (ids restart when the exporter restarts).
      if (this.seen.startedAt !== st.startedAt) this.seen = { startedAt: st.startedAt, id: 0 };
      // After a watcher restart, skip what an earlier run already stored (no duplicate feed
      // rows or double-counted usage).
      if (this.storedUntil === undefined) {
        this.storedUntil = await this.mc.query('maxEventTs', { agentId: this.agentId(), runtime: 'claude-code' });
      }
      const newEvents = exp.events.filter((e) => e.id > this.seen.id && e.ts > this.storedUntil);
      if (newEvents.length) this.seen.id = newEvents[newEvents.length - 1].id;
      // Usage: Claude Code runs on the owner's Anthropic subscription.
      for (const e of newEvents) {
        if (e.kind !== 'model_call') continue;
        this.mc.recordUsage({ agentId: this.agentId(), runtime: 'claude-code', provider: 'anthropic', model: e.model || 'unknown', ts: e.ts,
          calls: 1, tokensIn: e.tokensIn, tokensOut: e.tokensOut });
      }
      this.mc.addEvents(newEvents.map((e) => ({
        agentId: this.agentId(), ts: e.ts, runtime: 'claude-code', kind: e.kind, severity: e.severity || 'info',
        detail: e.detail || null, tool: e.tool || null, model: e.model || null, sessionKey: e.sessionId,
        tokensIn: e.tokensIn ?? null, tokensOut: e.tokensOut ?? null,
      })));
      this.mc.heartbeat('claude-code', 'ok', `exporter fresh, ${st.sessions.length} recent session(s), ${pids.length} process(es)`, 'claude-code-v2');
      return;
    }

    // Fallback: process and CPU only.
    let busy = false;
    for (const pid of pids) {
      const ticks = cpuTicks(pid);
      const p = this.prev.get(pid);
      if (ticks !== null && p && ((ticks - p.ticks) / 100) / ((now - p.at) / 1000) * 100 >= BUSY_CPU_PCT) busy = true;
      if (ticks !== null) this.prev.set(pid, { ticks, at: now });
    }
    for (const pid of this.prev.keys()) if (!pids.includes(pid)) this.prev.delete(pid);
    if (busy) this.lastBusyAt = now;
    const fields = { runtime: 'claude-code', currentTask: null, lastError: null, sessionKey: null, runId: null };
    if (!running) Object.assign(fields, { status: 'offline', statusReason: 'no Claude Code session running' });
    else if (busy) Object.assign(fields, { status: 'thinking', statusReason: `${pids.length} Claude Code process(es) active` });
    else Object.assign(fields, { status: 'idle', statusReason: `${pids.length} Claude Code process(es), idle` });
    if (this.lastBusyAt) fields.lastEventAt = this.lastBusyAt;
    this.mc.updateAgent(this.agentId(), fields);
    if (this.wasRunning !== null && this.wasRunning !== running) {
      this.mc.addEvents([{ agentId: this.agentId(), ts: now, runtime: 'claude-code', kind: running ? 'run_start' : 'run_end',
        detail: running ? 'Claude Code session started' : 'Claude Code session ended' }]);
    }
    this.wasRunning = running;
    this.mc.heartbeat('claude-code', exp ? 'degraded' : 'ok', exp ? 'exporter output is stale; process-level only' : 'no exporter output; process-level only', 'claude-code-v2');
  }
}

const collector = { name: 'claude-code', every: 1, create: (mc, log) => new ClaudeCodeCollector(mc, log) };

module.exports = { ClaudeCodeCollector, collector, statusFromSession };

#!/usr/bin/env node
'use strict';
// Claude Code exporter. Runs as the `claude` user, reads Claude Code session logs
// (~/.claude/projects/*/*.jsonl) and publishes SUMMARIES ONLY for the Mission Control
// watcher, which runs as another user and can't (by design) read Claude's home:
//
//   $OUT/state.json    latest status per active session
//   $OUT/events.jsonl  recent events (tool calls, model calls with tokens, turns, errors)
//
// Never written: prompts, replies, thinking, tool inputs or outputs. Tool labels (the
// Bash tool's own short description) are redacted and truncated. Self-contained on
// purpose: the claude user can't read the watcher's checkout, so this file is installed to
// /opt/agent-status/ and needs nothing else.

const fs = require('node:fs');
const path = require('node:path');

const HOME = require('node:os').homedir();
const SRC = path.join(HOME, '.claude/projects');
const OUT = process.env.EXPORT_DIR || '/var/lib/agent-status/claude-code';
const TICK_MS = 5000;
const RECENT_MS = 24 * 3600 * 1000;
const TAIL_BYTES = 256 * 1024;
const MAX_EVENTS = 500;

// Same rules as watcher/lib/redact.js.
const PATTERNS = [
  [/\bsk-[A-Za-z0-9_-]{12,}/g, 'sk-[redacted]'],
  [/\b(gh[pousr]_[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]{20,})/g, '[github-token]'],
  [/\bAIza[0-9A-Za-z_-]{20,}/g, '[google-key]'],
  [/\bya29\.[0-9A-Za-z_.-]{20,}/g, '[google-token]'],
  [/\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}/g, '[jwt]'],
  [/\b(Bearer|Basic|Bot)\s+[A-Za-z0-9._~+/=-]{12,}/gi, '$1 [redacted]'],
  [/((?:api[_-]?key|token|secret|password|passwd|authorization|session)["']?\s*[:=]\s*["']?)[^\s"',;&]{6,}/gi, '$1[redacted]'],
  [/(\w+:\/\/)[^/\s:@]+:[^/\s@]+@/g, '$1[redacted]@'],
  [/\b[A-Za-z0-9_+/=-]{40,}\b/g, '[long-string]'],
];
function redact(v, max = 120) {
  if (v === null || v === undefined) return null;
  let s = String(v);
  for (const [re, rep] of PATTERNS) s = s.replace(re, rep);
  s = s.replace(/\s+/g, ' ').trim();
  return s.length > max ? s.slice(0, max - 1) + '…' : s;
}

// One log line -> summary record (or null). Pure; unit-tested by the watcher tests.
function summarize(d) {
  if (!d || typeof d !== 'object') return null;
  const ts = Date.parse(d.timestamp) || null;
  const m = d.message && typeof d.message === 'object' ? d.message : null;
  const base = { ts, sessionId: d.sessionId || null, project: d.cwd ? path.basename(d.cwd) : null };
  if (d.type === 'assistant' && m) {
    const parts = Array.isArray(m.content) ? m.content : [];
    const tools = parts.filter((p) => p && p.type === 'tool_use').map((p) => ({
      name: p.name || 'tool',
      label: p.input && typeof p.input.description === 'string' ? redact(p.input.description) : null,
    }));
    const u = m.usage || {};
    const finished = m.stop_reason === 'end_turn' || m.stop_reason === 'stop_sequence' || m.model === '<synthetic>';
    return {
      ...base, kind: tools.length ? 'tool' : (finished ? 'reply' : 'thinking'),
      model: m.model || null, stopReason: m.stop_reason || null, tools, msgId: m.id || d.requestId || null,
      tokensIn: Number.isFinite(u.input_tokens) ? u.input_tokens + (u.cache_read_input_tokens || 0) + (u.cache_creation_input_tokens || 0) : null,
      tokensOut: Number.isFinite(u.output_tokens) ? u.output_tokens : null,
    };
  }
  if (d.type === 'user' && m) {
    const parts = Array.isArray(m.content) ? m.content : [];
    if (parts.some((p) => p && p.type === 'tool_result')) {
      return { ...base, kind: 'tool_result', isError: parts.some((p) => p && p.type === 'tool_result' && p.is_error === true) };
    }
    return { ...base, kind: 'user' }; // a new prompt; its text is never stored
  }
  return null;
}

class Exporter {
  constructor() {
    this.offsets = new Map();
    this.sessions = new Map();
    this.events = [];
    this.seq = 0;
    this.first = true;
    this.startedAt = Date.now(); // lets the watcher notice a restart (event ids start over)
    this.countedMsgs = new Set(); // one model_call per API message (its blocks are logged as separate lines)
  }

  files() {
    const out = [];
    let dirs = [];
    try {
      dirs = fs.readdirSync(SRC);
    } catch {
      return out;
    }
    const now = Date.now();
    for (const d of dirs) {
      let names = [];
      try {
        names = fs.readdirSync(path.join(SRC, d)).filter((n) => n.endsWith('.jsonl'));
      } catch {
        continue;
      }
      for (const n of names) {
        const f = path.join(SRC, d, n);
        try {
          const st = fs.statSync(f);
          if (now - st.mtimeMs < RECENT_MS) out.push({ file: f, size: st.size });
        } catch {
          /* vanished */
        }
      }
    }
    return out;
  }

  readNew({ file, size }) {
    const prev = this.offsets.get(file);
    const from = prev === undefined || prev > size ? Math.max(0, size - TAIL_BYTES) : prev;
    this.offsets.set(file, size);
    if (size <= from) return [];
    const fd = fs.openSync(file, 'r');
    const buf = Buffer.alloc(size - from);
    fs.readSync(fd, buf, 0, buf.length, from);
    fs.closeSync(fd);
    let lines = buf.toString('utf8').split('\n');
    if (from > 0 && prev === undefined) lines = lines.slice(1);
    const out = [];
    for (const l of lines) {
      if (!l) continue;
      try {
        const s = summarize(JSON.parse(l));
        if (s && s.sessionId && s.ts) out.push(s);
      } catch {
        /* partial or non-JSON line */
      }
    }
    return out;
  }

  event(e) {
    this.events.push({ id: ++this.seq, ...e });
  }

  tick() {
    for (const f of this.files()) {
      for (const s of this.readNew(f)) {
        const prev = this.sessions.get(s.sessionId) || {};
        const next = { sessionId: s.sessionId, project: s.project || prev.project, lastAt: s.ts, lastKind: s.kind,
          model: s.model || prev.model || null, tool: null, toolLabel: null };
        if (s.kind === 'tool' && s.tools.length) {
          next.tool = s.tools[0].name;
          next.toolLabel = s.tools[0].label;
        }
        this.sessions.set(s.sessionId, next);
        if (this.first) continue; // first pass only builds state
        const base = { ts: s.ts, sessionId: s.sessionId, project: s.project };
        if (s.kind === 'user') this.event({ ...base, kind: 'run_start', detail: 'turn started' });
        if (s.kind === 'tool') for (const t of s.tools) this.event({ ...base, kind: 'tool', tool: t.name, detail: t.label || t.name });
        if (s.kind === 'reply' || s.kind === 'tool' || s.kind === 'thinking') {
          const counted = s.msgId && this.countedMsgs.has(s.msgId);
          if (!counted && (s.tokensIn !== null || s.tokensOut !== null)) {
            this.event({ ...base, kind: 'model_call', model: s.model, tokensIn: s.tokensIn, tokensOut: s.tokensOut });
            if (s.msgId) this.countedMsgs.add(s.msgId);
            if (this.countedMsgs.size > 5000) this.countedMsgs = new Set([...this.countedMsgs].slice(-2500));
          }
        }
        if (s.kind === 'reply') this.event({ ...base, kind: 'run_end', detail: 'turn finished' });
        if (s.kind === 'tool_result' && s.isError) this.event({ ...base, kind: 'error', severity: 'warn', detail: 'a tool call failed' });
      }
    }
    this.first = false;
    // Forget sessions idle for a day.
    for (const [id, s] of this.sessions) if (Date.now() - s.lastAt > RECENT_MS) this.sessions.delete(id);
    this.events = this.events.slice(-MAX_EVENTS);
    this.write();
  }

  write() {
    fs.mkdirSync(OUT, { recursive: true });
    const state = { updatedAt: Date.now(), startedAt: this.startedAt, lastEventId: this.seq, sessions: [...this.sessions.values()].sort((a, b) => b.lastAt - a.lastAt) };
    const tmp = path.join(OUT, `.state.${process.pid}.json`);
    fs.writeFileSync(tmp, JSON.stringify(state), { mode: 0o640 });
    fs.renameSync(tmp, path.join(OUT, 'state.json'));
    const etmp = path.join(OUT, `.events.${process.pid}.jsonl`);
    fs.writeFileSync(etmp, this.events.map((e) => JSON.stringify(e)).join('\n') + (this.events.length ? '\n' : ''), { mode: 0o640 });
    fs.renameSync(etmp, path.join(OUT, 'events.jsonl'));
  }
}

if (require.main === module) {
  const ex = new Exporter();
  const loop = () => {
    try {
      ex.tick();
    } catch (err) {
      console.error(`[claude-code-exporter] ${err.message}`);
    }
  };
  loop();
  setInterval(loop, TICK_MS);
  console.log(`[claude-code-exporter] started, writing summaries to ${OUT}`);
}

module.exports = { summarize, redact };

'use strict';
const { agentIdFor } = require('../lib/agent-ids');
// Antigravity (agy) collector. Sources and privacy rules: watcher/ANTIGRAVITY.md.
// Reads only step metadata from brain/<conversation>/.system_generated/logs/transcript.jsonl
// (type, status, tool names, toolSummary, token counts) and the model label from the CLI
// log. Never reads credentials, prompts, content, thinking or raw tool arguments.

const { spawnSync } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');

const HOME = require('node:os').homedir();
const ROOT = path.join(HOME, '.gemini/antigravity-cli');
const STICKY_MS = 10 * 60 * 1000;
const STUCK_MS = 5 * 60 * 1000;
const RECENT_MS = 10 * 60 * 1000;
const TAIL_BYTES = 256 * 1024;

function sessionProcesses() {
  const r = spawnSync('ps', ['-u', String(process.getuid()), '-o', 'pid=,args='], { encoding: 'utf8' });
  return (r.stdout || '').split('\n')
    .map((l) => l.trim())
    .filter((l) => /(^|\s|\/)agy(\s|$)/.test(l.split(/\s+/).slice(1, 2).join(' ')))
    .filter((l) => !/remote-control serve|\s(help|--help|-h|models|agents|changelog|update|install|mcp|plugins?)(\s|$)/.test(l))
    .map((l) => Number(l.split(/\s+/)[0]));
}

function newestTranscript() {
  let best = null;
  let dirs = [];
  try {
    dirs = fs.readdirSync(path.join(ROOT, 'brain'));
  } catch {
    return null;
  }
  for (const id of dirs) {
    const f = path.join(ROOT, 'brain', id, '.system_generated/logs/transcript.jsonl');
    try {
      const st = fs.statSync(f);
      if (!best || st.mtimeMs > best.mtime) best = { id, file: f, mtime: st.mtimeMs, size: st.size };
    } catch {
      /* no transcript in this conversation */
    }
  }
  return best;
}

// Parse one transcript.jsonl line into the fields we're allowed to keep. Pure; unit-tested.
function parseStep(line) {
  let d;
  try {
    d = JSON.parse(line);
  } catch {
    return null;
  }
  const calls = Array.isArray(d.tool_calls) ? d.tool_calls : [];
  return {
    index: d.step_index,
    type: d.type || '',
    status: d.status || '',
    ts: Date.parse(d.created_at) || null,
    tokensIn: Number.isFinite(d.input_tokens) ? d.input_tokens : null,
    tokensOut: Number.isFinite(d.output_tokens) ? d.output_tokens : null,
    tools: calls.map((c) => ({ name: c.name || 'tool', summary: (c.args && c.args.toolSummary) || null })),
  };
}

function modelLabel() {
  try {
    const dir = path.join(ROOT, 'log');
    const newest = fs.readdirSync(dir).filter((f) => f.startsWith('cli-'))
      .map((f) => ({ f, m: fs.statSync(path.join(dir, f)).mtimeMs }))
      .sort((a, b) => b.m - a.m)[0];
    if (!newest) return null;
    const file = path.join(dir, newest.f);
    const size = fs.statSync(file).size;
    const fd = fs.openSync(file, 'r');
    const len = Math.min(size, TAIL_BYTES);
    const buf = Buffer.alloc(len);
    fs.readSync(fd, buf, 0, len, size - len);
    fs.closeSync(fd);
    const all = [...buf.toString('utf8').matchAll(/Propagating selected model override to backend: label="([^"]+)"/g)];
    return all.length ? all[all.length - 1][1] : null;
  } catch {
    return null;
  }
}

function title(id) {
  try {
    const t = fs.readFileSync(path.join(ROOT, 'annotations', `${id}.pbtxt`), 'utf8');
    const m = /title:"([^"]*)"/.exec(t);
    return m ? m[1] : null;
  } catch {
    return null;
  }
}

class AntigravityCollector {
  // The agent record with the antigravity harness on this box (legacy id 'agy').
  agentId() {
    return agentIdFor(this.mc, 'antigravity', 'agy', null);
  }

  constructor(mc, log) {
    this.mc = mc;
    this.log = log;
    this.offsets = new Map(); // transcript file -> bytes read
    this.last = null; // last parsed step of the active conversation
    this.lastEventAt = null;
    this.sticky = null;
    this.first = true;
  }

  readNew(t) {
    const prev = this.offsets.get(t.file);
    const from = prev === undefined || prev > t.size ? Math.max(0, t.size - TAIL_BYTES) : prev;
    this.offsets.set(t.file, t.size);
    if (t.size <= from) return [];
    const fd = fs.openSync(t.file, 'r');
    const buf = Buffer.alloc(t.size - from);
    fs.readSync(fd, buf, 0, buf.length, from);
    fs.closeSync(fd);
    let lines = buf.toString('utf8').split('\n');
    if (from > 0 && prev === undefined) lines = lines.slice(1); // first line may be partial
    return lines.filter(Boolean).map(parseStep).filter(Boolean);
  }

  tick() {
    const now = Date.now();
    const daemon = (spawnSync('systemctl', ['--user', 'is-active', 'antigravity-cli-daemon.service'], { encoding: 'utf8' }).stdout || '').trim();
    const procs = sessionProcesses();
    const t = newestTranscript();
    const events = [];

    if (t) {
      const steps = this.readNew(t);
      for (const s of steps) {
        if (s.ts && (!this.lastEventAt || s.ts > this.lastEventAt)) this.lastEventAt = s.ts;
        this.last = { ...s, conversation: t.id };
        if (this.first) continue; // don't replay history on start
        const base = { agentId: this.agentId(), ts: s.ts || now, runtime: 'antigravity', sessionKey: t.id };
        if (s.type === 'PLANNER_RESPONSE' && (s.tokensIn !== null || s.tokensOut !== null)) {
          events.push({ ...base, kind: 'model_call', tokensIn: s.tokensIn, tokensOut: s.tokensOut, detail: 'model response' });
        }
        for (const tool of s.tools) events.push({ ...base, kind: 'tool', tool: tool.name, detail: tool.summary || tool.name });
        if (s.status === 'ERROR') {
          events.push({ ...base, kind: 'error', severity: 'error', detail: `step ${s.index} failed` });
          this.sticky = { until: now + STICKY_MS, reason: `step ${s.index} failed` };
        }
      }
      if (!this.lastEventAt) this.lastEventAt = Math.floor(t.mtime);
    }
    this.first = false;

    const fields = { runtime: 'antigravity', lastEventAt: this.lastEventAt, currentTask: null, statusReason: null, lastError: null, runId: null };
    const recent = t && now - t.mtime < RECENT_MS;
    if (!procs.length) {
      fields.status = daemon === 'active' ? 'idle' : 'offline';
      fields.statusReason = daemon === 'active' ? 'remote-control only' : 'no session and remote-control daemon is down';
    } else {
      fields.sessionKey = t ? t.id : null;
      fields.model = modelLabel();
      const s = this.last;
      const age = this.lastEventAt ? now - this.lastEventAt : Infinity;
      if (this.sticky && this.sticky.until > now) {
        fields.status = 'error';
        fields.statusReason = this.sticky.reason;
        fields.lastError = this.sticky.reason;
      } else if (!s || !recent) {
        fields.status = 'idle';
        fields.statusReason = 'session open, no recent activity';
      } else if (s.type === 'PLANNER_RESPONSE' && s.status === 'DONE' && !s.tools.length) {
        fields.status = 'idle';
        fields.statusReason = 'waiting for input';
        fields.currentTask = title(s.conversation);
      } else if (age > STUCK_MS) {
        fields.status = 'stuck';
        fields.statusReason = `turn in progress, no step for ${Math.round(age / 60000)} min`;
      } else if (s.tools.length) {
        fields.status = 'tool';
        fields.currentTask = s.tools[0].summary || s.tools[0].name;
      } else {
        fields.status = 'thinking';
        fields.currentTask = title(s.conversation);
      }
    }
    this.mc.updateAgent(this.agentId(), fields);
    // Usage: Antigravity is one subscription, so provider = antigravity, model = the label in use.
    const calls = events.filter((e) => e.kind === 'model_call');
    if (calls.length) {
      const model = fields.model || modelLabel() || 'unknown';
      for (const e of calls) {
        e.model = model;
        this.mc.recordUsage({ agentId: this.agentId(), runtime: 'antigravity', provider: 'antigravity', model, ts: e.ts,
          calls: 1, tokensIn: e.tokensIn, tokensOut: e.tokensOut });
      }
    }
    this.mc.addEvents(events);
    this.mc.heartbeat('antigravity', 'ok', `daemon ${daemon || 'unknown'}, ${procs.length} session process(es)`, 'antigravity-v1');
  }
}

const collector = { name: 'antigravity', every: 1, create: (mc, log) => new AntigravityCollector(mc, log) };

module.exports = { AntigravityCollector, collector, parseStep };

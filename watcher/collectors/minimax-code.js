'use strict';
const { agentIdFor } = require('../lib/agent-ids');
// Collector: MiniMax Code ("Max") coding agent.
//
// Reads MiniMax Code's local runtime SQLite database at
// ~/.minimax/v2/sqlite/runtime-state.sqlite (read-only) plus process liveness:
//   - local_runtime_sessions          (session status, workspace_dir, updated_at_ms, extra_data_json)
//   - local_runtime_query_view_states (processing_started_at_ms, processing_finished_at_ms)
//   - local_runtime_message_rows      (turns, finish_reason, tool_calls)
//   - local_runtime_token_usage       (per-call token and cost accounting)
//
// Privacy: local_runtime_sessions.title stores the raw prompt in `mcode exec`
// and local_runtime_message_rows stores full message text + tool arguments.
// Never store prompt text, assistant replies, or raw tool arguments in
// AgentState or AgentEvent. Only emit workspace basename, tool names, and
// short safe tool descriptions.

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const { DatabaseSync } = require('node:sqlite');

const HOME = process.env.HOME || os.homedir();
const DEFAULT_MINIMAX_DIR = path.join(HOME, '.minimax');
const DEFAULT_DB_FILE = path.join(DEFAULT_MINIMAX_DIR, 'v2', 'sqlite', 'runtime-state.sqlite');
const DEFAULT_CONFIG_FILE = path.join(DEFAULT_MINIMAX_DIR, 'config.yaml');
const cfg = require('../../server/src/lib/mc-config');

const ACTIVE_WINDOW_MS = 60_000;          // tool/turn within 1m -> tool/working
const THINKING_WINDOW_MS = 3 * 60_000;    // mid-turn up to 3m -> thinking
const STUCK_WINDOW_MS = 10 * 60_000;      // mid-turn >10m -> stuck
const RECENT_IDLE_MS = 30 * 60_000;       // finished within 30m -> idle

function clip(s, n = 140) {
  if (!s) return null;
  const clean = String(s).replace(/\s+/g, ' ').trim();
  if (!clean) return null;
  return clean.length > n ? clean.slice(0, n - 1) + '…' : clean;
}

function shortModel(model) {
  if (!model) return null;
  return String(model).replace(/^minimax\//, '');
}

function readDefaultModel(configFile = DEFAULT_CONFIG_FILE) {
  try {
    const raw = fs.readFileSync(configFile, 'utf8');
    const m = raw.match(/^\s*defaultModel:\s*([^\s#]+)/m);
    return m ? m[1].trim() : null;
  } catch {
    return null;
  }
}

function parseEffectiveModel(extraDataJson, fallback = null) {
  if (extraDataJson) {
    try {
      const parsed = JSON.parse(extraDataJson);
      if (parsed && typeof parsed.effectiveModel === 'string' && parsed.effectiveModel.trim()) {
        return parsed.effectiveModel.trim();
      }
    } catch { /* ignore */ }
  }
  return fallback;
}

function safeToolSummary(toolCall) {
  if (!toolCall || typeof toolCall !== 'object') return null;
  const name = toolCall.tool_name || toolCall.name || 'tool';
  let desc = null;
  if (typeof toolCall.tool_call_args === 'string' && toolCall.tool_call_args.trim()) {
    try {
      const args = JSON.parse(toolCall.tool_call_args);
      if (typeof args.description === 'string' && args.description.trim()) {
        desc = args.description.trim();
      } else if (typeof args.file_path === 'string' && args.file_path.trim()) {
        desc = path.basename(args.file_path.trim());
      } else if (typeof args.path === 'string' && args.path.trim()) {
        desc = path.basename(args.path.trim());
      } else if (typeof args.pattern === 'string' && args.pattern.trim()) {
        desc = args.pattern.trim().slice(0, 40);
      }
    } catch { /* ignore */ }
  }
  return desc ? clip(`${name}: ${desc}`, 120) : clip(name, 80);
}

/**
 * Pure parser: converts a row from `local_runtime_message_rows` into 0..N
 * normalized AgentEvent descriptors (without prompt/reply content).
 */
function parseMessageRow(row, workspaceDir = null) {
  if (!row || !row.data_json) return [];
  let data;
  try {
    data = JSON.parse(row.data_json);
  } catch {
    return [];
  }
  const ts = Number(row.created_at_ms) || Date.now();
  const ws = workspaceDir ? path.basename(workspaceDir) : null;
  const sessionKey = row.session_id || null;
  const role = data.role || row.role;
  const events = [];

  if (role === 'user') {
    events.push({
      ts,
      kind: 'run_start',
      severity: 'info',
      tool: null,
      sessionKey,
      detail: ws ? `turn started (${ws})` : 'turn started',
    });
    return events;
  }

  if (role === 'assistant') {
    const toolCalls = Array.isArray(data.tool_calls) ? data.tool_calls : [];
    for (const tc of toolCalls) {
      const toolName = tc?.tool_name || tc?.name || 'tool';
      events.push({
        ts,
        kind: 'tool',
        severity: 'info',
        tool: toolName,
        sessionKey,
        detail: safeToolSummary(tc),
      });
    }
    if (data.finish_reason === 'stop' || data.finish_reason === 'end_turn') {
      events.push({
        ts,
        kind: 'run_end',
        severity: 'info',
        tool: null,
        sessionKey,
        detail: ws ? `turn finished (${ws})` : 'turn finished',
      });
    } else if (data.finish_reason === 'aborted' || data.finish_reason === 'error') {
      events.push({
        ts,
        kind: 'error',
        severity: 'warn',
        tool: null,
        sessionKey,
        detail: `turn ${data.finish_reason}`,
      });
    }
  }
  return events;
}

/**
 * Pure parser: converts a row from `local_runtime_token_usage` into a usage
 * descriptor + `model_call` event descriptor.
 */
function parseUsageRow(row) {
  if (!row) return null;
  const ts = Number(row.ts) || Date.now();
  const rawModel = row.model || 'MiniMax-M3.1-Flash';
  const model = shortModel(rawModel);
  const provider = String(rawModel).includes('/') ? String(rawModel).split('/')[0] : 'minimax';
  const inputTokens = Number(row.input_tokens) || 0;
  const cacheRead = Number(row.cache_read_tokens) || 0;
  const cacheWrite = Number(row.cache_write_tokens) || 0;
  const outputTokens = Number(row.output_tokens) || 0;
  const reasoningTokens = Number(row.reasoning_tokens) || 0;
  const tokensIn = inputTokens + cacheRead + cacheWrite;
  const tokensOut = outputTokens + reasoningTokens;
  const costUsd = Number(row.cost_usd) || 0;

  return {
    ts,
    sessionKey: row.session_id || null,
    provider,
    model,
    tokensIn,
    tokensOut,
    cacheRead,
    costUsd,
    detail: clip(`${model} in=${tokensIn} out=${tokensOut}`, 140),
  };
}

/**
 * Pure status classifier for Max given latest session/query state, process
 * liveness, and binary availability.
 */
function statusFromMcode({
  installed,
  procs = [],
  latestSession = null,
  queryState = null,
  lastAssistant = null,
  now = Date.now(),
}) {
  if (!installed) {
    return {
      status: 'offline',
      statusReason: 'mcode binary not installed',
      currentTask: null,
      lastError: null,
    };
  }

  const alive = procs.length > 0;
  if (!latestSession) {
    return {
      status: alive ? 'idle' : 'offline',
      statusReason: alive ? `${procs.length} mcode process(es) ready` : 'no mcode session running',
      currentTask: null,
      lastError: null,
    };
  }

  const ws = latestSession.workspace_dir ? path.basename(latestSession.workspace_dir) : null;
  const where = ws ? ` in ${ws}` : '';
  const updatedAt = Math.max(
    Number(latestSession.updated_at_ms) || 0,
    Number(queryState?.updated_at_ms) || 0,
    Number(lastAssistant?.created_at_ms) || 0
  );
  const ageMs = updatedAt > 0 ? Math.max(0, now - updatedAt) : Infinity;
  const ageMin = Math.round(ageMs / 60_000);

  const processingStarted = Number(queryState?.processing_started_at_ms) || 0;
  const processingFinished = Number(queryState?.processing_finished_at_ms) || 0;
  const isProcessing =
    latestSession.status === 'running' ||
    (processingStarted > 0 && !processingFinished);

  const lastTool = lastAssistant?.lastTool || null;
  const lastToolSummary = lastAssistant?.lastToolSummary || null;

  if (latestSession.error_message && ageMs < RECENT_IDLE_MS) {
    const errReason = clip(`error${where}: ${latestSession.error_message}`, 120);
    return {
      status: 'error',
      statusReason: errReason,
      currentTask: ws ? `workspace: ${ws}` : null,
      lastError: errReason,
    };
  }

  if (isProcessing) {
    if (ageMs < ACTIVE_WINDOW_MS) {
      return {
        status: lastTool ? 'tool' : 'thinking',
        statusReason: lastTool ? `running ${lastTool}${where}` : `working${where}`,
        currentTask: lastToolSummary || (ws ? `workspace: ${ws}` : 'working'),
        lastError: null,
      };
    }
    if (ageMs < THINKING_WINDOW_MS) {
      return {
        status: 'thinking',
        statusReason: `working (${Math.round(ageMs / 1000)}s since last step)${where}`,
        currentTask: ws ? `workspace: ${ws}` : 'working',
        lastError: null,
      };
    }
    if (alive && ageMs > STUCK_WINDOW_MS) {
      return {
        status: 'stuck',
        statusReason: `mid-turn, no activity for ${ageMin} min${where}`,
        currentTask: ws ? `workspace: ${ws}` : null,
        lastError: null,
      };
    }
    if (alive) {
      return {
        status: 'thinking',
        statusReason: `waiting on model (${ageMin} min)${where}`,
        currentTask: ws ? `workspace: ${ws}` : null,
        lastError: null,
      };
    }
    // Process exited while session row stayed unclosed.
    return {
      status: ageMs < RECENT_IDLE_MS ? 'idle' : 'offline',
      statusReason: `session exited (${ageMin} min ago)${where}`,
      currentTask: null,
      lastError: null,
    };
  }

  // Turn is finished.
  if (alive) {
    return {
      status: 'idle',
      statusReason: updatedAt ? `turn finished${where}` : `${procs.length} mcode process(es) ready`,
      currentTask: ws ? `workspace: ${ws}` : null,
      lastError: null,
    };
  }
  if (ageMs < RECENT_IDLE_MS) {
    return {
      status: 'idle',
      statusReason: `turn finished (${ageMin} min ago)${where}`,
      currentTask: null,
      lastError: null,
    };
  }
  return {
    status: 'offline',
    statusReason: 'no mcode session running',
    currentTask: null,
    lastError: null,
  };
}

class MinimaxCodeCollector {
  // The agent record with the minimax-code harness on this box (legacy id 'max').
  agentId() {
    return agentIdFor(this.mc, 'minimax-code', 'max', null);
  }

  constructor(mc, log, opts = {}) {
    this.mc = mc;
    this.log = log;
    this.dbFile = opts.dbFile || process.env.MINIMAX_DB_FILE || DEFAULT_DB_FILE;
    this.configFile = opts.configFile || process.env.MINIMAX_CONFIG_FILE || DEFAULT_CONFIG_FILE;
    this.mcodeBin = opts.mcodeBin || process.env.MCODE_BIN || cfg.mcodeBin();
    this.lastMsgId = 0;
    this.lastUsageId = 0;
    this.first = true;
    this.storedUntil = undefined;
  }

  isInstalled() {
    try {
      fs.accessSync(this.mcodeBin, fs.constants.X_OK);
      return true;
    } catch {
      return false;
    }
  }

  runningProcs() {
    try {
      const uid = String(process.getuid());
      const out = execFileSync('ps', ['-u', uid, '-o', 'pid=,args='], {
        encoding: 'utf8',
        timeout: 2000,
      });
      const procs = [];
      for (const line of out.split('\n')) {
        const m = line.trim().match(/^(\d+)\s+(.*)$/);
        if (!m) continue;
        const pid = Number(m[1]);
        const args = m[2];
        if (/(?:^|\s|\/)mcode(?:\s|$)/.test(args) && !/\s(help|--help|-h|--version|-v)(\s|$)/.test(args)) {
          procs.push({ pid, args });
        }
      }
      return procs;
    } catch {
      return [];
    }
  }

  async tick() {
    const now = Date.now();
    const installed = this.isInstalled();
    const procs = this.runningProcs();
    const defaultModel = readDefaultModel(this.configFile);

    if (!fs.existsSync(this.dbFile)) {
      const derived = statusFromMcode({ installed, procs, now });
      this.mc.updateAgent(this.agentId(), {
        runtime: 'minimax-code',
        status: derived.status,
        statusReason: derived.statusReason,
        model: shortModel(defaultModel),
        currentTask: derived.currentTask,
        lastEventAt: null,
        lastError: derived.lastError,
        sessionKey: null,
        runId: null,
      });
      this.mc.heartbeat('minimax-code', 'ok', installed ? 'mcode ready (no db yet)' : 'mcode not installed', 'minimax-code-v1');
      return;
    }

    let db;
    try {
      db = new DatabaseSync(this.dbFile, { readOnly: true });
      db.exec('PRAGMA busy_timeout = 1000');

      if (this.storedUntil === undefined) {
        this.storedUntil = Number(await this.mc.query('maxEventTs', { agentId: this.agentId(), runtime: 'minimax-code' })) || 0;
      }

      const latestSession = db.prepare(`
        SELECT session_id, status, workspace_dir, created_at_ms, updated_at_ms, error_message, extra_data_json
        FROM local_runtime_sessions
        ORDER BY updated_at_ms DESC
        LIMIT 1
      `).get() || null;

      let queryState = null;
      let lastAssistant = null;
      const sessionWorkspaces = new Map();

      const allSessions = db.prepare(`
        SELECT session_id, workspace_dir FROM local_runtime_sessions
      `).all();
      for (const s of allSessions) {
        sessionWorkspaces.set(s.session_id, s.workspace_dir);
      }

      if (latestSession) {
        queryState = db.prepare(`
          SELECT session_id, current_turn_id, processing_started_at_ms, processing_finished_at_ms, updated_at_ms
          FROM local_runtime_query_view_states
          WHERE session_id = ?
        `).get(latestSession.session_id) || null;

        const lastAssistantRow = db.prepare(`
          SELECT id, session_id, role, created_at_ms, data_json
          FROM local_runtime_message_rows
          WHERE session_id = ? AND role = 'assistant'
          ORDER BY id DESC
          LIMIT 1
        `).get(latestSession.session_id);

        if (lastAssistantRow) {
          let lastTool = null;
          let lastToolSummary = null;
          let finishReason = null;
          try {
            const parsed = JSON.parse(lastAssistantRow.data_json);
            finishReason = parsed.finish_reason || null;
            if (Array.isArray(parsed.tool_calls) && parsed.tool_calls.length > 0) {
              const tc = parsed.tool_calls[parsed.tool_calls.length - 1];
              lastTool = tc?.tool_name || tc?.name || null;
              lastToolSummary = safeToolSummary(tc);
            }
          } catch { /* ignore */ }
          lastAssistant = {
            created_at_ms: lastAssistantRow.created_at_ms,
            finishReason,
            lastTool,
            lastToolSummary,
          };
        }
      }

      const eventsToEmit = [];

      // Poll incremental message rows & token usage rows.
      if (this.first) {
        const maxMsg = db.prepare('SELECT COALESCE(MAX(id), 0) AS maxId FROM local_runtime_message_rows').get();
        const maxUsage = db.prepare('SELECT COALESCE(MAX(id), 0) AS maxId FROM local_runtime_token_usage').get();
        this.lastMsgId = Number(maxMsg?.maxId) || 0;
        this.lastUsageId = Number(maxUsage?.maxId) || 0;
        this.first = false;
      } else {
        const newMsgs = db.prepare(`
          SELECT id, session_id, role, created_at_ms, data_json
          FROM local_runtime_message_rows
          WHERE id > ?
          ORDER BY id ASC
          LIMIT 200
        `).all(this.lastMsgId);

        for (const row of newMsgs) {
          this.lastMsgId = Math.max(this.lastMsgId, Number(row.id));
          const wsDir = sessionWorkspaces.get(row.session_id) || latestSession?.workspace_dir || null;
          const evs = parseMessageRow(row, wsDir);
          for (const ev of evs) {
            if (ev.ts <= this.storedUntil) continue;
            eventsToEmit.push({
              agentId: this.agentId(),
              ts: ev.ts,
              runtime: 'minimax-code',
              sessionKey: ev.sessionKey,
              kind: ev.kind,
              severity: ev.severity,
              tool: ev.tool,
              detail: ev.detail,
            });
          }
        }

        const newUsage = db.prepare(`
          SELECT id, session_id, model, ts, input_tokens, output_tokens, reasoning_tokens,
                 cache_read_tokens, cache_write_tokens, cost_usd
          FROM local_runtime_token_usage
          WHERE id > ?
          ORDER BY id ASC
          LIMIT 200
        `).all(this.lastUsageId);

        for (const row of newUsage) {
          this.lastUsageId = Math.max(this.lastUsageId, Number(row.id));
          const u = parseUsageRow(row);
          if (!u || u.ts <= this.storedUntil) continue;
          eventsToEmit.push({
            agentId: this.agentId(),
            ts: u.ts,
            runtime: 'minimax-code',
            sessionKey: u.sessionKey,
            kind: 'model_call',
            severity: 'info',
            model: u.model,
            tokensIn: u.tokensIn,
            tokensOut: u.tokensOut,
            detail: u.detail,
          });
          this.mc.recordUsage({
            agentId: this.agentId(),
            runtime: 'minimax-code',
            provider: u.provider,
            model: u.model,
            ts: u.ts,
            calls: 1,
            tokensIn: u.tokensIn,
            tokensOut: u.tokensOut,
            cacheRead: u.cacheRead,
            costUsd: u.costUsd,
          });
        }
      }

      if (eventsToEmit.length) {
        this.mc.addEvents(eventsToEmit);
      }

      const effectiveModel = parseEffectiveModel(latestSession?.extra_data_json, defaultModel);
      const derived = statusFromMcode({
        installed,
        procs,
        latestSession,
        queryState,
        lastAssistant,
        now,
      });

      const lastActiveMs = latestSession
        ? Math.max(
            Number(latestSession.updated_at_ms) || 0,
            Number(queryState?.updated_at_ms) || 0,
            Number(lastAssistant?.created_at_ms) || 0
          )
        : 0;

      this.mc.updateAgent(this.agentId(), {
        runtime: 'minimax-code',
        status: derived.status,
        statusReason: derived.statusReason,
        model: shortModel(effectiveModel),
        currentTask: derived.currentTask,
        lastEventAt: lastActiveMs > 0 ? lastActiveMs : null,
        lastError: derived.lastError,
        sessionKey: latestSession?.session_id || null,
        runId: queryState?.current_turn_id || null,
      });

      this.mc.heartbeat(
        'minimax-code',
        'ok',
        `${allSessions.length} session(s), ${procs.length} process(es)`,
        'minimax-code-v1'
      );
    } catch (e) {
      this.log(`minimax-code: ${e.message}`);
      this.mc.heartbeat('minimax-code', 'error', e.message, 'minimax-code-v1');
    } finally {
      try { db?.close(); } catch { /* ignore */ }
    }
  }
}

const collector = { name: 'minimax-code', every: 1, create: (mc, log) => new MinimaxCodeCollector(mc, log) };

module.exports = {
  MinimaxCodeCollector,
  collector,
  parseMessageRow,
  parseUsageRow,
  statusFromMcode,
  shortModel,
};

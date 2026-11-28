'use strict';
// Read side of AgentEvent for GET /api/agents/events (the voice-bridge hub's
// `feed` topic, DESIGN 14.3). Pure helpers so they test without Prisma.

// model_call rows are one per API round trip (hundreds a day per agent) and say
// nothing a person reads in a feed, so they are left out unless asked for.
const DEFAULT_EXCLUDE = ['model_call'];
const PER_AGENT_DEFAULT = 100;
const PER_AGENT_MAX = 200;
const LIMIT_DEFAULT = 500;
const LIMIT_MAX = 1000;

const ID_RE = /^[A-Za-z0-9_.-]{1,64}$/;

function intParam(raw, def, max) {
  if (raw === null || raw === undefined || raw === '') return def;
  const n = Number(raw);
  if (!Number.isInteger(n) || n < 1) return def;
  return Math.min(n, max);
}

function listParam(raw) {
  if (!raw) return null;
  const out = String(raw).split(',').map((s) => s.trim()).filter((s) => ID_RE.test(s));
  return out.length ? [...new Set(out)] : null;
}

/**
 * Query string -> plan.
 *   since=<epoch ms | ISO>  events with ts >= since, oldest first, up to `limit`
 *   (no since)              the newest `perAgent` events of each agent, oldest first
 *   agents=a,b              only these agents
 *   include=model_call      also return kinds that are left out by default
 */
function parseEventsQuery(params) {
  const get = (k) => (typeof params.get === 'function' ? params.get(k) : params[k]);
  const sinceRaw = get('since');
  let since = null;
  if (sinceRaw !== null && sinceRaw !== undefined && sinceRaw !== '') {
    const n = /^\d+$/.test(String(sinceRaw)) ? Number(sinceRaw) : Date.parse(String(sinceRaw));
    if (!Number.isFinite(n)) return { error: 'since must be epoch ms or ISO-8601' };
    since = n;
  }
  const include = listParam(get('include')) || [];
  return {
    since,
    agents: listParam(get('agents')),
    exclude: DEFAULT_EXCLUDE.filter((k) => !include.includes(k)),
    perAgent: intParam(get('perAgent'), PER_AGENT_DEFAULT, PER_AGENT_MAX),
    limit: intParam(get('limit'), LIMIT_DEFAULT, LIMIT_MAX),
  };
}

function toWire(e) {
  const ts = e.ts instanceof Date ? e.ts : new Date(e.ts);
  return {
    id: e.id,
    agentId: e.agentId,
    ts: ts.toISOString(),
    runtime: e.runtime,
    kind: e.kind,
    severity: e.severity,
    detail: e.detail ?? null,
    tool: e.tool ?? null,
    model: e.model ?? null,
  };
}

// Oldest first; ties on ts broken by id so a client cursor is stable.
function sortEvents(events) {
  return events.slice().sort((a, b) => {
    const d = Date.parse(a.ts) - Date.parse(b.ts);
    if (d) return d;
    return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
  });
}

module.exports = { parseEventsQuery, toWire, sortEvents, DEFAULT_EXCLUDE, PER_AGENT_MAX, LIMIT_MAX };

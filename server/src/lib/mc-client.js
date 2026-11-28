/* eslint-disable @typescript-eslint/no-require-imports -- CommonJS: also loaded by node scripts on the host */
/**
 * HTTP client for Mission Control's internal API (MC task bfe7213d).
 *
 * Used by everything that runs on the agent host (mc-cli.js, the chat relays, the
 * agent-status watcher and watchdog) and by `mc` on a laptop. No npm dependencies,
 * Node 18+ fetch only, so mc-cli.js can be copied anywhere with this file and mc-config.js.
 *
 * Config: MC_API_URL and INTERNAL_API_SECRET, both required, from the environment, the
 * repo's .env or ~/.config/mc/env (see mc-config.js and deploy/.env.example).
 */

const mcConfig = require("./mc-config");

const DATE_KEYS = new Set(["createdAt", "updatedAt", "completedAt", "approvedAt", "dispatchedAt", "lastActive", "timestamp", "observedAt", "lastEventAt"]);

let cached = null;
function config() {
  if (cached) return cached;
  // Throws a ConfigError (named key, where to set it) when either value is missing.
  cached = { url: mcConfig.apiUrl(), secret: mcConfig.apiSecret() };
  return cached;
}

class McApiError extends Error {
  constructor(message, status, body) {
    super(message);
    this.status = status;
    this.body = body;
    this.isUsage = Boolean(body && body.usage);
  }
}

// POST <url>/api/<route> with JSON; returns the parsed body or throws McApiError.
async function call(route, body = {}, { timeoutMs = 30000 } = {}) {
  const { url, secret } = config();
  let res;
  try {
    res = await fetch(`${url}/api/${route}`, {
      method: "POST",
      headers: { "content-type": "application/json", authorization: `Bearer ${secret}` },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(timeoutMs),
    });
  } catch (err) {
    throw new McApiError(`Mission Control API unreachable at ${url}: ${err.cause ? err.cause.code || err.cause.message : err.message}`, 0, null);
  }
  const text = await res.text();
  let data = null;
  try {
    data = text ? JSON.parse(text) : {};
  } catch {
    data = { error: text.slice(0, 200) };
  }
  if (!res.ok) throw new McApiError((data && data.error) || `HTTP ${res.status}`, res.status, data);
  return data;
}

// JSON turns Dates into ISO strings; give the well-known date columns back as Dates.
function reviveDates(v) {
  if (Array.isArray(v)) return v.map(reviveDates);
  if (v && typeof v === "object") {
    for (const [k, x] of Object.entries(v)) {
      if (DATE_KEYS.has(k) && typeof x === "string") v[k] = new Date(x);
      else if (x && typeof x === "object") v[k] = reviveDates(x);
    }
  }
  return v;
}

// The subset of a PrismaClient the chat relay engine (src/lib/chat/relay.js) and
// cli/claude-pluto-chat.cjs use, backed by POST /api/mc/chat.
function chatPrisma() {
  const model = (name, ops) => Object.fromEntries(ops.map((op) => [op, async (args) => {
    const r = await call("mc/chat", { model: name, op, args });
    return reviveDates(r.result);
  }]));
  return {
    chat: model("chat", ["create", "update", "findUnique", "findFirst", "findMany"]),
    message: model("message", ["create", "findFirst", "findMany"]),
    $disconnect: async () => {},
  };
}

module.exports = { call, config, chatPrisma, reviveDates, McApiError };

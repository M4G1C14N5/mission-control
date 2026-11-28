'use strict';
// Which Mission Control agent a harness collector reports under (MC task 769bc310).
// The claude-code, minimax-code and antigravity collectors observe one harness on this
// box; they report as the agent record with that harness here (host unset or this host,
// and the given Unix user when there is one). With several, the legacy id wins if it is
// among them, else the first by id. With none, the legacy id (claude / max / agy) is used,
// so an install without harness records behaves as before.

const os = require('node:os');

const REFRESH_MS = 60 * 1000;
let cache = { at: 0, rows: null, loading: null };

// Pure; unit-tested.
function pickAgentId(rows, harness, { fallback, user = null, host = os.hostname() } = {}) {
  const hits = (rows || [])
    .filter((r) => r && r.harness === harness && (!r.host || r.host === host) && (!user || !r.unixUser || r.unixUser === user))
    .map((r) => r.id)
    .sort();
  if (!hits.length) return fallback;
  return hits.includes(fallback) ? fallback : hits[0];
}

// Sync: the current answer, refreshing the cache in the background when it is old.
function agentIdFor(mc, harness, fallback, user = null) {
  if (mc && typeof mc.query === 'function' && Date.now() - cache.at > REFRESH_MS && !cache.loading) {
    cache.loading = Promise.resolve()
      .then(() => mc.query('agents'))
      .then((rows) => {
        cache = { at: Date.now(), rows, loading: null };
      })
      .catch(() => {
        cache = { ...cache, at: Date.now(), loading: null };
      });
  }
  return pickAgentId(cache.rows, harness, { fallback, user });
}

// For tests.
function resetAgentIds(rows = null) {
  cache = { at: rows ? Date.now() : 0, rows, loading: null };
}

module.exports = { agentIdFor, pickAgentId, resetAgentIds };

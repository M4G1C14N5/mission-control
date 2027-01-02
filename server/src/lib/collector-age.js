'use strict';
// After how long without a heartbeat a collector counts as down: for the alerts, `mc doctor` and the dashboard.

const MIN = 60 * 1000;
// Collectors that heartbeat less often than every pass (host every 30 s, projects every 5 min).
const COLLECTOR_STALE_MS = { host: 2 * MIN, projects: 12 * MIN, limits: 3 * MIN };
const collectorStaleMs = (id) => COLLECTOR_STALE_MS[id] || MIN;

module.exports = { collectorStaleMs };

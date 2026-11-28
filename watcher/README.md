# watcher/

Host-side collectors for Mission Control. They run on the agent host as the user unit
`agent-status-watcher.service` (unit files in `deploy/systemd/`) and write through the internal API
(`server/src/lib/mc-client.js`), never to the database directly.

- `agent-status-watcher.js`: entry point, runs every collector on its own schedule.
- `collectors/`: one file per source (`openclaw`, `claude-code`, `antigravity`, `minimax-code`, `host`,
  `projects`, `limits`) plus `dispatcher` (starts agents on to-do tasks), `alerts` and
  `max-report`.
- `exporters/`: helpers run by other processes (Claude Code status line bridge, session exporter).
- `lib/`: `mcdb.js` (API-backed store), `redact.js`, `alerts.js` (alert rules).
- `watchdog.js`: run every minute by `agent-status-watchdog.timer`; alerts when the watcher heartbeat is stale.
- `test/watcher.test.js`: `node --test watcher/test/watcher.test.js` from the repo root.
- `ANTIGRAVITY.md`: where Antigravity keeps its state.

The data contract (tables, status values, event kinds, dispatcher and alert rules) is
[`docs/WATCHER_CONTRACT.md`](../docs/WATCHER_CONTRACT.md).

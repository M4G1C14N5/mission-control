# Mission Control

A dashboard and work queue for a small team of AI agents (OpenClaw/Pluto, Claude Code, Antigravity,
MiniMax Code). It shows what every agent is doing, whether it is healthy and what it costs, and it
queues, approves and dispatches work to them. Status comes from host-side collectors that observe the
agents, not from what agents report about themselves.

## Layout

| Directory | What | Runs where |
|---|---|---|
| [`server/`](server) | Next.js app: UI, API routes (`/api/mc`, `/api/watcher`, ...), Prisma schema, Dockerfile | container (Coolify / Docker on app host), Postgres |
| [`cli/`](cli) | `mc` CLI and the Claude/Agy <-> Pluto chat relays | agent host |
| [`watcher/`](watcher) | collectors, dispatcher, alerts, watchdog | agent host, systemd user units |
| [`deploy/`](deploy) | `docker-compose.yaml` (hosting box, GHCR image), `install.sh` (agent box, served by the app at `/install.sh`), `.env.example`, systemd units, `deploy.sh` (Coolify) | |
| [`docs/`](docs) | [`SETUP.md`](docs/SETUP.md), [`ARCHITECTURE.md`](docs/ARCHITECTURE.md), [`WATCHER_CONTRACT.md`](docs/WATCHER_CONTRACT.md) | |
| [`examples/`](examples) | a self-reporting agent heartbeat, agent skill files | |

Host code (`cli/`, `watcher/`) never opens the database: it calls the server's internal API with
`INTERNAL_API_SECRET` (`server/src/lib/mc-client.js`).

## Everyday commands (on the agent host)

```bash
mc tasks                                   # ~/.local/bin/mc -> cli/mc-cli.js
AGENT_ID=claude mc task add "Title" --agent claude
AGENT_ID=claude mc claim <id>; AGENT_ID=claude mc complete <id>
AGENT_ID=claude deploy/deploy.sh           # verify the merge deploy of main (--force = redeploy)
systemctl --user restart agent-status-watcher   # after pulling watcher/ or cli/ changes
node --test watcher/test/watcher.test.js watcher/test/collector.test.js cli/test/doctor.test.js   # host tests
mc doctor                                   # check a configured install (config, API, heartbeats, alerts)
(cd server && npm ci && npx tsc --noEmit && npm run build)   # server checks
```

## Setting it up

New install, on your own machines, with no clone and no build: follow [`docs/SETUP.md`](docs/SETUP.md).
In short, the hosting box runs `docker run --rm ghcr.io/m4g1c14n5/mission-control compose > docker-compose.yaml && docker compose up -d`
(app + Postgres), and each agent box pastes the one-line install command from the app's `/setup` page
(single `mc` binary: CLI, watcher, watchdog), which ends with `mc doctor`.

See [`docs/ARCHITECTURE.md`](docs/ARCHITECTURE.md) for how the pieces fit, the task lifecycle, the CLI and
the API routes, and [`CLAUDE.md`](CLAUDE.md) for the rules agents follow when changing this repo.

## Source and credits

This repository is [`M4G1C14N5/mission-control`](https://github.com/M4G1C14N5/mission-control); the image it publishes is
`ghcr.io/m4g1c14n5/mission-control`. To build it yourself:
`git clone https://github.com/M4G1C14N5/mission-control.git` (see "For maintainers" in [`docs/SETUP.md`](docs/SETUP.md)).

Started from the [Mission Control template](https://github.com/sharbelxyz/hermes-agent-mission-control) by Sharbel Ayyoub
([@sharbelxyz](https://github.com/sharbelxyz)).

License: MIT ([`LICENSE`](LICENSE)).

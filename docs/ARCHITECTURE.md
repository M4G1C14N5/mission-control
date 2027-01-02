# Mission Control architecture

One place where Tom can see what every agent is doing, whether it is healthy and what it costs, and
where work for the agents is queued, approved and dispatched. This document merges the former root docs
(`ARCHITECTURE.md`, `EVENT_DRIVEN.md`, `INTEGRATION.md`, `MISSION_CONTROL_PLAN.md`, `BOOTSTRAP.md` and the
operating parts of the old `README.md`) into one current description. The data contract between the
collectors and the UI is in [`WATCHER_CONTRACT.md`](WATCHER_CONTRACT.md).

## 1. Runtime shape

```
 agent host                                     app host (Coolify / Docker)
 ──────────────────────────────────────         ─────────────────────────────────
 agents (OpenClaw gateway, Claude Code, Agy, Max)
   │ observed by collectors on the host
   │ (watcher/, cli/ relays, mc CLI)
   │   POST /api/watcher/*, /api/mc/*  ───VPN───► server/ Next.js app (UI + API routes)
   │   (INTERNAL_API_SECRET)                          │ :3000 on <APP_HOST_IP>
   │                                                  ▼ Prisma
   │                                               Postgres (private)
 browser ── mc.example.org (Auth Proxy) ── tunnel ──► same app
```

- **The server** (`server/`) is the only thing that opens the database. It runs in a container on
  the app host (built from `server/Dockerfile`, base directory
  `/` (build context = repo root)). `server/entrypoint.sh` runs `prisma db push` (no `--accept-data-loss`) and then `next start`.
- **Host code** (`cli/`, `watcher/`) never opens the database. It calls the internal API through
  `server/src/lib/mc-client.js` with `MC_API_URL` and `INTERNAL_API_SECRET` taken from the env, the repo
  `.env` or `~/.config/mc/env`.
- **Status is observed, not reported.** Collectors watch the OpenClaw gateway, agent databases, Claude Code
  sessions, Antigravity, MiniMax Code and the host, and write `AgentState` / `AgentEvent`. Self-reports via
  `POST /api/agents/state` are shown as "reported" and never used for liveness.
- **Background processes run on the host** as systemd user units (`deploy/systemd/`): the
  watcher (`agent-status-watcher.service`, which also runs the dispatcher and the alerts) and the watchdog
  timer. Each has `Restart=always` or is a oneshot, runs at low priority and logs to the journal.

## 2. Repository layout

| Path | What | Runs where |
|---|---|---|
| `server/` | Next.js 16 app: UI pages (`src/app`), API routes (`src/app/api`), shared libs (`src/lib`), Prisma schema (`prisma/`), `config/agent-models.json`, unit tests (`test/`), DB scripts (`scripts/`), `Dockerfile`, `entrypoint.sh`, `package.json` | container on app host |
| `cli/` | `mc-cli.js` (the `mc` command) and `mc` wrapper, `mc-main.js` + `build-binary.sh` (the single `mc` binary for agent boxes: CLI, `mc watcher`, `mc watchdog`), Claude/Agy <-> Pluto relays (`claude-pluto-chat.cjs`, `agy-pluto-chat.cjs`), `discord-notify-lane.sh`, `trello-due-this-week.sh` | agent host |
| `watcher/` | `agent-status-watcher.js`, `collectors/` (one file per source plus the dispatcher, alerts, limits, max-report; picked by `MC_COLLECTORS`), `lib/collector.js` (the collector interface and loader), `exporters/`, `lib/`, `watchdog.js`, `test/` | agent host |
| `deploy/` | `deploy.sh` (Coolify deploy + verify), `docker-compose.yaml` (hosting box: GHCR image + Postgres; `docker-compose.build.yaml` builds it from the checkout), `install.sh` (agent box: downloads the single `mc` binary from the app, config, watcher units; see [`SETUP.md`](SETUP.md)), `.env.example` (every deployment-specific key), `systemd/` unit templates + `render-units.sh` | |
| `docs/` | this file, `WATCHER_CONTRACT.md` | |
| `examples/` | `agent-heartbeat/` (a self-reporting agent via `POST /api/agents/state`), `skills/` (agent skill files for using MC from an agent) | |

Configuration: every value specific to one install (URLs, Discord ids, paths, agent ids, Coolify ids)
is a key in `deploy/.env.example`. Some can also be changed on the Settings page; those are in `DataStore`
`settings` (secrets sealed, `server/src/lib/settings.js`) and win over the files. Keys are read through `server/src/lib/mc-config.js` (Node) or `cli/mc-env.sh`
(shell) from the environment, the repo `.env` or `~/.config/mc/env`. Required keys fail fast with the key
name; `mc doctor` checks a whole setup.

Host code loads the shared CommonJS libs straight from `server/src/lib` (`mc-config`, `mc-client`, `lane-notify`,
`agent-model`, `usage-summary`, `chat/*`), so the server and the host always agree on them. The host
checkout is `~/ai-workspace/mission-control`; the watcher and `mc` can run from it, so
`git pull --ff-only` there is how host changes go live (plus a watcher restart, see section 9).

## 3. Data model

Defined in `server/prisma/schema.prisma`. The watcher tables (`AgentState`, `AgentEvent`, `Claim`,
`UsageHourly`, `AuthProfile`, `Collector`) and their allowed values are specified in
[`WATCHER_CONTRACT.md`](WATCHER_CONTRACT.md). The work queue is `Mission`:

- `id`, `title`, `description`, `priority` (`low | medium | high`), `agentId`, `result`, `createdAt`,
  `completedAt`, `createdBy`
- `status`: `idea | pending | active | completed | failed | blocked | stopped`
- `approval` (`needed | approved | rejected`), `approvedBy`, `note`, `label`
- `dispatchedAt`, `dispatchInfo`: written by the dispatcher when it starts an agent

`TaskMessage` holds the conversation on each task. `Chat` / `Message` hold relay conversations (read only in the dashboard). `DataStore` is a small key/value table for collector state
(dispatcher limits, max reports, usage limits). Schema changes are additive only, see `CLAUDE.md`.

## 4. Task lifecycle

```text
created (web UI, mc task add, POST /api/missions, agent intake, mc idea add)
  │   Work for a coding agent from an OpenClaw agent (or an agent with needsApproval=true),
  │   the API or intake -> approval = needed (owner: ✅ in #alerts, the Approve button,
  │   or the phone via POST /api/missions/{id}/approval)
  ▼
pending ──► dispatcher (watcher/collectors/dispatcher.js) starts the assigned agent within ~15 s
  │          OpenClaw agents via the relay, Agy in tmux, CLI harnesses in tmux (or headless unit)
  ▼
active (mc claim)  ──► mc log ... ──► completed (mc complete)   or failed / blocked / stopped
```

- Ideas (`status = idea`, unassigned until approved) go `mc task submit` -> approval -> `mc task approve` -> `pending`.
- The dispatcher never starts `idea`, `blocked` or `stopped` tasks. Limits: one dispatched task per agent,
  not while busy, 10 starts per agent per day, failed starts are not retried.
- Harness: the one the task names, if the agent may use it, else the agent's default
  (`server/src/lib/agent-harness.js`).
- Model choice: the task's own, else the agent's default model on that harness
  (`mc agent model`, `mc agent harness`), else the harness default (`server/src/lib/agent-model.js`).

### Mission service

All state transitions are in `server/src/lib/mission-service.js`, used by the UI server actions, the API
routes and `/api/mc/*` (`server/src/lib/mc-api.js`):

- `createMission`: `status = pending` (or approval needed), normalized priority, kanban notification.
- `claimMission`: `status = active`, assigns `agentId`, upserts the agent, agents-lane notification.
  (`tasksCompleted` increments on claim, so it counts tasks taken on.)
- `completeMission`: `status = completed`, `completedAt`, kanban notification.
- `failMission`: `status = failed`, error in `result`, alerts notification.
- `approveMission` / `rejectMission` / `decideApproval`, `createIdea` / `submitIdea`.
- `logAgentActivity`: appends to `AgentState.recentActivity` in Postgres without overwriting the agent's nickname.

## 5. The `mc` CLI (`cli/mc-cli.js`)

`mc` is `~/.local/bin/mc` -> `node ~/ai-workspace/mission-control/cli/mc-cli.js`. Every command is a
`POST /api/mc/<action>`; only `server/src/lib/mc-client.js` is needed besides the CLI, so it can run on a
laptop with `~/.config/mc/env`.

- `mc tasks` (same as `mc task view`): open tasks; `--agent <id>|none`, `--search <text>`, `--limit <n>`, `--json`, and
  `--all|--idea|--pending|--active|--blocked|--stopped|--completed|--failed|--deleted`
- `mc task show <id> [--json]`: one task with its history
- `mc task edit <id> [--title --description <d>|- --priority --agent <id>|none --model <id>|default]`
- `mc task delete <id> [--reason] [--yes]`, `mc task restore <id>`, `mc task log <id> "<text>"`
- `mc task add <title> [--agent <id>] [--priority low|medium|high] [--model <id>]`
- `mc claim <id>`, `mc complete <id>`, `mc log <message>`
- `mc task park|reassign|block|stop|restart|submit|approve|reject ...`, `mc idea add <title>`
- `mc sign-in`, `mc sign-out`: the owner's session in a terminal, 30 days
- `mc agents`, `mc agent add <id> [--name --role --emoji]` (register an agent or the owner), `mc agent model <agent> [<id>|--clear]`
- `mc notify <lane> [--title t] [--severity info|success|warn|error] <message>`
- `mc chat <task-id>`, `mc chat say|ask|wait <task-id>`, `mc chat list [--waiting|--old]`: the conversation on a task (section 8)

**Editing and deleting** (`server/src/lib/task-admin.js`, also behind the buttons on the task page):

- A running task must be stopped before it is deleted or gets another agent or model.
- Deleting sets `status = deleted` and keeps the row, so it can be restored. Deleted tasks still count towards the daily
  limit. The owner can delete any task, an agent only one it created that never ran.
- When anyone but the owner changes the title, description, agent or model of an approved task, it waits for approval again.
- Every change is a `TaskChange` row: who, when, from where, old and new value. `mc log` inside a run (`MC_TASK_ID` is set)
  is recorded there too.
- `AGENT_ID` is a claim, not a login: between agents these rules prevent mistakes, not a deliberate bypass.
- The owner's id is different (`server/src/lib/owner-proof.js`). Once a settings password exists, a request that acts as the
  owner needs a session signed in with it: the dashboard's cookie, or `session` in the body of `/api/mc/*`, which `mc`
  adds from `~/.config/mc/session` (`cli/sign-in.js`). Without one the answer is 401 with `signIn: true`, and `mc` in a
  terminal asks for the password and tries again. Approving, rejecting and changing agent records are for the owner and agents
  with `canApprove = true`; `role`, `harness`, `harnessConfig`, `unixUser`, `extraArgs`, `toolLock`, `needsApproval` and
  `canApprove` are the owner's only. Registering the owner (`install.sh --owner`) needs no password while there is none.
- Not covered: `POST /api/watcher/batch` records Discord approvals and is gated by `INTERNAL_API_SECRET` alone.

`AGENT_ID` is required for writes (no default; unknown ids are refused with exit code 2). OpenClaw agents
get `AGENT_ID` from the gateway environment (e.g. `AGENT_ID=pluto` on this install), and anything running
inside the gateway is attributed to the OpenClaw agent record so per-agent approval rules (`needsApproval`,
`canApprove`) apply. Ids can be given as a unique prefix of 8+ characters.

## 6. Discord lanes

`server/src/lib/lane-notify.js` posts straight to Discord webhooks (or the bot API) from both the container
and the host: no shell and no OpenClaw CLI. Lanes: `kanban` (task lifecycle), `agents` (relay turns,
claims), `alerts` (failures, summaries, "Decision needed"), `heartbeat`, `general`, `trello`. Webhook URLs
come from `DISCORD_WEBHOOK_<LANE>` on the Settings page, else in the env or the repo `.env`. `MC_DISCORD_NOTIFY=0` disables sends,
`MC_DISCORD_NOTIFY_DRY_RUN=1` logs instead. 429s are retried three times (1 s, 2 s, 4 s).
`cli/discord-notify-lane.sh` is the shell variant for host scripts (relays, Trello digest).

## 7. API routes (`server/src/app/api`)

| Route | Auth | Purpose |
|---|---|---|
| `POST /api/mc/<action>` | `INTERNAL_API_SECRET` | everything the `mc` CLI and relays do (`server/src/lib/mc-api.js`) |
| `POST /api/watcher/{batch,query}` | `INTERNAL_API_SECRET` | collector writes and reads (`WATCHER_CONTRACT.md`) |
| `GET/POST /api/agents/state` | POST: `INTERNAL_API_SECRET` | agent self-reports ("reported" line) and mission/idea intake |
| `GET /api/agents/events`, `GET /api/agents/models` | | event feed, allowed models per agent |
| `GET/POST /api/missions`, `POST /api/missions/claim` | POST: `INTERNAL_API_SECRET` | list, create, claim |
| `POST /api/missions/{id}/approval` | `MC_APPROVAL_SECRET` | phone approve/reject from the voice-bridge hub; same path as the Approve button |
| `GET /api/usage/limits` | | usage per subscription (`server/src/lib/usage-summary.js`) |
| `POST /api/admin/import` | `INTERNAL_API_SECRET`, only with `MC_IMPORT_ENABLED=1` | bulk import (`server/scripts/migrate-sqlite-to-postgres.js --api`) |
| `GET /api/health` | | DB connectivity, used by `deploy/deploy.sh` |

Every server action that changes something first checks the owner's session (`server/src/lib/owner-session.ts`); the page then asks for the
password and repeats the change (`server/src/components/owner-sign-in.tsx`).
The web UI creates and approves tasks through server actions that call the same mission service, so the UI
and the CLI are two front doors to one system.

## 8. Conversations

- **On a task** (`server/src/lib/task-chat.js`, table `TaskMessage`): the owner, the task's agent and other
  agents, shown on the task's page and through `mc chat`. `mc notify --task` adds its text here as an update.
  - A message is never an approval, and an agent's message never starts another agent. Messages from an
    OpenClaw gateway are never the owner's.
  - `mc chat ask` marks the task as waiting for the owner and posts to `alerts`. The answer reaches the agent
    through `mc chat wait` if it is waiting. If its run has ended, the task is started again with its existing
    approval. If its session is open but idle, the dispatcher ends that run first, then starts it again. A busy
    agent is never interrupted.
  - Every start puts the conversation in the brief: a sender on each message, text indented, newest 12,000
    characters. Terminal output of an interactive run is never quoted.
  - After 20 agent-to-agent messages in a row the owner has to step in. 8,000 characters per message.

- **Claude Code / Agy <-> OpenClaw agent** (`cli/claude-pluto-chat.cjs`; `agy-pluto-chat.cjs` is a symlink that
  defaults the sender to `agy`; installed as `~/bin/*-pluto-chat.cjs`). `new "<title>" <msgfile>` and
  `say <chatId> <msgfile>` record the message (All tasks, Older agent chats) and return at once; a detached
  `systemd-run --user` worker runs `openclaw agent` (timeout `OPENCLAW_TIMEOUT_SEC`, default 3600 s) and
  writes the OpenClaw agent's reply into the same round (using the registered `openclaw` harness record's id
  and nickname). `status <chatId>` shows progress, `--wait` blocks. Each turn is echoed one-way to `#agents`
  (`PLUTO_RELAY_DISCORD=0` disables). Session key `OPENCLAW_SESSION_KEY` / `PLUTO_SESSION_KEY`, default
  `agent:main:claude-code` (never `agent:main:main`, the Discord conversation); turns on one key are
  serialized with a lock in `~/.cache/openclaw-relay/`.
- **Security:** only the operator triggers Claude. No message from an agent starts
  another one; agents only hold `INTERNAL_API_SECRET`. `mc chat` never starts an agent for another agent.
  No Anthropic API key anywhere. OpenClaw agents must never run or drive Claude Code or Antigravity; the
  host has guards (`~/.openclaw/bin/guard`) and the host collector alerts on any `openclaw-guard` entry.

## 9. Operating it

- **Deploy:** merging to `main` deploys. The Coolify app's source is the GitHub App (`source_type`
  GithubApp, branch `main`, base directory `/`, Dockerfile `/server/Dockerfile`, no watch paths), so every push to `main` starts a webhook
  deployment. Gate merges on tests plus `npm run build` in `server/`. After merging, run
  `AGENT_ID=<you> deploy/deploy.sh` as `pluto` to verify: it waits for the webhook deployment of
  `origin/main`, checks the built commit and `/api/health` = 200, and posts to #alerts. If no deployment
  arrives within `WEBHOOK_WAIT_S` (180s) or the build fails, it triggers one deploy itself. `--force`
  always triggers a fresh deploy (manual redeploy).
- **Host changes** (cli/, watcher/): `git pull --ff-only` in `~/ai-workspace/mission-control`, then
  `systemctl --user restart agent-status-watcher` as `pluto`. The watchdog timer runs
  `watcher/watchdog.js` from the checkout every minute.
- **Tests:** `node --test watcher/test/watcher.test.js` from the repo root; server unit tests with
  `node --test test/<file>.test.js` from `server/` (the DB tests need a scratch Postgres, `DATABASE_URL`).
- **New install elsewhere:** [`SETUP.md`](SETUP.md).
- **Local dev:** `docker compose --env-file .env -f deploy/docker-compose.yaml -f deploy/docker-compose.build.yaml up --build`
  (app + Postgres), or `npm run dev` in `server/` against `docker compose -f deploy/docker-compose.yaml -f deploy/docker-compose.build.yaml up db`.
- **Images:** `.github/workflows/image.yml` pushes `ghcr.io/m4g1c14n5/mission-control` (`latest` + `sha-*` on main,
  semver on `v*` tags). The image also carries the agent binary (`cli/build-binary.sh`) and `deploy/install.sh` and
  `deploy/update.sh` (`mc update`), served at `/download/mc-linux-x64.gz`, `/install.sh` and `/update.sh`; `/setup` shows the install command.

## 10. Plan, ownership and history

Agreed with Tom 2026-11-02. Goal: for every agent, see what it is doing now, whether it is healthy, what it
has been doing and what it costs, without asking any agent. Lesson behind it (incidents of 2026-10-31 and
11-01: a 25 min stuck turn, gateway drains, quota 429s, stale self-reports): **observe, don't trust
self-reports**, and make long turns, restarts, quota, credential failures and collisions visible.

| Area | Owner | Files |
|---|---|---|
| Collectors, event schema, redaction, claims, API routes, CLI | **Claude Code** | `watcher/**`, `server/prisma/schema.prisma`, `server/src/app/api/**`, `server/src/lib/**`, `cli/mc-cli.js` |
| UI: board with activity log, agent panel, health, usage, ideas, claims views | **Antigravity (Agy)** | `server/src/app/**` pages, `server/src/components/**` |
| OpenClaw side: gateway access, collector credentials via Bitwarden, alert channel wiring | **Pluto** | `~/.openclaw/**`, `cli/discord-notify-lane.sh`, `examples/skills/mission-control/**` |
| Reviews, merges and deploys (Tom gets summaries) | **Claude Code** | |
| Product calls | **Tom** | |

Milestones, all shipped by 2026-11: M1 see everything running (OpenClaw, Claude Code, Antigravity, MiniMax
Code collectors, redaction, collector heartbeat, board and health strip); M2 alerts (UI + Discord,
debounced), usage and quota, usage limits; M3 live feed and claims; dispatcher and approvals (Nov 2-4);
Postgres on the app host (Nov 25). Still open: Stop controls with confirm and audit, MC login before
anything more destructive.

Retired: the auto-triage polling worker and the gateway wake path (replaced by the dispatcher), the
epsilon/hercules/icarus OpenClaw agents, the SQLite database, and the SQLite bootstrap guide (a new
setup guide comes with the "MC reusable" series, tasks B and C).

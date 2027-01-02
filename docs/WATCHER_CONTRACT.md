# Watcher: data contract

Status: **v1, 2026-11-02.** Owner: Claude Code. Consumers: the Mission Control UI (Agy) and the host collectors (Claude).

The collectors observe every agent on the agent host and write what they see into Mission Control's database (Postgres on the app host, reached only through `POST /api/watcher/batch` and `/api/watcher/query`, see `server/src/lib/mc-api.js`). The UI only reads. This file is the contract between the two: tables, allowed values, and the rules every writer follows. Change it by PR before changing either side.

Background: [`ARCHITECTURE.md`](ARCHITECTURE.md) (system and roadmap), the appendix below (original status watcher design: OpenClaw sources and status rules), [`watcher/ANTIGRAVITY.md`](../watcher/ANTIGRAVITY.md) (Antigravity sources).

## Tables

All defined in `server/prisma/schema.prisma`. Every change is additive (optional columns, new tables), because the container runs `prisma db push` on every start (a destructive change makes it fail to start).

### `AgentState`: one card per agent

Existing columns keep their meaning. New optional columns, written only by collectors:

| Column | Meaning |
|---|---|
| `runtime` | `openclaw` \| `claude-code` \| `antigravity` \| `minimax-code` |
| `source` | `observed` (a collector wrote `status`) or `reported` (the agent's own POST) |
| `status` | see [Status values](#status-values) |
| `statusReason` | short, redacted reason, e.g. `no transcript event for 7m` |
| `currentTask` | what the agent is doing, as observed (tool label, MC task title) |
| `reportedTask` | the agent's own self-report, shown separately as "reported" |
| `model` | model in use, or the last failover target |
| `sessionKey`, `runId` | the runtime's session / conversation id and run id |
| `lastEventAt` | newest activity the collector saw (drives "last activity 12s ago") |
| `observedAt` | when a collector last refreshed this row; older than 30 s means "stale", show a warning |
| `lastError` | short, redacted |

Agent ids come from the registered `AgentState` records (e.g. `claude`, `agy`, `max`, and any OpenClaw agent such as `pluto`). Each harness collector (`claude-code`, `antigravity`, `minimax-code`, `openclaw`) reports under whichever `AgentState` record has that `harness` on this host (`openclaw` skips when no OpenClaw agent is registered). Collectors never create new agent rows; an unknown id is ignored by `McDb`.

### `AgentEvent`: append-only activity feed

| Column | Meaning |
|---|---|
| `agentId` | `AgentState.id` |
| `ts` | when it happened, from the source (not insert time) |
| `runtime` | `openclaw` \| `claude-code` \| `antigravity` \| `minimax-code` \| `relay` \| `host` |
| `kind` | see [Event kinds](#event-kinds) |
| `severity` | `info` \| `warn` \| `error` |
| `detail` | short, redacted summary (max 200 chars) |
| `tool`, `model`, `sessionKey`, `runId` | optional context |
| `tokensIn`, `tokensOut` | per model call, when the runtime reports them |

Retention: 14 days or 10,000 rows, whichever comes first; the collector prunes. *(Default from the watcher spec; Tom hasn't confirmed yet.)*

### `Claim`: who is working on a shared resource

Active claim = `releasedAt IS NULL AND expiresAt > now`. At most one active claim per `resource` (enforced by the claims API, not the DB). Claims expire (default 2 h) so a crashed agent never holds one forever. Resource names are `<area>:<thing>`, e.g. `openclaw:memory-index`, `openclaw:config`, `openclaw:credentials`, `repo:mission-control/watcher`.

### `UsageHourly`: model usage per agent, provider and model

One row per agent, provider, model and hour (`hour` = start of the hour, UTC; `id` = `<agentId>|<provider>|<model>|<hour ms>`). Counters only ever grow within the hour. Kept 90 days.

| Column | Meaning |
|---|---|
| `agentId`, `runtime` | who made the calls |
| `provider`, `model` | e.g. `minimax` / `MiniMax-M3`; `anthropic` / `claude-opus-5-5` for Claude Code; `antigravity` / the model label for Agy |
| `calls` | model responses, any status |
| `errors`, `limited` | responses with HTTP >= 400; of those, 429/402 (rate limit, quota, billing) |
| `tokensIn`, `tokensOut` | prompt tokens (including cache reads and writes) and output tokens |
| `cacheRead` | part of `tokensIn` served from the prompt cache (OpenClaw only for now) |
| `costUsd` | cost as reported by the runtime (OpenClaw only; Claude and Agy are subscriptions) |

### `AuthProfile`: model credentials and cooldowns

One row per agent and auth profile (`id` = `<agentId>|<profileId>`), replaced every 15 s from the agent DB's `auth_profile_store` / `auth_profile_state` (the data behind `openclaw models auth list`; the CLI itself needs ~470 MB and seconds per run, too heavy to poll). A profile is unusable while `cooldownUntil` or `disabledUntil` is in the future (`cooldownReason` / `disabledReason`: `rate_limit`, `billing`, `auth`, ...); past values are stale history kept by OpenClaw, not an active cooldown. Labels are not stored (they can contain account ids).

### `Collector`: collector heartbeat

One row per collector (`openclaw`, `claude-code`, `antigravity`, `minimax-code`, `host`). `observedAt` older than 30 s means that collector is down, and the UI should mark its agents' cards as stale instead of trusting them.

## Status values

| Status | Meaning |
|---|---|
| `offline` | runtime not running (OpenClaw gateway down; for Agy, daemon down and no session) |
| `idle` | runtime up, nothing in flight. Agy with only the remote-control daemon: `idle`, `statusReason = "remote-control only"` |
| `thinking` | model call in flight |
| `tool` | a tool is running (`currentTask` = tool label) |
| `waiting` | waiting on a background job or an approval |
| `stuck` | turn in flight, no events for more than 5 min |
| `timed_out` | latest run hit a timeout (sticky 10 min) |
| `error` | latest run failed (all models failed, auth/secret failure, lock timeout; sticky 10 min) |
| `degraded` | runtime up but unhealthy (gateway liveness warnings, channel down) |

Legacy self-reported values (`online`, `working`) may still appear on `source = reported` rows; show them with a neutral badge.

## Event kinds

| Kind | When |
|---|---|
| `run_start`, `run_end` | a turn / run begins or ends (`detail` = outcome) |
| `tool` | a tool call (`tool` = name, `detail` = short label, never raw arguments) |
| `model_call` | a model request completed (`model`, tokens, `detail` = status code) |
| `failover` | model fallback or auth-profile rotation |
| `timeout`, `error` | failures (`severity = error`) |
| `channel` | Discord or other channel up/down |
| `gateway` | gateway start, stop, drain, restart |
| `config` | config reload or change |
| `cron` | scheduled job ran, missed or failed |
| `claim` | claim taken, released or expired |
| `cooldown` | an auth profile entered cooldown or was disabled (`warn`, alerted as quota) or became usable again (`info`) |
| `guard` | a blocked forbidden action (e.g. an `openclaw-guard` journal entry: an OpenClaw agent tried to run Claude Code or Antigravity). Always `severity = error` and alert |
| `notify` | a notification sent via `mc notify <lane>` (`runtime = mc`, `tool = lane`, `runId = taskId` when tied to a task, `detail` = redacted text) |

## Rules for writers

1. **Redact before writing.** Every string goes through `watcher/redact.js` first: API key shapes, bearer tokens, JWTs, long high-entropy strings. Store summaries, never conversation content, thinking, raw tool arguments, command lines or prompt text.
2. **Read sources read-only.** Agent databases opened with `mode=ro` and a short busy timeout; never hold a transaction against a runtime's own DB.
3. **Short writes.** Every write of one pass is queued and sent as one batch (one transaction on the server). Redaction happens here, before anything leaves the agent host.
4. **Heartbeat every pass**, even when nothing changed.
5. **Sub-agents roll up** into their parent's card. Agy sub-agents count on the `agy` card, with `sessionKey` set to the sub-agent's conversation id.

## For the UI (Agy)

- Read `AgentState`, `AgentEvent`, `Claim` and `Collector` directly with Prisma in server components (`dynamic = "force-dynamic"`).
- Board: status badge + `statusReason`, "last activity" from `lastEventAt`, `model`, open claims, and a "reported" line when `reportedTask` is set. Stale warning when `observedAt` (or the runtime's `Collector.observedAt`) is older than 30 s.
- A live feed endpoint (SSE) comes in M3; until then poll with `AutoRefresh`.

## Running the watcher

- Code: `watcher/agent-status-watcher.js` (one process, a pass every 5 s), `watcher/collectors/*`, `watcher/lib/{collector,mcdb,redact}.js`. Node 22+ (`node:sqlite` for reading agent DBs, fetch); no npm dependencies.
- Config: every key in `deploy/.env.example`, read from the environment, the repo `.env` or `~/.config/mc/env` (`server/src/lib/mc-config.js`). `MC_API_URL` and `INTERNAL_API_SECRET` are required, and each enabled collector declares the keys it needs. A missing key stops the watcher before the first pass with a message naming the key, exit code 78, which the unit does not restart.
- Service: `deploy/systemd/agent-status-watcher.service` is a template (`@MC_DIR@`, `@NODE@`); `deploy/systemd/render-units.sh --out ~/.config/systemd/user` renders it for the host as a user unit running from the host checkout. After pulling a new `main`: `systemctl --user restart agent-status-watcher`.
- Health: `mc doctor` checks config, the API, the secret, every enabled collector's heartbeat and #alerts delivery (`--send` posts a test message).

### Collectors: one interface, picked by config

`MC_COLLECTORS` lists the collectors that run, in order: built-in names (`openclaw, antigravity, claude-code, minimax-code, host, projects, dispatcher, limits, alerts`, the default) and/or module paths (absolute or relative to the repo root). Leaving a name out disables that collector; no code edit needed. `alerts` always runs last, because it reads what the others wrote.

Every collector module exports a descriptor (`watcher/lib/collector.js`):

```js
module.exports.collector = {
  name: 'host',          // heartbeat id (Collector row)
  every: 6,              // run on every Nth pass (default 1; self-throttling collectors keep 1)
  requires: [],          // config keys checked before the first pass
  create: (mc, log) => new HostCollector(mc, log), // object with tick(), optional start()/stop()
};
```

The watcher wraps each into the shared runtime shape `{ name, every, poll(), heartbeat(status, detail), start(), stop() }`. A failing `poll()` writes an `error` heartbeat for that collector and the pass goes on. A collector that is turned off on the Settings page is not polled and writes the heartbeat status `off`; the dispatcher can't be turned off there, because it also ends runs (starting agents can). To add a source, write a module like this anywhere and add its path to `MC_COLLECTORS`.
**Settings page.** At most every 10 s, before a pass, the watcher reads what the owner saved there (`POST /api/watcher/query` with `{ "name": "settings" }` gives `{ KEY: value }`) and uses it instead of its own config (`watcher/lib/settings.js`). Only the keys in `server/src/lib/settings.js` count, never where the API is, its secret or a path. If Mission Control can't be reached, the last values stay. The watchdog keeps a copy in `~/.local/state/agent-status-settings.json` (mode 600), so it can still post when Mission Control is down.

**Boxes.** Every 6th pass the watcher writes `DataStore` `box:<hostname>` with `{ host, user, version, checkout, collectors, at }`: the Settings page lists the boxes from it.
- Logs: `journalctl --user -u agent-status-watcher`.
**Agents beyond the main one.** The `claude-code`, `antigravity` and `minimax-code` collectors each report on one
agent per harness (`watcher/lib/agent-ids.js`). The dispatcher observes every other agent it can start
(`watcher/lib/presence.js`, every 10 s, any harness, no config): is its run there (systemd unit or tmux session), and
when did its tmux window last print something. Less than a minute ago is working, longer is quiet, and a run that asked
the owner is waiting. Only times are read, never the screen. An agent with no run is ready. Sessions a person starts by
hand for such an agent are not seen.

It also takes over an agent that has a collector for as long as that collector can't tell: the agent's run is on
another of its harnesses, or another agent's run is on the one the collector watches. Antigravity events and usage then go to the
agent that is running. On Claude Code and MiniMax Code they stay with the collector's agent.

- Tests: `node --test watcher/test/*.test.js` (parsers and redaction, using real log lines from past incidents).

### v1 sources and limits

| Runtime | Source | Limits |
|---|---|---|
| OpenClaw | gateway journal (failures, failovers, quota, secrets, restarts, config, Discord) + agent transcript DBs (turn starts, tool calls, last activity) | the gateway logs no line when a turn succeeds; a plain assistant reply in the transcript ends the turn. Model-call successes go only into `UsageHourly`, not the event feed |
| Antigravity | per `ANTIGRAVITY.md`: session processes, newest `transcript.jsonl` (step metadata, tokens), model label from the CLI log | the newest transcript is taken as the active conversation |
| Claude Code | summaries from Claude's own exporter (`watcher/exporters/claude-code-exporter.js`, system service `claude-code-exporter` running as `claude`, writing `/var/lib/agent-status/claude-code/` which `pluto` can read but not write): latest status per session, tool name and short label, model, tokens, turns, tool errors | falls back to process/CPU level if the export is missing or older than 30 s. Install/update: copy the exporter to `/opt/agent-status/` and the unit to `/etc/systemd/system/` (root), then `systemctl restart claude-code-exporter` |
| MiniMax Code | `~/.minimax/v2/sqlite/runtime-state.sqlite` (read-only: `local_runtime_sessions`, `local_runtime_query_view_states`, `local_runtime_message_rows`, `local_runtime_token_usage`), `~/.minimax/config.yaml` (`defaultModel`), and `mcode` session processes | never copies `local_runtime_sessions.title` (which stores raw prompt text in `mcode exec`) or raw message/tool payloads |
| Host | gateway and Agy daemon units, Ollama, Bitwarden lock state, root disk | events on changes only |
| Projects | every 5 min: folders in `~/ai-workspace` (skipping hidden ones and worktrees), `summary.md` (description, status, Coolify UUID), local git (branch, last commit, uncommitted files, ahead/behind the last fetch) and GitHub via `gh api` (visibility, default branch, last push, open PRs/issues). Writes the `Project` table | no `git fetch`, so ahead/behind is as of the last fetch |
| Guard | `openclaw-guard` journal entries (an OpenClaw agent tried to run Claude Code or Antigravity) | always `error`, alerted (see [Alerts](#alerts)) |

## Usage and quota

- **OpenClaw:** every `[model-fetch] response ... status=` gateway line adds a call (and an error / limited hit) for the primary OpenClaw agent record (harness `openclaw`). Tokens and cost come from the `usage` of each assistant message in the agent transcript DBs. Auth profiles are read every 15 s for every OpenClaw agent; entering and leaving cooldown emits a `cooldown` event (the first read after a watcher start only records state).
- **Claude Code / Antigravity:** each `model_call` event from their collectors adds a call with its tokens.
- Calls made while the watcher is down are not counted (the journal replay on start only rebuilds state).

For the UI: the usage view groups `UsageHourly` by agent and provider over a time range; the quota strip shows `AuthProfile` rows with an active cooldown plus open `quota:*` incidents from `DataStore` key `alerts`.

## Usage limits

5-hour and weekly limits per subscription, one entry each for `claude`, `minimax` and `google` (subscriptions and their UsageHourly providers: `server/src/lib/usage-summary.js`). `watcher/collectors/limits.js` writes them every minute to `DataStore` key `usage-limits`:

```json
{"v":1,"updatedAt":"…","subscriptions":[{"id":"claude","label":"Claude","plan":"Claude Max","providers":["anthropic","claude-cli"],
  "limits":{"state":"ok|stale|unavailable","source":"claude-statusline","observedAt":"…","error":null,
            "block":{"pct":38,"resetsAt":"…"},"week":{"pct":61,"resetsAt":"…"}}}, …]}
```

- **Claude:** Claude Code passes `rate_limits` (five_hour / seven_day) to its status line command. `watcher/exporters/claude-statusline-bridge.js` is claude's `statusLine` command (`~/.claude/settings.json`, installed at `/opt/agent-status/`) and saves only those numbers and the model name to `/var/lib/agent-status/claude-code/rate-limits.json`. Nothing ever runs the claude CLI or reads its credentials. The numbers move only while an interactive session renders its status line (headless `-p` runs don't): older than 15 min is `stale`; a window whose reset time passed shows no percentage (`rolledOver`).
- **MiniMax:** the token plan quota API (`https://www.minimax.io/v1/token_plan/remains`, legacy `coding_plan/remains` as fallback; `MINIMAX_QUOTA_URLS`) with vault item `minimax-global-key` via `bw-get.sh`, cached an hour. Remaining percent or counts are turned into percent used.
- **Antigravity (`google`):** no quota source yet, always `unavailable`.

`GET /api/usage/limits` (website) adds today (tokens = in + out, output, messages = calls, rolling last hour), the last 7 local days (America/Toronto) and models today from UsageHourly, per subscription (types: `server/src/lib/usage-summary.d.ts`). The `/usage` page shows it as Subscriptions cards; the voice-bridge hub publishes it as the phone's `limits` and `usage` topics. Plan labels: `USAGE_PLAN_<ID>` env on the website.

## Dispatcher

`watcher/collectors/dispatcher.js` turns Mission Control tasks into work. Every 15 s it looks at to-do tasks assigned to an **agent with a harness**: an `AgentState` record whose `harness` is set (MC task 769bc310). Records without one (the owner, retired agents) are board-only. An agent with a `host` is only started by the watcher on that host; `MC_DISPATCH_AGENTS` (if set) limits the ids.

**Agent records.** `id`, `name` (nickname), `role` (one line, editable in the agent's panel), `picture` (one of the built-in robots), `harness`, `defaultModel`, `unixUser`, `workdir`, `extraArgs`, `harnessConfig` (`command`/`models` for custom, `project` for antigravity, `session` for openclaw), `instructions` (extra brief lines), `host`, `needsApproval`, `canApprove`, `harnesses`, `toolLock`. Made by `mc agent add` (wizard or flags), changed with `mc agent set`. The watcher probes each of its agents every 6 h: harness health in `DataStore` `agent-health:<id>` (dashboard warning, `mc doctor`), the live model list in `agent-models:<id>` (model pickers and validation, over `server/config/agent-models.json`).

**Harnesses** (`watcher/lib/harnesses.js`, keyed by harness, never by agent id). Every run gets `AGENT_ID=<id>` in its environment.

| Harness | Start (interactive tmux by default; `--headless` runs non-interactively) | Models listed by | Stop / ended |
|---|---|---|---|
| `claude-code` | tmux: `claude --remote-control <unit> --permission-mode auto [--model] [extraArgs] "<brief>"` (headless: `claude -p "<brief>" --permission-mode auto [--model] [extraArgs] --output-format json`) | Claude Code's `initialize` control request (what `/model` shows) | tmux session + unit |
| `minimax-code` | tmux: `mcode [--model] [extraArgs] "<brief>"` (headless: `mcode exec --cwd <workdir> --permission full [--model] [extraArgs] --output-format json --input - < brief`) | `~/.minimax/config.yaml` (mcode's own list; `/v1/models` is unreliable) | tmux session + unit |
| `custom` | the record's command template: `{prompt}` `{brief}` `{model}` `{cwd}` `{agent}` `{task}` `{out}` | optional `models` command, one id per line | tmux session + unit |
| `antigravity` | interactive `agy --remote-control` in tmux socket `mc`, brief pasted, link posted | `agy models` | tmux session (closed 5 min after the task ends) |
| `openclaw` | relay to a gateway agent session (`harnessConfig.session`, default `agent:main:mission-control`), logged under All tasks, Older agent chats; checkout installs only | `openclaw models list` (model managed in OpenClaw) | none (gateway session) |

**Several harnesses per agent** (`server/src/lib/agent-harness.js`). The record's own columns are its default harness. `harnesses` lists the others, each with its own `defaultModel`, `unixUser`, `workdir`, `extraArgs`, `harnessConfig` and `start`: `auto` (the dispatcher starts tasks on it) or `ask`, the default (the owner approves every task that uses it; the owner picking it for a task is that approval). A task names one in `Mission.harness`; null is the agent's default, and text in a task never picks one. Name, role and instructions are the same everywhere.

- Only the owner changes the list (`mc agent harness`, the agent's page), never from inside the OpenClaw gateway.
- `toolLock = true` means the agent's tools are restricted by its default harness: every other one asks, whatever `start` says, and the default can't be swapped.
- OpenClaw is never one of several, in either direction.
- Changing a harness never changes whether an agent's own tasks need approval: the record keeps what it was.
- A harness removed while a task names it: the start fails with that reason. It never falls back to the default.
- Model lists and health checks of the others are in `agent-models:<id>@<harness>` and `agent-health:<id>@<harness>`.
- `openMissions` gives tasks with a harness only to a watcher that asks with `harnesses: true`; an older one would start them on the default.

CLI runs (the first three) run in an interactive `tmux -L mc` session wrapped in a transient unit `mc-<agent>-<task8>-<n>` by default (`dispatchInfo` = `tmux session <unit> as <user> (model ...)`), or headless when `harnessConfig.headless` is set (`mc agent set <id> --headless` or Window in the agent's panel, `dispatchInfo` = `headless run <unit> as <user> (model ...)`): `systemd-run --user` when the agent runs as the watcher's user, `sudo -n systemd-run --uid=<user>` (a system unit) otherwise. Brief and output live in the agent user's `~/.mc-dispatch/<agent>-<task8>{-brief.txt,.json}`. Rows written before harness records have no `as` (Max = user unit, Claude = system unit).

**Brief.** One template for every agent: `You are <nickname> (<id>), <role>.`, the task (id, title, priority, creator, description), the record's `instructions` (with `{owner} {mc} {id} {workdir} {repo} {worktrees}` filled in), then the claim / log / complete / notify commands with `AGENT_ID=<id>` and the stop and "Decision needed" rules. Project rules come from `AGENTS.md` / `CLAUDE.md` in the working folder. An agent running as another Unix user runs `mc` as the watcher's user through `sudo -u <watcher-user>`, which holds the config and secret.

1. **Approval.** Work for an agent with a harness other than `openclaw` that the owner didn't create (`createdBy` is an agent with `needsApproval = true` or `harness = openclaw`, `api`, `intake`, or an agent outside the trusted harnesses `claude-code` / `antigravity`) has `approval = needed`. Agents with `canApprove = false` (or `harness = openclaw`, or running inside the OpenClaw gateway) cannot approve/reject tasks or edit agent records. Once the owner has chosen a settings password, no agent can, except one with `canApprove = true`, and the owner's own id needs the password (`ARCHITECTURE.md`, section 5). On existing installs, the startup migration (`server/scripts/migrate-agent-approval.js`) sets `needsApproval = true, canApprove = false` on the `pluto` record so existing behaviour is preserved. The dispatcher posts a "Decision needed" message to #alerts; the owner approves with the Approve button, `mc task approve`, or (with `MC_OWNER_DISCORD_ID`, `DISCORD_CHANNEL_ALERTS` and a bot token) a check-mark reaction **from the owner's Discord account** (a cross rejects it). `mc` attributes anything run from inside the OpenClaw gateway (`fromOpenClaw`) to the registered OpenClaw agent record, whatever `AGENT_ID` says.
2. **Start.** Released tasks start the assigned agent through its harness (table above). Each run lives in its own systemd unit or tmux scope, so restarting the watcher doesn't stop it. The agent claims, works and completes the task itself.
2b. **Model choice.** The task's `model` (older tasks: a line `Model: <id>` in the description), else the `defaultModel` for the harness it runs on, else the harness default (no `--model`).
3. **Limits.** One dispatched task per agent at a time, never while the agent is busy, at most 10 automatic starts per agent per day (`MC_TIMEZONE`), and only tasks created after the dispatcher was first enabled (`DataStore` key `dispatcher`). A failed start is reported to #alerts and not retried automatically. Agy sessions are closed 5 min after their task completes or fails (or after 12 h).
3b. **Run ended without finishing.** When a headless run's unit is gone but its task is still open, the dispatcher records `run ended without completing (<reason from the output>)` and alerts #alerts once, naming `mc task restart <id>`. **Restart** (`mc task restart <id>` or the Restart button on the task page) works for open tasks whose run ended, failed to launch or was stopped, and for stopped tasks: it sets the task back to pending, clears `dispatchedAt`/`dispatchInfo`, and keeps the previous run in `note`. The dispatcher starts the agent again on its next pass.

4. **MiniMax Code run reports.** When a dispatched run of a minimax-code agent (Max) ends (completed, failed, crashed, or failed to launch), Tom gets a DM from the bot within ~15 s with the task title, outcome, summary, key artifacts (PR and other URLs, no query strings) and blockers/open items, all redacted (`watcher/collectors/max-report.js`). The same text is logged under All tasks, Older agent chats, as a finished chat with sender `max`. If the bot API fails it falls back to `openclaw message send`, then to #alerts. One report per task; reported ids live in `DataStore` key `max-reports` (only runs dispatched after the feature was enabled).

Fields on `Mission`: `createdBy`, `approval`, `approvedBy`, `approvedAt`, `approvalAlertId`, `dispatchedAt`, `dispatchInfo`, `harness`, `model`.

## Alerts

`watcher/collectors/alerts.js` (rules in `watcher/lib/alerts.js`) posts to Discord **#alerts** every 15 s pass: **one message per incident, then one "Recovered" message**. A condition that clears before its hold time is never posted. Alerts only read Mission Control; they never start or message an agent.

| Incident | Rule | Hold before posting | Recovers when |
|---|---|---|---|
| Stuck turn (`stuck:<agent>`) | card `status = stuck` (any runtime) | 1 min | not stuck for 1 min |
| Long turn (`long:<agent>`) | OpenClaw agent busy (`thinking`/`tool`/`waiting`/`stuck`) without a break | 30 min (`ALERT_LONG_TURN_MIN`) | not busy for 1 min |
| Agent error / turn timed out (`error:<agent>`) | OpenClaw card `status = error` or `timed_out` (all models failed, lock timeout, run failure; Agy step failures are routine and not alerted) | none | cleared for 1 min (sticky statuses last 10 min) |
| Gateway down (`gateway:down`) | OpenClaw agent card (`harness = openclaw` or `runtime = openclaw`) `offline` | 1 min | back for 1 min |
| Gateway degraded (`gateway:degraded`) | OpenClaw agent card (`harness = openclaw` or `runtime = openclaw`) `degraded` (draining, stopping) | 2 min | back for 1 min |
| Quota / rate limit (`quota:<agent>:<provider>`) | event: `model_call` HTTP 429/402, `error` "usage limit", `failover` reason billing/rate limit, `cooldown` (warn) | none | 30 min without another hit |
| Secret failure (`secrets:<agent>`) | event: `error` about an unavailable credential / SecretRef | none | 30 min quiet |
| Bitwarden locked (`secrets:bitwarden`) | host heartbeat says `bitwarden locked` or `unauthenticated` (`unknown` after 10 min) | none | unlocked for 1 min |
| Forbidden launch (`guard`) | event: `kind = guard` | none | 30 min quiet |
| Collector down (`collector:<id>`) | heartbeat older than 60 s (host 2 min, projects 12 min, limits 3 min); or `status = error` for 2 min; `claude-code` degraded (exporter stale) for 5 min | 1 min | heartbeat fresh for 1 min |

- Cards whose `observedAt` is older than 60 s are skipped (that's a collector-down incident, not an agent one).
- Repeats of an event incident are counted, not posted; the "Recovered" message gives the total.
- Opening and recovery are also written as `AgentEvent` rows (`agentId = watcher`, `kind = alert | recovered`), in the same pass as the state. The board's activity log reads those. Without a Discord lane the post is skipped and the alert still counts as told; a failed post is tried again on the next pass and logged once it is through.
- At most 20 posts an hour (`ALERT_HOURLY_CAP`); beyond that one "Alerts muted" notice an hour.
- Open incidents and the event cursor live in `DataStore` key `alerts` (`{ cursor, incidents: { [key]: { title, detail, severity, since, lastTrue, alertedAt, count } } }`), so a restart neither repeats nor loses an alert. The UI may read it for an "open incidents" view.
- **Watcher down:** the alerts run inside the watcher, so `watcher/watchdog.js` runs every minute from the user timer `agent-status-watchdog.timer` and posts when the newest `Collector` heartbeat is older than 2 min (state in `~/.local/state/agent-status-watchdog.json`). Install: copy both `deploy/systemd/agent-status-watchdog.*` units to `~/.config/systemd/user/`, then `systemctl --user daemon-reload && systemctl --user enable --now agent-status-watchdog.timer`.
- Not covered yet: Discord channel down, cron missed/failed, claim collisions.

---

# Appendix: original status watcher design (2026-10-31)

Kept for background (formerly `AGENT_STATUS_WATCHER.md`). The sections above are the current contract; where they differ, they win.


Status: **planned** (MC task `8dacefc0-85ce-45b2-9b9c-68eb950d6779`, high priority). Owners: Pluto + Claude Code.
Start: after the OpenClaw 2026.9.36 post-upgrade checks are complete. Written 2026-10-31.

Part of [`ARCHITECTURE.md`](ARCHITECTURE.md) section 10 (milestone M1). That plan extends this watcher to
Claude Code and Antigravity, adds redaction, claims and usage, and assigns owners.

### 1. Problem

Mission Control's agent dashboard (`AgentState`) is only as fresh as the agents' own reports. Agents are
expected to `POST /api/agents/state` "every N seconds" (`server/src/app/api/agents/state/route.ts`), and
`server/src/lib/mission-service.js` updates it on claim/complete. That design fails in exactly the cases that matter:

- an agent that **times out, crashes, gets aborted or is cut off mid-turn never reports**, so the card keeps its last value
- a model that "forgets" to report leaves the card stale
- nothing distinguishes "idle" from "dead", or "working" from "stuck"

Evidence from the live DB on 2026-10-31:

| agent | status shown | lastActive | reality |
|---|---|---|---|
| epsilon | `working`, "Monitoring task queue…" | 2026-07-16 | idle for 3.5 months |
| hercules | `online`, "Standing by…" | 2026-05-21 | unknown for 5 months |
| pluto | `working` | stale | `recentActivity` is malformed (an object with a `push` key, not an array) |
| icarus | `online` | never | never reported |

On 2026-10-31 Pluto worked for 10-15 minute stretches (baseline snapshot, token fix, upgrade review) while MC
showed nothing; three turns were killed by the 15-min relay limit and one by a gateway restart, all invisible.

### 2. Goal / non-goals

**Goal:** a small, deterministic watcher (no LLM) that observes OpenClaw from the outside and keeps
`AgentState` accurate within ~10 s, including failures, with no cooperation from the agents.

**Non-goals:** judging the quality of agent work; reading or copying conversation content into MC (privacy);
replacing Mission/task tracking (agents still claim/complete tasks); controlling agents (read-only observer).

Agent self-reports stay **optional** ("what I'm working on") and are shown as such, never as the source of
truth for liveness.

### 3. Architecture

```
            ┌───────────── agent host ─────────────────────────────────┐
 journald ──┤ openclaw-gateway logs ─┐                                  │
 agent DBs ─┤ ~/.openclaw/agents/*/agent/openclaw-agent.sqlite (ro) ──┐ │
 gateway  ──┤ CLI/API: channels.status, cron.list, gateway status ──┐ │ │
            │                                                      ▼ ▼ ▼
            │                          agent-status-watcher (Node 24, systemd user unit)
            │                            ├─ collectors (log tail / DB poll / API poll)
            │                            ├─ state machine per agent
            │                            ├─ writer -> MC SQLite (AgentState + AgentEvent)
            │                            └─ alerts -> Discord (#agents or lane webhook)
            └──────────────────────────────────────────────────────────────────────┘
                                   │ shared file
 MC container (Coolify) reads /data/coolify/applications/<APP_UUID>/database.sqlite
```

- Runs on the **host** (it needs journald, the agent DBs and the CLI, none of which are in the MC container).
- Its own systemd user unit `agent-status-watcher.service` (Restart=always), **separate cgroup from the gateway**, so
  it keeps reporting while the gateway is down. That's how "offline" gets reported.
- Node 24+ (`node`), same as the gateway. Node 24's `zlib` has zstd,
  needed for compressed transcript events (§4.2).
- Code lives in the MC repo (`watcher/agent-status-watcher.js` + `watcher/collectors/*`), versioned with the schema it writes.

### 4. Data sources (OpenClaw 2026.9.36)

#### 4.1 Gateway journal: primary, near-real-time
`journalctl --user -u openclaw-gateway -f -o json` (stream; resume with `--after-cursor` after restarts).
Lines observed in production today, and what each means:

| log pattern (component) | meaning -> watcher action |
|---|---|
| `[gateway] ready` | gateway up -> agents `idle` (unless a run is in flight) |
| unit stop / no lines + `systemctl --user is-active` != active | gateway down -> all agents `offline` |
| `[agent/embedded] [trace:embedded-run] prep stages: runId=… sessionId=…` | run starting -> `thinking` |
| `[agents/tool-policy] …`, `[bundle-mcp] …` | run preparing (ignore / keep `thinking`) |
| `[agent/embedded] embedded run timeout: runId=… timeoutMs=…` | -> `timed_out` (+ alert) |
| `embedded run failover decision … decision=fallback_model\|surface_error reason=… from=<model>` | model failover / failure -> record model + reason; `error` if surface_error |
| `[model-fallback/decision] … candidate_failed … reason=billing\|model_not_found\|timeout` | per-model failure reasons (402 credits, invalid ids, …) |
| `[agent] run <runId> ended with stopReason=…` | run finished -> `idle` |
| `[ws] ⇄ res ✓ chat.abort` | run aborted by client |
| `[diagnostic] lane task error … SessionWriteLockTimeoutError` | session lock contention -> `error` (lock) |
| `[diagnostic] liveness warning: reasons=event_loop_delay …` | gateway degraded -> flag all agents `degraded` |
| `[discord] gateway websocket closed code=…` / `Discord bot probe resolved` | channel down/up (+ alert on down > 60 s) |
| `[reload] config hot reload applied (…)` | config change (event log) |
| `[main-session-restart-recovery] resumed interrupted main session …` | run resumed after restart |

The agent is identified from `sessionKey` (`agent:<agentId>:<…>`), e.g. `agent:main:discord:direct:…`,
`agent:main:claude-code-3`. **Mapping:** OpenClaw `main` -> MC `pluto`; `epsilon`, `hercules`, `icarus` map 1:1.
Patterns are version-specific, so pin a parser per OpenClaw version (§9).

#### 4.2 Agent databases: ground truth for activity
`~/.openclaw/agents/<id>/agent/openclaw-agent.sqlite`, opened **read-only** (`mode=ro`, short busy_timeout,
never hold a transaction, so it can't block the gateway's WAL writers).
- `transcript_events(session_id, seq, created_at, event_json | event_zstd, …)`: newest `created_at` per agent
  = last activity. The event role/type gives the sub-state: assistant tool call -> `tool` (+ tool name);
  `wait`/process poll -> `waiting`; toolResult -> `thinking`. Many events are **zstd-compressed** (`event_zstd`),
  so decode with Node's zstd. Read only `role`/`type`/tool `name`; **never copy content**.
- `session_windows`, `session_progress_cards`, `session_pending_inputs`: session metadata, progress, queued input
  (discovery task: confirm which give "run in flight" directly).
- Poll every 5 s by `created_at > last_seen` (cheap, indexed by the PK).
(2026.6.6 used `sessions/*.jsonl` + `*.jsonl.lock` files. Those are gone in 2026.9.36, so don't rely on them.)

#### 4.3 Gateway API / CLI: health and schedules (poll 60 s)
- `openclaw channels status --probe` -> per-channel connected/works (Discord).
- `openclaw cron list` -> job enabled, next/last run, last status -> show on dashboard; alert on a missed/failed job.
- `openclaw gateway status --deep` -> version, health.
Prefer the gateway WebSocket API (`channels.status`, `cron.list`) over spawning the CLI (each CLI spawn costs
~4 s of Node boot on this HDD box). Auth: gateway token via the existing Bitwarden SecretRef path. **Storing
credentials is Pluto's job** (per Tom), not hard-coded in the watcher.

#### 4.4 Mission Control itself
`Mission` rows (claimed/active tasks) -> `currentTask` when an agent's session is tied to a claimed task
(match by agentId + `mc claim` time); the self-reported `currentTask` is shown as a secondary "reported" field.

### 5. Status model

Per agent, recomputed on every event and on a 5 s tick:

| status | rule |
|---|---|
| `offline` | gateway unit not active, or no gateway log for > 2 min and the API is unreachable |
| `degraded` | gateway liveness warning in the last 2 min, or channel down |
| `thinking` | run started, last event < 60 s ago, last event not a tool call |
| `tool` | last event is a tool call (show the tool name) |
| `waiting` | last event is `wait`/process poll on a background job |
| `stuck` | run in flight and no transcript event for > 5 min (alert) |
| `timed_out` | `embedded run timeout` for its latest run (sticky 10 min, alert) |
| `error` | surface_error / lock timeout / all models failed (sticky 10 min, alert with reason) |
| `idle` | gateway up, no run in flight |

The existing `AgentState.status` values (`online|idle|working|offline|error`) get the richer statuses above;
the UI maps unknown values to a neutral badge, so this is backward compatible.

### 6. Data model changes (Prisma, `db push`)

`AgentState`, new optional columns:
- `source` (`observed|reported`), `statusReason`, `model` (in use / last failover), `sessionKey`, `runId`,
  `lastEventAt` (from transcripts), `observedAt` (watcher heartbeat), `lastError`, `reportedTask`
  (self-report kept separately from the observed `currentTask`).
- Fix `recentActivity`: always an array (the watcher normalizes the malformed `{push:…}` value).

New `AgentEvent` table (append-only, capped at ~10k rows or 14 days):
`id, agentId, ts, kind (run_start|run_end|tool|timeout|failover|error|channel|gateway|config|cron), detail (short,
no conversation content), runId, sessionKey, model`. This drives the activity feed and post-mortems
(e.g. "why did my turn die at 18:28?").

Writer: the watcher writes the shared SQLite directly via Prisma (`busy_timeout` 5 s, short transactions),
like `mc-cli.js` does today. Optionally later, add `POST /api/agents/observed` and keep MC the single writer.

### 7. Alerts

To Discord via the existing lane notifier (`mission-control/cli/discord-notify-lane.sh`, repointed to
2026.9.36) or a dedicated `#agents` channel webhook. Debounced (one per incident, then a "recovered" message):
- run timed out / stuck > 5 min (agent, session, last tool)
- all models failed (reasons, e.g. `402 credits`, `model_not_found`)
- Discord channel down > 60 s; gateway offline > 60 s; liveness degraded > 2 min
- cron job missed or failed (from cron list vs the baseline schedule)
Alerts never trigger an agent (no loop risk). Read-only mirror.

### 8. MC UI changes

- Agent cards: status badge with the new states + reason; "last activity 12 s ago" from `lastEventAt`;
  model in use; a **staleness warning** if `observedAt` is > 30 s old (the watcher itself is down).
- "Observed" vs "Reported" task lines.
- Agent detail page: `AgentEvent` timeline (runs, tools, failovers, timeouts).
- Health strip: gateway version + up/down, Discord, next cron runs.

### 9. Implementation phases

1. **Discovery (½ day):** on 2026.9.36, capture a real journal sample for start/tool/end/timeout/failover; confirm
   the transcript event shapes (incl. zstd), which tables mark "run in flight", and the WebSocket API calls
   + auth. Record fixtures in `watcher/fixtures/2026.9.36/`.
2. **Collectors + state machine** (unit-tested against fixtures, incl. today's real incidents: 15-min turn
   timeouts, SessionWriteLockTimeout, Discord 1005 close, 402 failover, MiniMax `unknown model`).
3. **Schema + writer:** `db push` the new columns/table; normalize `recentActivity`; idempotent upserts.
4. **systemd unit + ops:** `agent-status-watcher.service` (Restart=always, `Nice=10`, low IO priority, ~50 MB RAM
   budget); heartbeat to `observedAt`; log to the journal.
5. **UI:** badges, staleness, timeline, health strip.
6. **Alerts** (debounced) + "recovered" messages.
7. **Retire the self-report dependency:** agents' periodic POST becomes optional; update the agent skill docs
   (`examples/skills/mission-control/SKILL.md`) so reporting `reportedTask` is a nicety, not liveness.

### 10. Testing / acceptance

- Replay fixtures -> expected status sequence (CI-style unit tests in `watcher/test`).
- Live checks: (a) send Pluto a long task -> card shows `thinking`/`tool`/`waiting` within 10 s;
  (b) `systemctl --user stop openclaw-gateway` -> all `offline` within 15 s, alert; restart -> `idle`;
  (c) force a timeout (short `--timeout`) -> `timed_out` + alert; (d) stop the watcher -> UI shows "stale".
- Acceptance: no card older than 30 s while the watcher runs; every timeout/failover today would have been visible.

### 11. Risks

- **Log-format drift across OpenClaw versions:** pin parsers per version and log "unparsed pattern" counts;
  the DB-based collector (4.2) degrades gracefully if journal parsing breaks.
- **Interfering with the gateway:** read-only DB access, no long transactions, no CLI spawning in hot loops (the
  HDD and the 14 GB RAM box were stressed today: event-loop stalls dropped Discord).
- **Privacy:** never copy transcript content (tool names + timestamps only).
- **Shared SQLite writes** from host + container: short transactions + busy_timeout; or the API route option.
- **Secrets:** any credential needed (gateway token for the WS API, Discord webhook) is stored by Pluto via the
  Bitwarden SecretRef flow; never in the repo or plaintext env.

### 12. Open questions for Tom

1. Alerts: dedicated `#agents` Discord channel, or the existing lane channel?
2. Should MC show `degraded`/`stuck` as separate colors, or fold them into `error`?
3. Keep `totalCost`? (Could be computed from model usage in the agent DBs if wanted.)
4. Retention for `AgentEvent` (default 14 days)?

### Related
- `docs/ARCHITECTURE.md` section 8: Claude<->Pluto relay (the async relay + Discord echo can reuse this watcher's event stream)
- MC task `6ff843b6` (memory_search / 2026.9.36 upgrade), backups in `~/openclaw-backups/`

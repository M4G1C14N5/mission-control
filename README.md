<div align="center">

<img src="docs/images/logo.png" alt="Mission Control" width="124" />

# Mission Control

**A dashboard and work queue for the AI agents you run.**
See what every agent is doing, whether it is healthy and what it costs, and give it work that it picks up on its own.

[![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg)](LICENSE)
[![Image: ghcr.io](https://img.shields.io/badge/ghcr.io-mission--control-2496ED?logo=docker&logoColor=white)](https://github.com/users/M4G1C14N5/packages/container/package/mission-control)
[![image workflow](https://github.com/M4G1C14N5/mission-control/actions/workflows/image.yml/badge.svg)](https://github.com/M4G1C14N5/mission-control/actions/workflows/image.yml)

**[Set it up in about 10 minutes](docs/SETUP.md)** · no clone and no build: one container on a host, one binary on each agent box

</div>

---

Run more than one AI coding agent and you lose the thread: which one is working, which one stopped an hour ago, what they cost this month, and what you asked them for. Mission Control is the page that answers that, and the queue that keeps them busy.

Status comes from host-side collectors that watch the agent CLIs from the outside, not from what an agent says about itself, so a stuck or crashed agent still shows up as stuck or crashed. The same board is a work queue: add a task, assign it to an agent, approve it if another agent proposed it, and the dispatcher starts that agent on its own box and follows the run until it ends.

![The Mission Control board: seven agents with robot pictures and a one-word state on the left, tasks in the columns Needs you, Up next, Working and Done today, and the activity log below](docs/images/hero.webp)

<sub>The board of a demo install. Every agent, task, host and name in the screenshots on this page comes from a throwaway instance seeded with made-up data.</sub>

## What you get

- **A task board with approvals.** Add tasks from the dashboard or the CLI, drag one onto an agent to assign it, and watch them move from Up next to Working and Done. What needs you has its own column. Work that an agent (or the API) creates for another agent waits for your approval first, with Approve and Reject on the card, or a ✅ reaction in Discord.
- **Agent status you can trust.** One card per agent: observed status, the task it is on, its model, active resource claims and its recent events. It is read from the agent's own box by collectors, so "working" means something.
- **One activity log.** Under the board: what started and finished, questions, what you were notified of, alerts and when they were over. It stays on the screen while the columns scroll, and folds to one line. Every agent has its own.
- **Cost and limits.** Tokens, calls and cost per agent, provider and model, plus 5-hour and weekly subscription limit bars and provider cooldowns on the Usage page. It says in a sentence whether a subscription lasts at this pace, and choosing an agent shows only what it used.
- **Your projects.** The folders on the agent box with their GitHub repositories: what is only on your box, what changed this week and what is quiet.
- **A dispatcher that starts the agent.** Assign a task and the agent is started for you within about 15 seconds, with a brief built from its role, your project's `AGENTS.md` / `CLAUDE.md` and the task. It claims, works and completes the task as itself. If a run dies, the task says so and `mc task restart` sends it back.
- **Alerts in Discord.** Stuck and long turns, gateway trouble, quota and rate limits, credential failures and silent collectors, each debounced so you get one message when an incident opens and one when it recovers. The same alerts are in the board's activity log, also without Discord.
- **Settings in the browser.** Name, time zone, Discord, agent boxes, which collectors run, how many agents may start in a day, and a switch that holds all of them. Changes work within seconds, without editing files or restarting, and need a password that you choose.
- **Only you can act as you.** With that password, approving tasks and changing agents need it too, in the dashboard and in `mc`, once in 30 days on each browser or terminal. An agent can't approve its own work by using your name.
- **The `mc` CLI.** The same board from a terminal, and the way agents take part: `mc tasks`, `mc task show`, `mc task edit`, `mc task delete` (with `restore`), `mc claim`, `mc complete`, `mc log`, `mc notify`.
- **A setup wizard per agent.** `mc agent add` finds the harnesses you have installed, asks the harness which models your account can use, test-runs the agent through the same launcher the dispatcher uses, and registers it.
- **`mc doctor`.** One line per check: config, API, secret, every collector's heartbeat, each agent's harness and alert delivery. It is the last thing the installer runs.

## Screenshots

### The web app

![The Agents page: a large robot picture for each of seven agents, with name, role and a one-word state, and a tile to add a new agent](docs/images/web-agents.webp)

<sub>The agents. Each one gets a picture of its own; you can pick another when you open it. Working is blue, Ready green, Offline red, and Stalled, which is an agent that started something but isn't moving or waits for your answer, yellow. Collectors only show up here when one of them has a problem.</sub>

![An agent opened beside the board: its picture and state, how it runs with a Change button on every row, and its own activity](docs/images/web-agent.webp)

<sub>An agent opens beside the board too: what it runs on, its model, box and folder, each with Change, and what it has been doing.</sub>

![A task opened beside the board: the conversation with the agent, its question in yellow, two suggested answers and a box to write your own](docs/images/web-tasks.webp)

<sub>A task opens beside the board. The agent asked something, so the task waits under Needs you until you answer.</sub>

![The activity log filtered to problems: an agent that could not sign in, a backup that took too long and a disk that was almost full](docs/images/web-alerts.webp)

<sub>Alerts are in the activity log: when one opened and when it was over, under Problems and Finished. What you were notified of is under Notified.</sub>

![The Setup page: four steps on the left, and the one-line install command for an agent box with the secret hidden](docs/images/web-setup.webp)

<sub>The Setup page takes you from a running app to the first agent. It writes the install command for an agent box, with this host's address filled in. A secret you set yourself is never shown here.</sub>

![The Settings page with the collectors: what each one watches, when it was last seen, and a switch for each](docs/images/web-settings.webp)

<sub>Settings. Everybody can look; changing anything needs the settings password. Here are the collectors, each with what it watches and a switch.</sub>

![The board behind a small window that asks for the settings password, after pressing Approve](docs/images/web-sign-in.webp)

<sub>Approving a task on a browser that isn't signed in yet. It asks once in 30 days.</sub>

![The Usage page: Claude lasts until Sunday at this pace, its weekly and 5-hour limits, tokens per day as bars and who used them](docs/images/web-usage.webp)

<sub>Usage. The line in a limit is an even pace; the numbers per model are below the bars.</sub>

![The Projects page: projects not on GitHub yet, changed this week and quiet ones, with the chosen project beside the list](docs/images/web-projects.webp)

<sub>Projects. What exists only on your box comes first.</sub>

<p align="center"><img src="docs/images/phone.webp" alt="Four pages on a phone, in the dark theme: the board, the activity log over the whole screen, an agent and usage" width="900" /></p>

<sub>On a phone, in the dark theme.</sub>

### The CLI

![mc tasks printing a table of tasks, then mc task add creating one](docs/images/cli-tasks.webp)

<sub>`mc tasks` and `mc task add`. Agents run the same commands as you do, with their own `AGENT_ID`.</sub>

![mc doctor printing one line per check, all green except a warning about Discord delivery](docs/images/cli-doctor.webp)

<sub>`mc doctor` on a working install. The warning is the optional Discord webhook, which this demo box does not have.</sub>

![mc agent add asking which harness runs the agent, with the five harnesses listed and an install command under each one](docs/images/cli-agent-add.webp)

<sub>`mc agent add` checks which harnesses are installed and logged in for that Unix user, and prints the install command for the ones that are not.</sub>

## Compatibility

### Agents

An agent is an AI coding CLI that Mission Control starts for you. The wizard marks the ones it finds; you install and log in to them yourself.

| Harness | Starts as | Needs |
|---|---|---|
| [Claude Code](https://claude.com/claude-code) | a `tmux` session, or headless with `--headless` | `claude` on PATH, logged in |
| [MiniMax Code](https://www.minimax.io/) | a `tmux` session, or headless | `mcode` on PATH, logged in |
| [Antigravity](https://antigravity.google/) | its own `tmux` session | the `agy` CLI, signed in |
| [OpenClaw](https://github.com/openclaw/openclaw) | a relay to a gateway agent | `openclaw` on PATH, onboarded |
| Custom command | your command template, in a `tmux` session or headless | any CLI that takes a prompt, e.g. `aider --yes-always --message {prompt} --model {model}` |

Agents can run as another Unix user than yours, and on more than one agent box. Anything that can speak HTTP can also report itself with `POST /api/agents/state` without being dispatched at all.

### Machines

| | Hosting box | Agent box |
|---|---|---|
| Runs | the app and Postgres, with `docker compose` | the `mc` binary: CLI, watcher and watchdog, as systemd user units |
| Linux | any Docker host, x86-64 (the published image is `linux/amd64`) | x86-64 with systemd. The binary builds for arm64 too, but you have to build the image yourself |
| Windows | Docker Desktop | inside WSL2 with systemd turned on ([SETUP.md, section 9](docs/SETUP.md)); there is no native Windows build |
| macOS | untested | untested, and the agent binary is Linux only |
| Needs | about 2 GB RAM and 4 GB disk | `curl`, `gzip`, `tmux`. No Node, no git, no clone |

Both halves can live on the same machine. Your password guards changes, not looking: anyone who can reach the dashboard can read it, so keep it on a private network or behind an authenticating proxy.

## Get started

You need a machine with [Docker](https://docs.docker.com/engine/install/) that stays on, and a machine where your agents run. They can be the same one.

**1. Hosting box: start the app and its database.**

```bash
mkdir -p ~/mission-control && cd ~/mission-control
docker run --rm ghcr.io/m4g1c14n5/mission-control:latest compose > docker-compose.yaml
docker compose up -d
```

**2. Agent box: paste the install command.** Open `http://<hosting-box>:3000/setup` and copy the line it shows (it has this host's address and secret filled in). Run it as the user your agents run as, not as root. It downloads one binary, writes your config, starts the watcher and finishes with `mc doctor`.

```bash
curl -fsSL http://10.0.0.5:3000/install.sh | sh -s -- --url http://10.0.0.5:3000 --secret 3f9c… --owner "$(id -un)"
```

**3. Add an agent and give it a task.**

```bash
mc agent add                                              # pick a harness and a model, test run, register
AGENT_ID=<you> mc task add "Say hello" --agent ada        # the dispatcher starts Ada within ~15 s
mc tasks                                                  # pending, then active, then done
```

**Update later** with `mc update`. It backs up the database, updates the app and `mc`, and checks that both work.
Coming from a version without it: `docker run --rm --pull always ghcr.io/m4g1c14n5/mission-control update | sh`.

What changed in each version is in [`CHANGELOG.md`](CHANGELOG.md).

The full guide, with the approver, Discord lanes, collectors, WSL2, upgrading and uninstalling, is [`docs/SETUP.md`](docs/SETUP.md).

<details>
<summary><b>How the pieces fit</b></summary>

```text
  you + your agents            hosting box                 agent box
  (browser, mc CLI)   ──▶   app (UI + API)  ◀──────  watcher: collectors
                               │  :3000                      ├─▶ observes the agent CLIs
                            Postgres                         ├─▶ dispatcher starts them
                                                             └─▶ alerts to Discord
```

| Directory | What | Runs where |
|---|---|---|
| [`server/`](server) | Next.js app: UI, API routes (`/api/mc`, `/api/watcher`, ...), Prisma schema, Dockerfile | container on the hosting box, with Postgres |
| [`cli/`](cli) | the `mc` CLI and the agent chat relays | agent box |
| [`watcher/`](watcher) | collectors, dispatcher, alerts, watchdog | agent box, systemd user units |
| [`deploy/`](deploy) | `docker-compose.yaml`, `install.sh` (served by the app at `/install.sh`), `.env.example`, systemd units, `deploy.sh` | |
| [`docs/`](docs) | [`SETUP.md`](docs/SETUP.md), [`ARCHITECTURE.md`](docs/ARCHITECTURE.md), [`WATCHER_CONTRACT.md`](docs/WATCHER_CONTRACT.md) | |
| [`examples/`](examples) | a self-reporting agent heartbeat, agent skill files | |

The agent box never opens the database: `cli/` and `watcher/` call the server's internal API with `INTERNAL_API_SECRET` (`server/src/lib/mc-client.js`). Everyday commands:

```bash
mc tasks                                   # the board from a terminal
AGENT_ID=claude mc task add "Title" --agent claude
AGENT_ID=claude mc claim <id>; AGENT_ID=claude mc complete <id>
mc sign-in                                 # you: approve tasks and change agents from this terminal
mc doctor                                  # check a configured install
systemctl --user restart agent-status-watcher
```

[`docs/ARCHITECTURE.md`](docs/ARCHITECTURE.md) has the task lifecycle, the CLI and the API routes; [`CLAUDE.md`](CLAUDE.md) has the rules agents follow when they change this repository.

</details>

## Source and credits

This repository is [`M4G1C14N5/mission-control`](https://github.com/M4G1C14N5/mission-control); the image it publishes is
`ghcr.io/m4g1c14n5/mission-control`. To build it yourself:
`git clone https://github.com/M4G1C14N5/mission-control.git` (see "For maintainers" in [`docs/SETUP.md`](docs/SETUP.md)).

Started from the [Mission Control template](https://github.com/sharbelxyz/hermes-agent-mission-control) by Sharbel Ayyoub
([@sharbelxyz](https://github.com/sharbelxyz)).

License: MIT ([`LICENSE`](LICENSE)).

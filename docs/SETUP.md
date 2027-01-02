# Setting up Mission Control

This guide takes you from nothing to a working Mission Control: the dashboard running, one agent
box reporting to it, an AI agent that picks up the tasks you give it, and `mc doctor` green. You
don't clone anything or build anything: the hosting box pulls a published image, and the agent box
downloads one binary from your own Mission Control. It takes about 10 minutes.

Linux and Windows are supported. On Windows everything runs inside WSL2 (section 9); there is no
native Windows version.

## 1. What you are installing

Mission Control has two halves. They can run on the same machine or on two.

| | Hosting box | Agent box |
|---|---|---|
| Runs | the app (UI + API) and Postgres, with `docker compose` | the `mc` binary: the CLI, the **watcher** (collectors that observe your agents) and the **watchdog**, as systemd user units |
| Needs | Docker Engine with the Compose plugin, about 2 GB RAM and 4 GB disk | Linux x86-64 with systemd (or WSL2 with systemd on), `curl`, `gzip` and `tmux` (Ubuntu Server 24.04 has all three; minimal images may need `sudo apt install tmux`, or `--headless` in section 4), and the agent CLI you want to use (section 4). No Node, no git |
| Talks to | nothing (it only answers) | the hosting box over HTTP, with a shared secret |

The agent box never opens the database. Everything goes through the app's API with
`INTERNAL_API_SECRET`, which the app generates on first start.

> **Choose your password right after you install**, on the Settings page: the first visitor picks it.
> Until then, anyone who can reach the app's port can change tasks and agents, including the user and
> command an agent is started with. After that, every change needs the password, but looking doesn't:
> there is no login for reading, and the Setup page shows the generated secret.
> Keep it on a private network (LAN, or a VPN such
> as ZeroTier, WireGuard or Tailscale) or put it behind an authenticating proxy (Cloudflare Access,
> oauth2-proxy). Do not publish it to the internet as is.

## 2. Hosting box: app and database

You need Docker (Debian/Ubuntu: `curl -fsSL https://get.docker.com | sudo sh`, then
`sudo usermod -aG docker $USER` and log in again). Check with `docker compose version`.

```bash
mkdir -p ~/mission-control && cd ~/mission-control
docker run --rm ghcr.io/m4g1c14n5/mission-control:latest compose > docker-compose.yaml
docker compose up -d
```

The first command pulls the image (about a minute) and prints its compose file (app + Postgres).
The second starts both. After about 30 seconds:

```bash
docker compose ps                          # both services "healthy" (the app needs ~30 s)
docker compose logs mission-control        # ends with the agent install command
```

Open **`http://<hosting-box>:3000/setup`** in a browser. It shows the install command for your
agent box with this box's address and the secret filled in. (The log shows the same command with
`<this-box>` in place of the address.)

Settings are optional. To change one, put it in a `.env` file next to `docker-compose.yaml` and run
`docker compose up -d` again: `MC_PORT` (default 3000), `MC_VERSION` (image tag, default `latest`),
`POSTGRES_PASSWORD`, `MC_APPROVER_ID` (section 5), `MC_PUBLIC_URL` (the address used in links and in the
logged command), the `DISCORD_WEBHOOK_*` lanes (section 6). The name, address, time zone, Discord and the
daily limit can also be changed in the browser, on the Settings page (section 6), without a restart. All keys are listed in
[`deploy/.env.example`](../deploy/.env.example).

Data lives in two Docker volumes. `mission-control_mc-pg` holds the database. `mission-control_mc-data`
holds the generated secret.

## 3. Agent box: one command

Do this as the Unix user that runs (or will run) your agents, **not root**, and in a real login
session (ssh or console). `sudo -u` or `su` sessions cannot manage systemd user units.

Paste the command from the Setup page. It looks like this:

```bash
curl -fsSL http://10.0.0.5:3000/install.sh | sh -s -- --url http://10.0.0.5:3000 --secret 3f9c… --owner "$(id -un)"
```

`--owner` is your id in Mission Control, the human who approves work. It defaults to your Linux user
name, and you can replace it with any short lowercase id (e.g. `--owner alex`). Add
`--name "Alex Doe"` for a display name. The script:

1. checks the box and that the app answers;
2. downloads the `mc` binary from the app to `~/.local/bin/mc`, so it always matches the app's version;
3. writes `~/.config/mc/env` (mode 600) with `MC_API_URL`, `INTERNAL_API_SECRET`, `MC_OWNER_ID` and
   `MC_COLLECTORS=host,projects,alerts`, and checks the secret;
4. registers you with role Owner, so you can act as `AGENT_ID=<your-id>` and approve work
   (with the settings password, once you have chosen one: see "Your password" in section 6);
5. installs and starts `agent-status-watcher.service` and `agent-status-watchdog.timer` (systemd user
   units), and turns on linger so they start at boot and keep running after you log out. If that needs
   root, it prints the `sudo loginctl enable-linger` command;
6. waits for the first heartbeats and runs `mc doctor`;
7. asks **"Add an AI agent now?"** in an interactive terminal (or prints `~/.local/bin/mc agent add` to run next when no TTY is attached) and, if you say yes, runs the agent wizard (section 4).

The doctor part ends with `mc doctor: all checks passed`. A ⚠️ on `delivery` is fine until you set up
Discord, and so is ⚠️ `agents ... Next steps: mc agent add` until you have added an agent.

## 4. Add an AI agent

An agent is an AI coding CLI that Mission Control starts on the tasks you assign to it. Install and
log in to one first, as the user that will run it (any of these work; the wizard tells you which
ones it finds):

| Harness | Install | Log in |
|---|---|---|
| Claude Code | `curl -fsSL https://claude.ai/install.sh \| bash` | `claude auth login` |
| MiniMax Code | `npm install -g @minimax-ai/code` | `mcode login` |
| Antigravity | the Antigravity CLI from https://antigravity.google/ | run `agy` once |
| OpenClaw | `npm install -g openclaw` | `openclaw onboard` (relay to a gateway agent; needs a checkout install) |
| Custom command | any CLI that takes a prompt | whatever it needs |

Then run the wizard (install.sh offers it at the end):

```bash
mc agent add
```

It asks, in this order, with a default for everything you can just press Enter on:

1. **Harness.** It lists the five, marks the ones installed and logged in, and prints the install or
   login command for the others. `r` checks again after you've installed one.
2. **Default model.** It asks the harness which models your account has right now and lists them.
   Pick a number; `0` means "whatever the harness uses by default". You never type a model id.
3. **Nickname**, e.g. `Ada`. The id (`ada`) is made from it and shown; you're only asked about it if
   it is taken.
4. **Role**, one line, e.g. `Backend engineer for the shop repo`. Every brief starts with
   "You are Ada (ada), Backend engineer for the shop repo". You can change it later: select the agent in the dashboard, then Change.
5. **Runs as**: a Unix user and a working folder, on one line. Enter accepts both (you, and
   `~/ai-workspace` or your home). The agent works in that folder, and its `AGENTS.md` / `CLAUDE.md`
   add your project's rules to every brief.
6. **Test run.** It asks the agent to reply "ok" through the same launcher the dispatcher uses and
   checks that the agent's user can run `mc`. You see pass or fail with the harness's own error and a
   fix. `r` retries, `s` saves anyway, `q` quits without saving.
7. **Register.** It saves the agent, turns on the `dispatcher` collector (and the harness's own
   collector where it can run), restarts the watcher, runs `mc doctor`, and prints the next command.

Give it a first task. The dispatcher starts the agent within about 15 seconds; the agent claims the
task, does it, and completes it, all as its own id:

```bash
AGENT_ID=<your-id> mc task add "Say hello" --description "Introduce yourself in #alerts, then complete this task" --agent ada
mc tasks             # pending, then active, then gone from the list when completed
```

You can also use the **New task** button in the dashboard, or **Give Ada a task** after selecting Ada.

**In the dashboard:** Agents > **Add a new agent** registers one too: a name, what it does, a picture and what it runs on.
It does not test-run the agent or read its model list; the wizard above does, so prefer that for the first agent on a box.

**Without questions** (scripts): `mc agent add ada --harness claude-code --model sonnet --role "Backend
engineer" --user alex --workdir /home/alex/shop`. It runs the same checks and test run (`--no-test`
skips it; `--headless` runs without an interactive `tmux` session). `mc agent show ada`, `mc agent test ada` and `mc agent set ada --role "..."` (also
`--model`, `--user`, `--workdir`, `--args`, `--instructions`, `--harness`, `--headless`, `--tmux`, `--agy-mode`, `--needs-approval`, `--can-approve`) look at and change it later.

**Antigravity (Agy) mode.** Antigravity agents always run in an interactive `tmux` session as the
watcher's user and default to `--mode auto`. Auto mode approves routine file edits and terminal
commands allowed by Agy's auto-mode policy without prompting (Mission Control never passes
`--dangerously-skip-permissions`; actions outside policy still prompt, and Agy falls back if its
terminal sandbox is unavailable). Change it per agent with
`mc agent set <id> --agy-mode accept-edits` (or `plan`, or `auto`), pass `--agy-mode <mode>` to
`mc agent add`, or select the agent in the dashboard and change Window.

**More than one harness.** An agent can use others besides its default, each with its own model, user and folder:

```bash
AGENT_ID=<your-id> mc agent harness add ada antigravity     # asks you each time a task uses it
mc agent test ada --harness antigravity
AGENT_ID=<your-id> mc task add "Check the layout" --agent ada --harness antigravity
AGENT_ID=<your-id> mc agent harness set ada antigravity --start auto   # no more asking
mc agent harness ada                                        # everything it may use
```

`remove` takes one away and `default` makes it the default. The agent's panel in the dashboard has the same settings, and the task
forms show a harness choice for agents with more than one. Only the owner can change the list. If an agent's tools are
restricted by its default harness, set `mc agent set <id> --tool-lock true`: every other harness then always asks.
Another harness means that harness's own login, user and home folder, so the agent doesn't bring its memory along.

**Custom command.** The template runs in a bash login shell in the working folder, with the brief in
`{prompt}` (as text) or `{brief}` (a file), plus `{model}`, `{cwd}`, `{agent}`, `{task}` and `{out}`
(the output file; added for you when the template doesn't use it). For example
`aider --yes-always --message {prompt} --model {model}`. An optional second command prints model ids,
one per line, for the model step.

**Agents as another user.** Running an agent as a different Unix user than yours (e.g. a dedicated
`claude` user) needs passwordless sudo from you to that user, because the launcher starts its runs
with `sudo -n systemd-run --uid=<user>`, and the agent claims tasks by running your `mc` through
`sudo -u <you>` (your `~/.config/mc/env` holds the secret). The wizard's test run checks both.

**When a run ends without finishing** (a crash, a timeout, a killed process), #alerts says so and
names `mc task restart <id>`. That, or the **Restart** button on the task's page, sends it back to the
dispatcher, which starts the agent again. The task keeps a note of the previous run.

## 5. Check it

```bash
mc doctor
```

(Use `~/.local/bin/mc` until your next login puts `~/.local/bin` on `PATH`.)

```
✅ config       MC_API_URL=http://10.0.0.5:3000 (~/.config/mc/env), INTERNAL_API_SECRET from ~/.config/mc/env
✅ api          http://10.0.0.5:3000/api/health ok (db connected)
✅ secret       INTERNAL_API_SECRET accepted
✅ heartbeat    newest collector heartbeat 4 s ago
✅ host         ok, 4 s ago: ...
✅ projects     ok, 4 s ago: 0 projects, 0 on GitHub
✅ dispatcher   ok, 4 s ago: 0 waiting for approval; started today: {}
✅ alerts       ok, 4 s ago: no open incidents
✅ agent ada    claude-code 2.1.326 (Claude Code) as alex, logged in, model sonnet
⚠️  delivery     no Discord channel for alerts ...
```

`agent <id>` turns ❌ when an agent's harness is missing or logged out for its user, with the command
that fixes it; the dashboard shows the same warning.

That is a complete install. It survives reboots of either box: the containers restart on their own,
and the watcher starts at boot through linger. Day to day, see `mc --help` and
[`ARCHITECTURE.md`](ARCHITECTURE.md).

## 6. Optional: approver, alerts and collectors

**The Settings page.** The quickest way to change most of this is Settings in the dashboard. The first
time, it asks you to choose a password; after that everybody can look, and changing needs the password.
What you save there wins over the `.env` file and `~/.config/mc/env`, and the agent boxes use it within
about 15 seconds. Nothing has to be restarted. Emptying a field goes back to the file.

| Section | What you can change |
|---|---|
| General | the name at the top, the address used in links, the time zone, your name, the settings password |
| Discord | a webhook or channel ID per lane, which lanes post, a test message, the bot token, your Discord account |
| Agent boxes | see each box, when it was last heard from and its version; the command that adds one |
| Collectors | what each one watches, what is wrong, and a switch for each |
| Starting agents | stop agents from starting on their own, the most starts in a day, approving by reaction |
| Backup and update | the version, and the commands to update and to back up |

Webhooks and the bot token are stored encrypted with a key made from `INTERNAL_API_SECRET`, and the page
never shows them again. If you change that secret, enter them again. Agent boxes get them through the API,
because that is where alerts are posted from, so whoever has `INTERNAL_API_SECRET` can read them.

**Your password.** It is not only for the Settings page. Once it is chosen, whatever counts as yours needs it:
approving and rejecting tasks, adding agents, changing what an agent runs on or may do, and everything else done
under your id. The secret that every agent box has shows that a request comes from your install; only the password
shows that it comes from you.

- **Dashboard:** the first change asks for it. That browser stays signed in for 30 days; Settings > General has
  Sign out. Each address counts separately, so `http://10.0.0.5:3000` and a domain name each ask once.
- **Terminal:** `mc` asks when it needs it, or run `mc sign-in`. The sign-in is kept for 30 days in
  `~/.config/mc/session` (mode 600) for that Linux user. `mc sign-out` ends it.
- **Scripts and agents** are never asked. `mc` doesn't use your sign-in without a terminal, or inside a run that
  the dispatcher started. Give a script an id of its own: `mc agent add backup --name "Backup job"`.
- **Discord and phone:** a ✅ from your Discord account and the phone approvals work without it.
- **An agent that may approve:** `mc agent set <id> --can-approve true`. Agents that you don't allow can't.

What it does not stop: a program that can read your files or the database. An agent that runs as the same Linux user
as you can read your sign-in if it sets out to, and one that is root can do anything. The watcher's own API also
records Discord approvals with the shared secret, so a program written to misuse that secret could still record one.
Run agents as another user than the one you sign in from ("Agents as another user" in section 4). Agents
can also still use each other's ids.

Forgot the password? On the hosting box, in the folder with `docker-compose.yaml`, run this and choose a new one.
Your settings stay:

```bash
docker compose exec db psql -U mc mission_control -c "delete from \"DataStore\" where key = 'settings-auth'"
```

The rest of this section is the same by hand, with the files.

**Approver.** The person who approves work (Approve button, `mc task approve`) is recorded under one
id. By default it is the agent registered with role Owner, which the install command's `--owner` sets
up. To pin it, set `MC_APPROVER_ID=<id>` in the hosting box's `.env` and run `docker compose up -d`.
Tasks you create yourself start right away. Tasks that an OpenClaw agent, an agent with
`needsApproval=true` (`mc agent set <id> --needs-approval true`), the API or intake creates for a
coding agent wait for your approval: the Approve button, `mc task approve <id>`, or, with Discord set
up below, a ✅ reaction on the #alerts request (that also needs `MC_OWNER_DISCORD_ID`,
`DISCORD_CHANNEL_ALERTS` and `DISCORD_BOT_TOKEN`, on the Settings page or in `~/.config/mc/env`). Per-agent approval settings
(`needsApproval` and `canApprove`) can be adjusted on any agent record via `mc agent set <id> --needs-approval true|false --can-approve true|false`.

**Alerts without Discord.** Alerts are always in the activity log under the board, in Problems. Discord is for
getting them when you are not looking.

**Discord alerts.** Create a webhook in a Discord channel (Channel settings > Integrations > Webhooks).
Paste it on the Settings page under Discord, at Alerts, and press Send a test. Or, with the files:
Set `DISCORD_WEBHOOK_ALERTS` in the hosting box's `.env` (the app posts task events) and in
`~/.config/mc/env` on the agent box (the watcher and watchdog post host alerts). Other lanes are
optional: `KANBAN`, `AGENTS`, `HEARTBEAT`, `GENERAL`. Then run `docker compose up -d` on the hosting box
and `systemctl --user restart agent-status-watcher` on the agent box. `mc doctor --send` posts a test
message.

**Board-only ids.** People and bots that only claim, complete or log, without being started by
Mission Control, need an id too: `mc agent add sam --name "Sam" --role Reviewer`. See
[`examples/skills/mission-control/SKILL.md`](../examples/skills/mission-control/SKILL.md) for a skill
file that teaches an agent the workflow.

**More collectors.** `MC_COLLECTORS` in `~/.config/mc/env` picks what the watcher observes. Re-run
the install command with `--collectors host,projects,claude-code,alerts`, or edit the file and
`systemctl --user restart agent-status-watcher`. Then re-run `mc doctor`, which names any missing key:

| Collector | Observes | Needs |
|---|---|---|
| `host` | systemd units, Ollama, disk | nothing |
| `projects` | git checkouts under `MC_WORKSPACE_DIR` (default `~/ai-workspace`) | nothing |
| `alerts` | turns collector state into incidents (always runs last) | `DISCORD_WEBHOOK_ALERTS` to post them |
| `openclaw` | an OpenClaw gateway and its agents (reports under the agent record with harness `openclaw`, or skips if none is registered) | OpenClaw installed for this user; optional `MC_OPENCLAW_AGENTS` |
| `claude-code` | Claude Code sessions | the exporter (`deploy/systemd/claude-code-exporter.service`, a system unit run as root) |
| `antigravity` | Antigravity (Agy) sessions | the Agy CLI |
| `minimax-code` | MiniMax Code sessions | the `mcode` CLI |
| `limits` | provider usage limits | the agents above |
| `dispatcher` | starts agents on tasks assigned to them (`mc agent add` turns it on) | `MC_OWNER_ID` (install.sh `--owner` sets it); Discord reaction approvals also need `MC_OWNER_DISCORD_ID`, `DISCORD_CHANNEL_ALERTS`, `DISCORD_BOT_TOKEN` |

Custom collectors are plain CommonJS modules exporting `collector` (see `watcher/lib/collector.js` and
`docs/WATCHER_CONTRACT.md`). List them in `MC_COLLECTORS` by absolute path, or by a path relative to
`~/.config/mc/`. The binary loads them from disk.

**A laptop with just the CLI.** Run the same install command with `--no-systemd` added.

## 7. Upgrading

```bash
mc update
```

It updates whichever halves are on that machine:

- **The app:** downloads the new image, saves the database to `backups/` in the compose folder, restarts
  and waits until the app is healthy. If the download or the backup fails, nothing is changed. If there
  is no new version, it doesn't restart anything.
- **mc:** downloads the binary that matches the app, keeps your config, restarts the watcher and runs
  `mc doctor`. Agents that are working keep working.

Is the app on one machine and your agents on another? Run it on the app's machine first, then on
each agent box.

Use this line instead when `mc` is not on the machine, or is from a version without `mc update`. It
does the same, as a user who may use Docker:

```bash
docker run --rm --pull always ghcr.io/m4g1c14n5/mission-control update | sh
```

An agent box without the app and without `mc update` needs the command from the Setup page once more.

`MC_VERSION` in `.env` pins a version, for example `MC_VERSION=0.2.0`; `mc update` then stays on it.
With your own external database, back it up yourself and run `mc update --no-backup`. Backups are not
deleted for you.

### Going back to the old version

Each update keeps the previous image as the tag `before-update`. The old version may refuse a database
the new one has changed, so put the backup back with it. This **discards everything written since the
update**. In the compose folder, with the name of your backup:

```bash
docker compose stop mission-control
docker compose exec db dropdb -U mc mission_control
docker compose exec db createdb -U mc mission_control
gunzip -c backups/mission-control-<date>.sql.gz | docker compose exec -T db psql -q -U mc mission_control
MC_VERSION=before-update docker compose up -d
```

To stay on it, put `MC_VERSION=before-update` in `.env`. Remove that line before the next `mc update`.

## 8. Troubleshooting

| Symptom | Cause and fix |
|---|---|
| `docker run ... compose` says `denied` or `unauthorized` | The image is not public yet. See "Publishing" below. |
| `install: cannot reach http://.../api/health` | The app is not up yet (`docker compose ps`, `docker compose logs mission-control`), the address is wrong, or a firewall blocks the port (open `MC_PORT`, default 3000). |
| `api ... HTTP 503` | The app cannot reach Postgres: `docker compose logs db`. |
| `the app rejected the secret (HTTP 401)` | The secret was copied wrong, or the hosting box's `INTERNAL_API_SECRET` changed. Copy the command from `/setup` again. |
| `heartbeat ... no collector heartbeats at all` | The watcher is not running: `systemctl --user status agent-status-watcher`, `journalctl --user -u agent-status-watcher -n 50`. Exit status 78 means a config key is missing, and the log names it. |
| `systemctl --user cannot reach your user manager` | You are in a `sudo`/`su` shell. Log in as the user directly, or `export XDG_RUNTIME_DIR=/run/user/$(id -u)` after `sudo loginctl enable-linger <user>`. |
| A collector is `error` or never heartbeats | It needs software or keys this box lacks. Remove it from `MC_COLLECTORS`, or install what the table in section 5 lists. |
| `Unknown AGENT_ID "x"` | Register it: `mc agent add` (an AI agent) or `mc agent add x` (a board-only id). `mc agents` lists the known ids. |
| `That is <you>'s to do, and needs the settings password` | You are acting as the owner without being signed in. In a terminal: `mc sign-in`. In a script: use an id of its own, not yours. An `mc` from before 0.4.0 can't ask: run `mc update`. |
| The wizard's test run fails | It prints the harness's own error and a fix. Most often the CLI is not logged in for that Unix user (run the login command as that user), or a first-run prompt is waiting (run the CLI by hand once). `mc agent test <id>` re-runs it later. |
| A task stays in To Do | `mc doctor`: is `dispatcher` enabled and is the agent ✅? Is the task waiting for approval? `journalctl --user -u agent-status-watcher \| grep dispatch` shows what the dispatcher did. |
| "run ended without finishing" in #alerts | The run crashed, timed out or was killed. Its output is in the agent user's `~/.mc-dispatch/<agent>-<task8>.json`. Fix the cause, then `mc task restart <id>` or the Restart button. |
| `WSL is running without systemd` | See section 9: turn systemd on in `/etc/wsl.conf`, then `wsl --shutdown`. |
| The app container restarts after an upgrade | `docker compose logs mission-control`. A schema change that would drop data is refused on purpose (`prisma db push` without `--accept-data-loss`). See "Going back to the old version" in section 7. |
| `... runs the watcher from a git checkout; leaving it alone` | This box already runs the watcher from a checkout (a developer setup). Add `--force` to switch it to the binary. |

## 9. Windows (WSL2)

Mission Control runs on Windows 10 (22H2) and 11 through WSL2, the Linux that ships with Windows.
Everything on the agent box (the `mc` binary, the watcher, your agents) runs inside an Ubuntu WSL
distribution. There is no native Windows version: the installer stops with a pointer here if you run
it from Git Bash, MSYS or Cygwin.

1. **Install WSL2 and Ubuntu.** In PowerShell as administrator:

   ```powershell
   wsl --install -d Ubuntu-24.04
   ```

   Restart if Windows asks, then open **Ubuntu** from the Start menu and create your Linux user.
   (If you already had WSL, `wsl -l -v` must show `VERSION 2`; change it with `wsl --set-version Ubuntu-24.04 2`.)

2. **Turn on systemd** (the watcher runs as a systemd user service). In Ubuntu:

   ```bash
   sudo sh -c 'printf "[boot]\nsystemd=true\n" >> /etc/wsl.conf'
   ```

   Then in PowerShell `wsl --shutdown`, and open Ubuntu again. `ps -p 1 -o comm=` must print `systemd`.

3. **Hosting box.** Either run the app on another machine (a Linux server, section 2), or on this PC
   with **Docker Desktop** (Settings > Resources > WSL integration: turn it on for Ubuntu-24.04), then
   follow section 2 inside Ubuntu. With Docker Desktop on the same PC, the agent box reaches the app
   at `http://localhost:3000`.

4. **Agent box.** In Ubuntu, follow section 3 (the install command from the Setup page) and section 4.
   Install the agent CLIs inside Ubuntu too (not their Windows versions).

5. **Keep it running.** WSL stops a distribution a while after its last window closes, and with it
   the watcher. Linger (install.sh turns it on) keeps the user services running as long as WSL runs;
   to start WSL with Windows, add a scheduled task "At log on" that runs `wsl.exe -d Ubuntu-24.04 --exec /bin/true`.

**Work on WSL files, not `C:\`.** Give your agents working folders inside Linux (`~/projects/shop`),
not under `/mnt/c/...`: Windows drives are slow from WSL, file watching doesn't work there, and
permissions differ. To open the files from Windows, use `\\wsl$\Ubuntu-24.04\home\<you>` in Explorer
or `code .` from Ubuntu (VS Code with the WSL extension).

## 10. Uninstalling

```bash
# agent box
systemctl --user disable --now agent-status-watcher.service agent-status-watchdog.timer
rm ~/.config/systemd/user/agent-status-watch* ~/.local/bin/mc && systemctl --user daemon-reload
rm -r ~/.config/mc
# hosting box, in ~/mission-control (-v also deletes the database and the secret)
docker compose down -v
```

## For maintainers

**Publishing.** `.github/workflows/image.yml` builds `server/Dockerfile` from the repo root on every
push to `main` (tags `latest`, `sha-<short>`) and on `vX.Y.Z` tags (tags `X.Y.Z`, `X.Y`, plus a GitHub
release with the binary). It pushes to `ghcr.io/<owner>/mission-control` with `GITHUB_TOKEN`, from this repo
([`M4G1C14N5/mission-control`](https://github.com/M4G1C14N5/mission-control)).

Two one-time package settings, because `GITHUB_TOKEN` can only write a package the repo has
access to:

- **Visibility.** GitHub creates the package as private; zero-clone installs need it public
  (Package settings > Danger Zone > Change visibility > Public).
- **Actions access.** A package that was first published by a *different* repository stays linked
  to it, and pushes from here fail with `denied: permission_denied: write_package`. Fix it in
  Package settings > Manage Actions access > Add repository > `mission-control`, role **Write**
  (remove the old repository there once the build is green).

**What is in the image.** The Next.js app, plus `/app/agent/`: `install.sh` (from `deploy/install.sh`),
`update.sh` (what `mc update` runs),
`mc-linux-x64.gz` (the single binary built by `cli/build-binary.sh`, a Node single executable of
`cli/mc-main.js`), and `docker-compose.yaml`. The app serves them at `/install.sh`, `/update.sh` and
`/download/mc-linux-x64.gz`. The entrypoint prints the compose file for `docker run --rm <image> compose`.
`NEXT_PUBLIC_MC_TIMEZONE` is set at build time, so the published image shows dashboard times in UTC
until you choose a time zone on the Settings page.
You can also build your own image (below) with another one.

**From a checkout.** Clone the repo with `git clone https://github.com/M4G1C14N5/mission-control.git`. To build locally, run
`docker compose -f deploy/docker-compose.yaml -f deploy/docker-compose.build.yaml up -d --build`. To build
just the binary, run `cli/build-binary.sh dist`. A checkout-based agent box (watcher units rendered by
`deploy/systemd/render-units.sh`, config in the repo `.env`) keeps working the way it always has.

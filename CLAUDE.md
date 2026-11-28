# CLAUDE.md

Notes for any AI coding agent (Claude Code, Antigravity, Pluto, ...) editing
this repo. Several agents work on this codebase at once, so read
"Working alongside other agents" before you start.

## What this is

Mission Control for the agents on the agent host: one place where the operator can see
what every agent is doing, whether it's healthy, and what it costs. Next.js 16
App Router, Prisma 6 on **Postgres**, Tailwind v4. The app and its database run
on the **app host**; the agents and everything that watches them stay on the **agent host**.

How it fits together, the repo layout and the roadmap: [`docs/ARCHITECTURE.md`](docs/ARCHITECTURE.md).
The collector <-> UI data contract: [`docs/WATCHER_CONTRACT.md`](docs/WATCHER_CONTRACT.md).

Layout: `server/` (Next.js app, API routes, Prisma, Dockerfile), `cli/` (`mc` and the
relays), `watcher/` (host collectors, dispatcher, watchdog), `deploy/` (deploy script,
compose, systemd units, `.env.example`), `docs/`, `examples/`. Run npm and Prisma
commands inside `server/`.

## Architecture

```
 agent host                                     app host (Coolify / Docker)
 ──────────────────────────────────────         ─────────────────────────────────
 agents (OpenClaw gateway, Claude Code, Agy)
   │ observed by collectors on the host
   │ (watcher, relay scripts, mc CLI)
   │   POST /api/watcher/*, /api/mc/*  ───VPN───► Next.js app (UI + API routes)
   │   (INTERNAL_API_SECRET)                          │ :3000 on <APP_HOST_IP>
   │                                                  ▼ Prisma
   │                                               Postgres (private)
 browser ── mc.example.org (Auth Proxy) ── tunnel ──► same app
```

- **Database:** Postgres (running on the app host, `DATABASE_URL` in the app's environment). It is
  not reachable from the agent host: host code never opens the database, it calls the
  internal API through `server/src/lib/mc-client.js` (`MC_API_URL`, `INTERNAL_API_SECRET`
  from the env, the repo `.env` or `~/.config/mc/env`). Server side of those calls:
  `server/src/lib/mc-api.js`.
- **Source of truth for agent status = what is observed, not what agents
  report.** Host-side collectors (see `docs/WATCHER_CONTRACT.md`) watch the
  OpenClaw gateway, agent databases, Claude Code sessions and the system, and
  write `AgentState` / `AgentEvent`. Agent self-reports via
  `POST /api/agents/state` are still accepted but are shown as "reported",
  never used for liveness.
- **Background processes are allowed.** Collectors and relays run on the host
  as systemd user units (they need journald, the agent DBs and the CLIs, none
  of which exist in the container). Each one gets its own unit with
  `Restart=always`, low CPU/IO priority, and logs to the journal.
- **Live updates are allowed.** Pages may poll (`AutoRefresh`) or stream
  (SSE / WebSocket) when "what is happening right now" is the point of the
  page. Prefer SSE from a route handler over adding a separate server.

## Conventions

- `"use client"` only when you need hooks/events. Default to server components.
- `dynamic = "force-dynamic"` on any page or API route that reads from Prisma.
- No em dashes in user-facing copy.
- Wrap Prisma reads in `try/catch` and render an empty state; never crash the dashboard.
- Tailwind only, no heavy UI libraries. Prisma is the only ORM.

## Schema changes

1. Edit `server/prisma/schema.prisma`.
2. Run `npx prisma db push` in `server/` against a local Postgres
   (`docker compose -f deploy/docker-compose.yaml -f deploy/docker-compose.build.yaml up db`).
3. **Additive changes only** (new optional columns, new tables). The container
   runs `prisma db push` (without `--accept-data-loss`) on every start
   (`server/entrypoint.sh`), so a destructive change makes the new container fail to
   start. If one is truly needed, ask Tom first and take a `pg_dump` first.
4. Add a server component page under `server/src/app/<name>/page.tsx` and a nav entry
   in `server/src/components/sidebar.tsx`.
5. Agent-facing write routes go under `server/src/app/api/<name>/route.ts`, gated by
   `INTERNAL_API_SECRET`.

## Secrets and privacy

- Never hardcode credentials. Use `process.env.X`; `.env*` is gitignored.
- Credentials needed by host scripts come from Bitwarden via the existing
  SecretRef flow (`~/.openclaw/bin/bw-get.sh`). Never write plaintext keys
  into the repo, rc files, systemd units or the MC database.
- **Redact before you store.** Anything copied from agent activity (tool
  arguments, command lines, log lines, transcript snippets) can contain API
  keys. Collectors must run text through the shared redactor before writing
  it to `AgentEvent` or any other table, and must store short summaries, not
  full conversation content.
- Don't commit runtime state, local databases or one-off scripts (`.gitignore` covers
  `*.db`, `*.sqlite`, `/_*`); put scratch work outside the repo.

## Working alongside other agents

Claude Code, Antigravity (Agy) and Pluto all work on this repo.

- **One owner per area.** Ownership is listed in `docs/ARCHITECTURE.md` (section 10).
  Don't edit files in another agent's area without asking it (or Tom) first.
- **Claim before you start.** Create or claim the MC task for the work
  (`cli/mc-cli.js`) so others can see who is on what.
- **Branch per task, PR to `main`, Claude merges.** Claude reviews every PR
  (scope, secrets, tests, schema safety) and merges it; Tom gets a summary and
  doesn't need to approve. Pluto and Agy never merge or push to `main`
  themselves, and nobody force-pushes someone else's branch.
- **Merging to `main` deploys.** The Coolify app's source is the GitHub App, so
  every push to `main` sends a webhook that builds and starts the new container on
  the app host. That makes the merge the release, so **gate it**: merge only
  when the tests for what changed pass (`node --test watcher/test/watcher.test.js`,
  `node --test test/<file>.test.js` in `server/`) and `npm run build` (`next build`)
  succeeds in `server/` for any change under `server/`. Chain the merge on their exit codes.
- **Verify after merging.** Whoever merges runs `AGENT_ID=<you> deploy/deploy.sh`
  on the agent host. It finds the webhook deployment of `origin/main`, waits
  for it, checks it built that commit and that `/api/health` returns 200, and posts
  the result to #alerts. If no webhook deployment shows up within 3 min, or the build
  failed, it triggers one deploy itself.
  `deploy/deploy.sh --force` is the manual redeploy.
- **Worktrees** go in `~/.worktrees/<name>`, never inside `~/ai-workspace` (that folder is shown as projects). If a worktree symlinks `node_modules` from the host checkout, **never run `npx prisma generate` in it**: that repoints the shared client at the worktree, and `mc` breaks when the worktree is removed. Use `npx tsc`, lint and `next build` only.
- **Schema changes:** before merging anything that touches
  `server/prisma/schema.prisma`, back up the live database and check the diff with
  `prisma migrate diff` against a copy of it, because merging deploys at once and the
  container's `db push` refuses destructive changes.
- **Rebase on the latest `main` before opening a PR** and keep PRs small.
- Commits are authored as Tom; no AI attribution lines.
- If you find a problem in someone else's area, report it (MC task or chat
  relay) rather than fixing it in place.
- **Direction of control:** Claude and Agy may call Pluto/OpenClaw (the
  relays). OpenClaw agents must never run or drive Claude Code or Antigravity
  (subscription accounts). Don't add code paths that let OpenClaw start them.

## Related docs

- `README.md`: what runs in this deployment and how to operate it.
- `docs/ARCHITECTURE.md`: system, layout, task flow, CLI, API routes, chat relays, roadmap.
- `docs/WATCHER_CONTRACT.md`: collector tables, status values, dispatcher and alert rules.
- `AGENTS.md`: UI direction and workflow for Antigravity.

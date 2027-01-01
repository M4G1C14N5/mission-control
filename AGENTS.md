# AGENTS.md

Read [`CLAUDE.md`](CLAUDE.md) first: it holds the working rules for every agent in this repo (ownership, branches, Claude merges, deploys, secrets). This file adds the UI direction for whoever owns the frontend (currently Agy).

## UI direction (from Tom)

The **board** is the home page: the agents and what each is doing on the left, one column per state, the activity log below. A task opens beside it.

- Color means state and belongs to the columns: yellow needs the owner, blue is running, green is done, red is a fault. Everything else is neutral. Green `#047857` (light) is the color of actions.
- No boxes in boxes: columns are flat fields of color, and only tasks are cards. Use the tokens in `server/src/app/globals.css` (`bg-you`, `bg-run`, `bg-done`, `bg-field`, `bg-card`); no one-off values.
- Agents have a picture (`AgentPicture` in `server/src/components/robots.tsx`), always next to their name.
- Which column a task is in and what its card says: `server/src/lib/board.js`, with tests. Ids, commands and raw status go under "Technical details".
- Light and dark both matter. Controls are at least 44 px high.
- Status must be readable without color alone (labels or icons too), and pass WCAG 2.2 AA contrast.
- Motion only where it explains a change (a card updating, a new event); keep it subtle.
- Tailwind only, no new UI libraries, no em dashes in copy.

## Skills to use for UI work

Shared, reviewed skills live in `/opt/agent-skills/enabled` and are loaded automatically. For frontend work, apply these:

- `visual-design-foundations`: typography, color, spacing, iconography
- `tailwind-design-system`: tokens and component patterns for Tailwind v4
- `design-system-patterns`: theming and reusable components
- `kpi-dashboard-design`: what belongs on a monitoring dashboard and how to lay it out
- `interaction-design`: loading, empty and update states, microinteractions
- `responsive-design`: phone-width layouts (Tom checks from his phone)
- `accessibility-compliance`: WCAG 2.2
- `nextjs-app-router-patterns`, `web-component-design`: implementation patterns
- `impeccable`: review and refine existing UI (`/impeccable critique <view>`, `/impeccable audit <view>`, `/impeccable polish <view>`); its detector catches generic AI-looking patterns. Don't use `/impeccable live` unless Tom asks
- `frontend-design`: only for a genuinely new view or a redesign Tom asked for; Tom's direction above wins over its "bold" defaults

More reviewed UI skills (PR review of UI changes, palette and font lookup) are library-only; see "Which skill for which job" in `/opt/agent-skills/README.md`. Landing-page skills (`taste-skill`) don't apply to Mission Control.

## When Tom asks you for a change directly

Tom may send UI changes straight to Agy. Handle them like any other task:

1. Add and claim an MC task for it: `AGENT_ID=agy node cli/mc-cli.js task add ...` then `claim`.
2. Work in your own worktree under `~/.worktrees/` on a new branch from `main` (never in `~/ai-workspace`, never `npx prisma generate` there).
3. Verify (`npx tsc --noEmit`, `npx eslint src/app src/components`, `npx next build --webpack`; light and dark, desktop and 390 px), commit as Tom, push, open a PR to `main`.
4. Tell Tom it's ready: `AGENT_ID=agy node cli/mc-cli.js notify alerts --title "PR ready: <title>" "<PR URL> - <one line summary>"`.
5. Don't merge or deploy. Claude reviews, merges and runs `deploy/deploy.sh`; if Tom says to merge, that's fine too.

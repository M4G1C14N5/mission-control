# AGENTS.md

Read [`CLAUDE.md`](CLAUDE.md) first: it holds the working rules for every agent in this repo (ownership, branches, Claude merges, deploys, secrets). This file adds the UI direction for whoever owns the frontend (currently Agy).

## UI direction (from Tom)

Mission Control should feel **clean, light and calm**: an at-a-glance status page Tom can trust, not a busy dashboard.

- Light theme first. Lots of whitespace, a restrained neutral palette, and color reserved for meaning (status, severity, staleness).
- Clear hierarchy: one obvious headline per view; secondary detail smaller and quieter.
- Consistent spacing, type scale and radii via Tailwind tokens; no one-off values.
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

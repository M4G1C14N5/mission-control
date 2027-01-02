# Changelog

What changed in each version, newest first. The version is the one in `server/package.json`.
Update with `mc update` (see [`docs/SETUP.md`](docs/SETUP.md)).

## 0.4.0

### Only you can act as you
- Until now, `mc` believed whoever set `AGENT_ID` to your id. Once you have chosen the settings password, everything that counts as yours needs it: approving and rejecting tasks, adding agents, changing what an agent runs on or may do, and every other change under your id.
- In the dashboard, the first change asks for the password; that browser is then signed in for 30 days. Everybody can still look.
- In a terminal, `mc` asks the same way, or run `mc sign-in` yourself. `mc sign-out` ends it. A new password ends every sign-in.
- Approving with a ✅ in Discord, or from a phone through `MC_APPROVAL_SECRET`, works as before.
- Agents no longer approve tasks or change agents, unless you allow one: `mc agent set <id> --can-approve true`. Even then, who is trusted and what gets run stay yours to change.
- Scripts that ran `mc` with your id need an id of their own (`mc agent add <id>`).
- Without a password nothing changes. Choose one on the Settings page.
- Update the agent boxes too (`mc update`). An older `mc` cannot ask for the password, so it only says that it is needed.

### Fixed
- An owner who had just been registered could go unrecognised for up to a minute.

## 0.3.0

### Board
- The board fits the window. Every column scrolls by itself, so the activity log stays on the screen.
- The activity log folds to one line and remembers it. On a phone it is a bar that opens over the whole screen.
- Notifications ("Notified: ...") and alerts, with when they were over, are in the activity log. Filters: All, Notified, Finished, Questions, Problems, Actions.
- An agent's state is one word: Working (blue), Ready (green), Offline (red), or Stalled (yellow: it started something but isn't moving, or it waits for your answer).
- The list of agents is narrower. Selecting an agent opens it beside the board; before, it filtered the board.
- New logo in the header, the browser tab and the app icons.

### Agents
- An agent opens in a panel from the right, on the board and on the Agents page: how it runs, with Change on every row, and its own activity. Name, box, folder, user, arguments and instructions can now be changed there too.
- "Add a new agent" in the dashboard, next to `mc agent add`.
- `/agents/<id>` opens that panel, so old links keep working.

### Alerts
- There is no separate Alerts page any more; `/alerts` leads to the board.
- The watcher writes every alert and its recovery to the activity log, also when Discord is not set up. Alerts from before this version are not in it.

### Projects, Usage and Setup
- Projects is a list with the chosen project beside it. What exists only on your box comes first, then what changed this week, then the rest.
- Usage starts with a sentence: how long a subscription lasts at this pace. Its limits show where an even pace would be. Bars for 24 hours, 7, 30 or 90 days; choosing an agent shows only its tokens. Calls, errors, cache and cost are in "Numbers per model".
- Setup goes step by step, from a running app to the first agent and Discord, and moves on by itself when the box reports in.

### Settings
- New Settings page: General (name, address, time zone, your name), Discord, Agent boxes, Collectors, Starting agents, and Backup and update. Changes work within seconds, without a restart, and win over the `.env` files. The number next to Settings in the header is how many collectors have a problem.
- Changing anything there needs a password, which you choose on the first visit. Webhooks and the bot token are stored encrypted and never shown again.
- Hold all agents with one switch. Running tasks go on, the board says so, and you can set the most starts in a day.
- Turn single collectors, Discord channels, or approving by reaction on and off.
- The dashboard's time zone can be changed without building your own image.
- The watchdog and `mc doctor` use these settings too. Update the agent boxes as well (`mc update`); until then they keep using their own files.

### Fixed
- An agent on Claude Code or MiniMax Code without an open session is Ready, not Offline.
- Now and then a page kept saying "Saving" after a change that had been saved.
- Next.js 16.2.12, with the security fixes since 16.2.3.

## 0.2.0

- The task board with approvals, ideas and conversations, agents that can run on more than one harness, `mc task` commands, `mc chat`, and `mc update`.

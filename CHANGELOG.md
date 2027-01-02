# Changelog

What changed in each version, newest first. The version is the one in `server/package.json`.
Update with `mc update` (see [`docs/SETUP.md`](docs/SETUP.md)).

## 0.3.0

### Board
- The board fits the window. Every column scrolls by itself, so the activity log stays on the screen.
- The activity log folds to one line and remembers it. On a phone it is a bar that opens over the whole screen.
- Notifications ("Notified: ...") and alerts, with when they were over, are in the activity log. Filters: All, Notified, Finished, Questions, Problems, Actions.
- An agent's state is one word: Working (blue), Ready (green), Offline (red), or Stalled (yellow: it started something but isn't moving, or it waits for your answer).
- The list of agents is narrower. Selecting an agent opens it beside the board; before, it filtered the board.
- New logo in the header.

### Agents
- An agent opens in a panel from the right, on the board and on the Agents page: how it runs, with Change on every row, and its own activity. Name, box, folder, user, arguments and instructions can now be changed there too.
- "Add a new agent" in the dashboard, next to `mc agent add`.
- `/agents/<id>` opens that panel, so old links keep working.

### Alerts
- There is no separate Alerts page any more; `/alerts` leads to the board.
- The watcher writes every alert and its recovery to the activity log, also when Discord is not set up. Alerts from before this version are not in it.

## 0.2.0

- The task board with approvals, ideas and conversations, agents that can run on more than one harness, `mc task` commands, `mc chat`, and `mc update`.

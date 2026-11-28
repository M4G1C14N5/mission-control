#!/usr/bin/env bash
# trello-due-this-week.sh — fetch Trello cards due in the next 7 days
# across all boards Tom has access to, format a Discord embed, and post
# it via the `trello` lane (discord-notify-lane.sh).
#
# Trello creds are read from Bitwarden items `trello-api-key` and
# `trello-token` using the cached session at ~/.openclaw/bw-session.
# Plaintext files at ~/.openclaw/secrets/trello-* were removed 2026-07-21.
#
# Designed to be run from a cron job or directly. Exit codes:
#   0  posted successfully (or empty digest posted)
#   1  auth/curl failure
#   2  could not post to discord

set -euo pipefail

CLI_DIR="$(dirname "$(readlink -f "${BASH_SOURCE[0]}")")"
BW_SESSION_FILE="${BW_SESSION_FILE:-$HOME/.openclaw/bw-session}"
LANE_SCRIPT="${LANE_SCRIPT:-$CLI_DIR/discord-notify-lane.sh}"
MISSIONS_DIR="${MISSIONS_DIR:-$(dirname "$CLI_DIR")}"

dry_run=0
if [ "${1:-}" = "--dry-run" ]; then
  dry_run=1
fi

if [[ ! -r "$BW_SESSION_FILE" ]]; then
  echo "!! failure !! bw session file missing at $BW_SESSION_FILE" >&2
  exit 1
fi
export BW_SESSION="$(<"$BW_SESSION_FILE")"

export TRELLO_API_KEY="$(bw get item trello-api-key --session "$BW_SESSION" | python3 -c 'import sys,json; print(json.load(sys.stdin)["login"]["password"])')"
export TRELLO_TOKEN="$(bw get item trello-token --session "$BW_SESSION" | python3 -c 'import sys,json; print(json.load(sys.stdin)["login"]["password"])')"

if [[ -z "$TRELLO_API_KEY" || -z "$TRELLO_TOKEN" ]]; then
  echo "!! failure !! trello creds missing from Bitwarden" >&2
  exit 1
fi

BASE="https://api.trello.com/1"
auth="key=${TRELLO_API_KEY}&token=${TRELLO_TOKEN}"

# Sanity-check auth
me="$(curl -fsS "${BASE}/members/me?${auth}&fields=username,fullName" || true)"
if [[ -z "$me" || "$me" == *"Unauthorized"* ]]; then
  echo "!! failure !! trello auth check failed" >&2
  exit 1
fi

# Build board id → name lookup
boards_json="$(curl -fsS "${BASE}/members/me/boards?${auth}&fields=name,id,url")"
if [[ -z "$boards_json" ]]; then
  echo "!! failure !! trello boards fetch returned empty" >&2
  exit 1
fi

# Cards due in the next 7 days. We do NOT use Trello's `due=week` filter
# (it returned 0 cards on 2026-07-15 despite obvious matches — semantics
# are inconsistent across accounts). Instead: iterate open boards, pull
# all open cards, then filter by due date + dueComplete in Python where
# the date math is reproducible.
boards_open_json="$(printf '%s' "$boards_json" | python3 -c '
import json, sys
data = json.load(sys.stdin)
print(json.dumps([b["id"] for b in data if not b.get("closed", False)]))
')"
read -r -d '' BOARDS_HELPER <<'PYEOF' || true
import json, sys, os, subprocess

auth = os.environ["AUTH"]
board_ids = json.loads(os.environ["BOARDS_OPEN"])
all_cards = []
for bid in board_ids:
    url = f"https://api.trello.com/1/boards/{bid}/cards?{auth}&fields=name,due,idList,idBoard,url,dueComplete&filter=open"
    try:
        raw = subprocess.check_output(["curl", "-fsS", url], stderr=subprocess.DEVNULL)
        cards = json.loads(raw)
    except Exception:
        continue
    for c in cards:
        c["idBoard"] = bid
        all_cards.append(c)
print(json.dumps(all_cards))
PYEOF

cards_json="$(AUTH="$auth" BOARDS_OPEN="$boards_open_json" python3 -c "$BOARDS_HELPER")"
if [[ -z "$cards_json" ]]; then
  cards_json="[]"
fi

# Build a python helper to assemble the digest — easier than jq for grouped text.
read -r -d '' PY <<'PYEOF' || true
import json, sys, datetime, os, html

boards = {b["id"]: b["name"] for b in json.loads(os.environ["BOARDS_JSON"])}
cards_raw = json.loads(os.environ["CARDS_JSON"])

# Filter to: has due, dueComplete is False, due ∈ [now, now+7d].
# Trello's `due=week` filter was unreliable (returned 0 on 2026-07-15);
# do the window math locally so the digest is always correct.
now = datetime.datetime.now(datetime.timezone.utc)
soon = now + datetime.timedelta(days=7)

def _parse_due(s):
    if not s:
        return None
    s = s.replace("Z", "+00:00")
    try:
        return datetime.datetime.fromisoformat(s)
    except Exception:
        return None

qualifying = []
for c in cards_raw:
    if c.get("dueComplete"):
        continue
    dt = _parse_due(c.get("due"))
    if dt is None:
        continue
    if now <= dt <= soon:
        qualifying.append((dt, c))

if not qualifying:
    print("(no cards due in the next 7 days)")
    sys.exit(0)

qualifying.sort(key=lambda x: x[0])
groups = {}
for dt, c in qualifying:
    bname = boards.get(c.get("idBoard", ""), "(unknown board)")
    groups.setdefault(bname, []).append((dt, c))

lines = []
for bname, items in groups.items():
    lines.append(f"\n📁 **{bname}**")
    for dt, c in items:
        due_fmt = dt.strftime("%a %Y-%m-%d %H:%M UTC")
        url = c.get("url", "")
        name = html.unescape(c.get("name", "(unnamed)"))
        if url:
            lines.append(f"  • [{name}]({url}) — `{due_fmt}`")
        else:
            lines.append(f"  • {name} — `{due_fmt}`")

print("\n".join(lines).strip())
print(f"\n__COUNT__:{len(qualifying)}:{len(groups)}", file=sys.stderr)
PYEOF

# Run digest; capture body on stdout and __COUNT__ line on stderr.
digest="$(BOARDS_JSON="$boards_json" CARDS_JSON="$cards_json" python3 -c "$PY" 2>/tmp/trello.count)"
count_line="$(cat /tmp/trello.count | grep '^__COUNT__:' || true)"
qualifying_count="$(printf '%s' "$count_line" | sed -n 's/^__COUNT__:\([0-9][0-9]*\):.*/\1/p')"
qualifying_boards="$(printf '%s' "$count_line" | sed -n 's/^__COUNT__:[0-9][0-9]*:\([0-9][0-9]*\).*/\1/p')"
qualifying_count="${qualifying_count:-0}"
qualifying_boards="${qualifying_boards:-0}"

if [[ -z "$digest" ]]; then
  digest="(no cards due in the next 7 days)"
fi

timestamp="$(date -u +%Y-%m-%dT%H:%M:%SZ)"
open_boards="$(echo "$boards_json" | python3 -c 'import json,sys; print(sum(1 for b in json.load(sys.stdin) if not b.get("closed", False)))')"

# Format as embed via the lane script. We pass a single multi-line message;
# discord-style.py will wrap it into a Discord embed with footer timestamp.
header="📋 **Trello · Due this week** — ${qualifying_count} card(s) across ${qualifying_boards} board(s) (of ${open_boards} open) · ${timestamp}"

# Build the message: header + body. Severity=info, no !! marker needed; default is info.
payload="${header}
${digest}"

# Run via the lane script. lane=trello → routes through DISCORD_WEBHOOK_TRELLO
# if Tom has set it, else openclaw fallback to the placeholder channel id.
if [ "$dry_run" -eq 1 ]; then
  echo "=== digest (would post to #trello) ==="
  printf '%s\n' "$payload"
  exit 0
fi

# stdout contract: the digest text only. Cron's announce delivery sends the
# command's stdout verbatim to the job's delivery target (Tom's Discord DM),
# so the lane's RESULT json must not go to stdout or stderr.
set +e
"$LANE_SCRIPT" trello "$payload" >/dev/null
lane_rc=$?
set -e
if [ "$lane_rc" -ne 0 ]; then
  echo "!! warning !! trello lane post failed (exit ${lane_rc})" >&2
fi

printf '%s\n' "$payload"
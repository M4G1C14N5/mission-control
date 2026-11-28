#!/usr/bin/env bash
# Discord lane notifier — dispatches to a webhook (embed-styled) when one is
# configured for the lane in the repo .env (DISCORD_WEBHOOK_<LANE>), otherwise
# falls back to plain text via openclaw to DISCORD_CHANNEL_<LANE> (no styling).
# Config lookup: cli/mc-env.sh; keys: deploy/.env.example.
#
# Usage:
#   discord-notify-lane.sh [--dry-run] <alerts|heartbeat|kanban|agents|general> <message...>
#
# Optional severity/title are taken from the leading token of the message
# when it matches one of: !! ok/info/warn/error/failure !! — e.g.
#   discord-notify-lane.sh alerts "!! failure !! Coolify deploy failed — TS2304"
#
# Add webhook URLs to the env file as:
#   DISCORD_WEBHOOK_AGENTS=https://discord.com/api/webhooks/...
#   DISCORD_WEBHOOK_GENERAL=https://discord.com/api/webhooks/...
#   DISCORD_WEBHOOK_TRELLO=https://discord.com/api/webhooks/...
# to upgrade those lanes from plain-text fallback to embed styling.

set -euo pipefail

# shellcheck source=mc-env.sh
. "$(dirname "$(readlink -f "${BASH_SOURCE[0]}")")/mc-env.sh"
export OPENCLAW_HOME="${OPENCLAW_HOME:-$HOME}"
OPENCLAW_BIN="$(mc_env OPENCLAW_BIN openclaw)"
DISCORD_STYLE="$(mc_env DISCORD_STYLE "$HOME/.openclaw/workspace/scripts/discord-style.py")"

usage() {
  printf 'Usage: %s [--dry-run] <alerts|heartbeat|kanban|agents|general|trello> <message...>\n' "$0" >&2
}

dry_run=0
if [ "${1:-}" = "--dry-run" ]; then
  dry_run=1
  shift
fi

lane="${1:-}"
if [ -z "$lane" ]; then
  usage
  exit 2
fi
shift

raw_message="$*"
if [ -z "$raw_message" ]; then
  usage
  exit 2
fi

# Parse optional severity token: !! severity !!
severity="info"
message="$raw_message"
if [[ "$raw_message" =~ ^\!\!\ ([a-z]+)\ \!\! ]]; then
    severity="${BASH_REMATCH[1]}"
    message="${raw_message#*!! }"
    message="${message% !!*}"
fi

# Lane → channel id (DISCORD_CHANNEL_<LANE>, used only for the openclaw fallback)
case "$lane" in
  alerts|kanban|agents|general|trello) ;;
  heartbeat) if [[ "$severity" == "ok" || "$severity" == "success" ]]; then
                 message="💓 **HEARTBEAT**\n> $message"
             fi
             ;;
  *)
    printf 'Unknown lane: %s\n' "$lane" >&2
    usage
    exit 2
    ;;
esac
channel_key="DISCORD_CHANNEL_$(printf '%s' "$lane" | tr '[:lower:]' '[:upper:]')"
channel="$(mc_env "$channel_key")"
target="channel:${channel:-unset}"

if [ "$dry_run" -eq 1 ]; then
  printf 'lane=%s severity=%s target=%s (dry-run)\n' "$lane" "$severity" "$target" >&2
  if [ -x "$DISCORD_STYLE" ]; then
      "$DISCORD_STYLE" "$lane" --severity "$severity" --message "$message" --dry-run || true
  fi
  exit 0
fi

# Try embed path first (exit 0 = delivered via webhook; 2 = no webhook;
# 3 = webhook reachable but HTTP failed — fall through to plain-text).
if [ -x "$DISCORD_STYLE" ]; then
    # Capture stdout + exit code. We must guard the discord-style.py call
    # against `set -e` aborting the script when it returns non-zero, AND we
    # must preserve its real exit code (NOT mask it with `|| true`). The
    # trick: use `|| style_rc=$?` so the failure is non-fatal under `set -e`
    # and the real exit code is still readable afterwards.
    style_tmp=$(mktemp)
    style_rc=0
    "$DISCORD_STYLE" "$lane" --severity "$severity" --message "$message" \
        >"$style_tmp" 2>/dev/null || style_rc=$?
    style_output=$(cat "$style_tmp")
    rm -f "$style_tmp"
    case "$style_rc" in
        0)
            # delivered via webhook — discord-style.py prints a parseable
            # `RESULT lane=… messageId=… sentAt=…` line on stdout.
            result_line=$(printf '%s\n' "$style_output" | grep -E '^RESULT ' || true)
            message_id=$(printf '%s' "$result_line" | sed -n 's/.*messageId=\([^ ]*\).*/\1/p')
            sent_at=$(printf '%s' "$result_line" | sed -n 's/.*sentAt=\([^ ]*\).*/\1/p')
            status=$(printf '%s' "$result_line" | sed -n 's/.*status=\([0-9][0-9]*\).*/\1/p')
            jq -nc --arg lane "$lane" --arg target "$target" --arg severity "$severity" \
                --arg messageId "$message_id" --arg sentAt "$sent_at" --argjson status "${status:-0}" \
                '{lane: $lane, target: $target, severity: $severity, path: "webhook",
                  status: $status,
                  messageId: (if $messageId == "" then null else $messageId end),
                  sentAt: (if $sentAt == "" then null else ($sentAt | tonumber) end)}'
            exit 0
            ;;
        2)
            # no webhook configured for this lane — fall through to openclaw
            ;;
        3)
            # webhook reachable but HTTP failed — log + fall through to openclaw
            printf '[%s] lane=%s webhook failed (exit 3); falling back to plain-text\n' \
                "$(date -u +%Y-%m-%dT%H:%M:%SZ)" "$lane" >&2
            ;;
        *)
            printf '[%s] lane=%s discord-style.py unexpected exit %d; falling back\n' \
                "$(date -u +%Y-%m-%dT%H:%M:%SZ)" "$lane" "$style_rc" >&2
            ;;
    esac
fi

# Plain-text fallback via openclaw (this is what ran before today's upgrade)
if [ -z "$channel" ]; then
  printf 'lane=%s: no webhook and %s is not set; see deploy/.env.example\n' "$lane" "$channel_key" >&2
  exit 2
fi
cmd=("$OPENCLAW_BIN" message send --channel discord --target "$target" --message "$message" --silent --json)
"${cmd[@]}" | jq -c --arg lane "$lane" --arg target "$target" '{lane: $lane, target: $target, dryRun: .dryRun, messageId: (.payload.result.messageId // null), sentAt: (.payload.result.receipt.sentAt // null)}'

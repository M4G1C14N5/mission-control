#!/usr/bin/env bash
# deploy/deploy.sh: verify (or redo) the Coolify deploy of Mission Control's current `main`.
#
# Merging to main deploys on its own: the Coolify app's source is the GitHub App, so every
# push to main sends a webhook that starts a deployment on the app host. Whoever merges then
# runs this to confirm the deploy landed. Works for any agent or a human on the host:
#
#   AGENT_ID=claude deploy/deploy.sh          # verify the merge deploy (no Discord post without AGENT_ID)
#   AGENT_ID=claude deploy/deploy.sh --force  # trigger a fresh deploy of main (manual redeploy)
#
# Without --force it looks for the Coolify deployment of origin/main, waits for it to finish, and
# only triggers a deploy itself if none showed up within WEBHOOK_WAIT_S or the webhook build
# failed (if DNS drops github.com / Docker Hub / Google Fonts lookups
# mid-build, one retry usually works). Then it checks the build commit and /api/health
# and posts the result to #alerts.
# The Coolify token comes from MC_COOLIFY_CONFIG at runtime (a shell file that sets
# COOLIFY_API_URL and COOLIFY_TOKEN, e.g. from Bitwarden); it is never printed or stored.
# Config (cli/mc-env.sh, deploy/.env.example): MC_COOLIFY_APP, MC_COOLIFY_CONFIG, MC_API_URL.
# Exit 0 = deployed and verified, 1 = failed, 2 = setup error.
set -uo pipefail

REPO_DIR="$(cd "$(dirname "$0")/.." && pwd)"
# shellcheck source=../cli/mc-env.sh
. "$REPO_DIR/cli/mc-env.sh"
APP_UUID="$(mc_require MC_COOLIFY_APP)" || exit 2
MC_URL="$(mc_require MC_API_URL)" || exit 2
CONFIG="$(mc_require MC_COOLIFY_CONFIG)" || exit 2
TIMEOUT_S="${DEPLOY_TIMEOUT_S:-900}"
WEBHOOK_WAIT_S="${WEBHOOK_WAIT_S:-180}"

force=0
case "${1:-}" in
  --force) force=1 ;;
  "") ;;
  *) printf 'usage: %s [--force]\n' "$0"; exit 2 ;;
esac

say() { printf '%s\n' "$*"; }
notify() { # severity title message
  [ -n "${AGENT_ID:-}" ] || return 0
  node "$REPO_DIR/cli/mc-cli.js" notify alerts --severity "$1" --title "$2" "$3" >/dev/null 2>&1 || true
}
fail() { say "deploy: $1"; notify error "Mission Control deploy failed" "$1"; exit 1; }

[ -r "$CONFIG" ] || { say "deploy: missing $CONFIG"; exit 2; }
# shellcheck disable=SC1090
. "$CONFIG"
[ -n "${COOLIFY_TOKEN:-}" ] || { say "deploy: no Coolify token from $CONFIG (is its secret store unlocked?)"; exit 2; }

api() { curl -sS --max-time 30 -H "Authorization: Bearer $COOLIFY_TOKEN" -H "Accept: application/json" "$@"; }

want="$(git -C "$REPO_DIR" ls-remote origin refs/heads/main 2>/dev/null | cut -c1-40)"
[ -n "$want" ] || { say "deploy: can't read origin/main"; exit 2; }

trigger() {
  local resp
  resp="$(api -X POST "$COOLIFY_API_URL/deploy?uuid=$APP_UUID")" || fail "deploy request failed"
  dep="$(printf '%s' "$resp" | python3 -I -c 'import json,sys
try: d=json.load(sys.stdin)
except Exception: d={}
ds=d.get("deployments") or []
print(ds[0].get("deployment_uuid","") if ds else "")')"
  [ -n "$dep" ] || fail "Coolify didn't queue a deployment: $(printf '%s' "$resp" | head -c 200)"
  say "deploy: queued $dep"
}

# Newest Coolify deployment of $want as "uuid status source", or nothing.
find_dep() {
  api "$COOLIFY_API_URL/deployments/applications/$APP_UUID?take=10" | WANT="$want" python3 -I -c 'import json,os,sys
try: d=json.load(sys.stdin)
except Exception: d={}
ds=d.get("deployments", d) if isinstance(d, dict) else d
for x in ds or []:
    if (x.get("commit") or "") == os.environ["WANT"]:
        print(x.get("deployment_uuid"), x.get("status") or "-", "webhook" if x.get("is_webhook") else "api")
        break'
}

# Wait for deployment $dep to end; prints its final status.
wait_dep() {
  local status commit
  while :; do
    read -r status commit < <(api "$COOLIFY_API_URL/deployments/$dep" | python3 -I -c 'import json,sys
try: d=json.load(sys.stdin)
except Exception: d={}
print(d.get("status") or "-", d.get("commit") or "-")')
    case "$status" in
      finished|failed|cancelled*|error) printf '%s %s\n' "$status" "$commit"; return ;;
    esac
    [ $(( $(date +%s) - start )) -lt "$TIMEOUT_S" ] || { printf 'timeout %s\n' "$commit"; return; }
    sleep 10
  done
}

start=$(date +%s); dep=""; how=""
if [ "$force" = 1 ]; then
  say "deploy: main is ${want:0:7}, triggering Coolify deploy (--force)"
  trigger; how="manual (--force)"
else
  say "deploy: main is ${want:0:7}, looking for its merge (webhook) deployment"
  while :; do
    read -r dep st src < <(find_dep; echo)
    [ -n "$dep" ] && break
    if [ $(( $(date +%s) - start )) -ge "$WEBHOOK_WAIT_S" ]; then
      say "deploy: no deployment of ${want:0:7} after ${WEBHOOK_WAIT_S}s, triggering one"
      trigger; how="manual (webhook never arrived)"; break
    fi
    sleep 10
  done
  [ -n "$how" ] || { how="$src"; say "deploy: found $src deployment $dep ($st)"; }
fi

read -r status commit < <(wait_dep)
if [ "$status" != finished ] && [ "$force" = 0 ] && [ "${how#manual}" = "$how" ]; then
  say "deploy: $how deployment $dep ended '$status', retrying with a manual deploy"
  trigger; how="manual retry after $how deployment ended '$status'"
  read -r status commit < <(wait_dep)
fi
case "$status" in
  finished) ;;
  timeout) fail "timed out after ${TIMEOUT_S}s waiting for deployment $dep" ;;
  *) fail "Coolify deployment $dep ($how) ended with status '$status'" ;;
esac

# The deployment records the commit Coolify built (the container runs on the app host,
# so there is no local docker to ask).
[ "$commit" = "$want" ] || fail "deployment $dep finished but built ${commit:0:7} instead of ${want:0:7}"

# The new container needs a moment to boot (schema push + Next.js start); /api/health
# also checks the database connection.
code=""
for _ in $(seq 1 24); do
  code="$(curl -s -o /dev/null -w '%{http_code}' --max-time 5 "$MC_URL/api/health" 2>/dev/null || true)"
  [ "$code" = 200 ] && break
  sleep 5
done
[ "$code" = 200 ] || fail "deployment of ${want:0:7} finished but $MC_URL/api/health answers HTTP $code after 2 min"

say "deploy: done, running ${want:0:7} (HTTP $code, $how deployment $dep) in $(( $(date +%s) - start ))s"
notify success "Mission Control deployed" "main ${want:0:7} is live (Coolify $how deployment $dep, app HTTP $code). Verified by ${AGENT_ID:-unknown}."
exit 0

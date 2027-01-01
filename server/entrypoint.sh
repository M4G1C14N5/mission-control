#!/bin/sh
# Mission Control container entrypoint.
#   docker run --rm <image> compose      print the hosting-box docker-compose.yaml
#   docker run --rm <image> install.sh   print the agent-box installer
#   docker run --rm <image> update       print the update script (pipe it to sh)
#   (no argument)                        run the app
case "${1:-}" in
  compose) exec cat /app/agent/docker-compose.yaml ;;
  update) exec cat /app/agent/update.sh ;;
  install.sh) exec cat /app/agent/install.sh ;;
  version) echo "${MC_VERSION:-dev}"; exit 0 ;;
esac

# INTERNAL_API_SECRET: the operator's value if set; otherwise generated once and kept in
# the /data volume, so agent boxes keep working across restarts and upgrades.
if [ -z "${INTERNAL_API_SECRET:-}" ]; then
  MC_SECRET_FILE="${MC_SECRET_FILE:-/data/internal-api-secret}"
  if [ -s "$MC_SECRET_FILE" ]; then
    INTERNAL_API_SECRET="$(cat "$MC_SECRET_FILE")"
  else
    INTERNAL_API_SECRET="$(node -e 'process.stdout.write(require("node:crypto").randomBytes(32).toString("hex"))')"
    if mkdir -p "$(dirname "$MC_SECRET_FILE")" 2>/dev/null && (umask 077 && printf '%s\n' "$INTERNAL_API_SECRET" >"$MC_SECRET_FILE") 2>/dev/null; then
      echo "Generated INTERNAL_API_SECRET (saved in $MC_SECRET_FILE)"
    else
      echo "WARNING: generated INTERNAL_API_SECRET but cannot save it to $MC_SECRET_FILE: it will change on restart. Mount a volume at /data or set INTERNAL_API_SECRET." >&2
    fi
  fi
  MC_SECRET_GENERATED=1
  export INTERNAL_API_SECRET MC_SECRET_GENERATED MC_SECRET_FILE
fi

# Apply additive schema changes before starting. No --accept-data-loss: a destructive
# change makes this fail (and the container stop) instead of silently dropping data.
# See CLAUDE.md "Schema changes".
npx prisma db push --skip-generate || exit 1
node scripts/migrate-agent-approval.js || true

# The agent install command, filled in (also on the /setup page).
node src/lib/agent-install.js banner || true

# Start the web server
exec npm run start

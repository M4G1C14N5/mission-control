#!/bin/sh
# Mission Control agent-box installer. No checkout, no Node: it downloads the single `mc`
# binary (CLI + watcher + watchdog) from your Mission Control app and sets it up.
# The app serves this file at /install.sh and prints the exact command (startup log, /setup):
#
#   curl -fsSL http://<mc-host>:3000/install.sh | sh -s -- --url http://<mc-host>:3000 \
#       --secret <INTERNAL_API_SECRET> --owner <your-id> [--name "Your Name"] \
#       [--collectors host,projects,alerts] [--no-systemd] [--force]
#
#   --url         where this box reaches the app (MC_API_URL)
#   --secret      the app's INTERNAL_API_SECRET
#   --owner       your Mission Control id (lowercase), registered with role Owner: you
#                 approve work and can run `AGENT_ID=<id> mc task add ...`
#   --name        your display name (MC_OWNER_NAME)
#   --collectors  MC_COLLECTORS for a new config (default host,projects,alerts)
#   --no-systemd  only the CLI and its config (a laptop); no watcher
#   --no-agent    don't offer the "add an AI agent" wizard at the end
#   --update      update an existing install: address and secret come from ~/.config/mc/env
#                 (what `mc update` runs, deploy/update.sh)
#   --force       replace watcher units that run from a git checkout
#
# Linux only. Windows: inside WSL2 with systemd on (docs/SETUP.md, "Windows (WSL2)");
# the script tells you what to change when it finds WSL without systemd, or Git Bash / MSYS.
#
# Installs ~/.local/bin/mc, ~/.config/mc/env (mode 600) and the systemd user units
# agent-status-watcher.service + agent-status-watchdog.{service,timer}, enables linger
# and runs `mc doctor`. Run it as the user the agents run as, not root. Upgrading =
# `mc update`; running the same command again also works. Both fetch the binary that matches
# the app and restart the watcher.
set -eu

url="${MC_URL:-}" secret="" owner="" owner_name="" collectors="" systemd=1 force=0 agent=1 update=0
while [ $# -gt 0 ]; do
  case "$1" in
    --url | --api-url) url="${2:?--url needs a value}"; shift 2 ;;
    --secret) secret="${2:?--secret needs a value}"; shift 2 ;;
    --owner) owner="${2:?--owner needs a value}"; shift 2 ;;
    --name | --owner-name) owner_name="${2:?--name needs a value}"; shift 2 ;;
    --collectors) collectors="${2:?--collectors needs a value}"; shift 2 ;;
    --no-systemd) systemd=0; shift ;;
    --no-agent) agent=0; shift ;;
    --update) update=1; agent=0; shift ;;
    --force) force=1; shift ;;
    -h | --help) echo "usage: sh install.sh --url <mc-url> --secret <secret> [--owner <id>] [--name <name>] [--collectors <list>] [--no-systemd] [--force]  (details: the comment at the top of <mc-url>/install.sh)"; exit 0 ;;
    *) echo "install: unknown option $1 (see --help)" >&2; exit 2 ;;
  esac
done

step() { printf '\n==> %s\n' "$*"; }
die() { printf 'install: %s\n' "$*" >&2; exit 1; }

BIN_DIR="$HOME/.local/bin"
MC="$BIN_DIR/mc"
CONF_DIR="$HOME/.config/mc" # mc-config.js reads ~/.config/mc/env
ENV_FILE="$CONF_DIR/env"
UNIT_DIR="${XDG_CONFIG_HOME:-$HOME/.config}/systemd/user"
DEFAULT_COLLECTORS="host,projects,alerts"
get_key() { sed -n "s/^[[:space:]]*\(export[[:space:]]*\)\{0,1\}$1=[\"']\{0,1\}\([^\"']*\)[\"']\{0,1\}[[:space:]]*$/\2/p" "$ENV_FILE" | tail -n1; }

if [ "$update" = 1 ]; then
  [ -f "$ENV_FILE" ] || die "--update: no $ENV_FILE; install first with the command from your app's Setup page"
  [ -n "$url" ] || url="$(get_key MC_API_URL)"
  [ -n "$secret" ] || secret="$(get_key INTERNAL_API_SECRET)"
  # A CLI-only install (--no-systemd) stays one.
  [ -e "$UNIT_DIR/agent-status-watcher.service" ] || systemd=0
  # Checked before anything changes: the same check further down comes after the new binary.
  if [ "$force" = 0 ] && grep -qs 'watcher/agent-status-watcher.js' "$UNIT_DIR/agent-status-watcher.service"; then
    die "this box runs the watcher from a git checkout: update the checkout instead. Nothing was changed."
  fi
fi

# --- 1. checks ------------------------------------------------------------------------
step "Checking this box"
case "$(uname -s)" in
  Linux) ;;
  MINGW* | MSYS* | CYGWIN*)
    die "this is Git Bash / MSYS on Windows. Mission Control runs agents inside WSL2 (Ubuntu), not natively on Windows:
  1. In PowerShell (as administrator): wsl --install -d Ubuntu-24.04   (then restart if asked)
  2. Open Ubuntu, turn on systemd (see docs/SETUP.md, \"Windows (WSL2)\"), and run this command there." ;;
  *) die "the mc binary is built for Linux (this is $(uname -s)); on Windows use WSL2 (docs/SETUP.md)" ;;
esac
[ "$(id -u)" -ne 0 ] || die "run this as the user the agents run as, not root"
# WSL: agents and the watcher need WSL2 with systemd as PID 1 (systemd user units).
if grep -qi microsoft /proc/version 2>/dev/null || [ -n "${WSL_DISTRO_NAME:-}" ]; then
  if [ -z "${WSL_INTEROP:-}" ] && ! grep -qi 'microsoft-standard\|WSL2' /proc/version 2>/dev/null; then
    die "this is WSL 1. Mission Control needs WSL 2: in PowerShell run  wsl --set-version ${WSL_DISTRO_NAME:-Ubuntu} 2  then open the distro again."
  fi
  if [ "$systemd" = 1 ] && [ "$(ps -p 1 -o comm= 2>/dev/null)" != systemd ]; then
    die "WSL is running without systemd, which the watcher needs. Fix (once):
  sudo sh -c 'printf \"[boot]\\nsystemd=true\\n\" >> /etc/wsl.conf'
then in PowerShell:  wsl --shutdown   and open Ubuntu again (check: ps -p 1 -o comm= prints systemd).
Keep your agents' work in WSL folders (~/...), not under /mnt/c."
  fi
  echo "WSL2 with systemd: ok (keep agent folders under ~, not /mnt/c)"
fi
case "$(uname -m)" in
  x86_64 | amd64) arch=x64 ;;
  aarch64 | arm64) arch=arm64 ;;
  *) die "no mc binary for $(uname -m)" ;;
esac
for c in curl gzip; do command -v "$c" >/dev/null 2>&1 || die "$c not found (sudo apt-get install -y $c)"; done
[ -n "$url" ] || die "--url is required (the Mission Control app, e.g. http://192.168.1.10:3000)"
url="${url%/}"
[ -n "$secret" ] || die "--secret is required (the app's INTERNAL_API_SECRET; the /setup page shows the full command)"
if [ -n "$owner" ] && ! printf '%s' "$owner" | grep -Eq '^[a-z0-9][a-z0-9_-]*$'; then
  die "--owner must be lowercase letters, digits, - or _ (got '$owner')"
fi
health="$(curl -fsS --max-time 10 "$url/api/health" 2>&1)" ||
  die "cannot reach $url/api/health ($health). Is the hosting box up (docker compose ps) and is its port open from here?"
echo "$(uname -m), app at $url: $health"

# --- 2. the binary --------------------------------------------------------------------
step "Downloading mc (linux-$arch) from $url"
mkdir -p "$BIN_DIR"
tmp="$BIN_DIR/.mc.download.$$"
trap 'rm -f "$tmp"' EXIT
curl -fsS --max-time 600 "$url/download/mc-linux-$arch.gz" | gzip -dc >"$tmp" ||
  die "download failed: $url/download/mc-linux-$arch.gz"
chmod 755 "$tmp"
"$tmp" version >/dev/null 2>&1 || die "the downloaded binary does not run on this box"
mv -f "$tmp" "$MC" # rename: a running watcher keeps its old copy until the restart below
trap - EXIT
echo "$MC: $("$MC" version)"

# --- 3. config ------------------------------------------------------------------------
# set_key KEY VALUE: replace KEY=... in the env file or append it.
set_key() {
  t="$(mktemp)"
  KEY="$1" VAL="$2" awk 'BEGIN { k = ENVIRON["KEY"]; v = ENVIRON["VAL"]; done = 0 }
    $0 ~ "^[[:space:]]*(export[[:space:]]+)?" k "=" { if (!done) print k "=\"" v "\""; done = 1; next }
    { print } END { if (!done) print k "=\"" v "\"" }' "$ENV_FILE" >"$t"
  cat "$t" >"$ENV_FILE"
  rm -f "$t"
}

step "Writing $ENV_FILE"
mkdir -p "$CONF_DIR"
[ -e "$ENV_FILE" ] || printf '# Mission Control agent box config (written by install.sh). Keys: deploy/.env.example\n' >"$ENV_FILE"
chmod 600 "$ENV_FILE"
set_key MC_API_URL "$url"
set_key INTERNAL_API_SECRET "$secret"
if [ -n "$collectors" ]; then
  set_key MC_COLLECTORS "$collectors"
elif [ -z "$(get_key MC_COLLECTORS)" ]; then
  set_key MC_COLLECTORS "$DEFAULT_COLLECTORS"
fi
[ -z "$owner" ] || set_key MC_OWNER_ID "$owner"
[ -z "$owner_name" ] || set_key MC_OWNER_NAME "$owner_name"
echo "MC_API_URL=$url, MC_COLLECTORS=$(get_key MC_COLLECTORS)"

code="$(curl -s -o /dev/null -w '%{http_code}' --max-time 10 -X POST -H 'content-type: application/json' \
  -H "authorization: Bearer $secret" -d '{"name":"collectors"}' "$url/api/watcher/query")"
[ "$code" = 200 ] || die "the app rejected the secret (HTTP $code); copy the command from $url/setup again"
echo "INTERNAL_API_SECRET accepted"

# --- 4. owner -------------------------------------------------------------------------
if [ -n "$owner" ]; then
  step "Registering the owner '$owner'"
  if out="$("$MC" agent add "$owner" --name "${owner_name:-$owner}" --role Owner 2>&1)"; then
    echo "$out"
  else
    case "$out" in *"already exists"*) echo "$owner is already registered" ;; *) die "$out" ;; esac
  fi
fi

# --- 5. systemd user units ------------------------------------------------------------
if [ "$systemd" = 1 ]; then
  step "Installing the watcher and watchdog (systemd user units in $UNIT_DIR)"
  command -v systemctl >/dev/null 2>&1 || die "systemctl not found; use --no-systemd for a CLI-only install"
  systemctl --user show-environment >/dev/null 2>&1 ||
    die "systemctl --user cannot reach your user manager. Log in as $(id -un) directly (ssh or console, not sudo/su), or: export XDG_RUNTIME_DIR=/run/user/$(id -u)"
  if [ "$force" = 0 ] && grep -qs 'watcher/agent-status-watcher.js' "$UNIT_DIR/agent-status-watcher.service"; then
    die "$UNIT_DIR/agent-status-watcher.service runs the watcher from a git checkout; leaving it alone (pass --force to replace it with the binary)"
  fi
  mkdir -p "$UNIT_DIR"
  cat >"$UNIT_DIR/agent-status-watcher.service" <<UNIT
[Unit]
Description=Mission Control agent status watcher
After=network-online.target

[Service]
# Written by install.sh. Config: $ENV_FILE
ExecStart=$MC watcher
WorkingDirectory=%h
Restart=always
# 78 = missing config (the log names the key); restarting will not fix it.
RestartPreventExitStatus=78
RestartSec=10
Nice=10
MemoryHigh=384M
MemoryMax=512M
MemorySwapMax=0

[Install]
WantedBy=default.target
UNIT
  cat >"$UNIT_DIR/agent-status-watchdog.service" <<UNIT
[Unit]
Description=Alert to #alerts when the Mission Control agent status watcher stops heartbeating

[Service]
# Written by install.sh.
Type=oneshot
ExecStart=$MC watchdog
WorkingDirectory=%h
Nice=10
IOSchedulingClass=idle
UNIT
  cat >"$UNIT_DIR/agent-status-watchdog.timer" <<UNIT
[Unit]
Description=Run the agent status watchdog every minute

[Timer]
OnBootSec=3min
OnUnitActiveSec=1min
AccuracySec=10s

[Install]
WantedBy=timers.target
UNIT
  systemctl --user daemon-reload
  systemctl --user enable --quiet agent-status-watcher.service agent-status-watchdog.timer
  systemctl --user restart agent-status-watcher.service
  systemctl --user start agent-status-watchdog.timer
  echo "agent-status-watcher: $(systemctl --user is-active agent-status-watcher.service)"
  if [ "$(loginctl show-user "$(id -un)" -p Linger --value 2>/dev/null)" != yes ]; then
    if loginctl enable-linger "$(id -un)" 2>/dev/null || sudo -n loginctl enable-linger "$(id -un)" 2>/dev/null; then
      echo "enabled linger (the watcher starts at boot and keeps running after you log out)"
    else
      echo "NOTE: run 'sudo loginctl enable-linger $(id -un)' so the watcher starts at boot and survives logout"
    fi
  fi
  printf 'waiting for the first heartbeats'
  i=0
  while [ $i -lt 12 ]; do
    i=$((i + 1))
    sleep 5
    printf '.'
    "$MC" doctor >/dev/null 2>&1 && break
  done
  echo
fi

# --- 6. check -------------------------------------------------------------------------
if [ "$update" = 1 ] && [ "$systemd" = 0 ]; then echo "Updated: $("$MC" version)"; exit 0; fi
step "mc doctor"
if [ "$systemd" = 1 ]; then
  "$MC" doctor || { echo; echo "Some checks failed. Watcher log: journalctl --user -u agent-status-watcher -n 50"; exit 1; }
else
  "$MC" doctor || echo "(no watcher on this box, so heartbeat checks can fail here; they pass where the watcher runs)"
fi
case ":$PATH:" in
  *":$BIN_DIR:"*) mc=mc ;;
  *) mc="$MC"; echo; echo "NOTE: $BIN_DIR is not on PATH in this shell; a new login adds it on Ubuntu." ;;
esac
echo
# --- 7. an AI agent ---------------------------------------------------------------------
# The wizard reads from the terminal (stdin is this script under curl | sh).
if [ "$agent" = 1 ] && [ "$systemd" = 1 ] && [ -t 1 ] && { : </dev/tty; } 2>/dev/null; then
  printf 'Add an AI agent now (harness, model, test run)? [Y/n] '
  read -r ans </dev/tty || ans=n
  case "$ans" in
    [nN]*) echo "Later: $mc agent add" ;;
    *) "$MC" agent add </dev/tty || echo "The wizard did not finish; run it again any time: $mc agent add" ;;
  esac
  echo
elif [ "$agent" = 1 ]; then
  echo "Next: add an AI agent with: $mc agent add"
fi
if [ "$update" = 1 ]; then echo "Updated: $("$MC" version)"; exit 0; fi
echo "Done. Try: AGENT_ID=${owner:-<your-id>} $mc task add \"Hello from $(hostname)\""

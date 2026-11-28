#!/usr/bin/env bash
# Render the systemd unit templates in this folder for this host.
#   deploy/systemd/render-units.sh [--out DIR] [unit ...]
# Without --out it prints the rendered units; with --out it writes them there (e.g.
# ~/.config/systemd/user for the watcher units, then systemctl --user daemon-reload).
# Placeholders: @MC_DIR@ (this checkout), @NODE@ / @NODE_BIN_DIR@ (MC_NODE, default the
# node on PATH), @CLAUDE_USER@ / @CLAUDE_HOME@ (MC_CLAUDE_USER, MC_CLAUDE_HOME).
set -euo pipefail
HERE="$(cd "$(dirname "$(readlink -f "${BASH_SOURCE[0]}")")" && pwd)"
# shellcheck source=../../cli/mc-env.sh
. "$HERE/../../cli/mc-env.sh"

out=""
if [ "${1:-}" = "--out" ]; then out="${2:?--out needs a directory}"; shift 2; fi
units=("$@")
[ ${#units[@]} -gt 0 ] || units=(agent-status-watcher.service agent-status-watchdog.service agent-status-watchdog.timer claude-code-exporter.service)

node_bin="$(mc_env MC_NODE "$(command -v node || true)")"
[ -n "$node_bin" ] || { echo "render-units: no node on PATH; set MC_NODE" >&2; exit 2; }
claude_user="$(mc_env MC_CLAUDE_USER claude)"
claude_home="$(mc_env MC_CLAUDE_HOME "$(dirname "$HOME")/$claude_user")"

for u in "${units[@]}"; do
  src="$HERE/$u"
  [ -r "$src" ] || { echo "render-units: no template $u" >&2; exit 2; }
  rendered="$(sed -e "/^# Template: /d" -e "s#@MC_DIR@#$MC_REPO_DIR#g" -e "s#@NODE@#$node_bin#g" -e "s#@NODE_BIN_DIR@#$(dirname "$node_bin")#g" \
    -e "s#@CLAUDE_USER@#$claude_user#g" -e "s#@CLAUDE_HOME@#$claude_home#g" "$src")"
  if [ -n "$out" ]; then
    mkdir -p "$out"
    printf '%s\n' "$rendered" > "$out/$u"
    echo "wrote $out/$u"
  else
    printf '# ---- %s\n%s\n' "$u" "$rendered"
  fi
done

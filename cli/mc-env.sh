# shellcheck shell=bash
# cli/mc-env.sh: sourced by the host shell scripts. Same lookup as
# server/src/lib/mc-config.js: the environment, then the repo's .env, then
# ~/.config/mc/env. Every key is documented in deploy/.env.example.
#
#   . "$(dirname "$(readlink -f "${BASH_SOURCE[0]}")")/mc-env.sh"
#   url="$(mc_env MC_PUBLIC_URL "$(mc_env MC_API_URL)")"
#   app="$(mc_require MC_COOLIFY_APP)" || exit 2

MC_REPO_DIR="${MC_REPO_DIR:-$(cd "$(dirname "$(readlink -f "${BASH_SOURCE[0]}")")/.." && pwd)}"

# mc_env KEY [default]: prints the value (last assignment in a file wins).
mc_env() {
  local key="$1" def="${2:-}" v="${!1:-}" f
  if [ -z "$v" ]; then
    for f in "$MC_REPO_DIR/.env" "$HOME/.config/mc/env"; do
      [ -r "$f" ] || continue
      v="$(sed -nE "s/^[[:space:]]*(export[[:space:]]+)?${key}[[:space:]]*=[[:space:]]*//p" "$f" | tail -n1 |
        sed -E "s/[[:space:]]+\$//; s/^\"(.*)\"\$/\\1/; s/^'(.*)'\$/\\1/")"
      [ -n "$v" ] && break
    done
  fi
  printf '%s' "${v:-$def}"
}

# mc_require KEY: like mc_env, but a missing value prints a clear error and returns 1.
mc_require() {
  local v
  v="$(mc_env "$1")"
  if [ -z "$v" ]; then
    printf '%s is not set. Set it in the environment, %s/.env or ~/.config/mc/env; see deploy/.env.example.\n' "$1" "$MC_REPO_DIR" >&2
    return 1
  fi
  printf '%s' "$v"
}

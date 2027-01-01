#!/bin/sh
# Update Mission Control on this machine: the app, and the `mc` binary with its watcher.
# Each half is updated if it is installed here. Run it as:
#
#   mc update                                   fetches this script from your app (/update.sh)
#   docker run --rm --pull always ghcr.io/m4g1c14n5/mission-control update | sh
#                                               same thing without mc (a hosting-only box), or
#                                               coming from a version that has no `mc update`
#
# The app: pull the image; if it is new, back up the database to <compose folder>/backups,
# keep the old image as tag `before-update`, restart and wait until it is healthy.
# mc: run the app's own install.sh --update (same config, matching binary, watcher restarted).
# Agents that are working keep working: their runs are not children of the watcher.
#
#   --no-backup   skip the database backup (an external database you back up yourself)
set -eu

step() { printf '\n==> %s\n' "$*"; }
die() { printf 'update: %s\n' "$*" >&2; exit 1; }

# compose ARGS...: docker compose for the install found by find_app. Never reads stdin,
# which can be this script.
compose() {
  (
    cd "$dir"
    n=$#
    set -- "$@" -p "$project"
    old_ifs=$IFS; IFS=,
    for f in $files; do set -- "$@" -f "$f"; done
    IFS=$old_ifs
    # The options have to come before the command: move the first n arguments to the end.
    while [ "$n" -gt 0 ]; do a=$1; shift; set -- "$@" "$a"; n=$((n - 1)); done
    exec docker compose "$@"
  ) </dev/null
}
label() { docker inspect -f "{{index .Config.Labels \"com.docker.compose.$1\"}}" "$cid"; }

find_app() {
  cid=""
  command -v docker >/dev/null 2>&1 || return 1
  if ! ids="$(docker ps -aq --filter label=com.docker.compose.service=mission-control --filter label=com.docker.compose.oneoff=False 2>/dev/null)"; then
    no_docker=1
    return 1
  fi
  [ -n "$ids" ] || return 1
  [ "$(printf '%s\n' "$ids" | wc -l)" -eq 1 ] || die "found more than one Mission Control app in Docker here; update them by hand (docs/SETUP.md, Upgrading)"
  cid=$ids
}

update_app() {
  dir="$(label project.working_dir)" project="$(label project)" files="$(label project.config_files)"
  step "Updating the app in $dir"
  [ -d "$dir" ] || die "its compose folder $dir is gone"
  case "$(docker inspect -f '{{.Config.Image}}' "$cid")" in
    */mission-control | */mission-control[:@]*) ;;
    *) die "this app was built from a checkout. Update the checkout and build again (docs/SETUP.md, Developer setup)" ;;
  esac
  image="$(compose config --images | grep '/mission-control\([:@]\|$\)' | head -n1)"
  [ -n "$image" ] || die "no mission-control image in $files"
  case "$image" in *:latest) ;; *) echo "This install is set to $image (MC_VERSION in .env), so it stays on that version." ;; esac
  compose pull -q mission-control || die "could not download $image. Nothing was changed."

  before="$(docker inspect -f '{{.Image}}' "$cid")"
  after="$(docker image inspect -f '{{.Id}}' "$image")"
  if [ "$before" = "$after" ]; then
    echo "The app already has the newest version."
  else
    if [ "$backup" = 1 ]; then
      compose config --services | grep -qx db ||
        die "no db service in $files, so there is no database to back up from here. Back it up yourself and run this again with --no-backup. Nothing was changed."
      saved="$dir/backups/mission-control-$(date +%Y%m%d-%H%M%S).sql"
      (umask 077 && mkdir -p "$dir/backups" && : >"$saved") || die "cannot write to $dir/backups. Nothing was changed."
      if ! compose exec -T db pg_dump -U mc mission_control >"$saved" || [ ! -s "$saved" ]; then
        rm -f "$saved"
        die "the database backup failed (is the db container running?). Nothing was changed."
      fi
      gzip "$saved"
      echo "Database saved: $saved.gz"
    fi
    docker tag "$before" "${image%:*}:before-update" 2>/dev/null || true
    echo "Restarting with the new version (up to 3 minutes)"
  fi
  # Also when the image is the same: this starts an app that was stopped.
  if ! compose up -d --wait --wait-timeout 180; then
    compose logs --tail 30 mission-control >&2 || true
    die "the app did not become healthy. Its last log lines are above.${saved:+
Your data is safe in $saved.gz.} To go back, see docs/SETUP.md, \"Going back to the old version\"."
  fi
  echo "The app is up: $(compose exec -T mission-control sh -c 'echo "${MC_VERSION:-unknown version}"')"
}

update_agent() {
  url="$(sed -n "s/^[[:space:]]*\(export[[:space:]]*\)\{0,1\}MC_API_URL=[\"']\{0,1\}\([^\"']*\)[\"']\{0,1\}[[:space:]]*$/\2/p" "$env_file" | tail -n1)"
  url="${url%/}"
  [ -n "$url" ] || die "no MC_API_URL in $env_file"
  step "Updating mc from $url"
  installer="$(curl -fsS --max-time 30 "$url/install.sh" </dev/null)" || die "cannot download $url/install.sh. Is the app up?"
  case "$installer" in
    *--update*) ;;
    *) die "the app at $url is older than this command. Update the app first, on the machine it runs on." ;;
  esac
  printf '%s\n' "$installer" | sh -s -- --update
}

main() {
  backup=1 no_docker=0 saved=""
  while [ $# -gt 0 ]; do
    case "$1" in
      --no-backup) backup=0 ;;
      -h | --help) echo "usage: mc update [--no-backup]   (updates the app and mc, whichever are on this machine)"; exit 0 ;;
      *) die "unknown option $1 (see --help)" ;;
    esac
    shift
  done
  env_file="$HOME/.config/mc/env"
  app=0 agent=0
  if find_app; then app=1; fi
  if [ -x "$HOME/.local/bin/mc" ] && [ -f "$env_file" ]; then agent=1; fi
  if [ "$no_docker" = 1 ]; then
    if [ "$agent" = 0 ]; then die "$(id -un) may not use Docker here. Run this as a user who can."; fi
    echo "NOTE: $(id -un) may not use Docker, so the app is not updated if it runs on this machine."
  fi
  [ "$app$agent" != 00 ] || die "no Mission Control found here for $(id -un): no app in Docker and no ~/.local/bin/mc"

  if [ "$app" = 1 ]; then update_app; fi
  if [ "$agent" = 1 ]; then update_agent; fi

  step "Done"
  if [ "$app" = 0 ]; then
    echo "Updated mc here. The app ($url) is not on this machine, or not visible to $(id -un)."
    echo "It gets its updates where it runs:  docker run --rm --pull always ghcr.io/m4g1c14n5/mission-control update | sh"
  elif [ "$agent" = 0 ]; then
    echo "Updated the app. mc is not installed here for $(id -un): also run  mc update  on each agent box."
    echo "(If mc there has no update command yet, run the command from the app's Setup page once.)"
  else
    echo "The app and mc are both up to date. Other agent boxes, if you have any: run  mc update  there too."
  fi
}

# Called on the last line, so a script that arrives half does nothing.
main "$@"

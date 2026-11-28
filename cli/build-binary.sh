#!/usr/bin/env bash
# Build the single `mc` binary: the CLI, the watcher and the watchdog bundled into one
# Node single executable application (https://nodejs.org/api/single-executable-applications.html),
# so an agent box needs neither a checkout nor Node. Built for the platform it runs on.
#   cli/build-binary.sh [OUT_DIR]      (default dist/; needs node >= 22 and npm)
# Output: OUT_DIR/mc-linux-<arch> and OUT_DIR/mc-linux-<arch>.gz (what the app serves at
# /download/mc-linux-<arch>, see deploy/install.sh). MC_VERSION sets `mc version`.
set -euo pipefail
cd "$(dirname "$(readlink -f "${BASH_SOURCE[0]}")")/.."
out="${1:-dist}"
version="${MC_VERSION:-$(git describe --tags --always --dirty 2>/dev/null || echo dev)}"
case "$(uname -m)" in x86_64) arch=x64 ;; aarch64 | arm64) arch=arm64 ;; *) arch="$(uname -m)" ;; esac
bin="$out/mc-linux-$arch"
mkdir -p "$out"

[ -x cli/node_modules/.bin/esbuild ] || npm --prefix cli ci --no-audit --no-fund
# Every require in cli/, watcher/ and server/src/lib/ that the CLI or watcher reaches is
# static, so esbuild sees all of it. External collector modules (MC_COLLECTORS paths) are
# loaded from disk at run time (watcher/lib/collector.js).
cli/node_modules/.bin/esbuild cli/mc-main.js --bundle --platform=node --target=node22 --format=cjs \
  --define:__MC_VERSION__="\"$version\"" --log-level=warning --outfile="$out/mc.cjs"

cat >"$out/sea-config.json" <<JSON
{ "main": "$out/mc.cjs", "output": "$out/sea-prep.blob", "disableExperimentalSEAWarning": true, "useCodeCache": false, "useSnapshot": false }
JSON
node --experimental-sea-config "$out/sea-config.json"
cp "$(command -v node)" "$bin"
chmod u+w "$bin"
cli/node_modules/.bin/postject "$bin" NODE_SEA_BLOB "$out/sea-prep.blob" \
  --sentinel-fuse NODE_SEA_FUSE_fce680ab2cc467b6e072b8b5df1996b2
"$bin" version
gzip -9 -c "$bin" >"$bin.gz"
rm -f "$out/sea-config.json" "$out/sea-prep.blob"
ls -l "$bin" "$bin.gz"

#!/usr/bin/env bash
# Check an unpacked release as an end user would. Use a path containing spaces.
set -euo pipefail
cd "$(dirname "$0")/.."
release="$PWD/build"
tmp="$(mktemp -d)"
trap 'rm -rf "$tmp"' EXIT
export CI=1 HYPERFRAMES_TELEMETRY_DISABLED=1 DO_NOT_TRACK=1
unset NODE_PATH HFZ_IMAGE HFZ_DSP HFZ_MESH HFZ_ENGINE HFZ_CODEC HFZ_GPU_BIN HFZ_AUDIO_ENGINE HFZ_CLI HFZ_RUNTIME
case "${1:-all}" in source|bundle|all) mode="${1:-all}";; *) echo "Expected source, bundle or all." >&2; exit 2;; esac
verify() {
  if command -v sha256sum >/dev/null; then
    sha256sum -c SHA256SUMS
  else
    shasum -a 256 -c SHA256SUMS
  fi
}
smoke() {
  node src/cli.mjs doctor > doctor-result.json
  node -e 'const d=require("./doctor-result.json");if(!d.ready)throw Error(JSON.stringify(d)); console.log("OK engine",require("node:path").basename(d.replay.file))'
  node src/cli.mjs compat example > compat-result.json
  node -e 'const d=require("./compat-result.json");if(d.route!=="native")throw Error(JSON.stringify(d));console.log("OK native Hyperframes HTML")'
  node src/cli.mjs render example -o "a film.mp4" --end 0.5 --fps 24 --json
  test "$(ffprobe -v error -show_entries stream=nb_frames -select_streams v:0 -of csv=p=0 'a film.mp4')" = 12
  echo 'OK 12 H.264 frames'
}
if [[ $mode != source ]]; then
  (cd "$release" && verify)
  unzip -q "$release/hf-zero.zip" -d "$tmp/binary bundle"
  cd "$tmp/binary bundle/hf-zero"
  verify > "$tmp/manifest.log"
  pnpm install --frozen-lockfile --prod --ignore-scripts
  smoke
  node tests/mesh.mjs
  node tests/rattle-images.mjs
  node tests/analysis.mjs
  node tests/paint.mjs
  echo 'OK full binary bundle'
fi
if [[ $mode != bundle ]]; then
  unzip -q "$release/hf-zero-source.zip" -d "$tmp/source tree"
  cd "$tmp/source tree"
  test ! -e build
  pnpm install --frozen-lockfile --ignore-scripts
  pnpm build:portable
  smoke
  pnpm test
  echo 'OK clean build and source tests'
fi

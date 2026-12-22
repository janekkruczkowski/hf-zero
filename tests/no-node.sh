#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")/.."
runtime="$(command -v bun || true)"
if [[ -z "$runtime" ]]; then runtime="${BUN_INSTALL:-$HOME/.bun}/bin/bun"; fi
[[ -x "$runtime" ]] || { echo "Bun is required for tests/no-node.sh" >&2; exit 1; }
project=$PWD
tmp="$(mktemp -d)"
trap 'rm -rf "$tmp"' EXIT
for binary in ffmpeg ffprobe; do ln -s "$(command -v "$binary")" "$tmp/$binary"; done
cp example/index.html "$tmp/index.html"
(
  export PATH="$tmp" HFZ_ENGINE="${HFZ_ENGINE:-$project/build/hfz-portable}"
  if command -v node; then exit 1; fi
  "$runtime" src/cli.mjs "$tmp/index.html" inspect >"$tmp/meta.json"
  "$runtime" src/cli.mjs "$tmp/index.html" render "$tmp/demo.mp4" --fps 4
  "$runtime" src/cli.mjs "$tmp/index.html" still "$tmp/poster.png" --frame 5 --fps 4
  "$runtime" src/cli.mjs "$tmp/index.html" compile "$tmp/out.hfz" --fps 4
  "$runtime" src/cli.mjs "$tmp/index.html" check --fps 4
  test "$(ffprobe -v error -of csv=p=0 -show_entries stream=nb_frames "$tmp/demo.mp4")" = "16"
  test -s "$tmp/poster.png" && test -s "$tmp/out.hfz"
)
echo 'OK HTML, GSAP, inspect, MP4, PNG and compilation without Node in PATH'

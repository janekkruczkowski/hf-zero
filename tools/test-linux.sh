#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")/.."
export HFZ_ENGINE="${HFZ_ENGINE:-$PWD/bazel-bin/engine/hfz}"
test -x "$HFZ_ENGINE"
mkdir -p build
work="$(mktemp -d "$PWD/build/report.XXXXXX")"
echo "$work"
python3 tests/check.py
node src/cli.mjs example/index.html compile "$work/demo.hfz" 30
node src/cli.mjs example/index.html render "$work/demo.mp4" 30
ffprobe -v error -show_entries stream=codec_name,width,height,nb_frames,duration "$work/demo.mp4"
file "$HFZ_ENGINE"
stat -Lc '%s bytes' "$HFZ_ENGINE"
/usr/bin/time -v "$HFZ_ENGINE" < "$work/demo.hfz" > /dev/null
if [[ -x build/hfz-portable && ! "$HFZ_ENGINE" -ef build/hfz-portable ]]; then
  python3 tools/compare.py "$work/demo.hfz" "$HFZ_ENGINE" build/hfz-portable | tee "$work/comparison.json"
fi

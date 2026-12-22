#!/usr/bin/env bash
set -euo pipefail
if (( $# < 2 )); then echo 'Usage: bash tools/sandbox.sh PROJECT_DIR OUTPUT.mp4 [OPTIONS]' >&2;exit 2;fi
base=$(cd "$(dirname "$0")/.." && pwd -P)
input=$1
dest=$2
shift 2
exec node "$base/src/cli.mjs" "$input" render "$dest" --isolate "$@"

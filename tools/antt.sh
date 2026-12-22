#!/usr/bin/env bash
# Pinned stand-alone proof checker. Installation is scoped to this project.
set -euo pipefail
cd "$(dirname "$0")/.."
case "$(uname -sm)" in
  'Darwin arm64') platform=aarch64-apple-darwin; digest=47a8fc1eaa8c56f5edd86e04e7c2a663186eeeee0c2a0c169188ecbf7a5a0069 ;;
  'Linux x86_64') platform=x86_64-unknown-linux-musl; digest=e0a74ba07d402f77fc6d425cec9b637f23ce984add1bd026510fa57633da2466 ;;
  *) echo "Unsupported prebuilt AnTT platform" >&2; exit 2 ;;
esac
pkg=antt-3237c1496-$platform
dir=build/antt
mkdir -p "$dir"
archive=$dir/checker.tar.gz
if [[ ! -f "$archive" ]]; then
  curl -fLSs --retry 3 "https://github.com/mikamika06/rattleup/releases/download/antt-3237c1496/$pkg.tar.gz" -o "$archive"
fi
echo "$digest  $archive" | shasum -a 256 -c -
tar -xzf "$archive" -C "$dir"
export ANTT_ROOT="$PWD/$dir/$pkg"
exec python3 tools/prove.py "$@"

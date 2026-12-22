#!/usr/bin/env bash
# Fetch a pinned, community-maintained Apple Silicon compiler inside build/.
set -euo pipefail
cd "$(dirname "$0")/.."
[[ $(uname -sm) = "Darwin arm64" ]] || { echo 'Requires Apple Silicon' >&2; exit 1; }
mkdir -p build/mac/bin
cd build/mac
tag=rattle-native-aarch64-macos-2026-12-20
url="https://github.com/punnerud/rattle-macos/releases/download/$tag"
if [[ ! -f bin/rattle ]]; then
  curl --retry 3 -fsSL "$url/rattle-aarch64-macos" -o rattle.download
  echo '5b3a72f703b4e45b33d2905344ba993d4a5e89c6a2ac9516c8640ddf89dd7e9d  rattle.download' | shasum -a 256 -c -
  install -m755 rattle.download bin/rattle
fi
echo '5b3a72f703b4e45b33d2905344ba993d4a5e89c6a2ac9516c8640ddf89dd7e9d  bin/rattle' | shasum -a 256 -c -
codesign --verify bin/rattle
if [[ ! -d source ]]; then
  git clone --depth=1 --branch "$tag" https://github.com/punnerud/rattle-macos.git source
fi
test "$(git -C source rev-parse HEAD)" = 07a12b43d647f6d9bffb1625e9fc3f532fa7367e

if [[ ! -d share/rattle/rattle-lib-aarch64-macos ]]; then
  mkdir -p share/rattle
  curl --retry 3 -fsSL "$url/rattle-lib-aarch64-macos.tar.gz" -o lib.tar.gz
  echo 'c92329511aea83e013bb29372e4641d89cae61e0d5071bd600dfa579e739a7e3  lib.tar.gz' | shasum -a 256 -c -
  tar -xzf lib.tar.gz -C share/rattle
fi

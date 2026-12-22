#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")/.."
mkdir -p build/molten
file=build/molten/sdk.tar
if ! [[ -f "$file" ]]; then
  curl -fsSL --retry 3 https://github.com/KhronosGroup/MoltenVK/releases/download/v1.4.2/MoltenVK-macos.tar -o "$file"
fi
echo "f95765a6229cb7b915990a2890ce12ebe36a730b021545d3d52ae69ce4c4024e  $file" | shasum -a 256 -c -
tar -xf "$file" -C build/molten

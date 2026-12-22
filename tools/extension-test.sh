#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")/.."
export XDG_RUNTIME_DIR="${XDG_RUNTIME_DIR:-$PWD/build/runtime}"
mkdir -p "$XDG_RUNTIME_DIR"
export HFZ_ENGINE="${HFZ_ENGINE:-$PWD/bazel-bin/engine/hfz}"
HFZ_LAYER_DRIVER=upstream python3 tests/extensions.py lottie rive skia gltf rscene light-leak scene-ir
if [[ -d build/reference/tools/tsx_compiler/node_modules/typescript ]]; then
  python3 tests/extensions.py tsx
elif [[ "${HFZ_REQUIRE_TSX:-0}" == 1 ]]; then
  echo 'The optional TSX importer requires pnpm extensions:tsx.' >&2
  exit 1
else
  echo 'SKIP optional TSX importer'
fi
if [[ -f build/reference/tools/skia_gpu/wgpu_backend/target/release/librr_wgpu.so ]]; then
  python3 tests/extensions.py gpu
fi

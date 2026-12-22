#!/usr/bin/env bash
# Optional, independently licensed ZeroChrome checkout. No upstream sources are redistributed.
set -euo pipefail
cd "$(dirname "$0")/.."
commit=7314f7168bce61e7de83dfa598fbcb44548b20d1
if [[ ! -e build/reference ]]; then
  git init -q build/reference
  git -C build/reference fetch --depth 1 https://github.com/codejunkie99/zerochrome.git "$commit"
  git -C build/reference checkout --detach FETCH_HEAD
fi
test "$(git -C build/reference rev-parse HEAD)" = "$commit"
export RATTLE_DIR="$PWD/vendor/rattle/rattle"
cd build/reference
echo "ZeroChrome $commit. See build/reference/LICENSE for its No-Anthropic / No-Claude restriction."
[[ "${1:-}" == "--fetch" ]] && exit 0
if [[ "${1:-}" == "--tsx" ]]; then
  # This optional importer has its own packages and licenses. Do not put
  # these dependencies in the Hyperframes project or the root lockfile.
  cd tools/tsx_compiler
  exec pnpm --ignore-workspace install --ignore-scripts
fi
mkdir -p tools/light_leaks/build tools/transitions_extra/build
cc -O3 -shared -fPIC tools/light_leaks/leaks_c.c -o tools/light_leaks/build/libleaks.so -lm
cc -O3 -shared -fPIC tools/transitions_extra/transitions_c.c -o tools/transitions_extra/build/librr_transitions.so -lm
bash tools/skia_gpu/build.sh
if [[ "$(uname -sm)" == 'Linux x86_64' ]]; then
  test -x "$RATTLE_DIR/build/rattle" || { echo 'Run pnpm build:linux first' >&2; exit 1; }
  mkdir -p build/p1
  bash tools/av_sync/build.sh
  bash tools/motion_blur/build.sh
  bash scripts/build-o3.sh
  ln -sfn remotion-rattle-o3 build/remotion-rattle
  # The optional upstream stage0 standard library uses a custom ABI. Its
  # harnesses have no verification verdict and are separate from HF Zero.
  "$RATTLE_DIR/build/rattle" build --unproved -O3 --whole-program --crate-name pbr_harness \
    --output "$PWD/build/p1/3d_v2_harness" --library-crates core,std \
    "core=$RATTLE_DIR/library/core/src/lib.rt" "std=$PWD/crates/stage0_std/src/lib.rt,core" \
    "remotion_core=$PWD/crates/remotion_core/src/lib.rt,core" \
    "remotion_animate=$PWD/crates/remotion_animate/src/lib.rt,core,remotion_core" \
    "remotion_3d_v2=$PWD/crates/remotion_3d_v2/src/lib.rt,core,remotion_core,remotion_animate" \
    "pbr_harness=$PWD/p1_harness/3d_v2/main.rt,core,std,remotion_core,remotion_animate,remotion_3d_v2"
  chmod +x build/p1/3d_v2_harness
  if [[ "${1:-}" == "--gpu" ]]; then
    (cd tools/skia_gpu/wgpu_backend && cargo build --locked --release)
  fi
fi

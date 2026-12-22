#!/usr/bin/env bash
# Community build from the same upstream revision as the source bootstrap.
set -euo pipefail
cd "$(dirname "$0")/.."
if [[ $(uname -sm) != 'Linux x86_64' ]] || ! grep -qw avx2 /proc/cpuinfo; then
  echo "Expected Linux x86-64 with AVX2" >&2
  exit 1
fi
revision=3237c1496bb7566637d2bacf51c67d8c984d4e56
if [[ ! -e vendor/rattle ]]; then
  git init vendor/rattle
  git -C vendor/rattle fetch --depth 1 https://github.com/anthropics/rattle.git "$revision"
  git -C vendor/rattle checkout --detach FETCH_HEAD
fi
test "$(git -C vendor/rattle rev-parse HEAD)" = "$revision"
bin=vendor/rattle/rattle/build/rattle
if [[ ! -x "$bin" ]]; then
  file=rattle-0.2.0-linux-x86_64
  mkdir -p build "$(dirname "$bin")"
  [[ -f "build/$file.tar.gz" ]] || curl -fsSL --retry 3 "https://github.com/rattle-tools/rattle-toolchain/releases/download/v0.2.0/$file.tar.gz" -o "build/$file.tar.gz"
  echo "a6bd5c569f2d0d807fcdf1638fa00a08abf07a3fa051013fc587f759c2a55da7  build/$file.tar.gz" | sha256sum -c -
  tar -xzf "build/$file.tar.gz" -C build "$file/rattle/build/rattle"
  install -m755 "build/$file/rattle/build/rattle" "$bin"
fi
bazel build --jobs="${JOBS:-6}" //engine:hfz //engine/mesh:hfz_mesh //engine/media:hfz_image //engine/analysis:hfz_dsp
mkdir -p build
install -m755 bazel-bin/engine/analysis/hfz_dsp build/hfz-dsp-linux-x86_64
install -m755 bazel-bin/engine/media/hfz_image build/hfz-image-linux-x86_64
install -m755 bazel-bin/engine/hfz build/hfz-linux-x86_64
install -m755 bazel-bin/engine/mesh/hfz_mesh build/hfz-mesh-linux-x86_64

#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")/.."
if [[ $(uname -sm) != 'Linux x86_64' ]] || ! grep -qw avx2 /proc/cpuinfo; then
  echo "Rattle needs Linux x86-64 with AVX2" >&2
  exit 1
fi
for dep in git rustup bazel gcc; do command -v "$dep" >/dev/null; done
revision=3237c1496bb7566637d2bacf51c67d8c984d4e56
if [[ ! -e vendor/rattle ]]; then
  git init vendor/rattle
  git -C vendor/rattle fetch --depth 1 https://github.com/anthropics/rattle.git "$revision"
  git -C vendor/rattle checkout --detach FETCH_HEAD
fi
test "$(git -C vendor/rattle rev-parse HEAD)" = "$revision"
(cd vendor/rattle/antt && rustup target add x86_64-unknown-linux-musl)
(cd vendor/rattle/rattle && ./bootstrap.sh)
bazel build //engine:hfz

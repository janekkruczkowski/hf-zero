#!/usr/bin/env bash
# Build local, installable archives. No registry writes.
set -euo pipefail
cd "$(dirname "$0")/.."
root="$PWD"
out="$root/build/dist"
mkdir -p "$out"
if ! command -v cargo >/dev/null; then export PATH="$(dirname "$(rustup which rustc)"):$PATH"; fi
cmp LICENSE sdk/python/LICENSE
cmp LICENSE sdk/rust/LICENSE
if [[ "$(uname -sm)" == 'Darwin arm64' ]]; then
  for target in hfz-dsp-portable hfz-image-portable hfz-mesh-portable hfz-portable hfz-gpu hfz-codec; do
    if [[ -x "build/$target" ]]; then install -m 755 "build/$target" "build/$target-darwin-arm64"; fi
  done
fi
if [[ -f build/hfz-codec-linux-x86_64 ]]; then chmod 755 build/hfz-codec-linux-x86_64; fi
test -s build/hfz.wasm && test -s build/hfz-mesh.wasm && test -s build/hfz-image.wasm && test -s build/hfz-dsp.wasm || { echo 'Build the portable fallback with pnpm build:wasm first.' >&2; exit 1; }
if [[ ! -s build/notices/gpu-dependencies.txt ]]; then python3 tools/notices.py; fi
if [[ -f build/hfz-linux-x86_64 ]]; then test -s build/notices/rattle-notices.txt; fi
pnpm pack --pack-destination "$out"
staging=$(mktemp -d "$root/build/python.XXXXXXXX")
trap 'rm -rf "$staging"' EXIT
cp sdk/python/{LICENSE,hfzero.py,pyproject.toml} "$staging/"
uv build --no-sources --out-dir "$out" "$staging"
export CARGO_TARGET_DIR="$root/build/crate"
cargo package --locked --offline --allow-dirty --manifest-path sdk/rust/Cargo.toml
cp -p "$CARGO_TARGET_DIR"/package/hfzero-*.crate "$out/"
python3 tools/check-packages.py "$out"

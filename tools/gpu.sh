#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")/.."
if ! command -v cargo >/dev/null; then export PATH="$(dirname "$(rustup which rustc)"):$PATH"; fi
export CARGO_TARGET_DIR="$PWD/build/gpu" CARGO_BUILD_JOBS="${CARGO_BUILD_JOBS:-3}"
if [[ $(uname -s) == Darwin ]]; then
  # Use Apple's native tools so this works even with a standalone rustup
  # where rust-objcopy cannot find libLLVM.dylib. Re-sign after stripping.
  export CARGO_PROFILE_RELEASE_STRIP=none
else
  export CARGO_PROFILE_RELEASE_STRIP=symbols
fi
# Keep the local registry path and workspace out of binary panic locations.
extra="--remap-path-prefix=$HOME=/builder"$'\x1f'"--remap-path-prefix=$PWD=."
if [[ -n "${CARGO_ENCODED_RUSTFLAGS:-}" ]]; then
  export CARGO_ENCODED_RUSTFLAGS="$CARGO_ENCODED_RUSTFLAGS"$'\x1f'"$extra"
elif [[ -z "${RUSTFLAGS:-}" ]]; then
  export CARGO_ENCODED_RUSTFLAGS="$extra"
else
  export RUSTFLAGS="$RUSTFLAGS --remap-path-prefix=$HOME=/builder"
fi
cargo build --manifest-path gpu/Cargo.toml --release --locked
if [[ $(uname -s) == Darwin ]]; then
  temp="$(mktemp -d "$PWD/build/gpu-strip.XXXXXXXX")"
  trap 'rm -rf "$temp"' EXIT
  /usr/bin/strip -S -x -o "$temp/hfz-gpu" build/gpu/release/hfz-gpu
  codesign --force --sign - "$temp/hfz-gpu"
  codesign --verify "$temp/hfz-gpu"
  install -m 755 "$temp/hfz-gpu" build/hfz-gpu
else
  install -m 755 build/gpu/release/hfz-gpu build/hfz-gpu
fi

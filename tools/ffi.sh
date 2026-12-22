#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")/.."
node tools/build.mjs
cargo_cmd=(cargo)
if ! command -v cargo >/dev/null; then export PATH="$(dirname "$(rustup which rustc)"):$PATH"; fi
if [[ $(uname -s) == Darwin ]]; then
  export DYLD_FALLBACK_LIBRARY_PATH="$(rustc --print sysroot)/lib:${DYLD_FALLBACK_LIBRARY_PATH:-/usr/local/lib:/usr/lib}"
fi
export CARGO_TARGET_DIR="$PWD/build/cargo"
args=(build --release --manifest-path sdk/ffi/Cargo.toml)
"${cargo_cmd[@]}" "${args[@]}"
headers=${NODE_INCLUDE_DIR:-$(node -p 'require("path").resolve(process.execPath,"../../include/node")')}
if [[ $(uname -s) = Darwin ]]; then
  cp "$CARGO_TARGET_DIR/release/libhfz_native.dylib" build/
  install_name_tool -id @loader_path/libhfz_native.dylib build/libhfz_native.dylib
  codesign -s - -f build/libhfz_native.dylib
  cc -I"$headers" -bundle -undefined dynamic_lookup sdk/ffi/addon.c -Lbuild -lhfz_native -o build/hfz.node
else
  cp "$CARGO_TARGET_DIR/release/libhfz_native.so" build/
  cc -I"$headers" -shared -fPIC sdk/ffi/addon.c -Lbuild -lhfz_native -Wl,-rpath,'$ORIGIN' -o build/hfz.node
fi
export PYO3_BUILD_EXTENSION_MODULE=1
if [[ $(uname -s) = Darwin ]]; then
  "${cargo_cmd[@]}" rustc --release --manifest-path sdk/ffi/Cargo.toml --lib --features python -- -C link-arg=-Wl,-undefined,dynamic_lookup
  cp "$CARGO_TARGET_DIR/release/libhfz_native.dylib" build/hfz_native.so
else
  "${cargo_cmd[@]}" "${args[@]}" --features python
  cp "$CARGO_TARGET_DIR/release/libhfz_native.so" build/hfz_native.so
fi

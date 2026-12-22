#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")/.."
export RATTLE_BIN="$PWD/build/mac/bin/rattle" RATTLE_PROVE_CACHE="$PWD/build/mac/proofs" RATTLE_STORE="$PWD/build/mac/store"
export PATH="$PWD/build/mac/bin:$PATH"
# The upstream Linux compiler and community Apple Silicon compiler have different target lists.
mkdir -p build/mac/engine/src
cp -R engine/proofs build/mac/engine/
cp engine/BUILD.bazel build/mac/engine/
cp engine/src/audio.rt engine/src/raster.rt build/mac/engine/src/
sed 's/targets("x86_64-linux")/targets("aarch64-macos")/' engine/src/main.rt > build/mac/engine/src/main.rt
cp hfz.crates build/mac/
cd build/mac
if [[ "${1:-}" = "--preview" ]]; then
  echo "Experimental Apple Silicon build. No proof verdict for this binary." >&2
  work=$(mktemp -d /private/tmp/hfz-preview.XXXXXXXX)
  cp -R engine hfz.crates "$work/"
  project="$PWD"
  (cd "$work" && RATTLE_STORE="$project/store-release" bash "$project/source/rattle/tools/rattle-mac/build.sh" hfz.crates -o "$project/../hfz-mac-preview")
else
  export RATTLE_PROVE_ARGS="${RATTLE_PROVE_ARGS:---threads 2}"
  bash source/rattle/tools/rattle-mac/build.sh hfz.crates -o ../hfz-mac --prove
fi

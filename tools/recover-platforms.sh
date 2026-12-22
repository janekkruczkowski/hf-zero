#!/usr/bin/env bash
# Reuse only successful builds from this repository's main release workflow.
set -euo pipefail
[[ "$PLATFORM_RUNS" =~ ^[0-9]+\ [0-9]+\ [0-9]+$ ]]
read -ra ids <<< "$PLATFORM_RUNS"
platforms=(ubuntu-24.04 macos-15 windows)
mkdir -p build
for i in 0 1 2; do
  run=${ids[i]}
  platform=${platforms[i]}
  api="repos/$GITHUB_REPOSITORY/actions/runs/$run"
  sha=$(gh api "$api" --jq 'select(.event=="workflow_dispatch" and .head_branch=="main" and .path==".github/workflows/release.yml" and .head_repository.full_name==.repository.full_name) | .head_sha')
  [[ "$sha" =~ ^[0-9a-f]{40}$ ]]
  job="build ($platform)"
  if [[ "$platform" == windows ]]; then job=windows; fi
  gh api "$api/jobs" | jq -e --arg job "$job" 'any(.jobs[]; .name==$job and .conclusion=="success")'
  git fetch --no-tags --depth=1 "https://github.com/$GITHUB_REPOSITORY.git" "$sha"
  git diff --exit-code "$sha" HEAD -- . ':!.github/workflows' ':!README.md' ':!package.json' ':!tools/recover-platforms.sh' ':!tools/windows.py'
  git show "$sha:package.json" | jq -S 'del(.files)' > "$RUNNER_TEMP/old-package.json"
  jq -S 'del(.files)' package.json | diff - "$RUNNER_TEMP/old-package.json"
  echo "Using $platform from $sha in Actions run $run"
  gh run download "$run" -R "$GITHUB_REPOSITORY" -n "platform-$platform" -D "build/$platform"
  for file in build/"$platform"/*; do
    test -f "$file"
    test ! -L "$file"
    test ! -e "build/$(basename "$file")"
    mv "$file" build/
  done
  rmdir "build/$platform"
done

#!/usr/bin/env bash
set -eu
cd "$(dirname "$0")/.."
mkdir -p build
libs=(libavformat libavcodec libswscale libswresample libavutil)
if command -v pkg-config >/dev/null && pkg-config --exists "${libs[@]}"; then
  flags=($(pkg-config --cflags --libs "${libs[@]}"))
else
  prefix="${FFMPEG_PREFIX:-/opt/homebrew/opt/ffmpeg}"
  flags=(-I"$prefix/include" -L"$prefix/lib" -lavformat -lavcodec -lswscale -lswresample -lavutil)
fi
cc -O3 -Wall -Wextra -std=c11 engine/codec.c -o build/hfz-codec "${flags[@]}" -lm

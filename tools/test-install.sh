#!/usr/bin/env bash
# Unpack in a clean directory so dependencies cannot leak in from this checkout.
set -euo pipefail
cd "$(dirname "$0")/.."
version="$(node -p "require('./package.json').version")"
dist="$PWD/build/dist"
templates="${HFZ_HF_ROOT:-$PWD/node_modules/hyperframes}/dist/templates"
base="$(mktemp -d)"
trap 'rm -rf "$base"' EXIT
export CI=1 HYPERFRAMES_TELEMETRY_DISABLED=1 DO_NOT_TRACK=1
unset HFZ_IMAGE HFZ_DSP HFZ_MESH HFZ_ENGINE HFZ_CODEC HFZ_GPU_BIN HFZ_AUDIO_ENGINE HFZ_CLI HFZ_RUNTIME NODE_PATH HYPERFRAMES
if [[ -d "$templates" || -n "${HFZ_HF_ROOT:-}" ]]; then
  # Only copy project files. Keep both CLI packages outside the test install.
  cp -R "$templates/blank" "$base/stock project"
  cp -R "$templates/from-file" "$base/video"
fi
cd "$base"
cp "$dist/hf-zero-$version.tgz" renderer.tgz
printf '%s\n' '{"private":true,"name":"hfzero-clean-test","dependencies":{"hf-zero":"file:./renderer.tgz"}}' >package.json
pnpm --ignore-workspace install --ignore-scripts
export PATH="$base/node_modules/.bin:$PATH"
hfz init project
hfz doctor >status.json
node -e 'const d=require("./status.json"); if(!d.ready)throw Error(JSON.stringify(d));console.log("OK clean engine",require("node:path").basename(d.replay.file))'
hfz render project -o movie.mp4 --end .4 -f 10 --json
test "$(ffprobe -v error -show_entries stream=nb_frames -of csv=p=0 movie.mp4)" = 4
hf-zero snapshot project -o frames --at 0,1.5 --no-end --backend wasm --json
test -s frames/at-1.5s.png
ffmpeg -v error -f lavfi -i sine=frequency=1000:duration=1:sample_rate=48000 probe.wav
hfz analyze probe.wav --fps 30 >audio-report.json
node -e 'const x=require("./audio-report.json");if(x.frames.length!==30||x.bpm!==null||Math.abs(x.integratedLufs+21.07)>.2)throw Error("Audio test failed");console.log("OK audio from installed DSP",x.engine)'
printf '%s\n' '<main data-composition-id="roundtrip" data-width="160" data-height="90" data-duration="1" data-no-timeline><img src="at-1.5s.png"></main>' > frames/index.html
hfz still frames -o decoded.png --decoder rattle --json
test -s decoded.png
node --input-type=module - <<'JS'
import assert from 'node:assert/strict'
import {createRequire} from 'node:module'
import {renderStill,inspect,compatibility} from 'hf-zero'
import {fileStore} from 'hf-zero/cloud'
import {serve} from 'hf-zero/service'
import {createDecoder} from 'hf-zero/player'
import {parseMedia} from 'hf-zero/media-parser'
import {makeRect} from 'hf-zero/shapes'
import {getLength} from 'hf-zero/paths'
import {spring} from 'hf-zero/motion'
import {canUseWebCodecs} from 'hf-zero/webcodecs'
const require=createRequire(import.meta.url)
const pkg=require('hf-zero/package.json')
assert.ok(!pkg.dependencies.remotion)
for(const name of ['remotion','hyperframes','@remotion/paths']){
  assert.throws(()=>createRequire(require.resolve('hf-zero')).resolve(name))
}
assert.equal(compatibility('project').route,'native')
assert.equal((await inspect('project')).width,1280)
const result=await renderStill({input:'project',time:1.1,output:'frame.png'})
assert.equal(result.count,1)
assert.ok(typeof fileStore==='function'&&typeof serve==='function'&&typeof createDecoder==='function')
assert.ok(typeof parseMedia==='function'&&typeof canUseWebCodecs==='function')
assert.equal(spring({fps:30,frame:0}),0)
assert.equal(getLength(makeRect({width:40,height:50}).path),180)
console.log('OK JavaScript package, CLI, SDK, wasm, composition and media exports')
JS
if [[ -d 'stock project' ]]; then
  hfz render 'stock project' -o plain.mp4 --fps 30 --compat auto --json >report.json
  node -e 'const x=require("./report.json");if(x.count!==300||x.width!==1920||x.height!==1080||x.backend!=="native")throw Error(JSON.stringify(x))'
  test "$(ffprobe -v error -select_streams v -show_entries stream=nb_frames -of csv=p=0 plain.mp4)" = 300
  echo 'OK original Hyperframes blank, 1920x1080, 300 frames without a browser'
  ffmpeg -v error -f lavfi -i 'testsrc2=size=320x180:rate=30:duration=1' -f lavfi -i 'sine=frequency=440:duration=1' -c:v libx264 -pix_fmt yuv420p -c:a aac video/source.mp4
  cp probe.wav video/tone.wav
  node - <<'JS'
const fs = require('node:fs')
const file = 'video/index.html'
fs.writeFileSync(file, fs.readFileSync(file, 'utf8')
  .replaceAll('__VIDEO_DURATION__', '1')
  .replaceAll('__VIDEO_SRC__', 'source.mp4')
  .replaceAll('__AUDIO_SRC__', 'tone.wav'))
JS
  hfz render video/index.html -f 30 -o video.mp4 --compat auto --json
  ffprobe -v error -show_entries stream=codec_name,width,height,nb_frames -of json video.mp4 >av.json
  node - <<'JS'
const {streams} = require('./av.json')
if (!streams.some(s => s.codec_name === 'h264' && s.nb_frames === '30') || !streams.some(s => s.codec_name === 'aac'))
  throw Error(JSON.stringify(streams))
console.log('OK original Hyperframes from-file with local video and audio')
JS
  hfz still video -o native.png --time 0.3 --json
  hfz still video -o wasm.png --time 0.3 --backend wasm --json
  cmp native.png wasm.png
  echo 'OK identical native and WASM frame on the Hyperframes video template'
fi
if [[ -f "$dist/hf_zero-$version-py3-none-any.whl" ]]; then
  python3 -m venv "$base/venv"
  "$base/venv/bin/python" -m pip install --no-index --no-deps "$dist/hf_zero-$version-py3-none-any.whl"
  "$base/venv/bin/python" - <<'PY'
import hfzero
assert hfzero.select_composition('project','demo')['durationInFrames']==120
assert hfzero.render_still('project',frame=14).startswith(b'\x89PNG')
print('OK Python wheel in isolated interpreter')
PY
fi

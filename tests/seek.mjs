import assert from 'node:assert/strict'
import fs from 'node:fs'
import { execFileSync } from 'node:child_process'
import { createDecoder, indexScene } from '../sdk/player/decode.mjs'
import {
  canUseWebCodecs,
  parseMedia,
  demuxMp4Samples,
  extractFrames,
  convertMedia,
  bindCoreMath,
  unbindCoreMath
} from '../sdk/player/webcodecs.mjs'
import { compile } from '../src/compile.mjs'
const wasm = fs.readFileSync('build/hfz.wasm')
const scene = await compile('example/index.html', 3, null, { alpha: true })
const parts = []
for await (const data of scene.stream()) parts.push(data)
const packed = Buffer.concat(parts)
const engine = process.env.HFZ_ENGINE || 'build/hfz-portable'
const raw = execFileSync(engine, { input: packed, maxBuffer: 64 << 20 })
const decoder = await createDecoder(wasm, packed),
  stride = decoder.width * decoder.height * 4
for (const i of [11, 3, 7, 9, 0, 1, 6])
  assert.ok(raw.subarray(i * stride, (i + 1) * stride).equals(Buffer.from(decoder.frame(i))))
assert.throws(() => indexScene(packed.subarray(0, -1)))
console.log('OK indexed WASM replay and out-of-order seek against native raw frames')
assert.equal(canUseWebCodecs(), false)
await assert.rejects(extractFrames({}), /WebCodecs/)
await assert.rejects(convertMedia({}), /WebCodecs/)
const bytes = execFileSync('ffmpeg', [
  '-v',
  'error',
  '-f',
  'lavfi',
  '-i',
  'testsrc2=size=128x72:duration=1:rate=30000/1001',
  '-c:v',
  'libx264',
  '-movflags',
  '+faststart',
  '-y',
  'build/parser.mp4'
])
const source = fs.readFileSync('build/parser.mp4')
const media = await parseMedia(source)
assert.equal(media.numberOfFrames, 30)
assert.equal(media.fpsNumerator, 30000)
assert.equal(media.fpsDenominator, 1001)
const demux = demuxMp4Samples(source)
assert.equal(demux.width, 128)
assert.equal(demux.samples.length, 30)
assert.equal(demux.samples[0].isKey, true)
assert.ok(demux.description.byteLength)
const native = await WebAssembly.instantiate(wasm, { hfz: { read() {}, present() {} } })
bindCoreMath(native.instance.exports)
assert.equal((await parseMedia(source)).mathBackend, 'wasm')
unbindCoreMath()
console.log('OK MP4 sample table, B-frames, 30000/1001, WASM math, unavailable WebCodecs diagnostics')

import assert from 'node:assert/strict'
import path from 'node:path'
import os from 'node:os'
import fs from 'node:fs'
import { execFileSync } from 'node:child_process'
import { render } from '../src/jobs.mjs'
import { doctor } from '../src/doctor.mjs'
import { enginePath } from '../src/engine.mjs'
import { probe } from '../src/media.mjs'

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hfz-standalone-'))
const file = (name) => path.join(dir, name),
  source = file('index.html')
const options = { backend: 'wasm' }
const native = enginePath()
try {
  assert.equal(doctor(options).replay.ok, true)
  const ff = (...args) => execFileSync('ffmpeg', ['-v', 'error', ...args], { maxBuffer: 32 << 20 })
  ff('-f', 'lavfi', '-i', 'sine=frequency=660:duration=1:sample_rate=48000', file('tone.wav'))
  fs.writeFileSync(
    source,
    '<main data-composition-id="w" data-width="320" data-height="192" data-fps="12" data-duration="1" style="background:#182333" data-no-timeline><div style="width:132px;height:132px;top:21px;border-radius:26px;background:#f443d6">A</div><audio src="tone.wav" data-playback-rate=".8" data-volume=".5"></audio><script>window.onFrame=({frame})=>document.querySelector("div").x=frame*6</script></main>'
  )
  const ref = file('native.rgba')
  await render(source, 'raw', ref, {}, native)
  for (const parallel of [1, 2]) {
    const out = file('wasm' + parallel + '.rgba')
    const meta = await render(source, 'raw', out, { ...options, concurrency: parallel, chunkSize: 3 })
    assert.equal(meta.backend, 'wasm')
    assert.ok(fs.readFileSync(ref).equals(fs.readFileSync(out)))
  }
  const wave = file('original.pcm')
  await render(source, 'audio', wave, {}, native)
  const pcm = file('wasm.pcm')
  await render(source, 'audio', pcm, options)
  assert.ok(fs.readFileSync(wave).equals(fs.readFileSync(pcm)))
  const movie = file('mixed.mp4')
  await render(source, 'render', movie, options)
  const streams = probe(movie).streams
  assert.equal(streams[0].nb_frames, '12')
  assert.equal(streams[1].codec_name, 'aac')
  const bad = execFileSync(process.execPath, ['src/cli.mjs', 'doctor', '--backend', 'wasm'], {
    env: { ...process.env, HFZ_CODEC: file('not-present') }
  })
  assert.equal(JSON.parse(bad).optional.libav, false)
  console.log('OK streaming WASM process, single and multi-worker RGBA, WSOLA mixed PCM and AAC MP4')
} finally {
  fs.rmSync(dir, { recursive: true, force: true })
}

import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { execFileSync } from 'node:child_process'
import { analyzeAudio } from '../src/analysis.mjs'
import { frameAnalysis } from '../src/dsp.mjs'
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hfz-tempo-'))
function testFile(name, source) {
  const target = path.join(dir, name + '.wav')
  execFileSync('ffmpeg', ['-v', 'error', '-f', 'lavfi', '-i', source, '-c:a', 'pcm_f32le', target])
  return target
}
try {
  for (const [i, hz] of [70, 260, 1000, 9000].entries()) {
    const file = testFile('tone' + hz, 'sine=frequency=' + hz + ':duration=1.72:sample_rate=48000')
    const data = await analyzeAudio(file),
      ref = await analyzeAudio(file, { native: false })
    assert.equal(data.bpm, null)
    assert.equal(data.bands.length, 215)
    assert.ok(Math.abs(data.integratedLufs - ref.integratedLufs) < 0.17, [
      hz,
      data.integratedLufs,
      ref.integratedLufs
    ])
    assert.ok(data.bands[60][i] > 0.09, data.bands[60])
    assert.equal(Math.max(...data.bands[60]), data.bands[60][i])
    assert.equal(frameAnalysis(data, 30).frames.length, 52)
  }
  console.log(
    'OK four spectral bands, sine waves, stereo K-weighted loudness and independent FFmpeg R128'
  )
  for (const bpm of [60, 75, 90, 100, 120, 150, 170, 180, 190]) {
    const wav = testFile(
      'click' + bpm,
      'aevalsrc=0.7*sin(1200*t)*lt(mod(t\\,' + 60 / bpm + ')\\,0.028):s=48000:d=8'
    )
    const a = await analyzeAudio(wav)
    assert.ok(Math.abs(a.bpm - bpm) < 0.5, [a.bpm, bpm])
    assert.ok(Math.abs(a.beats.length - Math.ceil((8 * bpm) / 60)) <= 1)
    for (const [i, t] of a.beats.entries()) assert.ok(Math.abs(t - (i * 60) / bpm) < 0.022, [bpm, t, i])
    if (bpm === 120) {
      const grid = frameAnalysis(a, 30)
      assert.equal(grid.frames.length, 240)
      assert.equal(grid.frames.filter((f) => f.is_beat).length, 16)
      assert.ok(grid.frames[15].beat_impulse > 0.97)
      if (fs.existsSync('build/hfz-dsp.wasm')) {
        const wasm = await analyzeAudio(wav, { engine: path.resolve('build/hfz-dsp.wasm') })
        assert.deepEqual(a.beats, wasm.beats)
        assert.ok(Math.abs(a.integratedLufs - wasm.integratedLufs) < 0.01)
      }
      const result = JSON.parse(
        execFileSync(process.execPath, ['src/cli.mjs', wav, 'analyze', '--fps', '30', '--json'])
      )
      assert.equal(result.frames.length, 240)
      assert.deepEqual(result.frames[30], grid.frames[30])
    }
    console.log('OK', a.engine, bpm, 'BPM', a.bpm, 'detected', a.beats.length, 'beats')
  }
  const silence = testFile('silence', 'anullsrc=cl=stereo:r=48000:d=1')
  const silent = await analyzeAudio(silence)
  assert.equal(silent.integratedLufs, null)
  assert.equal(silent.bpm, null)
  assert.ok(silent.waveform.every((x) => x === 0))
  const c = new AbortController()
  c.abort()
  await assert.rejects(analyzeAudio(silence, { signal: c.signal }), { name: 'AbortError' })
  await assert.rejects(analyzeAudio(path.join(dir, 'missing.wav')), /failed/)
  console.log('OK silence, cancellation, missing source and bounded frame analysis')
} finally {
  fs.rmSync(dir, { recursive: true, force: true })
}

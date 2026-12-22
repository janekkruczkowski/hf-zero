import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import os from 'node:os'
import { execFileSync } from 'node:child_process'
import { clockProfile, samplesAt, surfaceProfile } from '../src/clock.mjs'
import { render } from '../src/jobs.mjs'
import { probe } from '../src/media.mjs'
const profiles = JSON.parse(fs.readFileSync('proofs/profiles.json'))
let cases = 0
for (const hz of profiles.samples)
  for (const rate of profiles.fps) {
    const [a, b = 1] = rate.split('/').map(Number)
    const fps = a / b,
      profile = clockProfile(fps, hz)
    assert.equal(profile.fps, rate)
    const expected = (n) =>
      Number((BigInt(n) * BigInt(hz) * BigInt(b) * 2n + BigInt(a)) / (2n * BigInt(a)))
    for (const n of [
      0,
      1,
      2,
      Math.floor(fps * 3600),
      Math.floor(fps * 12 * 3600),
      10000000,
      ...Array.from({ length: 511 }, (_, i) => i * 19701)
    ]) {
      const value = samplesAt(n, fps, hz)
      assert.equal(value, expected(n))
      const delta = samplesAt(n + 1, fps, hz) - value
      assert.ok(delta === Math.floor((hz * b) / a) || delta === Math.ceil((hz * b) / a))
      cases++
    }
  }
for (const [name, [w, h]] of Object.entries(profiles.surfaces)) {
  const { slab, slots, cache, name: found } = surfaceProfile(w, h)
  assert.equal(found, name)
  assert.equal(slab % 4096, 0)
  assert.ok(slab >= 4 * w * h && slab - 4 * w * h < 4096)
  assert.ok(slots * slab <= 536870912 && slots >= 1)
  assert.ok(cache >= 1 && cache <= 120)
}
assert.throws(() => samplesAt(-1, 30))
assert.throws(() => surfaceProfile(0, 1))
assert.throws(() => clockProfile(Infinity))
const root = fs.mkdtempSync(path.join(os.tmpdir(), 'hfz-clock-'))
try {
  const file = (name) => path.join(root, name)
  execFileSync('ffmpeg', [
    '-v',
    'error',
    '-f',
    'lavfi',
    '-i',
    'sine=duration=2:sample_rate=48000',
    file('source.wav')
  ])
  fs.writeFileSync(
    file('index.html'),
    '<main data-composition-id="rates" data-fps="30000/1001" data-width="32" data-height="32" data-duration="2" data-no-timeline><audio src="source.wav"></audio></main>'
  )
  for (const sampleRate of profiles.samples) {
    const output = file(sampleRate + '.wav')
    const m = await render(root, 'audio', output, { sampleRate, rf64: 'always' })
    const audio = probe(output).streams[0]
    assert.equal(m.count, 60)
    assert.equal(+audio.sample_rate, sampleRate)
    assert.equal(+audio.duration_ts, samplesAt(60, 30000 / 1001, sampleRate))
    const hdr = fs.readFileSync(output)
    assert.equal(hdr.toString('ascii', 0, 4), 'RF64')
    assert.equal(hdr.readBigUInt64LE(28), 4n * BigInt(audio.duration_ts))
  }
} finally {
  fs.rmSync(root, { force: true, recursive: true })
}
console.log(
  'OK',
  cases,
  'exact sample boundaries,',
  Object.keys(profiles.surfaces).length,
  'surface budgets and three native RF64 output rates'
)

import { strict as assert } from 'node:assert'
import { execFileSync } from 'node:child_process'
import { mkdtempSync, writeFileSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { Video, hasLibav } from '../src/video.mjs'
import { stretchPCM, samplesAt, decodeAudio, mixedPCM } from '../src/audio.mjs'
import { probe } from '../src/media.mjs'
import { compile } from '../src/compile.mjs'
import { render } from '../src/jobs.mjs'
const folder = mkdtempSync(path.join(tmpdir(), 'hfz-media-'))
const file = (name) => path.join(folder, name)
const engine = process.env.HFZ_ENGINE ?? path.resolve('build/hfz-portable')
const opts = { audioEngine: engine }
function ff(args, input) {
  return execFileSync('ffmpeg', ['-v', 'error', ...args], { input, maxBuffer: 16 << 20 })
}
async function collect(iter) {
  const data = []
  for await (const b of iter) data.push(b)
  return Buffer.concat(data)
}
function sound(n, hz = 440, volume = 10000) {
  const bytes = Buffer.alloc(n * 4)
  for (let i = 0; i < n; i++) {
    const v = Math.floor(Math.sin((i * 2 * Math.PI * hz) / 48000) * volume)
    bytes.writeInt16LE(v, i * 4)
    bytes.writeInt16LE(-v, i * 4 + 2)
  }
  return bytes
}
const freq = (data) => {
  const count = data.length / 4
  let crossings = 0
  for (let i = 1; i < count; i++)
    if (data.readInt16LE((i - 1) * 4) < 0 && data.readInt16LE(i * 4) >= 0) crossings++
  return (crossings * 48000) / count
}
function page(body, d = 1) {
  writeFileSync(
    file('scene.html'),
    '<main data-composition-id="movie" data-duration="' +
      d +
      '" data-no-timeline data-width="16" data-height="16">' +
      body +
      '</main>'
  )
  return file('scene.html')
}
try {
  const pictures = Buffer.concat(
    [10, 60, 130, 220].map((level) =>
      Buffer.from(Array.from({ length: 256 }, () => [level, 10, 90, 255]).flat())
    )
  )
  ff(
    [
      '-f',
      'rawvideo',
      '-pix_fmt',
      'rgba',
      '-s',
      '16x16',
      '-r',
      '4',
      '-i',
      'pipe:0',
      '-c:v',
      'ffv1',
      '-pix_fmt',
      'bgra',
      file('clock.mkv')
    ],
    pictures
  )
  for (const decoder of ['ffmpeg', ...(hasLibav() ? ['libav'] : [])]) {
    for (const direction of [1, -1]) {
      const v = new Video(file('clock.mkv'), 16, 16, 4, 'fill', { decoder, rate: direction })
      try {
        for (const at of [0, 0.5, 0.75, 0.95, 0.25, 0.5, 1, 1.75, 2.25]) {
          const i = Math.floor(at * 4) % 4
          const index = direction === 1 ? i : 3 - i
          assert.equal(
            (await v.read(at, { loop: true, rate: direction }))[0],
            [10, 60, 130, 220][index],
            decoder + ' at ' + at
          )
        }
      } finally {
        v.stop()
      }
    }
    const input = page(
      '<video src="clock.mkv" loop muted data-playback-rate="-1" data-duration="2"></video>',
      2
    )
    const scene = await compile(input, 4, null, { videoDecoder: decoder })
    const frames = execFileSync(engine, { input: await collect(scene.stream()) })
    assert.deepEqual(
      Array.from({ length: 8 }, (_, i) => frames[i * 1024]),
      [220, 130, 60, 10, 220, 130, 60, 10]
    )
    console.log('OK ' + decoder + ' forward, arbitrary seeks, reverse and repeated loops')
  }
  // A still consumes just one frame. A decoder writing a second Full HD
  // frame to a full pipe must not keep the CLI alive after the PNG is done.
  const still = new Video(file('clock.mkv'), 1920, 1080, 4, 'fill', { decoder: 'ffmpeg' })
  const pixels = await still.read(0)
  assert.equal(pixels.length, 1920 * 1080 * 4)
  const pending = still.pipe
  await new Promise((resolve) => setTimeout(resolve, 75))
  still.stop()
  still.stop()
  let expired = false
  const guard = setTimeout(() => {
    expired = true
    pending.child.kill('SIGKILL')
  }, 4000)
  try {
    assert.ok(pending.child.stdout.destroyed, 'Release buffered output on early stop')
    await pending.exit
    assert.equal(expired, false, 'Decoder did not exit after an early stop')
    assert.ok(pending.child.exitCode != null || pending.child.signalCode != null)
  } finally {
    clearTimeout(guard)
    if (pending.child.exitCode == null && pending.child.signalCode == null) pending.child.kill('SIGKILL')
  }
  console.log('OK stop a full video decoder pipe after a single HD frame')
  const tone = sound(48000)
  ff(['-f', 's16le', '-ar', '48000', '-ac', '2', '-i', 'pipe:0', file('tone.wav')], tone)
  for (const decoder of ['ffmpeg', ...(hasLibav() ? ['libav'] : [])])
    assert.deepEqual(await collect(decodeAudio(file('tone.wav'), { audioDecoder: decoder })), tone)
  for (const speed of [0.5, 0.8, 1.25, 1.5, 2]) {
    const target = Math.round(48000 / speed)
    const out = await collect(stretchPCM([tone], 48000, target, opts))
    assert.equal(out.length, target * 4)
    for (let i = 0; i < out.length; i += 4) assert.equal(out.readInt16LE(i) + out.readInt16LE(i + 2), 0)
    const frequency = freq(out)
    assert.ok(Math.abs(frequency - 440) < 5, 'pitch at ' + speed + 'x: ' + frequency)
  }
  console.log('OK native WSOLA, channel phase and pitch from 0.5x to 2x')
  const clip = (rate, loop = false) => ({
    src: file('tone.wav'),
    volume: 1,
    rate,
    loop,
    start: 0,
    offset: 0,
    duration: 1.75
  })
  const scene = { audio: [clip(-1, true)], count: 84, fps: 48 }
  const reversed = await collect(mixedPCM(scene, opts))
  assert.equal(reversed.length, 84000 * 4)
  for (const i of [1, 9, 119, 47810, 47999, 48000, 48001, 83400])
    assert.equal(reversed.readInt16LE(i * 4), tone.readInt16LE((47999 - (i % 48000)) * 4))
  const forward = await collect(mixedPCM({ ...scene, audio: [clip(1, true)] }, opts))
  assert.deepEqual(forward, Buffer.concat([tone, tone.subarray(0, 36000 * 4)]))
  const pcm = await collect(
    mixedPCM(
      { ...scene, audio: Array.from({ length: 4 }, () => clip(1, true)) },
      { ...opts, limiter: true }
    )
  )
  let peak = 0
  for (let i = 0; i < pcm.length; i += 2) peak = Math.max(peak, Math.abs(pcm.readInt16LE(i)))
  assert.ok(peak >= 31120 && peak <= 31128)
  const input = page(
    '<audio src="tone.wav" data-duration="1" data-fade-in=".25" data-fade-out=".25" data-playback-rate=".8"></audio>'
  )
  const info = await render(input, 'audio', file('mix.wav'), { fps: 30, rf64: 'always' }, engine)
  assert.equal(info.count, 30)
  const wav = readFileSync(file('mix.wav'))
  assert.equal(wav.toString('ascii', 0, 4), 'RF64')
  assert.equal(Number(wav.readBigUInt64LE(28)), 48000 * 4)
  assert.equal(probe(file('mix.wav')).streams[0].duration_ts, 48000)
  const output = await collect(decodeAudio(file('mix.wav')))
  assert.ok(Math.abs(freq(output) - 440) < 4)
  const peakBetween = (start, end) => {
    let m = 0
    for (let i = start; i < end; i++) m = Math.max(m, Math.abs(output.readInt16LE(i * 4)))
    return m
  }
  assert.ok(
    peakBetween(0, 600) < 520 && peakBetween(47000, 48000) < 900 && peakBetween(14000, 20000) > 9500
  )
  for (const [n, d] of [
    [24000, 1001],
    [30000, 1001],
    [60000, 1001],
    [25, 1],
    [60, 1]
  ]) {
    let elapsed = 0
    for (let i = 1; i <= (600 * n) / d; i++) {
      elapsed += samplesAt(i, n / d) - samplesAt(i - 1, n / d)
      assert.ok(Math.abs(elapsed - (i * 48000 * d) / n) < 1)
    }
  }
  console.log(
    'OK RF64 ds64 sizes, four-track limiter, reverse and loop PCM, fades, fractional frame boundaries'
  )
} finally {
  rmSync(folder, { recursive: true, force: true })
}

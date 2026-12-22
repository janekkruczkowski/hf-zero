import { spawn } from 'node:child_process'
import { once } from 'node:events'
import path from 'node:path'
import { pipeline } from 'node:stream/promises'
import { engineCommand, dspPath } from './engine.mjs'

const hop = 384 / 48000
const setup = Buffer.alloc(8192)
for (let k = 0; k < 1024; k++) setup.writeFloatLE(0.5 - 0.5 * Math.cos((2 * Math.PI * k) / 1023), 4 * k)
for (let k = 0; k < 512; k++) {
  setup.writeFloatLE(Math.cos((-2 * Math.PI * k) / 1024), 4096 + 8 * k)
  setup.writeFloatLE(Math.sin((-2 * Math.PI * k) / 1024), 4100 + 8 * k)
}

const rounded = (n) => Math.round(n * 1e5) / 1e5
const lufs = (power) => (power > 0 ? Math.max(-100, -0.691 + 10 * Math.log10(power)) : -100)
function loudness(series) {
  // 400 ms windows spaced by 100 ms. At an 8 ms hop the odd windows
  // straddle two bins. Interpolate the partial bins before gating.
  const cumulative = new Float64Array(series.length + 1)
  for (let i = 0; i < series.length; i++) cumulative[i + 1] = cumulative[i] + series[i]
  const energy = (at) =>
    Number.isInteger(at)
      ? cumulative[at]
      : (cumulative[Math.floor(at)] + cumulative[Math.ceil(at)]) * 0.5
  const absolute = []
  for (let end = 50; end <= series.length; end += 12.5) {
    const mean = (energy(end) - energy(end - 50)) / 50
    if (lufs(mean) > -70) absolute.push(mean)
  }
  const mean = (a) => a.reduce((s, v) => s + v, 0) / a.length
  const meanAbsolute = absolute.length ? mean(absolute) : 0
  const selected = absolute.length ? absolute.filter((v) => v > meanAbsolute * 0.1) : []
  const momentary = series.map((_, i) => {
    const first = Math.max(i - 49, 0)
    return rounded(lufs((cumulative[i + 1] - cumulative[first]) / (i - first + 1)))
  })
  return { integratedLufs: selected.length ? rounded(lufs(mean(selected))) : null, momentary }
}
function tempo(score, flux, rms) {
  const none = { beats: [], bpm: null }
  if (score[0] <= 0 || flux.length < 96) return none
  let best = 0,
    lag = 0
  const smoothed = (i) => score[i] + 0.5 * (score[i - 1] + score[i + 1])
  for (let i = 38; i <= 125; i++) {
    const s = smoothed(i)
    if (s > best) {
      best = s
      lag = i
    }
  }
  if (best < score[0] * 0.08) return none
  // Prefer a well-supported subdivision of a long lag over a spurious
  // half-tempo peak at an exact integer number of samples.
  for (const divisor of [3, 2]) {
    const candidate = Math.round(lag / divisor)
    if (candidate >= 38 && smoothed(candidate) >= best * 0.72) {
      lag = candidate
      break
    }
  }
  const a = smoothed(lag - 1),
    b = smoothed(lag),
    c = smoothed(lag + 1)
  const period = lag + Math.max(-0.5, Math.min(0.5, (a - c) / (2 * (a - 2 * b + c)) || 0))
  const phase = new Float64Array(lag)
  let peak = 0
  for (let i = 0; i < flux.length; i++) {
    const k = Math.round(i % period) % lag
    phase[k] += flux[i]
    peak = Math.max(peak, flux[i])
  }
  let first = 0
  for (let i = 0; i < lag; i++) if (phase[i] > phase[first]) first = i
  if (first > period - 6) first -= period
  const markers = []
  for (let x = first; x < flux.length; x += period) {
    let top = Math.max(0, Math.min(flux.length - 1, Math.round(x)))
    for (let k = Math.max(0, top - 5); k < Math.min(flux.length, x + 6); k++)
      if (flux[k] > flux[top]) top = k
    if (flux[top] > peak * 0.06) {
      // The strongest FFT change can be at the end of a short click.
      // Anchor to a local increase in time-domain energy when available.
      let edge = top,
        rise = 0
      for (let i = Math.max(0, top - 6); i <= top; i++) {
        const change = rms[i] - (rms[i - 1] ?? 0)
        if (change > rise) {
          rise = change
          edge = i
        }
      }
      markers.push(edge)
    }
  }
  if (markers.length < 2) return none
  let step = period,
    anchor = markers[0]
  if (markers.length >= 3) {
    let sx = 0,
      sy = 0,
      sxx = 0,
      sxy = 0
    for (const marker of markers) {
      const idx = Math.round((marker - markers[0]) / period)
      sx += idx
      sy += marker
      sxx += idx * idx
      sxy += idx * marker
    }
    const n = markers.length
    const fitted = (n * sxy - sx * sy) / (n * sxx - sx * sx)
    if (Number.isFinite(fitted) && fitted > period * 0.9 && fitted < period * 1.1) {
      step = fitted
      anchor = (sy - sx * fitted) / n
    }
  }
  const beats = []
  for (let x = anchor; x < flux.length - 1; x += step) beats.push(rounded(Math.max(0, (x + 0.25) * hop)))
  return { bpm: rounded(60 / (step * hop)), beats }
}

export async function analyzeNative(file, { signal, engine = dspPath() } = {}) {
  signal?.throwIfAborted()
  const ff = spawn(
    'ffmpeg',
    [
      '-nostdin',
      '-v',
      'error',
      '-protocol_whitelist',
      'file',
      '-i',
      path.resolve(file),
      '-map',
      '0:a:0',
      '-ar',
      '48000',
      '-ac',
      '2',
      '-f',
      'f32le',
      'pipe:1'
    ],
    { signal, stdio: ['ignore', 'pipe', 'pipe'] }
  )
  const cpu = spawn(...engineCommand(engine), { signal, stdio: ['pipe', 'pipe', 'pipe'] })
  let diagnostic = ''
  for (const source of [cpu, ff])
    source.stderr.on('data', (chunk) => {
      diagnostic = (diagnostic + chunk).slice(-1500)
    })
  let count = 0,
    samples = 0
  async function* source() {
    yield setup
    let remaining = Buffer.alloc(0)
    const word = Buffer.alloc(4)
    word.writeUInt32LE(384)
    for await (const packet of ff.stdout) {
      samples += packet.length / 8
      const input = remaining.length ? Buffer.concat([remaining, packet]) : packet
      let pos = 0
      while (pos + 3072 <= input.length) {
        if (++count > 4000000) throw Error('Audio exceeds the analysis limit')
        yield word
        yield input.subarray(pos, pos + 3072)
        pos += 3072
      }
      remaining = input.subarray(pos)
    }
    if (remaining.length) {
      if (remaining.length % 8 !== 0) throw Error('Truncated PCM frame')
      const word = Buffer.alloc(4)
      word.writeUInt32LE(remaining.length / 8)
      yield word
      yield remaining
      count++
    }
    yield Buffer.alloc(4)
  }
  const pieces = []
  async function consume() {
    for await (const bytes of cpu.stdout) pieces.push(bytes)
  }
  try {
    const [[status], [decoder]] = await Promise.all([
      once(cpu, 'close'),
      once(ff, 'close'),
      pipeline(source(), cpu.stdin, { signal }),
      consume()
    ])
    const out = Buffer.concat(pieces)
    if (status !== 0 || decoder !== 0 || !count || out.length !== 32 * count + 516)
      throw Error('Audio analysis failed. ' + diagnostic)
    const waveform = [],
      bands = [],
      power = [],
      rms = [],
      flux = []
    for (let i = 0; i < count; i++) {
      const value = (k) => out.readFloatLE(32 * i + 4 * k)
      waveform.push(rounded(value(0)))
      rms.push(rounded(value(1)))
      bands.push([2, 3, 4, 5].map((k) => rounded(value(k))))
      flux.push(value(6))
      power.push(value(7))
    }
    const scores = Array.from({ length: 129 }, (_, i) => out.readFloatLE(count * 32 + 4 * i))
    const clocks = tempo(scores, flux, rms)
    return {
      waveform,
      bands,
      rms,
      onsets: flux.map(rounded),
      hop,
      duration: samples / 48000,
      ...clocks,
      ...loudness(power),
      engine: path.basename(engine)
    }
  } finally {
    cpu.kill()
    ff.kill()
  }
}

export function frameAnalysis(result, fps) {
  if (!(Number.isFinite(fps) && fps > 0 && fps <= 240)) throw Error('Invalid analysis rate')
  const { bands, waveform, onsets, rms, beats, bpm, momentary, hop, integratedLufs, engine } = result
  const count = Math.ceil((result.duration ?? waveform.length * hop) * fps - 1e-8)
  if (count > 2000000) throw Error('Too many analysis frames')
  let k = -1
  const frames = Array.from({ length: count }, (_, index) => {
    const time = index / fps
    const point = Math.min(bands.length - 1, Math.round(time / hop))
    const [sub_bass, low_mid, vocal_mid, presence_air] = bands[point]
    while (k + 1 < beats.length && Math.round(beats[k + 1] * fps) <= index) k++
    const distance = k < 0 ? Infinity : Math.max(0, time - beats[k])
    return {
      frame_index: index,
      time,
      sub_bass,
      low_mid,
      vocal_mid,
      presence_air,
      peak: waveform[point],
      rms: rms?.[point],
      lufs: momentary?.[point],
      onset_strength: onsets?.[point],
      is_beat: k >= 0 && Math.round(beats[k] * fps) === index,
      beat_phase: bpm && k >= 0 ? rounded(((distance * bpm) / 60) % 1) : 0,
      beat_impulse: rounded(Math.exp(-distance / 0.14))
    }
  })
  return { fps, bpm, integratedLufs, engine, frames }
}

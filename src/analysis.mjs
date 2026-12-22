import { execFile, spawn } from 'node:child_process'
import { promisify } from 'node:util'
import { once } from 'node:events'
import fs from 'node:fs'
import { fileURLToPath } from 'node:url'
import FFT from 'fft.js'
import { dspPath } from './engine.mjs'
import { analyzeNative } from './dsp.mjs'
const run = promisify(execFile)
const bridge = fileURLToPath(new URL('../integrations/audit.py', import.meta.url))
const library = fileURLToPath(
  new URL('../build/reference/tools/av_sync/librr_av_sync.so', import.meta.url)
)
const rounded = (n) => Math.round(n * 1e4) / 1e4
export async function analyzeAudio(src, { signal, native = true, upstream = false, engine } = {}) {
  if (upstream && !fs.existsSync(library)) throw Error('Install the optional analysis extension first')
  if (upstream) {
    const { stdout } = await run(process.env.HFZ_PYTHON || 'python3', [bridge, 'waveform', src, '125'], {
      signal,
      maxBuffer: 64 << 20
    })
    return JSON.parse(stdout)
  }
  if (native && (engine || fs.existsSync(dspPath()))) return analyzeNative(src, { signal, engine })
  const ff = spawn(
    'ffmpeg',
    [
      '-v',
      'info',
      '-nostdin',
      '-protocol_whitelist',
      'file',
      '-i',
      src,
      '-vn',
      '-af',
      'ebur128=framelog=verbose',
      '-ar',
      '24000',
      '-ac',
      '1',
      '-f',
      'f32le',
      'pipe:1'
    ],
    { signal, stdio: ['ignore', 'pipe', 'pipe'] }
  )
  let log = ''
  ff.stderr.on('data', (bytes) => {
    log = (log + bytes.toString()).slice(-8192)
  })
  const status = once(ff, 'close')
  const fft = new FFT(512),
    spectrum = fft.createComplexArray(),
    wave = new Float64Array(512)
  const waveform = [],
    flux = [],
    bands = [],
    envelope = new Float32Array(256)
  let buffer = Buffer.alloc(0)
  for await (const packet of ff.stdout) {
    buffer = Buffer.concat([buffer, packet])
    while (buffer.length >= 768) {
      let peak = 0
      wave.copyWithin(0, 192)
      for (let j = 0; j < 192; j++) {
        const x = buffer.readFloatLE(j * 4)
        wave[320 + j] = x
        peak = Math.max(peak, Math.abs(x))
      }
      waveform.push(rounded(peak))
      fft.realTransform(
        spectrum,
        wave.map((v, i) => v * (0.5 - 0.5 * Math.cos((2 * Math.PI * i) / 511)))
      )
      let onset = 0
      const frame = [0, 0, 0, 0]
      for (let k = 1; k < 256; k++) {
        const amplitude = Math.hypot(spectrum[2 * k], spectrum[2 * k + 1]) / 128
        frame[k < 4 ? 0 : k < 13 ? 1 : k < 85 ? 2 : 3] += amplitude ** 2
        onset += Math.max(0, amplitude - envelope[k])
        envelope[k] = amplitude
      }
      flux.push(onset)
      bands.push(frame.map((v) => rounded(Math.sqrt(v))))
      buffer = buffer.subarray(768)
    }
  }
  const [code] = await status
  if (code) throw Error('Waveform analysis failed: ' + log.slice(-280))
  const energy = flux.reduce((s, n) => s + n * n, 0)
  let best = 0,
    period = 0
  for (let lag = 38; lag <= 116; lag++) {
    let sum = 0
    for (let i = lag; i < flux.length; i++) sum += flux[i] * flux[i - lag]
    if (sum > best) {
      best = sum
      period = lag
    }
  }
  const beats = []
  if (period && best > energy * 0.04) {
    const scores = new Float64Array(period)
    flux.forEach((v, i) => {
      scores[i % period] += v
    })
    let pos = scores.indexOf(Math.max(...scores))
    while (pos < flux.length) {
      beats.push(rounded(0.008 * pos))
      pos += period
    }
  }
  const lufs = Number([...log.matchAll(/I:\s*(-?[\d.]+) LUFS/g)].at(-1)?.[1])
  return {
    waveform,
    bands,
    beats,
    hop: 0.008,
    bpm: period ? rounded(7500 / period) : null,
    integratedLufs: Number.isFinite(lufs) ? lufs : null,
    engine: 'FFT + EBU R128'
  }
}

import { spawn } from 'node:child_process'
import { once } from 'node:events'
import fs from 'node:fs'
import path from 'node:path'
import { pipeline } from 'node:stream/promises'
import { probe, supportsEncoder } from './media.mjs'
import { avPath, hasLibav } from './video.mjs'
import { enginePath, engineCommand } from './engine.mjs'

const rate = 48000,
  stride = 4
import { samplesAt } from './clock.mjs'
export { samplesAt }
const samples = (t) => Math.round(t * rate)
const wrap = (n, len) => ((n % len) + len) % len
function words(...values) {
  const block = Buffer.alloc(values.length * 4)
  values.forEach((v, i) => {
    if (!Number.isSafeInteger(v) || v < 0 || v > 0xffffffff)
      throw Error('Audio value outside u32 range: ' + v)
    block.writeUInt32LE(v, 4 * i)
  })
  return block
}
export function audioBinary(options = {}) {
  const file =
    options.audioEngine ||
    process.env.HFZ_AUDIO_ENGINE ||
    (!options.gpu && !options.shader && (!options.backend || ['cpu', 'wasm'].includes(options.backend))
      ? options.engine
      : null) ||
    enginePath()
  if (!fs.existsSync(file))
    throw Error('Missing HFZ audio engine. Set HFZ_AUDIO_ENGINE to the native CPU executable.')
  return file
}
async function* run(binary, args, feed, signal) {
  signal?.throwIfAborted()
  const child = spawn(...engineCommand(binary, args), {
    stdio: [feed ? 'pipe' : 'ignore', 'pipe', 'inherit'],
    signal
  })
  const terminate = () => child.kill()
  const finish = once(child, 'close').then(([code, reason]) => {
    if (code !== 0) throw Error(binary + ' audio failed: ' + (reason ?? code))
  })
  // A length-prefixed reader can exit successfully after consuming the
  // last sample before its pipe's close event reaches the parent.
  let sent = false
  async function* input() {
    for await (const data of feed) yield data
    sent = true
  }
  const upload = feed
    ? pipeline(input(), child.stdin).catch(async (e) => {
        if (!['ERR_STREAM_PREMATURE_CLOSE', 'EPIPE'].includes(e.code)) throw e
        await finish
        if (!sent) throw e
      })
    : null
  const complete = Promise.all([finish, upload])
  complete.catch(terminate)
  try {
    yield* child.stdout
    await complete
  } finally {
    terminate()
    await complete.catch(() => {})
  }
}
async function* silence(frames) {
  const buf = Buffer.alloc(4096 * stride)
  while (frames > 0) {
    const n = Math.min(4096, frames)
    yield buf.subarray(0, n * stride)
    frames -= n
  }
}
export async function* decodeAudio(file, options = {}) {
  const type = options.audioDecoder ?? 'auto'
  if (!['auto', 'ffmpeg', 'libav'].includes(type)) throw Error('Unknown audio decoder ' + type)
  const native = type === 'libav' || (type === 'auto' && hasLibav())
  if (native && !hasLibav()) throw Error('Build a compatible libav helper with pnpm build:codec')
  const mono =
    !native &&
    (options.mono ?? probe(file).streams.find((s) => s.codec_type === 'audio')?.channels === 1)
  const args = native
    ? ['audio', path.resolve(file), String(rate), '2']
    : [
        '-nostdin',
        '-v',
        'error',
        '-protocol_whitelist',
        'file',
        '-i',
        path.resolve(file),
        '-map',
        '0:a:0',
        '-vn',
        ...(mono ? ['-af', 'pan=stereo|c0=c0|c1=c0'] : []),
        '-ar',
        String(rate),
        '-ac',
        '2',
        '-f',
        's16le',
        'pipe:1'
      ]
  yield* run(native ? avPath() : 'ffmpeg', args, null, options.signal)
}
async function* basic(file, total, options) {
  let bytes = total * stride
  for await (const data of decodeAudio(file, options)) {
    if (data.length >= bytes) {
      yield data.subarray(0, bytes)
      return
    }
    yield data
    bytes -= data.length
  }
  if (bytes % stride) throw Error('Incomplete PCM sample')
  yield* silence(bytes / stride)
}
async function* source(track, total, options) {
  const { src, loop } = track
  const speed = track.rate ?? 1
  const start = samples(track.sourceOffset ?? track.offset ?? 0)
  const passed = Math.round((track.skip ?? 0) * rate * Math.abs(speed))
  if (!loop && speed > 0 && start + passed === 0) {
    yield* basic(src, total, { ...options, mono: track.mono })
    return
  }
  const metadata = probe(src)
  const audio = metadata.streams.find((x) => x.codec_type === 'audio')
  if (!audio) throw Error('Missing audio stream ' + src)
  const size = samples(Number(audio.duration) || Number(metadata.format.duration))
  if (!(size > 0)) throw Error('Unknown audio duration ' + src)
  let cursor = speed < 0 ? (start || size) - passed : start + passed
  while (total > 0) {
    if (loop) cursor = wrap(cursor, size)
    if (!loop && (speed < 0 ? cursor <= 0 : cursor >= size)) {
      yield* silence(total)
      return
    }
    // Reverse bounded windows independently. A large loop stays streaming,
    // with an exact number of samples crossing the wrap point each time.
    const count = Math.min(total, speed < 0 ? rate * 5 : total, !loop && speed < 0 ? cursor : total)
    const begin = speed < 0 ? cursor - count : cursor
    const skip = loop ? wrap(begin, size) : Math.max(0, begin)
    const filters = [
      ...(audio.channels === 1 ? ['pan=stereo|c0=c0|c1=c0'] : []),
      'aresample=48000',
      'atrim=start_sample=' + skip + ':end_sample=' + (skip + count),
      'asetpts=PTS-STARTPTS',
      'apad',
      'atrim=end_sample=' + count
    ]
    if (speed < 0) filters.push('areverse')
    const args = [
      '-nostdin',
      '-v',
      'error',
      '-protocol_whitelist',
      'file',
      ...(loop ? ['-stream_loop', '-1'] : []),
      '-i',
      src,
      '-map',
      '0:a:0',
      '-vn',
      '-ac',
      '2',
      '-af',
      filters.join(','),
      '-f',
      's16le',
      'pipe:1'
    ]
    yield* run('ffmpeg', args, null, options.signal)
    total -= count
    cursor += speed < 0 ? -count : count
  }
}
export async function* stretchPCM(data, inputFrames, outputFrames, options = {}) {
  if (inputFrames === outputFrames) {
    yield* data
    return
  }
  if (!(inputFrames > 0 && outputFrames > 0)) throw Error('Expected non-empty WSOLA input and output')
  async function* packets() {
    yield words(0x31414648, inputFrames, outputFrames)
    yield* data
  }
  yield* run(audioBinary(options), [], packets(), options.signal)
}
function trackPCM(track, frames, options) {
  const count = Math.max(1, Math.round(frames * Math.abs(track.rate ?? 1)))
  return stretchPCM(source(track, count, options), count, frames, options)
}
function reader(data) {
  const iter = data[Symbol.asyncIterator]()
  let buf = Buffer.alloc(0)
  return {
    async read(bytes) {
      const packet = Buffer.allocUnsafe(bytes)
      let pos = 0
      while (pos < bytes) {
        if (!buf.length) {
          const next = await iter.next()
          if (next.done) throw Error('Short audio track')
          buf = next.value
        }
        const used = buf.copy(packet, pos)
        pos += used
        buf = buf.subarray(used)
      }
      return packet
    },
    async verify() {
      if (buf.length || !(await iter.next()).done) throw Error('Unexpected extra audio samples')
    },
    close: () => iter.return?.()
  }
}
export async function* mixedPCM(scene, options = {}) {
  const total = samplesAt(scene.count, scene.fps)
  if (!scene.audio.length || options.mute) {
    yield* silence(total)
    return
  }
  const tracks = scene.audio
    .map((track) => {
      const start = samples(track.start)
      const end = Math.min(total, samples(track.start + track.duration))
      return { start, end, track, frames: end - start }
    })
    .filter((t) => t.frames > 0)
  async function* packets() {
    yield words(0x314d4648, total, +!!options.limiter)
    try {
      for (let at = 0; at < total; at += 4096) {
        options.signal?.throwIfAborted()
        const active = tracks.filter((t) => t.start < at + 4096 && t.end > at)
        if (active.length > 256) throw Error('More than 256 simultaneous audio tracks')
        yield words(active.length)
        for (const t of active) {
          const { track, start, end } = t
          const a = Math.max(start, at),
            b = Math.min(end, at + 4096),
            count = b - a
          const passed = samples(track.skip || 0)
          const duration = Math.max(t.frames + passed, samples(track.originalDuration ?? track.duration))
          const level = Math.round((track.volume ?? 1) * 65536)
          if (level > 16777216) throw Error('Maximum audio gain is 256')
          if (!t.pipe) t.pipe = reader(trackPCM(track, t.frames, options))
          yield words(
            a - at,
            count,
            passed + a - start,
            duration,
            level,
            samples(track.fadeIn ?? 0),
            samples(track.fadeOut ?? 0)
          )
          const body = await t.pipe.read(count * stride)
          if (b === end) await t.pipe.verify()
          yield body
        }
      }
    } finally {
      await Promise.allSettled(tracks.map((t) => t.pipe?.close()))
    }
  }
  let bytes = 0
  for await (const block of run(audioBinary(options), [], packets(), options.signal)) {
    bytes += block.length
    yield block
  }
  if (bytes !== total * stride) throw Error('Unexpected mix length')
}
export const pcmInput = [
  '-f',
  's16le',
  '-ar',
  '48000',
  '-ac',
  '2',
  '-probesize',
  '32',
  '-analyzeduration',
  '0'
]
export function audioOutputArgs(out, options = {}, scene) {
  const ext = path.extname(out).toLowerCase()
  const rf64 = options.rf64 ?? (ext === '.rf64' ? 'always' : 'auto')
  if (!['auto', 'never', 'always'].includes(rf64)) throw Error('rf64 must be always, auto or never')
  const formats = {
    '.wav': ['pcm_s16le', '-rf64', rf64, '-f', 'wav'],
    '.rf64': ['pcm_s16le', '-rf64', rf64, '-f', 'wav'],
    '.flac': ['flac'],
    '.aac': ['aac'],
    '.m4a': ['aac'],
    '.mp3': ['libmp3lame'],
    '.ogg': ['libvorbis'],
    '.opus': ['libopus'],
    '.aif': ['pcm_s16be'],
    '.aiff': ['pcm_s16be'],
    '.pcm': ['pcm_s16le', '-f', 's16le']
  }
  if (!formats[ext]) throw Error('Unknown audio format ' + ext)
  let [codec, ...extra] = formats[ext]
  if (codec === 'libvorbis' && !supportsEncoder(codec)) {
    if (!supportsEncoder('vorbis')) throw Error('No Vorbis encoder in FFmpeg')
    codec = 'vorbis'
    extra = ['-strict', 'experimental']
  }
  const hz = options.sampleRate ?? 48000
  if (![44100, 48000, 96000].includes(hz))
    throw Error('Supported output sample rates: 44100, 48000, 96000')
  if (ext === '.opus' && hz !== 48000) throw Error('Opus requires 48000 Hz')
  const filters =
    hz === 48000
      ? []
      : ['-af', 'aresample=' + hz + ',apad,atrim=end_sample=' + samplesAt(scene.count, scene.fps, hz)]
  return [
    '-nostdin',
    '-v',
    'error',
    '-n',
    ...pcmInput,
    '-i',
    'pipe:0',
    ...filters,
    '-c:a',
    codec,
    ...extra,
    path.resolve(out)
  ]
}
export async function exportAudio(scene, out, options = {}) {
  const ff = spawn('ffmpeg', audioOutputArgs(out, options, scene), {
    signal: options.signal,
    stdio: ['pipe', 'ignore', 'inherit']
  })
  try {
    const [[code]] = await Promise.all([once(ff, 'close'), pipeline(mixedPCM(scene, options), ff.stdin)])
    if (code !== 0) throw Error('Audio encode failed: ' + code)
  } finally {
    ff.kill()
  }
}

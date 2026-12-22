import { spawn, spawnSync, execFileSync } from 'node:child_process'
import { once } from 'node:events'
import fs from 'node:fs'
import { fileURLToPath } from 'node:url'
import { probe } from './media.mjs'
export function avPath() {
  if (process.env.HFZ_CODEC) return process.env.HFZ_CODEC
  const base = fileURLToPath(new URL('../build/hfz-codec', import.meta.url))
  const suffix = process.platform === 'win32' ? '.exe' : ''
  const target =
    base +
    '-' +
    process.platform +
    '-' +
    (process.platform === 'linux' && process.arch === 'x64' ? 'x86_64' : process.arch) +
    suffix
  return !fs.existsSync(base + suffix) && fs.existsSync(target) ? target : base + suffix
}
const checked = new Map()
export function hasLibav() {
  const binary = avPath()
  if (!checked.has(binary)) {
    // A helper copied from another distribution can exist without matching
    // libav sonames. Only enable it if the dynamic loader can start it.
    const probe =
      fs.existsSync(binary) && spawnSync(binary, ['--version'], { timeout: 5000, encoding: 'utf8' })
    checked.set(binary, !!probe && probe.status === 0 && probe.stdout.startsWith('hfz-codec/1 '))
  }
  return checked.get(binary)
}
const value = (s) => {
  const [n, d = 1] = String(s).split('/').map(Number)
  return n / d
}
export function mediaPosition(t, rate, offset, duration, loop = false, unit = 0) {
  if (![t, rate, offset, duration, unit].every(Number.isFinite) || rate === 0 || duration <= 0)
    throw Error('Invalid media timing')
  const origin = rate < 0 && offset === 0 ? Math.max(0, duration - unit) : offset
  const p = t * rate + origin
  const at = loop ? p - Math.floor((p + 1e-10) / duration) * duration : p
  return Math.max(0, Math.min(duration - 1e-9, at))
}
class Pipe {
  constructor(binary, args) {
    this.child = spawn(binary, args, { stdio: ['pipe', 'pipe', 'inherit'] })
    this.child.stdin.on('error', (e) => {
      this.error = e
    })
    this.exit = once(this.child, 'close').catch((e) => {
      this.error = e
      return [-1]
    })
    this.iterator = this.child.stdout[Symbol.asyncIterator]()
    this.chunk = Buffer.alloc(0)
  }
  async read(size) {
    const frame = Buffer.allocUnsafe(size)
    let pos = 0
    while (pos < size) {
      if (!this.chunk.length) {
        const { done, value } = await this.iterator.next()
        if (done) {
          const [code] = await this.exit
          throw (
            this.error ||
            Error('Incomplete video frame (' + pos + '/' + size + ', decoder ' + code + ')')
          )
        }
        this.chunk = value
      }
      const n = this.chunk.copy(frame, pos)
      this.chunk = this.chunk.subarray(n)
      pos += n
    }
    return frame
  }
  close() {
    // This is a read-only decoder. A still or seek can leave it blocked on
    // a large frame. Its async iterator owns stdout, so resume() alone does
    // not drain it. No output file needs to be finalized by this process.
    const child = this.child
    if (child.exitCode == null && child.signalCode == null) child.kill('SIGKILL')
    child.stdin.destroy()
    child.stdout.destroy()
    this.chunk = Buffer.alloc(0)
  }
}
// Native bridge retains its libav codec context. The standalone fallback keeps
// a bounded reverse window, so forward and reverse scans can both be sequential.
export class Video {
  constructor(path, w, h, fps, fit, options = {}) {
    this.w = w
    this.h = h
    this.path = path
    this.fit = fit
    this.reverse = options.rate < 0
    const type = options.decoder ?? 'auto'
    if (!['auto', 'ffmpeg', 'libav'].includes(type)) throw Error('Unknown video decoder ' + type)
    this.native = type === 'libav' || (type === 'auto' && hasLibav())
    if (this.native && !hasLibav()) throw Error('Build a compatible libav helper with pnpm build:codec')
    const info = probe(path)
    const stream = info.streams.find((s) => s.codec_type === 'video')
    if (!stream) throw Error('No video stream in ' + path)
    this.tick = value(stream.time_base) || 1e-6
    this.fps = value(stream.avg_frame_rate) || value(stream.r_frame_rate) || Math.abs(fps)
    this.duration = +stream.duration || +info.format.duration || +stream.nb_frames / this.fps
    if (!Number.isFinite(this.fps) || !(this.duration > 0 && this.fps > 0))
      throw Error('Unknown video duration or frame rate')
    this.stride = w * h * 4
    this.window = Math.max(1, Math.min(48, Math.floor(33554432 / this.stride)))
    this.frames = new Map()
    this.last = Math.max(0, (+stream.nb_frames || Math.round(this.duration * this.fps)) - 1)
    if (!this.native && stream.avg_frame_rate !== stream.r_frame_rate) {
      const timeline = execFileSync(
        'ffprobe',
        [
          '-v',
          'error',
          '-protocol_whitelist',
          'file',
          '-select_streams',
          'v:0',
          '-show_entries',
          'frame=best_effort_timestamp_time',
          '-of',
          'csv=p=0',
          path
        ],
        { maxBuffer: 32 << 20, encoding: 'utf8' }
      )
        .trim()
        .split('\n')
        .map((s) => parseFloat(s))
        .filter(Number.isFinite)
      if (timeline.length) {
        this.stamps = timeline.map((t) => t - timeline[0])
        this.last = this.stamps.length - 1
      }
    }
    this.filter =
      fit === 'cover'
        ? 'scale=' + w + ':' + h + ':force_original_aspect_ratio=increase,crop=' + w + ':' + h
        : fit === 'contain'
          ? 'scale=' +
            w +
            ':' +
            h +
            ':force_original_aspect_ratio=decrease,format=rgba,pad=' +
            w +
            ':' +
            h +
            ':(ow-iw)/2:(oh-ih)/2:color=black@0'
          : 'scale=' + w + ':' + h
    this.vp9 = stream.codec_name === 'vp9' && stream.tags?.alpha_mode === '1'
  }
  stop() {
    this.pipe?.close()
    this.pipe = null
  }
  index(t) {
    if (!this.stamps) return Math.max(0, Math.min(this.last, Math.floor(t * this.fps + 1e-7)))
    let lo = 0,
      hi = this.last
    while (lo < hi) {
      const mid = Math.ceil((lo + hi) / 2)
      if (this.stamps[mid] <= t + 1e-7) lo = mid
      else hi = mid - 1
    }
    return lo
  }
  async read(t, opts = {}) {
    const time = mediaPosition(
      t,
      opts.rate ?? 1,
      opts.offset ?? 0,
      this.duration,
      opts.loop,
      Math.max(1e-6, this.tick)
    )
    if (this.native) {
      this.pipe ??= new Pipe(avPath(), ['video', this.path, String(this.w), String(this.h), this.fit])
      this.pipe.child.stdin.write(Math.round(time * 1000000) + '\n')
      return this.pipe.read(this.stride)
    }
    const idx = this.index(time)
    if (this.frames.has(idx)) return this.frames.get(idx)
    if (!this.pipe || idx < this.next || idx - this.next >= this.window) {
      this.stop()
      this.next = Math.max(0, idx - (this.reverse ? this.window - 1 : 0))
      const ss = this.stamps?.[this.next] ?? this.next / this.fps
      this.pipe = new Pipe('ffmpeg', [
        '-nostdin',
        '-v',
        'error',
        '-protocol_whitelist',
        'file',
        '-ss',
        String(Math.max(0, ss - 1e-6)),
        ...(this.vp9 ? ['-c:v', 'libvpx-vp9'] : []),
        '-i',
        this.path,
        '-map',
        '0:v:0',
        '-an',
        '-vf',
        this.filter,
        '-fps_mode',
        'passthrough',
        '-pix_fmt',
        'rgba',
        '-f',
        'rawvideo',
        '-'
      ])
    }
    while (this.next <= idx) {
      const data = await this.pipe.read(this.stride)
      this.frames.delete(this.next)
      this.frames.set(this.next++, data)
      if (this.frames.size > this.window) this.frames.delete(this.frames.keys().next().value)
    }
    return this.frames.get(idx)
  }
}

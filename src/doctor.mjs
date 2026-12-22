import { spawnSync } from 'node:child_process'
import {
  enginePath,
  selectEngine,
  gpuEnv,
  engineCommand,
  meshPath,
  imagePath,
  dspPath
} from './engine.mjs'
import { hasLibav } from './video.mjs'
import { chromePath } from './browser.mjs'
import { official } from './compat.mjs'
import fs from 'node:fs'
import path from 'node:path'
const probe = (cmd, args, extra = {}) => {
  const result = spawnSync(cmd, args, { timeout: 10000, maxBuffer: 2 << 20, ...extra })
  if (result.status !== 0)
    return {
      ok: false,
      error: result.error?.code ?? result.stderr?.toString().trim().slice(-320) ?? result.signal
    }
  return { ok: true, text: result.stdout.toString().trim() }
}
const binary = (name, args) => {
  const { ok, text, error } = probe(name, args)
  return { ok, version: text?.split('\n')[0], error }
}
export function doctor(options = {}) {
  const engine = options.backend === 'wasm' ? selectEngine(options) : (options.engine ?? enginePath())
  const bytes = Buffer.alloc(7 * 4)
  ;[0x315a4648, 1, 1, 1, 4, 0xff1470ab, 3].forEach((v, i) => bytes.writeUInt32LE(v, i * 4))
  const cpu = spawnSync(...engineCommand(engine), { input: bytes, timeout: 8000 })
  const replay = {
    file: engine,
    ok: cpu.status === 0 && cpu.stdout.equals(bytes.subarray(20, 24)),
    error: cpu.error?.code
  }
  const ffmpeg = binary('ffmpeg', ['-version']),
    ffprobe = binary('ffprobe', ['-version'])
  const encoders = probe('ffmpeg', ['-hide_banner', '-encoders']).text ?? ''
  const formats = Object.fromEntries(
    [
      'libx264',
      'libx265',
      'libvpx',
      'libvpx-vp9',
      'libaom-av1',
      'libsvtav1',
      'prores_ks',
      'ffv1',
      'aac',
      'libopus',
      'libmp3lame',
      'libvorbis',
      'vorbis',
      'h264_nvenc',
      'hevc_nvenc'
    ].map((e) => [e, encoders.split(/\s+/).includes(e)])
  )
  const optional = {
    libav: hasLibav(),
    companions: Object.fromEntries(
      Object.entries({ mesh: meshPath(), image: imagePath(), analysis: dspPath() }).map(
        ([name, file]) => [name, fs.existsSync(file) ? path.basename(file) : false]
      )
    ),
    wasm: fs.existsSync(new URL('../build/hfz.wasm', import.meta.url)),
    hyperframes: binary(official(options), ['--version']),
    whisper: binary('whisper-cli', ['--help']).ok
  }
  try {
    optional.chrome = chromePath()
  } catch {
    optional.chrome = false
  }
  if (options.gpu || (options.backend && !['cpu', 'wasm'].includes(options.backend))) {
    const status = probe(selectEngine({ ...options, gpu: true }), ['--info'], { env: gpuEnv(options) })
    optional.gpu = status.ok ? JSON.parse(status.text) : status
  }
  const ready = replay.ok && ffmpeg.ok && ffprobe.ok && formats.libx264
  return {
    ready,
    platform: process.platform,
    arch: process.arch,
    runtime: process.versions.bun ? 'bun-' + process.versions.bun : 'node-' + process.versions.node,
    replay,
    ffmpeg,
    ffprobe,
    encoders: formats,
    optional,
    recommendations: [
      ...(!replay.ok ? ['Run pnpm build:portable or point HFZ_ENGINE at a tested Rattle binary.'] : []),
      ...(!ffmpeg.ok || !ffprobe.ok || !formats.libx264
        ? ['Install FFmpeg including ffprobe and libx264.']
        : [])
    ]
  }
}
export function scaffold(destination) {
  if (!destination) throw Error('Choose a new project directory')
  const folder = path.resolve(destination)
  fs.mkdirSync(folder)
  const entry = path.join(folder, 'index.html')
  fs.copyFileSync(new URL('../example/index.html', import.meta.url), entry, fs.constants.COPYFILE_EXCL)
  return { folder, entry }
}

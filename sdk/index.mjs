import { render, wait } from '../src/jobs.mjs'
import { selectEngine } from '../src/engine.mjs'
import { codecFor, probe } from '../src/media.mjs'
import { resolveEntry, parseRate } from '../src/registry.mjs'
import { spawn } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import fs from 'node:fs'
import path from 'node:path'
import os from 'node:os'
export { compile } from '../src/compile.mjs'
export {
  transcribe,
  vtt,
  createTikTokStyleCaptions,
  activeCaption,
  normalizeCues
} from '../src/captions.mjs'
export { mixedPCM, decodeAudio, stretchPCM, samplesAt } from '../src/audio.mjs'
export { captions, probe, srt } from '../src/media.mjs'
export { partitions, replay } from '../src/jobs.mjs'
export { exchange } from '../src/exchange.mjs'
export { motion } from '../src/motion.mjs'
export { measureText, fontMetrics } from '../src/typography.mjs'
export { interpolateColors } from '../src/color.mjs'
export { bundle, verifyBundle } from '../src/bundle.mjs'
export { diagnostic } from '../src/module.mjs'
export const version = () =>
  JSON.parse(fs.readFileSync(new URL('../package.json', import.meta.url), 'utf8')).version
export function makeCancelSignal() {
  const controller = new AbortController()
  return { cancelSignal: controller.signal, cancel: (reason) => controller.abort(reason) }
}
function settings(input, out, opts) {
  if (typeof input === 'object' && input !== null && !(input instanceof URL)) return { ...input }
  return { ...opts, input, output: out }
}
async function withSource(opts, fn) {
  const signal = opts.signal ?? opts.cancelSignal
  signal?.throwIfAborted()
  let input = opts.input ?? opts.serveUrl ?? opts.entryPoint ?? opts.scenePath
  if (input instanceof URL || (typeof input === 'string' && input.startsWith('file:')))
    input = fileURLToPath(input)
  let dir
  try {
    if (opts.html || opts.scene || (typeof input === 'string' && /^\s*</.test(input))) {
      const text = opts.html ?? opts.scene ?? input
      dir = fs.mkdtempSync(
        path.join(opts.assetRoot ? fs.realpathSync(opts.assetRoot) : os.tmpdir(), '.hfz-source-')
      )
      if (/^\s*RSCENE\b/.test(text)) {
        fs.writeFileSync(path.join(dir, 'source.rscene'), text)
        input = path.join(dir, 'source.rscene')
      } else {
        input = path.join(dir, 'index.html')
        fs.writeFileSync(input, text, { flag: 'wx' })
      }
    }
    if (typeof input !== 'string' || !input)
      throw Error('Expected input, entryPoint, serveUrl, scene or html')
    let cleanup
    if (/\.rscene$/i.test(input)) {
      const file = fs.realpathSync(input)
      const config = fs.readFileSync(file, 'utf8').match(/^CONFIG\s+(\d+)\s+(\d+)\s+(\d+)\s+(\d+)/m)
      if (!config) throw Error('Invalid RSCENE configuration')
      const [, w, h, rate, count] = config
      const root = opts.assetRoot ? fs.realpathSync(opts.assetRoot) : path.dirname(file)
      cleanup = fs.mkdtempSync(path.join(root, '.hfz-layer-'))
      input = path.join(cleanup, 'scene.html')
      const ref = path.relative(cleanup, file).replaceAll('&', '&amp;').replaceAll('"', '&quot;')
      fs.writeFileSync(
        input,
        '<main data-composition-id="scene" data-no-timeline data-width="' +
          w +
          '" data-height="' +
          h +
          '" data-fps="' +
          rate +
          '" data-duration="' +
          count / rate +
          '"><hf-layer data-kind="rscene" src="' +
          ref +
          '"></hf-layer></main>'
      )
      opts = { ...opts, assetRoot: root }
    }
    const comp =
      opts.comp ??
      opts.compositionId ??
      opts.composition?.id ??
      (typeof opts.composition === 'string' ? opts.composition : undefined)
    const options = {
      ...opts,
      comp,
      signal,
      props: opts.props ?? opts.inputProps,
      fps: opts.fps ?? opts.composition?.fps
    }
    try {
      return await fn(input, options)
    } finally {
      if (cleanup) fs.rmSync(cleanup, { recursive: true, force: true })
    }
  } finally {
    if (dir) fs.rmSync(dir, { recursive: true, force: true })
  }
}
export async function getCompositions(input, opts = {}) {
  return withSource(settings(input, undefined, opts), (file, o) => render(file, 'compositions', null, o))
}
export async function selectComposition(options) {
  const id = options.id ?? options.compositionId
  return withSource(options, (file, o) => render(file, 'inspect', null, { ...o, comp: id ?? o.comp }))
}
export function normalizeFrameRange(range, count) {
  if (range == null) return [0, count]
  const [start, end] = Array.isArray(range)
    ? range
    : typeof range === 'string'
      ? range.split('-').map(Number)
      : [range.start, range.end]
  if (
    !Number.isSafeInteger(start) ||
    !Number.isSafeInteger(end) ||
    start < 0 ||
    start >= end ||
    end > count
  )
    throw RangeError('Expected a non-empty half-open frame range inside the composition')
  return [start, end]
}
async function execute(mode, input, out, opts) {
  const object = typeof input === 'object' && !(input instanceof URL)
  return withSource(settings(input, out, opts), async (file, o) => {
    const info = resolveEntry(file, o)
    const fps = info.fps
    let range
    if (o.frameRange != null) {
      const meta = await render(file, 'inspect', null, { ...o, start: 0, end: undefined })
      range = normalizeFrameRange(o.frameRange, meta.count)
      o.start = range[0] / fps
      o.end = Math.min(meta.duration, range[1] / fps)
    }
    if (o.frame != null) {
      if (!Number.isSafeInteger(o.frame) || o.frame < 0)
        throw RangeError('Expected non-negative frame index')
      o.time = o.frame / fps
    }
    const dest = o.outputLocation ?? o.outputDir ?? o.output ?? o.out
    const format = (o.imageFormat ?? o.format ?? 'png').toLowerCase()
    const files = []
    let dir
    let target = dest && path.resolve(dest)
    if (!target) {
      if (mode === 'frames') throw Error('Expected outputDir')
      if (mode === 'still' && !['png', 'jpg', 'jpeg', 'webp'].includes(format))
        throw Error('Invalid still format')
      dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hfz-result-'))
      const ext =
        mode === 'still'
          ? format
          : mode === 'audio'
            ? 'wav'
            : { vp9: 'webm', gif: 'gif', ffv1: 'mkv', prores: 'mov' }[o.codec] || 'mp4'
      target = path.join(dir, 'result.' + ext)
    }
    try {
      const alpha =
        mode === 'frames' ||
        mode === 'still' ||
        ['vp9', 'prores', 'ffv1', 'qtrle', 'png'].includes(codecFor(target, o))
      const options = { ...o, fps, alpha: o.alpha ?? alpha, format, first: o.first ?? range?.[0] ?? 0 }
      if (mode === 'frames' && object) {
        options.prefix = o.prefix ?? 'frame-'
        options.digits = o.digits ?? 5
        options.onFrame = async (event) => {
          files.push(event.output)
          await o.onFrame?.(event)
        }
      }
      const result = await render(file, mode, target, options, selectEngine(options))
      if (mode === 'frames')
        return {
          ...result,
          outputDir: target,
          frames: object ? files : result.count,
          frameRange: range ?? [0, result.count]
        }
      const sizeInBytes = fs.statSync(target).size
      const details = dir
        ? { data: fs.readFileSync(target) }
        : { output: target, outputLocation: target, outputPath: target }
      return {
        ...result,
        ...details,
        frames: result.count,
        frameRange: range ?? [0, result.count],
        bytes: sizeInBytes,
        sizeInBytes
      }
    } finally {
      if (dir) fs.rmSync(dir, { recursive: true, force: true })
    }
  })
}
export const renderStill = (input, out, opts) => execute('still', input, out, opts)
export const renderMedia = (input, out, opts) => execute('render', input, out, opts)
export const renderFrames = (input, out, opts) => execute('frames', input, out, opts)
export const renderAudio = (input, out, opts) => execute('audio', input, out, opts)
export const inspect = (input, options = {}) =>
  withSource(settings(input, undefined, options), (file, o) => render(file, 'inspect', null, o))
export const validate = (input, options = {}) =>
  withSource(settings(input, undefined, options), (file, o) => render(file, 'check', null, o))

export async function stitchFramesToVideo(options) {
  const dir = path.resolve(options.framesDir ?? options.outputDir ?? options.dir)
  const dest = path.resolve(options.outputLocation ?? options.output ?? options.out)
  const signal = options.signal ?? options.cancelSignal
  signal?.throwIfAborted()
  if (fs.existsSync(dest)) throw Error('Output already exists')
  const files = fs
    .readdirSync(dir)
    .filter((n) => /^(?:frame-)?\d+\.(?:png|webp|jpe?g)$/i.test(n))
    .sort()
  if (!files.length) throw Error('No numbered frames')
  const [, prefix, first, ext] = files[0].match(/^(frame-)?(\d+)\.(\w+)$/)
  const start = Number(first)
  if (
    files.some(
      (f, i) => f !== (prefix || '') + String(start + i).padStart(first.length, '0') + '.' + ext
    )
  )
    throw Error('Missing or inconsistent frame numbering')
  const fps = parseRate(options.fps ?? 30)
  const codec = codecFor(dest, options)
  const { encoderArgs } = await import('../src/media.mjs')
  const meta = probe(path.join(dir, files[0])).streams[0]
  const encode = encoderArgs(
    {
      width: options.width ?? meta.width,
      height: options.height ?? meta.height,
      count: files.length,
      audio: [],
      fps
    },
    'render',
    dest,
    { ...options, codec }
  )
  const encoding = encode.slice(encode.indexOf('pipe:0') + 1, -1)
  const args = [
    '-nostdin',
    '-v',
    'error',
    '-n',
    '-framerate',
    String(fps),
    '-start_number',
    String(start),
    '-i',
    path.join(dir, (prefix || '') + '%0' + first.length + 'd.' + ext)
  ]
  if (options.audioLocation)
    args.push(
      '-i',
      path.resolve(options.audioLocation),
      '-map',
      '0:v',
      '-map',
      '1:a',
      '-c:a',
      codec === 'vp9' ? 'libopus' : 'aac',
      '-af',
      'apad',
      '-shortest'
    )
  fs.mkdirSync(path.dirname(dest), { recursive: true })
  const temp = fs.mkdtempSync(path.join(path.dirname(dest), '.hfz-stitch-'))
  const staged = path.join(temp, path.basename(dest))
  try {
    await wait(
      spawn('ffmpeg', [...args, ...encoding, staged], { stdio: ['ignore', 'ignore', 'inherit'], signal })
    )
    const stream = probe(staged).streams.find((s) => s.codec_type === 'video')
    if (!stream || (stream.nb_frames && +stream.nb_frames !== files.length))
      throw Error('Stitched length mismatch')
    fs.copyFileSync(staged, dest, fs.constants.COPYFILE_EXCL)
    return {
      outputPath: dest,
      outputLocation: dest,
      frames: files.length,
      sizeInBytes: fs.statSync(dest).size
    }
  } finally {
    fs.rmSync(temp, { recursive: true, force: true })
  }
}

export { glyphAtlas, fontAsset } from '../src/fonts.mjs'
export { compatibility } from '../src/compat.mjs'
export { auditVideo, diffFrames } from '../src/quality.mjs'
export { auditProject, repairProject } from '../src/director.mjs'
export { analyzeAudio } from '../src/analysis.mjs'
export { doctor } from '../src/doctor.mjs'
export { exportScene } from '../src/bridge.mjs'
export { contactSheet, keyframes, normalizeAudio } from '../src/review.mjs'

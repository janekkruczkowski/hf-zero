import fs from 'node:fs'
import path from 'node:path'
import os from 'node:os'
import { promisify } from 'node:util'
import { execFile } from 'node:child_process'
import { createCanvas, loadImage } from '@napi-rs/canvas'
import { fontString } from './fonts.mjs'
import { render } from './jobs.mjs'
import { probe } from './media.mjs'
const run = promisify(execFile)
const finite = (v, min, max) => Number.isFinite(v) && v >= min && v <= max
function rating(settings = {}) {
  const rules = []
  for (const [k, n] of Object.entries(settings)) {
    if (k === 'hue' && finite(n, -360, 360)) rules.push('hue-rotate(' + n + 'deg)')
    else if (['brightness', 'contrast', 'saturate'].includes(k) && finite(n, 0, 8))
      rules.push(k + '(' + n + ')')
    else if (['sepia', 'grayscale', 'invert'].includes(k) && finite(n, 0, 1))
      rules.push(k + '(' + n + ')')
    else throw Error('Unsupported grade field ' + k)
  }
  return rules.join(' ') || 'none'
}
function timestamp(t) {
  const ms = Math.round(t * 1000)
  return (
    [Math.floor(ms / 60000), Math.floor(ms / 1000) % 60]
      .map((v) => String(v).padStart(2, '0'))
      .join(':') +
    '.' +
    String(ms % 1000).padStart(3, '0')
  )
}
function output(out, ext) {
  if (typeof out !== 'string' || !ext.includes(path.extname(out).toLowerCase()) || fs.existsSync(out))
    throw Error('Expected a new ' + ext.join(' or ') + ' file')
  fs.mkdirSync(path.dirname(path.resolve(out)), { recursive: true })
}
// Each variant is an actual render at the requested local time. This is also
// useful for comparing type sizes, language changes and project variables.
export async function contactSheet(input, out, options = {}, engine) {
  output(out, ['.png'])
  const variants = options.variants
  if (!Array.isArray(variants) || !variants.length || variants.length > 36)
    throw Error('Choose 1–36 variants')
  const columns = options.columns ?? Math.ceil(Math.sqrt(variants.length))
  const cell = options.cellWidth ?? 480
  if (
    !Number.isInteger(cell) ||
    !finite(cell, 80, 1920) ||
    !Number.isInteger(columns) ||
    !finite(columns, 1, variants.length)
  )
    throw Error('Invalid sheet dimensions')
  const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'hfz-sheet-'))
  const results = [],
    cache = new Map()
  const padding = 16,
    cap = 48
  let canvas, ctx, boxHeight
  try {
    for (const [i, v] of variants.entries()) {
      options.signal?.throwIfAborted()
      if (!v || typeof v !== 'object' || Array.isArray(v)) throw Error('Variant must be an object')
      const time = v.time ?? options.time ?? 0,
        props = { ...options.props, ...(v.variables ?? v.props) }
      const name = String(v.label ?? v.name ?? timestamp(time))
      const key = JSON.stringify([time, props, v.comp])
      let entry = cache.get(key)
      if (!entry) {
        const file = path.join(temp, i + '.png')
        const info = await render(
          input,
          'still',
          file,
          { ...options, props, time, comp: v.comp ?? options.comp, alpha: true },
          engine
        )
        entry = { file, info }
        cache.set(key, entry)
      }
      const { file, info } = entry
      const image = await loadImage(file)
      if (!canvas) {
        boxHeight = Math.round((cell * image.height) / image.width)
        const w = padding + columns * (cell + padding),
          h = padding + Math.ceil(variants.length / columns) * (boxHeight + cap + padding)
        if (w > 8192 || h > 8192 || w * h > 33554432) throw Error('Sheet exceeds the pixel budget')
        canvas = createCanvas(w, h)
        ctx = canvas.getContext('2d')
        ctx.fillStyle = '#111513'
        ctx.fillRect(0, 0, w, h)
        ctx.font = fontString({ fontFamily: 'Inter', fontSize: 16, fontWeight: 600 })
      }
      const x = padding + (i % columns) * (cell + padding),
        y = padding + Math.floor(i / columns) * (boxHeight + cap + padding)
      const scale = Math.min(cell / image.width, boxHeight / image.height)
      const w = image.width * scale,
        h = image.height * scale
      ctx.fillStyle = '#202522'
      ctx.fillRect(x, y, cell, boxHeight + cap)
      ctx.save()
      ctx.filter = rating(v.grade)
      ctx.drawImage(image, x + (cell - w) / 2, y + (boxHeight - h) / 2, w, h)
      ctx.restore()
      ctx.fillStyle = '#c4ff52'
      ctx.fillText(String(i + 1).padStart(2, '0'), x + 12, y + boxHeight + 30)
      ctx.fillStyle = '#f4f7ef'
      ctx.fillText(name, x + 48, y + boxHeight + 30, cell - 58)
      results.push({ name, time, backend: info.backend, region: [x, y, cell, boxHeight] })
    }
    fs.writeFileSync(out, await canvas.encode('png'), { flag: 'wx' })
    return { width: canvas.width, height: canvas.height, output: out, items: results }
  } finally {
    fs.rmSync(temp, { recursive: true, force: true })
  }
}
export async function keyframes(input, out, options = {}, engine) {
  let times = options.times
  if (!times) {
    const meta = await render(input, 'inspect', null, { ...options, compat: 'native' }, engine)
    const count = options.frames ?? 6
    if (!Number.isInteger(count) || !finite(count, 1, 36)) throw Error('Invalid keyframe count')
    times = Array.from(
      { length: count },
      (_, i) => Math.round(((meta.count - 1) * i) / Math.max(1, count - 1)) / meta.fps
    )
  }
  return contactSheet(input, out, { ...options, variants: times.map((time) => ({ time })) }, engine)
}
export async function normalizeAudio(
  input,
  out,
  { reference, targetLufs = -16, peak = -1.5, signal } = {}
) {
  output(out, ['.wav', '.flac', '.m4a', '.mp3'])
  const measure = async (src, target) => {
    const filter = 'loudnorm=I=' + target + ':TP=' + peak + ':LRA=11:print_format=json'
    const { stderr } = await run(
      'ffmpeg',
      [
        '-nostdin',
        '-hide_banner',
        '-loglevel',
        'info',
        '-nostats',
        '-protocol_whitelist',
        'file',
        '-i',
        path.resolve(src),
        '-map',
        '0:a:0',
        '-af',
        filter,
        '-f',
        'null',
        '-'
      ],
      { signal, maxBuffer: 4 << 20 }
    )
    const stats = JSON.parse(stderr.slice(stderr.lastIndexOf('{'), stderr.lastIndexOf('}') + 1))
    for (const field of ['input_i', 'input_lra', 'input_tp', 'input_thresh', 'target_offset']) {
      if (!Number.isFinite(Number(stats[field])))
        throw Error('Cannot normalize silent or non-finite audio')
    }
    return stats
  }
  if (!finite(targetLufs, -70, -5) || !finite(peak, -9, 0))
    throw Error('Invalid loudness or true peak target')
  if (reference) targetLufs = Number((await measure(reference, targetLufs)).input_i)
  if (!finite(targetLufs, -70, -5)) throw Error('Reference loudness outside supported range')
  const { input_i, input_lra, input_tp, input_thresh, target_offset } = await measure(input, targetLufs)
  const track = probe(input).streams.find((t) => t.codec_type === 'audio')
  const tmp = fs.mkdtempSync(path.join(path.dirname(path.resolve(out)), '.hfz-lufs-'))
  const dest = path.join(tmp, 'adjusted' + path.extname(out))
  try {
    const filter =
      'loudnorm=I=' +
      targetLufs +
      ':TP=' +
      peak +
      ':LRA=11:linear=true:measured_I=' +
      input_i +
      ':measured_LRA=' +
      input_lra +
      ':measured_TP=' +
      input_tp +
      ':measured_thresh=' +
      input_thresh +
      ':offset=' +
      target_offset
    await run(
      'ffmpeg',
      [
        '-nostdin',
        '-v',
        'error',
        '-n',
        '-protocol_whitelist',
        'file',
        '-i',
        path.resolve(input),
        '-map',
        '0:a:0',
        '-af',
        filter,
        '-ar',
        track.sample_rate,
        dest
      ],
      { signal }
    )
    const after = await measure(dest, targetLufs)
    fs.copyFileSync(dest, out, fs.constants.COPYFILE_EXCL)
    return {
      output: out,
      beforeLufs: +input_i,
      afterLufs: +after.input_i,
      peakDb: +after.input_tp,
      targetLufs
    }
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true })
  }
}

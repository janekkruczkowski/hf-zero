// Both the Hyperframes command-first form and the original input-first form
// share the same native render pipeline. Official fallback is opt-in.
import fs from 'node:fs'
import path from 'node:path'
import { resolveEntry, localFile } from './registry.mjs'
import { render } from './jobs.mjs'
const verbs = new Set(
  'analyze play validate layout keyframes measure normalize-audio compare grade-compare render preview studio snapshot still frames audio raw compile benchmark bench lint check inspect compositions info timeline audit heal bundle plan compat stock-lint beats waveform probe captions transcribe diff export-otio import-otio export-rscene cloud-render cloud-still'.split(
    ' '
  )
)
const formats = ['mp4', 'webm', 'mov', 'gif', 'hls', 'png-sequence', 'mkv']
function suggested(input, format) {
  const dir = path.resolve(input)
  const project = fs.statSync(dir).isDirectory() ? dir : path.dirname(dir)
  const stamp = new Date().toISOString().replaceAll(/[-:.]/g, '')
  return path.join(
    project,
    'renders',
    path.basename(project) +
      '_' +
      stamp +
      (['hls', 'png-sequence', 'snapshots', 'batch'].includes(format) ? '' : '.' + format)
  )
}
export function invocation(raw, v) {
  const first = verbs.has(raw[0]) && (!verbs.has(raw[1]) || !fs.existsSync(raw[0]))
  let [input, command, out, arg] = first ? [raw[1] ?? '.', raw[0], ...raw.slice(2)] : raw
  if (first && command === 'inspect') command = 'audit'
  if (first && command === 'audio' && !out && !v.output) command = 'waveform'
  if (v.output != null) {
    if (out) throw Error('Use either a positional output or --output')
    out = v.output
  }
  if (v.composition && v.composition !== '.') {
    if (command === 'snapshot' || !v.composition.endsWith('.html')) v.comp = v.composition
    else {
      const root = fs.realpathSync(input)
      input = localFile(fs.statSync(root).isDirectory() ? root : path.dirname(root), v.composition)
    }
  }
  if (v.variables || v['variables-file']) {
    if (v.props || (v.variables && v['variables-file'])) throw Error('Specify variables once')
    v.props = v.variables ?? fs.readFileSync(v['variables-file'], 'utf8')
  }
  if (v.workers && v.workers !== 'auto') {
    if (v.concurrency) throw Error('Specify workers once')
    v.concurrency = v.workers
  }
  if (v.docker) v.isolate = true
  if (v.quiet) v.progress = false
  if (command === 'render') {
    let format =
      v.format ||
      (!v.batch &&
        path
          .extname(out || '')
          .slice(1)
          .toLowerCase()) ||
      'mp4'
    if (v.format && !formats.includes(format)) throw Error('Unsupported video format ' + format)
    if (
      v.format &&
      out &&
      !v.batch &&
      !['png-sequence', 'hls'].includes(format) &&
      path.extname(out).toLowerCase() !== '.' + format
    )
      throw Error('Output path and format disagree')
    v.outputFormat = format
    if (!out && first && !v.help) out = suggested(input, v.batch ? 'batch' : format)
    if (format === 'png-sequence') {
      command = 'frames'
      v.format = 'png'
    } else {
      v.format = undefined
      v.hls = format === 'hls'
    }
    if (v.quality != null && !Number.isFinite(+v.quality)) {
      const levels = { draft: 28, standard: 20, looks: 16, delivery: 12, high: 12 }
      if (!Object.hasOwn(levels, v.quality)) throw Error('Unknown quality preset')
      if (!v['video-bitrate'] && !['mov', 'gif'].includes(format)) v.crf ??= String(levels[v.quality])
      v.quality = undefined
    }
  }
  if (command === 'snapshot' && (first || v.at || v.frames || v.range)) {
    if (!out && !v.help) out = suggested(input, 'snapshots')
    command = 'snapshots'
  }
  if (command === 'still' && first && !out && !v.help) out = suggested(input, 'png')
  return [input, command, out, arg]
}
function integer(value, min, max, label) {
  if (!Number.isInteger(+value) || +value < min || +value > max) throw Error('Invalid ' + label)
  return +value
}
export function encodeOptions(v) {
  const options = {}
  for (const [key, name] of [
    ['video-bitrate', 'videoBitrate'],
    ['max-bitrate', 'maxBitrate'],
    ['buffer-size', 'bufferSize']
  ]) {
    if (v[key] == null) continue
    if (!/^[1-9]\d*(\.\d+)?[kKmM]?$/.test(v[key])) throw Error('Invalid ' + key)
    options[name] = v[key]
  }
  if (options.videoBitrate && v.crf != null) throw Error('Choose CRF or video bitrate')
  if (options.bufferSize && !options.maxBitrate) throw Error('Buffer size requires max bitrate')
  if (v['keyframe-interval'] != null) {
    options.keyframeInterval = Number(v['keyframe-interval'])
    if (!Number.isFinite(options.keyframeInterval) || options.keyframeInterval <= 0)
      throw Error('Invalid keyframe interval')
  }
  if (v['gif-loop'] != null) options.gifLoop = integer(v['gif-loop'], 0, 65535, 'GIF loop count')
  if (v['vp9-cpu-used'] != null) options.vp9CpuUsed = integer(v['vp9-cpu-used'], -8, 8, 'VP9 speed')
  if (v['prores-profile'] != null) {
    const profiles = ['proxy', 'lt', '422', 'hq', '4444']
    options.proresProfile = profiles.indexOf(v['prores-profile'])
    if (options.proresProfile < 0) throw Error('Invalid ProRes profile')
    if (options.proresProfile !== 4) v.codec = 'prores-422'
  }
  if (v.hls) {
    if (v.isolate || v.batch || (v.codec && v.codec !== 'h264'))
      throw Error('HLS requires H.264 directory output')
    options.hls = integer(v['hls-segment-seconds'] ?? 4, 1, 60, 'HLS segment duration')
  }
  return options
}
const presets = {
  landscape: [1920, 1080],
  portrait: [1080, 1920],
  square: [1080, 1080],
  'portrait-4k': [2160, 3840],
  'landscape-4k': [3840, 2160],
  'square-4k': [2160, 2160]
}
export function resolutionScale(preset, { width, height }) {
  const aliases = {
    '1080p': 'landscape',
    '4k': 'landscape-4k',
    uhd: 'landscape-4k',
    '1080p-square': 'square',
    'square-1080p': 'square',
    '4k-square': 'square-4k'
  }
  const dimensions = presets[aliases[preset] ?? preset]
  if (!Array.isArray(dimensions)) throw Error('Unknown resolution preset')
  const [w, h] = dimensions
  if (w * height !== h * width) throw Error('Resolution does not match the composition aspect ratio')
  return w / width
}
export function checkVariables(input, options) {
  const { spec } = resolveEntry(input, options)
  for (const [key, value] of Object.entries(options.props ?? {})) {
    if (!Object.hasOwn(spec.defaultProps, key) && !Object.hasOwn(spec.schema?.properties ?? {}, key))
      throw Error('Undeclared variable ' + key)
    const original = spec.defaultProps[key]
    if (
      original != null &&
      (typeof value !== typeof original || Array.isArray(value) !== Array.isArray(original))
    )
      throw Error('Variable type differs from default for ' + key)
  }
}
function destination(dir) {
  if (!dir || fs.existsSync(dir)) throw Error('Choose a new output directory')
  fs.mkdirSync(path.dirname(path.resolve(dir)), { recursive: true })
  fs.mkdirSync(dir)
}
export async function snapshots(input, dir, options, v, engine) {
  if (v.isolate) throw Error('Use one isolated still per timestamp')
  if (v.at && (v.frames || v.range)) throw Error('Choose --at or --frames and --range')
  let times
  if (v.at) {
    times = v.at.split(',').map((x) => (x.trim() ? Number(x) : NaN))
    if (!times.length || times.length > 1000 || times.some((t) => !Number.isFinite(t) || t < 0))
      throw Error('Invalid timestamps')
  } else {
    const count = integer(v.frames ?? 5, 1, 1000, 'snapshot count')
    const { duration, fps } = await render(
      input,
      'inspect',
      null,
      { ...options, compat: 'native', start: 0, end: undefined },
      engine
    )
    const [start, end] = v.range ? v.range.split(',').map(Number) : [0, duration]
    if (!(start >= 0 && end > start && end <= duration)) throw Error('Invalid snapshot range')
    times = Array.from({ length: count }, (_, i) => start + (i * (end - start)) / count)
    if (!v['no-end']) times.push(Math.max(start, end - 1 / fps))
  }
  destination(dir)
  const files = []
  for (const time of [...new Set(times)]) {
    const out = path.join(dir, 'at-' + time + 's.png')
    const result = await render(input, 'still', out, { ...options, time, alpha: true }, engine)
    files.push({ time, file: out, backend: result.backend })
  }
  return { count: files.length, files }
}
export async function batch(input, dir, options, v, engine) {
  if (v.isolate || v.hls || v.outputFormat === 'png-sequence' || !formats.includes(v.outputFormat))
    throw Error('Batch expects a supported video format')
  const src = JSON.parse(fs.readFileSync(v.batch, 'utf8')),
    rows = Array.isArray(src) ? src : src.rows
  if (
    !Array.isArray(rows) ||
    !rows.length ||
    rows.length > 10000 ||
    rows.some((r) => !r || typeof r !== 'object' || Array.isArray(r))
  )
    throw Error('Expected an array of variable objects')
  const limit = integer(v['batch-concurrency'] ?? 1, 1, 32, 'batch concurrency')
  destination(dir)
  const results = []
  let cursor = 0,
    halted = false
  async function step() {
    while (!halted && cursor < rows.length) {
      const i = cursor++,
        row = rows[i]
      const out = path.join(dir, 'row-' + String(i + 1).padStart(4, '0') + '.' + v.outputFormat)
      const props = {
        ...options.props,
        ...(row.variables && typeof row.variables === 'object' ? row.variables : row)
      }
      try {
        if (v['strict-variables']) checkVariables(input, { ...options, props })
        const data = await render(input, 'render', out, { ...options, props }, engine)
        results[i] = { ok: true, index: i, file: out, count: data.count }
      } catch (e) {
        if (options.signal.aborted) throw e
        results[i] = { ok: false, index: i, error: e.message }
        if (v['batch-fail-fast']) halted = true
      }
    }
  }
  await Promise.all(Array.from({ length: Math.min(rows.length, limit) }, step))
  const failed = results.filter((r) => !r.ok).length
  return { results, failed, skipped: rows.length - results.length }
}

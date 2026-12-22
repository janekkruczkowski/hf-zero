import fs from 'node:fs'
import { compile } from './compile.mjs'
import { replay } from './jobs.mjs'
import { selectEngine } from './engine.mjs'
import { resolveEntry } from './registry.mjs'
import { editedHTML } from './edit.mjs'
import { paragraph } from './typography.mjs'
import { color } from './color.mjs'

const linear = Array.from({ length: 256 }, (_, i) =>
  i <= 10 ? i / 3294.6 : ((i / 255 + 0.055) / 1.055) ** 2.4
)
const luma = (r, g, b) => 0.2126 * linear[r] + 0.7152 * linear[g] + 0.0722 * linear[b]
const ratio = (a, b) => (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05)
const rnd = (x) => Math.round(x * 100) / 100
const clamp = (v, lo, hi) => Math.max(lo, Math.min(v, hi))
function textBox({ layer: o, matrix: m, alpha }) {
  const [a, b, c, d, e, f] = m
  const [t, r, , l] = o.padding || [0, 0, 0, 0]
  const available = o.width - l - r
  const p = paragraph(o, available)
  const align = o.textAlign === 'start' && o.direction === 'rtl' ? 'right' : o.textAlign
  const x =
    l + (align === 'center' ? (available - p.width) / 2 : align === 'right' ? available - p.width : 0)
  const y = t
  const xs = [],
    ys = []
  for (const u of [x, x + p.width])
    for (const v of [y, y + p.height]) {
      xs.push(a * u + c * v + e)
      ys.push(b * u + d * v + f)
    }
  const left = Math.min(...xs),
    top = Math.min(...ys),
    right = Math.max(...xs),
    bottom = Math.max(...ys)
  return {
    id: o.editId,
    layer: o,
    left,
    right,
    top,
    bottom,
    width: right - left,
    height: bottom - top,
    alpha,
    axisAligned: a > 0 && d > 0 && Math.abs(b) + Math.abs(c) < 1e-5,
    sx: a,
    sy: d
  }
}
function contrast(box, pixels, width, height) {
  const fg = color(box.layer.color)
  const alpha = ((fg >>> 24) / 255) * box.alpha
  const scores = [],
    dark = [],
    light = []
  // Sample the matching rendered underlay, including gradients and images.
  // Use the low percentile to catch locally unreadable words.
  for (let i = 0; i < 5; i++)
    for (let j = 0; j < 3; j++) {
      const x = clamp(Math.floor(box.left + (box.width * (i + 0.5)) / 5), 0, width - 1)
      const y = clamp(Math.floor(box.top + (box.height * (j + 0.5)) / 3), 0, height - 1)
      const k = (y * width + x) * 4
      const bg = [...pixels.subarray(k, k + 3)],
        brightness = luma(...bg)
      const mix = (v) =>
        ratio(luma(...bg.map((c, i) => Math.round(v[i] * alpha + c * (1 - alpha)))), brightness)
      scores.push(mix([fg & 255, (fg >>> 8) & 255, (fg >>> 16) & 255]))
      light.push(mix([255, 255, 255]))
      dark.push(mix([0, 0, 0]))
    }
  const low = (a) => a.sort((x, y) => x - y)[1]
  const white = low(light),
    black = low(dark)
  return {
    ratio: low(scores),
    best: Math.max(white, black),
    color: white > black ? '#ffffff' : '#000000'
  }
}
function editsForBounds(box, width, height, margin) {
  const left = width * margin,
    top = height * margin
  const usableW = width - 2 * left,
    usableH = height - 2 * top
  const values = {}
  if (!box.axisAligned) return values
  const factor = Math.min(1, usableW / box.width, usableH / box.height)
  if (factor < 1) values['font-size'] = Math.max(1, Math.floor(box.layer.fontSize * factor))
  const dx = clamp(box.left, left, width - left - box.width * factor) - box.left
  const dy = clamp(box.top, top, height - top - box.height * factor) - box.top
  if (Math.abs(dx) > 0.01) values.left = rnd(box.layer.left + dx / box.sx)
  if (Math.abs(dy) > 0.01) values.top = rnd(box.layer.top + dy / box.sy)
  return values
}
function sampling(meta, options) {
  if (options.times)
    return options.times.filter((t) => Number.isFinite(t) && t >= 0 && t < meta.duration).slice(0, 32)
  const frames = new Set([0, Math.floor(meta.count / 2), Math.floor(meta.count * 0.88)])
  for (const clip of meta.tracks.slice(1)) {
    if (!clip.text && !clip.clip) continue
    const t = (clip.start + Math.min(meta.duration, clip.end)) / 2
    if (t >= 0 && t < meta.duration) frames.add(Math.min(meta.count - 1, Math.floor(t * meta.fps)))
    if (frames.size >= 12) break
  }
  return [...frames].sort((a, b) => a - b).map((n) => n / meta.fps)
}
export async function auditProject(input, options = {}, engine = selectEngine(options)) {
  const opts = {
    ...options,
    editable: true,
    angle: 0,
    samples: 1,
    alpha: false,
    start: 0,
    end: undefined,
    recorder: undefined,
    concurrency: 1
  }
  if (opts.browser) throw Error('Layout repair requires the native layout engine')
  const meta = await compile(input, opts.fps, null, opts)
  const { width, height, duration, fps, id } = meta
  const times = sampling(meta, options)
  const editable = new Set(meta.tracks.map((t) => t.id).filter(Boolean))
  const issues = new Map(),
    frames = []
  const margin = options.safeMargin ?? 0.05
  if (!times.length || margin < 0 || margin > 0.3) throw Error('Invalid audit range or safe margin')
  function issue(kind, node, message, time, patch = {}, severity = 1, detail = {}) {
    const key = kind + '|' + node
    const value = { kind, id: node, message, time: rnd(time), severity, ...detail }
    if (editable.has(node) && Object.keys(patch).length) value.patch = patch
    if ((issues.get(key)?.severity ?? -1) < severity) issues.set(key, value)
  }
  for (const track of meta.tracks.slice(1)) {
    if (!track.id || track.hidden) continue
    if (track.start >= duration || track.end <= track.start)
      issue(
        'timing',
        track.id,
        'Clip has no visible interval',
        0,
        { start: rnd(Math.max(0, duration - 1)), duration: rnd(Math.min(duration, 1)) },
        4
      )
    else if (Number.isFinite(track.end) && track.end > duration + 1e-5)
      issue('overrun', track.id, 'Clip ends outside the composition', track.start, {
        duration: duration - track.start
      })
  }
  await meta.close()
  for (const time of times) {
    const layers = []
    const scene = await compile(input, fps, time, {
      ...opts,
      skipText: true,
      onLayer: (entry) => layers.push(entry)
    })
    const blocks = []
    for await (const buf of replay(scene, engine, opts)) blocks.push(buf)
    const pixels = Buffer.concat(blocks)
    const boxes = layers
      .filter(({ layer, alpha }) => layer.textContent?.trim() && alpha >= 0.8 && layer.fontSize > 0)
      .map(textBox)
    const regions = []
    for (const box of boxes) {
      const o = box.layer
      if (box.width <= 0 || box.height <= 0) continue
      const bounds = [box.left, box.top, box.width, box.height].map(rnd)
      regions.push({ id: box.id, bounds })
      if (
        box.left < width * margin - 1 ||
        box.right > width * (1 - margin) + 1 ||
        box.top < height * margin - 1 ||
        box.bottom > height * (1 - margin) + 1
      ) {
        const off = box.left < 0 || box.top < 0 || box.right > width || box.bottom > height
        issue(
          'bounds',
          box.id,
          off ? 'Text extends beyond the frame' : 'Text crosses the safe margin',
          time,
          editsForBounds(box, width, height, margin),
          off ? 4 : 1,
          { bounds }
        )
      }
      if (box.right <= 0 || box.left >= width || box.bottom <= 0 || box.top >= height) continue
      const c = contrast(box, pixels, width, height)
      const minimum =
        o.fontSize >= 24 || (o.fontSize >= 18.66 && (o.fontWeight === 'bold' || +o.fontWeight >= 700))
          ? 3
          : 4.5
      if (c.ratio < minimum)
        issue(
          'contrast',
          box.id,
          'Text contrast ' + rnd(c.ratio) + ' below ' + minimum,
          time,
          c.best > c.ratio + 0.25 ? { color: c.color } : {},
          Math.ceil(minimum - c.ratio) + 1,
          { bounds, ratio: rnd(c.ratio), minimum }
        )
    }
    for (let i = 0; i < boxes.length; i++)
      for (let j = i + 1; j < boxes.length; j++) {
        const a = boxes[i],
          b = boxes[j]
        if (!a.id || !b.id || a.id === b.id) continue
        const w = Math.min(a.right, b.right) - Math.max(a.left, b.left),
          h = Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top)
        if (w <= 0 || h <= 0 || w * h < 0.16 * Math.min(a.width * a.height, b.width * b.height)) continue
        let offset = a.bottom + 4 - b.top
        if (b.bottom + offset > height * (1 - margin)) offset = a.top - 4 - b.bottom
        const patch =
          b.axisAligned && b.top + offset >= height * margin
            ? { top: rnd(b.layer.top + offset / b.sy) }
            : {}
        issue('overlap', b.id, 'Text overlaps ' + a.id, time, patch, 3, { other: a.id })
      }
    frames.push({ time: rnd(time), text: regions })
  }
  const list = [...issues.values()]
  return {
    id,
    width,
    height,
    duration,
    fps,
    frames,
    issues: list,
    score: list.reduce((s, x) => s + x.severity, 0),
    method: 'sampled native geometry and rendered underlays'
  }
}
export async function repairProject(input, out, options = {}, engine = selectEngine(options)) {
  if (out && fs.existsSync(out)) throw Error('Repair destination already exists')
  let edits = structuredClone(options.edits || {})
  const before = await auditProject(input, { ...options, edits }, engine)
  let current = before
  const passes = []
  for (let i = 0; i < Math.min(5, options.passes ?? 3); i++) {
    const proposed = structuredClone(edits)
    const fixable = current.issues.filter((issue) => issue.patch)
    if (!fixable.length) break
    for (const item of fixable) {
      const old = Object.hasOwn(proposed, item.id) ? proposed[item.id] : {}
      Object.defineProperty(proposed, item.id, {
        value: { ...old, ...item.patch },
        enumerable: true,
        writable: true,
        configurable: true
      })
    }
    const test = await auditProject(input, { ...options, edits: proposed }, engine)
    if (test.score >= current.score) break
    edits = proposed
    current = test
    passes.push({ pass: i + 1, score: test.score, remaining: test.issues.length })
  }
  const entry = resolveEntry(input, options).spec.src
  const text = editedHTML(fs.readFileSync(entry, 'utf8'), edits)
  if (out) fs.writeFileSync(out, text, { flag: 'wx' })
  return { before, after: current, edits, passes, changed: current.score < before.score, output: out }
}

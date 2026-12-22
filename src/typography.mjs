import { createCanvas } from '@napi-rs/canvas'
import { openSync } from 'fontkit'
import { fontPlan } from './fonts.mjs'
import { length, split } from './styles.mjs'
import { cssColor } from './color.mjs'
import { gradient } from './paint.mjs'
const ctx = createCanvas(1, 1).getContext('2d')
// Node identity persists across CSS reflow, while its transient paint object
// is copied per frame. Keep a few intrinsic and constrained layouts per node.
const paragraphs = new WeakMap()
const fonts = new Map(),
  metrics = new Map()
const graphemes = new Intl.Segmenter('und', { granularity: 'grapheme' })
const words = new Intl.Segmenter('und', { granularity: 'word' })
const segments = (s, segmenter) => Array.from(segmenter.segment(s), (v) => v.segment)
export function fontMetrics(file, text, size = 16) {
  if (!(size > 0 && Number.isFinite(size))) throw Error('Invalid font size')
  if (!fonts.has(file)) {
    if (fonts.size > 64) fonts.clear()
    fonts.set(file, openSync(file))
  }
  const face = fonts.get(file)
  const font = face.fonts?.[0] ?? face
  const factor = size / font.unitsPerEm
  const shape = font.layout(String(text))
  return {
    family: font.familyName,
    unitsPerEm: font.unitsPerEm,
    ascent: font.ascent * factor,
    descent: -font.descent * factor,
    lineGap: font.lineGap * factor,
    advance: shape.advanceWidth * factor,
    glyphs: shape.glyphs.map((g, i) => ({
      id: g.id,
      advance: shape.positions[i].xAdvance * factor,
      dx: shape.positions[i].xOffset * factor,
      dy: shape.positions[i].yOffset * factor
    }))
  }
}
function setup(c, o) {
  const plan = fontPlan(o)
  c.font = plan.css
  c.textBaseline = 'alphabetic'
  c.textAlign = 'left'
  c.direction = o.direction === 'rtl' ? 'rtl' : 'ltr'
  c.letterSpacing = (o.letterSpacing || 0) + 'px'
  c.wordSpacing = (o.wordSpacing || 0) + 'px'
  return plan
}
// Chrome resolves fallback by character coverage before shaping. Some
// canvas shapers instead synthesize missing letters from combining accents.
function splitRuns(c, text, plan) {
  if (!plan.fallback || c.direction !== 'ltr' || !/[\u0100-\u017f]/u.test(text)) return
  const original = plan.css
  const runs = []
  for (const { segment } of graphemes.segment(text)) {
    const code = segment.charCodeAt(0)
    const font =
      code >= 256 && code <= 383 && segment.length === 1 && !plan.coverage.has(code)
        ? plan.fallback
        : original
    if (runs.at(-1)?.font === font) runs.at(-1).text += segment
    else runs.push({ font, text: segment })
  }
  let x = 0
  try {
    for (const run of runs) {
      c.font = run.font
      run.x = x
      x += c.measureText(run.text).width
    }
  } finally {
    c.font = original
  }
  return { runs, width: x }
}
function dimensions(c, s, plan) {
  const key = [c.font, c.direction, c.letterSpacing, c.wordSpacing, s].join('\0')
  let info = metrics.get(key)
  if (!info) {
    const m = c.measureText(s)
    const split = splitRuns(c, s, plan)
    info = {
      runs: split?.runs,
      width: split?.width ?? m.width,
      ascent: m.fontBoundingBoxAscent || m.actualBoundingBoxAscent,
      descent: m.fontBoundingBoxDescent || m.actualBoundingBoxDescent,
      left: m.actualBoundingBoxLeft,
      right: m.actualBoundingBoxRight
    }
    if (metrics.size >= 8192) metrics.clear()
    metrics.set(key, info)
  }
  return info
}
function lineHeight(o) {
  const h = o.lineHeight
  if (!h || h === 'normal') return 1.2 * o.fontSize
  return /^\d*\.?\d+$/.test(h) ? +h * o.fontSize : length(h, o.fontSize, o.fontSize)
}
export function paragraph(o, width = Infinity) {
  const owner = o.layoutKey
  let cache, key
  if (owner && typeof owner === 'object' && o.textContent?.length <= 4096) {
    cache = paragraphs.get(owner)
    if (!cache) paragraphs.set(owner, (cache = new Map()))
    key = JSON.stringify([
      o.textContent,
      width,
      o.fontFamily,
      o.fontWeight,
      o.fontStyle,
      o.fontSize,
      o.lineHeight,
      o.direction,
      o.letterSpacing,
      o.wordSpacing,
      o.whiteSpace,
      o.textTransform,
      o.wordBreak,
      o.overflowWrap,
      o.lineClamp,
      o.customFonts,
      process.env.HFZ_FONT_PROFILE
    ])
    if (cache.has(key)) return cache.get(key)
  }
  const plan = setup(ctx, o)
  const sample = dimensions(ctx, 'Hg', plan)
  const normal = !o.lineHeight || o.lineHeight === 'normal'
  const lh = !plan.fallback
    ? lineHeight(o)
    : normal
      ? sample.ascent + sample.descent
      : Math.floor(lineHeight(o) * 64) / 64
  const text = String(o.textContent ?? '')
  const space = o.whiteSpace || 'normal'
  const wrap = space !== 'pre' && space !== 'nowrap' && Number.isFinite(width)
  const preserve = /^(pre|pre-wrap|break-spaces)$/.test(space)
  let value = preserve
    ? text
    : space === 'pre-line'
      ? text.replace(/[\t ]+/g, ' ')
      : text.trim().replace(/\s+/gu, ' ')
  if (o.textTransform === 'uppercase') value = value.toUpperCase()
  if (o.textTransform === 'lowercase') value = value.toLowerCase()
  if (o.textTransform === 'capitalize')
    value = value.replace(/(^|\s)(\p{L})/gu, (_, s, ch) => s + ch.toUpperCase())
  const lines = []
  function append(str) {
    const line = preserve ? str : str.trim()
    lines.push({ text: line, ...dimensions(ctx, line, plan) })
  }
  const widthOf = (s) => dimensions(ctx, s, plan).width
  for (const raw of value.replace(/\r\n?/g, '\n').split('\n')) {
    if (!wrap || widthOf(raw) <= width) {
      append(raw)
      continue
    }
    const tokens = segments(raw, o.wordBreak === 'break-all' ? graphemes : words)
    let line = ''
    for (const word of tokens) {
      if (line && widthOf(line + word) > width) {
        append(line)
        line = ''
      }
      if (!preserve && !line && !word.trim()) continue
      if (
        widthOf(word) > width &&
        (['anywhere', 'break-word'].includes(o.overflowWrap) || o.wordBreak === 'break-word')
      ) {
        for (const letter of segments(word, graphemes)) {
          if (line && widthOf(line + letter) > width) {
            append(line)
            line = ''
          }
          line += letter
        }
      } else line += word
    }
    if (line || !raw) append(line)
  }
  if (o.lineClamp && lines.length > o.lineClamp) {
    lines.length = o.lineClamp
    const parts = segments(lines.pop().text, graphemes)
    while (parts.length && widthOf(parts.join('') + '…') > width) parts.pop()
    append(parts.join('') + '…')
  }
  // Resolve integer font ascent and half-leading separately. Keep the
  // fractional line advance for layout rather than rounding every box.
  const baseline =
    plan.fallback && !normal
      ? Math.floor(o.fontSize * plan.ascent) + Math.floor((lh - sample.ascent - sample.descent) / 2)
      : Math.round((lh + sample.ascent - sample.descent) / 2)
  const result = {
    font: plan.css,
    snapLines: !!plan.fallback,
    lines,
    lineHeight: lh,
    baseline,
    width: Math.max(0, ...lines.map((x) => x.width)),
    height: lh * lines.length
  }
  if (cache) {
    if (cache.size >= 6) cache.delete(cache.keys().next().value)
    cache.set(key, result)
  }
  return result
}
export function measureText(text, options = {}) {
  const opts = { fontSize: 16, fontFamily: 'Helvetica', ...options, textContent: text }
  const p = paragraph(opts, options.width ?? Infinity)
  return {
    width: p.width,
    height: p.height,
    baseline: p.baseline,
    lineHeight: p.lineHeight,
    lines: p.lines.map((x) => x.text)
  }
}
export function paintText(o, texture, draw) {
  if (!o.textContent || o.fontSize <= 0) return
  const [pt, pr, pb, pl] = o.padding || [0, 0, 0, 0]
  const boxWidth = Math.max(0, o.width - pl - pr)
  const p = paragraph(o, boxWidth)
  const freeHeight = o.height - pt - pb - p.height
  const shift =
    o.textVertical === 'center'
      ? freeHeight / 2
      : ['end', 'flex-end'].includes(o.textVertical)
        ? freeHeight
        : 0
  const align =
    { start: o.direction === 'rtl' ? 'right' : 'left', end: o.direction === 'rtl' ? 'left' : 'right' }[
      o.textAlign
    ] || o.textAlign
  const shadows =
    o.textShadow && o.textShadow !== 'none'
      ? split(o.textShadow)
          .reverse()
          .map((v) => {
            const tokens = split(v, ' ')
            const sizes = tokens.filter((t) => /^[-+.\d]/.test(t)).map((t) => length(t))
            const color = tokens.filter((t) => !/^[-+.\d]/.test(t)).join(' ') || o.color
            if (sizes.length < 2 || sizes.length > 3) throw Error('Invalid text-shadow ' + v)
            return { dx: sizes[0], dy: sizes[1], blur: sizes[2] || 0, color: cssColor(color) }
          })
      : []
  const pad = Math.ceil(
    Math.max(
      3,
      o.fontSize * 0.35,
      ...shadows.map((s) => Math.max(Math.abs(s.dx), Math.abs(s.dy)) + s.blur * 2)
    )
  )
  for (const [i, line] of p.lines.entries()) {
    if (!line.text.trim()) continue
    const w = Math.ceil(Math.max(line.width, line.right) + 2 * pad),
      h = Math.ceil(Math.max(p.lineHeight, o.fontSize * 1.35) + 2 * pad)
    const offset =
      align === 'center' ? (boxWidth - line.width) / 2 : align === 'right' ? boxWidth - line.width : 0
    const key = JSON.stringify([
      'glyph',
      p.font,
      o.fontFamily,
      o.fontSize,
      o.fontWeight,
      o.fontStyle,
      o.letterSpacing,
      o.wordSpacing,
      o.direction,
      o.color,
      o.textGradient,
      o.textDecoration,
      o.textStroke,
      p.baseline,
      shadows,
      line.text
    ])
    const id = texture(key, w, h, (c) => {
      setup(c, o)
      const y = pad + p.baseline
      function drawLine(x, y, stroke = false) {
        const method = stroke ? 'strokeText' : 'fillText'
        if (!line.runs) return c[method](line.text, x, y)
        const original = c.font
        for (const run of line.runs) {
          c.font = run.font
          c[method](run.text, x + run.x, y)
        }
        c.font = original
      }
      c.fillStyle = cssColor(o.color)
      for (const shadow of shadows) {
        c.save()
        c.shadowBlur = shadow.blur
        c.shadowColor = shadow.color
        c.shadowOffsetX = shadow.dx + w * 2
        c.shadowOffsetY = shadow.dy
        drawLine(pad - w * 2, y)
        c.restore()
      }
      if (o.textStroke) {
        const [width, ...rest] = split(o.textStroke, ' ')
        c.lineWidth = length(width)
        c.strokeStyle = cssColor(rest.join(' ') || o.color)
        drawLine(pad, y, true)
      }
      if (o.textGradient) {
        c.save()
        c.translate(pad, pad)
        gradient(c, o.textGradient, Math.max(1, line.width), p.lineHeight, false)
        drawLine(0, y - pad)
        c.restore()
      } else drawLine(pad, y)
      for (const decoration of ['underline', 'line-through', 'overline']) {
        if (o.textDecoration?.includes(decoration)) {
          const dy = { underline: 0.1, 'line-through': -0.32, overline: -0.85 }[decoration] * o.fontSize
          c.fillRect(pad, y + dy, line.width, Math.max(1, o.fontSize * 0.06))
        }
      }
    })
    const advance = i * p.lineHeight
    draw(pl + offset - pad, pt + shift + (p.snapLines ? Math.round(advance) : advance) - pad, w, h, id)
  }
}

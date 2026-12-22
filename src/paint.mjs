// Static paints are cached once as RGBA textures and transformed by the native engine.
export function gradient(context, css, w, h, fill = true) {
  const match = css.match(/^(linear|radial|conic)-gradient\((.*)\)$/s)
  if (!match) throw Error('Invalid gradient ' + css)
  const args = split(match[2])
  let brush
  let dimension = 1
  if (match[1] === 'linear') {
    const diagonal = (Math.atan2(h, w) * 180) / Math.PI
    const angles = {
      'to top': 0,
      'to right': 90,
      'to bottom': 180,
      'to left': 270,
      'to top right': diagonal,
      'to right top': diagonal,
      'to bottom right': 180 - diagonal,
      'to right bottom': 180 - diagonal,
      'to bottom left': 180 + diagonal,
      'to left bottom': 180 + diagonal,
      'to top left': 360 - diagonal,
      'to left top': 360 - diagonal
    }
    let angle = 180
    if (args[0] in angles) angle = angles[args.shift()]
    else if (args[0].endsWith('deg')) angle = parseFloat(args.shift())
    else if (args[0].endsWith('turn')) angle = parseFloat(args.shift()) * 360
    else if (args[0].endsWith('rad')) angle = (parseFloat(args.shift()) * 180) / Math.PI
    const dx = Math.sin((angle * Math.PI) / 180),
      dy = -Math.cos((angle * Math.PI) / 180)
    const r = (w * Math.abs(dx) + h * Math.abs(dy)) / 2
    dimension = 2 * r
    brush = context.createLinearGradient(w / 2 - dx * r, h / 2 - dy * r, w / 2 + dx * r, h / 2 + dy * r)
  } else if (match[1] === 'conic') {
    let angle = 0,
      x = w / 2,
      y = h / 2
    if (/^(from|at)\s/.test(args[0])) {
      const value = args.shift()
      const start = value.match(/from\s+([-+.\d]+)(deg|turn|rad)/)
      if (start) angle = +start[1] * { deg: Math.PI / 180, turn: 2 * Math.PI, rad: 1 }[start[2]]
      const at = value.match(/at\s+([^\s]+)\s+([^\s]+)/)
      if (at) {
        x = length(at[1], w)
        y = length(at[2], h)
      }
    }
    brush = context.createConicGradient(angle - Math.PI / 2, x, y)
  } else {
    let x = w / 2,
      y = h / 2
    const position = args[0].match(/^(?:circle )?at ([\d.]+)% ([\d.]+)%$/)
    if (position) {
      args.shift()
      x = (w * Number(position[1])) / 100
      y = (h * Number(position[2])) / 100
    } else if (args[0] === 'circle') args.shift()
    dimension = Math.hypot(Math.max(x, w - x), Math.max(y, h - y))
    brush = context.createRadialGradient(x, y, 0, x, y, dimension)
  }
  if (args.length < 2) throw Error('At least two color stops are required')
  const stops = args.flatMap((s) => {
    const parts = split(s, ' ')
    const color = parts.shift()
    if (!parts.length) return [{ color }]
    return parts.map((value) => {
      const pos = value.endsWith('deg')
        ? parseFloat(value) / 360
        : value.endsWith('turn')
          ? parseFloat(value)
          : length(value, dimension) / dimension
      return { color, p: Math.max(0, Math.min(1, pos)) }
    })
  })
  stops[0].p ??= 0
  stops.at(-1).p ??= 1
  let prior = 0
  for (let i = 1; i < stops.length; i++) {
    if (stops[i].p === undefined) continue
    stops[i].p = Math.max(stops[prior].p, stops[i].p)
    for (let j = prior + 1; j < i; j++)
      stops[j].p = stops[prior].p + ((stops[i].p - stops[prior].p) * (j - prior)) / (i - prior)
    prior = i
  }
  for (const s of stops) brush.addColorStop(s.p, cssColor(s.color))
  context.fillStyle = brush
  if (fill) context.fillRect(0, 0, w, h)
  return brush
}

import { split, length } from './styles.mjs'
import { cssColor } from './color.mjs'
function shadowStack(value, defaultColor) {
  if (!value || value === 'none') return []
  const stack = split(value)
  if (stack.length > 64) throw Error('Too many shadows')
  return stack.reverse().map((layer) => {
    const tokens = split(layer, ' ')
    const inset = tokens.includes('inset')
    const lengths = [],
      colors = []
    for (const part of tokens) {
      if (part === 'inset') continue
      if (/^[-+.\d]|^calc\(/.test(part)) lengths.push(length(part))
      else colors.push(part)
    }
    const [dx, dy, blur = 0, spread = 0] = lengths
    if (lengths.length < 2 || lengths.length > 4 || colors.length > 1 || blur < 0)
      throw Error('Invalid box shadow ' + layer)
    return { inset, dx, dy, blur, spread, color: cssColor(colors[0] ?? defaultColor) }
  })
}
export function shadows(o, texture, draw, inset) {
  const { width: w, height: h, borderRadius: r } = o
  if (w <= 0 || h <= 0) return
  for (const shadow of shadowStack(o.boxShadow, o.color).filter((s) => s.inset === inset)) {
    const { dx, dy, blur, spread, color } = shadow
    const pad = Math.ceil(2 * blur + Math.abs(spread) + Math.max(Math.abs(dx), Math.abs(dy))) + 3
    const sw = Math.ceil(w + 2 * pad),
      sh = Math.ceil(h + 2 * pad)
    const id = texture(JSON.stringify(['shadow', w, h, r, shadow]), sw, sh, (c) => {
      const rect = (p) => {
        c.beginPath()
        if (w + 2 * p > 0 && h + 2 * p > 0)
          c.roundRect(pad - p, pad - p, w + 2 * p, h + 2 * p, Math.max(0, r + p))
      }
      if (inset) {
        rect(0)
        c.clip()
      }
      // Shift the caster out of the texture. Only its shadow lands inside,
      // preserving translucent colours and negative spread.
      c.shadowColor = color
      c.shadowBlur = blur
      c.shadowOffsetX = dx + sw * 3
      c.shadowOffsetY = dy
      c.save()
      c.translate(-sw * 3, 0)
      rect(inset ? -spread : spread)
      if (inset) c.rect(-pad, -pad, sw + 2 * pad, sh + 2 * pad)
      c.fill('evenodd')
      c.restore()
      if (!inset) {
        c.shadowColor = 'transparent'
        c.globalCompositeOperation = 'destination-out'
        rect(0)
        c.fill()
      }
    })
    draw(-pad, -pad, sw, sh, id)
  }
}
export function border(o, texture, draw) {
  if (!o.border && !o.borderWidth && !o.borderStyle) return
  const t = split(o.border || '', ' ')
  const style = o.borderStyle ?? t.find((v) => /^(none|solid|dashed|dotted|double|hidden)$/.test(v))
  if (!style || style === 'none' || style === 'hidden') return
  const value = o.borderWidth ?? t.find((v) => /^[\d.]/.test(v))
  const size = length(value ?? '3px')
  const color = cssColor(o.borderColor ?? t.find((v) => v !== style && v !== value) ?? o.color)
  const { width: w, height: h, borderRadius: r } = o
  if (w <= 0 || h <= 0 || size <= 0) return
  const id = texture(
    JSON.stringify(['stroke', style, size, color, w, h, r]),
    Math.ceil(w),
    Math.ceil(h),
    (c) => {
      c.strokeStyle = color
      c.lineWidth = style === 'double' ? size / 3 : size
      if (style === 'dashed') c.setLineDash([3 * size, 2 * size])
      if (style === 'dotted') {
        c.setLineDash([0, 2 * size])
        c.lineCap = 'round'
      }
      for (const inset of style === 'double' ? [size / 6, (5 * size) / 6] : [size / 2]) {
        c.beginPath()
        c.roundRect(
          inset,
          inset,
          Math.max(0, w - inset * 2),
          Math.max(0, h - inset * 2),
          Math.max(0, r - inset)
        )
        c.stroke()
      }
    }
  )
  draw(0, 0, w, h, id)
}

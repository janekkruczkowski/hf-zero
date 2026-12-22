import { Path2D } from '@napi-rs/canvas'
import { length, lengths, split } from './styles.mjs'
import { gradient } from './paint.mjs'

function position(val, extent) {
  return (
    { left: 0, top: 0, center: extent / 2, right: extent, bottom: extent }[val] ?? length(val, extent)
  )
}
function center(raw, w, h) {
  let [x = 'center', y = 'center'] = split(raw ?? '', ' ')
  if (['top', 'bottom'].includes(x) || ['left', 'right'].includes(y)) [x, y] = [y, x]
  return [position(x, w), position(y, h)]
}

export function shape(css, w, h) {
  const m = /^(circle|inset|ellipse|path|polygon)\((.*)\)$/s.exec(css)
  if (!m) throw Error('Unsupported clip-path. Choose --compat browser for ' + css)
  if (m[1] === 'inset') {
    const [sides, round = '0'] = m[2].split(/\s+round\s+/)
    const [t, r, b, l] = lengths(sides).map((v, i) => length(v, i % 2 ? w : h))
    const width = Math.max(0, w - l - r),
      height = Math.max(0, h - t - b)
    const radii = lengths(round).map((x) => Math.max(0, length(x, Math.min(width, height))))
    if (radii.every((x) => x === radii[0])) return { x: l, y: t, w: width, h: height, r: radii[0] }
    return {
      paint(c) {
        c.fillStyle = 'white'
        c.beginPath()
        c.roundRect(l, t, width, height, radii)
        c.fill()
      }
    }
  }
  if (m[1] === 'circle' || m[1] === 'ellipse') {
    const [, raw = '', at] = /^(.*?)(?:\s*\bat\s+(.+))?$/.exec(m[2])
    const [x, y] = center(at, w, h)
    const [a = 'closest-side', b = 'closest-side'] = split(raw, ' ')
    const nearX = Math.min(Math.abs(x), Math.abs(w - x)),
      nearY = Math.min(Math.abs(y), Math.abs(h - y))
    const farX = Math.max(Math.abs(x), Math.abs(w - x)),
      farY = Math.max(Math.abs(y), Math.abs(h - y))
    const axis = (v, near, far, size) =>
      v === 'closest-side' ? near : v === 'farthest-side' ? far : length(v, size)
    if (m[1] === 'circle') {
      const r = axis(a, Math.min(nearX, nearY), Math.max(farX, farY), Math.hypot(w, h) / Math.SQRT2)
      return { x: x - r, y: y - r, w: 2 * r, h: 2 * r, r }
    }
    const rx = axis(a, nearX, farX, w),
      ry = axis(b, nearY, farY, h)
    return {
      paint(c) {
        c.fillStyle = 'white'
        c.beginPath()
        c.ellipse(x, y, rx, ry, 0, 0, 2 * Math.PI)
        c.fill()
      }
    }
  }
  const args = split(m[2])
  const rule = ['evenodd', 'nonzero'].includes(args[0]) ? args.shift() : 'nonzero'
  return {
    paint(c) {
      c.fillStyle = 'white'
      if (m[1] === 'polygon') {
        if (args.length < 3) throw Error('A clip polygon needs three points')
        c.beginPath()
        for (const arg of args) {
          const [px, py] = split(arg, ' ')
          c.lineTo(length(px, w), length(py, h))
        }
        c.closePath()
        c.fill(rule)
      } else {
        const raw = args.join(',').match(/^(['"])(.+)\1$/)?.[2]
        if (!raw) throw Error('Expected quoted SVG path')
        c.fill(new Path2D(raw), rule)
      }
    }
  }
}

// Analytic shapes stay on the HFZ1 path. For complex paths reuse one
// texture per layer, including GSAP clip-path morphs and animated masks.
export function makeMaskPainter(texture, draw, multiply, translate, emit) {
  const stored = new WeakMap()
  return (m, o) => {
    const { width: w, height: h, clipPath, maskImage } = o
    for (const [text, token, kind] of [
      [clipPath, o.maskKeys.clip, 'shape'],
      [maskImage, o.maskKeys.image, 'gradient']
    ]) {
      if (!text || text === 'none') continue
      emit(7)
      if (w > 0 && h > 0) {
        const value = kind === 'shape' ? shape(text, w, h) : { paint: (c) => gradient(c, text, w, h) }
        if (value.paint) {
          const width = Math.ceil(w),
            height = Math.ceil(h)
          const prior = stored.get(token)
          const sameSize = prior && prior.width === width && prior.height === height
          const key = sameSize ? prior.key : {}
          const update = !!sameSize && (prior.text !== text || w !== prior.w || h !== prior.h)
          const id = texture(key, width, height, value.paint, update)
          stored.set(token, { key, width, height, text, w, h })
          draw(m, w, h, 0, 0, id)
        } else if (value.w > 0 && value.h > 0)
          draw(multiply(m, translate(value.x, value.y)), value.w, value.h, value.r, 0xffffffff)
      }
      emit(8, 18, 255)
    }
  }
}

export function drawFitted(ctx, image, w, h, size, position, repeat) {
  let width = image.width,
    height = image.height
  if (['cover', 'contain', 'scale-down'].includes(size)) {
    const scale =
      size === 'cover'
        ? Math.max(w / width, h / height)
        : Math.min(w / width, h / height, size === 'scale-down' ? 1 : Infinity)
    width *= scale
    height *= scale
  } else if (size === 'fill') {
    width = w
    height = h
  } else if (size && size !== 'auto' && size !== 'none') {
    const [x, y = 'auto'] = split(size, ' ')
    if (x !== 'auto') width = length(x, w)
    if (y !== 'auto') height = length(y, h)
    if (x === 'auto' && y !== 'auto') width = (image.width * height) / image.height
    if (y === 'auto' && x !== 'auto') height = (image.height * width) / image.width
  }
  if (!(width > 0 && height > 0)) return
  const [x, y] = center(position, w - width, h - height)
  const rx = repeat === 'repeat' || repeat === 'repeat-x',
    ry = repeat === 'repeat' || repeat === 'repeat-y'
  if (!rx && !ry) {
    ctx.drawImage(image, x, y, width, height)
    return
  }
  if ((rx ? 1 + w / width : 1) * (ry ? 1 + h / height : 1) > 65536)
    throw Error('Too many background tiles')
  const start = (v, n) => v - Math.ceil(v / n) * n
  for (let yy = ry ? start(y, height) : y; yy < h; yy += height) {
    for (let xx = rx ? start(x, width) : x; xx < w; xx += width) {
      ctx.drawImage(image, xx, yy, width, height)
      if (!rx) break
    }
    if (!ry) break
  }
}

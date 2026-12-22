import { createElement } from 'react'
import { parsePath } from './paths.mjs'
const tau = Math.PI * 2
function shape(path, width, height) {
  if (![width, height].every((v) => Number.isFinite(v) && v > 0) || /NaN|Infinity/.test(path))
    throw Error('Invalid shape dimensions')
  return {
    path,
    width,
    height,
    instructions: parsePath(path),
    transformOrigin: [width / 2 + 'px', height / 2 + 'px'].join(' ')
  }
}
const distance = ([x, y], [a, b]) => Math.hypot(x - a, y - b)
function towards(a, b, r, round) {
  const l = distance(a, b)
  if (!l) return a
  const f = Math.min(0.5, r ? r / l : (round ?? 0) / 2)
  return [a[0] + (b[0] - a[0]) * f, a[1] + (b[1] - a[1]) * f]
}
function polygon(points, w, h, o) {
  const n = points.length
  const d =
    points
      .map((p, i) => {
        const start = i ? 'L' : 'M'
        if (!o.cornerRadius && !o.edgeRoundness) return start + p
        const a = towards(p, points[(i + n - 1) % n], o.cornerRadius, o.edgeRoundness)
        const b = towards(p, points[(i + 1) % n], o.cornerRadius, o.edgeRoundness)
        return start + a + 'Q' + p + ' ' + b
      })
      .join('') + 'Z'
  return shape(d, w, h)
}
function oriented(points, w, h, o) {
  const dir = o.direction ?? 'right'
  const map = {
    right: (x, y) => [x, y],
    left: (x, y) => [w - x, y],
    down: (x, y) => [h - y, x],
    up: (x, y) => [y, w - x]
  }
  if (!Object.hasOwn(map, dir)) throw Error('Invalid direction')
  const swap = dir === 'up' || dir === 'down'
  return polygon(
    points.map((p) => map[dir](...p)),
    swap ? h : w,
    swap ? w : h,
    o
  )
}
export function makeRect(o) {
  const { width: w, height: h } = o
  return polygon(
    [
      [0, 0],
      [w, 0],
      [w, h],
      [0, h]
    ],
    w,
    h,
    o
  )
}
export function makeEllipse({ rx, ry, radiusX = rx, radiusY = ry }) {
  const x = radiusX,
    y = radiusY,
    a = 'A' + x + ' ' + y + ' 0 1 0 '
  return shape('M' + 2 * x + ' ' + y + a + '0 ' + y + a + 2 * x + ' ' + y + 'Z', 2 * x, 2 * y)
}
export const makeCircle = ({ radius }) => makeEllipse({ rx: radius, ry: radius })
function radial(o, star) {
  const r = o.outerRadius ?? o.radius,
    n = o.points * (star ? 2 : 1)
  if (!Number.isSafeInteger(n) || n < 3 || n > 100000) throw Error('Invalid polygon')
  return polygon(
    Array.from({ length: n }, (_, i) => {
      const a = (i * tau) / n,
        dist = star && i % 2 ? o.innerRadius : r
      return [r + dist * Math.sin(a), r - dist * Math.cos(a)]
    }),
    2 * r,
    2 * r,
    o
  )
}
export const makeStar = (o) => radial(o, true)
export const makePolygon = (o) => radial(o, false)
export function makeTriangle(o) {
  const w = (o.length * Math.sqrt(3)) / 2,
    h = o.length
  return oriented(
    [
      [0, 0],
      [w, h / 2],
      [0, h]
    ],
    w,
    h,
    { direction: 'up', ...o }
  )
}
export function makeArrow(o = {}) {
  const { length: w = 100, headWidth: h = 60, headLength: a = 30, shaftWidth: b = 20 } = o
  const y = (h - b) / 2,
    z = (h + b) / 2
  return oriented(
    [
      [0, y],
      [w - a, y],
      [w - a, 0],
      [w, h / 2],
      [w - a, h],
      [w - a, z],
      [0, z]
    ],
    w,
    h,
    o
  )
}
export function makePie({
  radius: r,
  progress: p,
  closePath = true,
  counterClockwise = false,
  rotation = 0
}) {
  if (!Number.isFinite(p) || p < 0 || p > 1) throw Error('Invalid pie progress')
  const point = (f) => [
    r + r * Math.sin(tau * (f + rotation / 360)),
    r - r * Math.cos(tau * (f + rotation / 360))
  ]
  const dir = counterClockwise ? -1 : 1
  const arc = 'A' + r + ' ' + r + ' 0 0 ' + Number(!counterClockwise) + ' '
  return shape(
    'M' +
      point(0) +
      arc +
      point((dir * p) / 2) +
      arc +
      point(dir * p) +
      (closePath ? 'L' + [r, r] + 'Z' : ''),
    r * 2,
    r * 2
  )
}
export function makeSpark({ width: w, height: h, ...o }) {
  const mid = [w / 2, h / 2],
    radius = 1 - Math.min(1, o.edgeRoundness ?? 0.8)
  const tip = (x, y) => [w / 2 + x * w * radius, h / 2 + y * h * radius]
  return shape(
    'M' +
      [mid[0], 0] +
      'Q' +
      tip(0.5, -0.5) +
      ' ' +
      [w, mid[1]] +
      'Q' +
      tip(0.5, 0.5) +
      ' ' +
      [mid[0], h] +
      'Q' +
      tip(-0.5, 0.5) +
      ' ' +
      [0, mid[1]] +
      'Q' +
      tip(-0.5, -0.5) +
      ' ' +
      [mid[0], 0] +
      'Z',
    w,
    h
  )
}
export function makeHeart({
  height: h,
  aspectRatio = 1.1,
  depthAdjustment = 0,
  bottomRoundnessAdjustment = 0
}) {
  const w = h * aspectRatio,
    b = 0.76 + bottomRoundnessAdjustment
  const v = (x, y) => [x * w, y * h].join(' ') + ' '
  return shape(
    'M' +
      v(0.5, 1) +
      'C' +
      v(0.46, b + 0.14) +
      v(0, b - 0.26) +
      v(0, 0.28) +
      'C' +
      v(0, 0) +
      v(0.32, -0.13) +
      v(0.5, 0.16 + depthAdjustment) +
      'C' +
      v(0.68, -0.13) +
      v(1, 0) +
      v(1, 0.28) +
      'C' +
      v(1, b - 0.26) +
      v(0.54, b + 0.14) +
      v(0.5, 1) +
      'Z',
    w,
    h
  )
}
export function makeCallout(o = {}) {
  const {
    width = 120,
    height = 72,
    pointerLength: l = 12,
    pointerBaseWidth: b = 18,
    pointerPosition: p = 0.5,
    pointerDirection: dir = 'down'
  } = o
  const swap = dir === 'down' || dir === 'up',
    w = swap ? height : width,
    h = swap ? width : height
  const y = Math.min(h - b / 2, Math.max(b / 2, h * p))
  return oriented(
    [
      [0, 0],
      [w, 0],
      [w, y - b / 2],
      [w + l, y],
      [w, y + b / 2],
      [w, h],
      [0, h]
    ],
    w + l,
    h,
    { ...o, direction: dir }
  )
}
function component(make) {
  return ({ style, fill, stroke, strokeWidth, ...props }) => {
    const { width, height, path } = make(props)
    return createElement(
      'svg',
      { width, height, viewBox: '0 0 ' + width + ' ' + height, style },
      createElement('path', { d: path, fill, stroke, strokeWidth })
    )
  }
}
export const Arrow = component(makeArrow),
  Callout = component(makeCallout),
  Circle = component(makeCircle),
  Ellipse = component(makeEllipse),
  Heart = component(makeHeart),
  Pie = component(makePie),
  Polygon = component(makePolygon),
  Rect = component(makeRect),
  Spark = component(makeSpark),
  Star = component(makeStar),
  Triangle = component(makeTriangle)

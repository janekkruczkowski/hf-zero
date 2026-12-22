import Path from 'svg-path-commander'
import { bezierTools, splitCubicSegment, pathToString } from 'svg-path-commander/util'
import { interpolatePath as morph } from 'd3-interpolate-path'
import { interval } from './tween.mjs'

const geometry = new Map()
function command(d) {
  if (typeof d !== 'string' || !d.trim()) throw Error('Empty SVG path')
  if (!geometry.has(d)) {
    if (geometry.size >= 128) geometry.delete(geometry.keys().next().value)
    geometry.set(d, new Path(d, { round: 8 }))
  }
  return geometry.get(d)
}
export const getLength = (d) => command(d).getTotalLength()
export const getPointAtLength = (d, l) => command(d).getPointAtLength(l)
export const getInstructionIndexAtLength = (d, l) => command(d).getPropertiesAtLength(l).index
export function getTangentAtLength(d, l) {
  const length = getLength(d)
  if (!length) return null
  return command(d).getPropertiesAtLength(Math.max(Math.min(length * 1e-7, 1e-5), Math.min(length, l)))
    .tangent
}
export function getBoundingBox(d) {
  const { x: x1, y: y1, x2, y2, width, height } = command(d).getBBox()
  return { x1, y1, x2, y2, width, height, viewBox: [x1, y1, width, height].join(' ') }
}
export function extendViewBox(box, scale) {
  const [x, y, w, h] = box.trim().split(/[ ,]+/).map(Number)
  if (![x, y, w, h, scale].every(Number.isFinite) || scale <= 0) throw Error('Invalid SVG view box')
  return [x + (w * (1 - scale)) / 2, y + (h * (1 - scale)) / 2, w * scale, h * scale].join(' ')
}
export function evolvePath(progress, d) {
  const len = getLength(d)
  return { strokeDasharray: [len, len].join(' '), strokeDashoffset: len * (1 - progress) }
}
export const reversePath = (d) => new Path(d, { round: 8 }).reverse().toString()
export const normalizePath = (d) => pathToString(Path.normalizePath(d), 8)
export const getSubpaths = (d) =>
  Path.splitPath(Path.normalizePath(d)).map((seg) => pathToString(seg, 8))
export const translatePath = (d, x, y) =>
  new Path(d, { round: 8 }).transform({ translate: [x, y] }).toString()
export const scalePath = (d, x, y = x) =>
  new Path(d, { round: 8 }).transform({ scale: [x, y], origin: [0, 0] }).toString()
export function centerPath(d, { x = 0, y = 0 } = {}) {
  const { cx, cy } = command(d).getBBox()
  return translatePath(d, x - cx, y - cy)
}
export function resetPath(d) {
  const { x, y } = command(d).getBBox()
  return translatePath(d, -x, -y)
}
export const interpolatePath = (value, first, second) => morph(first, second)(value)
export function interpolatePaths(value, range, paths, options) {
  const { i, t, identity } = interval(value, range, paths, options)
  if (identity) throw Error('Identity extrapolation cannot produce a path')
  return interpolatePath(t, paths[i], paths[i + 1])
}
const names = {
  M: 'x y',
  L: 'x y',
  H: 'x',
  V: 'y',
  C: 'cp1x cp1y cp2x cp2y x y',
  Q: 'cpx cpy x y',
  S: 'cpx cpy x y',
  T: 'x y',
  A: 'rx ry xAxisRotation largeArcFlag sweepFlag x y',
  Z: ''
}
function fields(type) {
  const upper = type.toUpperCase()
  if (!Object.hasOwn(names, upper)) throw Error('Unknown path instruction')
  return names[upper]
    .split(' ')
    .filter(Boolean)
    .map((key) => (type === upper || key.startsWith('r') ? key : key.replace(/([xy])$/, 'd$1')))
}
function unpack([type, ...values]) {
  const step = { type }
  fields(type).forEach((key, i) => {
    step[key] = key.endsWith('Flag') ? !!values[i] : values[i]
  })
  return step
}
export const parsePath = (d) => Path.parsePathString(d).map(unpack)
export const serializeInstructions = (steps) =>
  pathToString(
    steps.map((s) => [s.type, ...fields(s.type).map((k) => Number(s[k]))]),
    8
  )
export const reduceInstructions = (steps) => Path.pathToCurve(serializeInstructions(steps)).map(unpack)
export function warpPath(d, transform) {
  const result = Path.pathToCurve(d)
  for (const s of result)
    for (let i = 1; i < s.length; i += 2) {
      const p = transform({ x: s[i], y: s[i + 1] })
      if (![p.x, p.y].every(Number.isFinite)) throw Error('Invalid path warp point')
      s[i] = p.x
      s[i + 1] = p.y
    }
  return pathToString(result, 8)
}
export function cutPath(d, length) {
  if (!Number.isFinite(length) || length < 0) throw Error('Invalid path length')
  if (length >= getLength(d)) return d
  const result = []
  let x = 0,
    y = 0
  for (const s of Path.pathToCurve(d)) {
    if (s[0] === 'M') {
      result.push(s)
      x = s[1]
      y = s[2]
      continue
    }
    if (length === 0) break
    const curve = [x, y, ...s.slice(1)]
    const size = bezierTools.getBezierLength(curve)
    if (size > length) {
      const t = bezierTools.getTAtBezierLength(curve, length)
      result.push(['C', ...splitCubicSegment(...curve, t)[0].slice(2)])
      break
    }
    result.push(s)
    length -= size
    x = s[5]
    y = s[6]
  }
  return pathToString(result, 8)
}

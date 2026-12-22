// Stateless curves and spring response, also used by the browser SDK.
const linear = (x) => x
const clamp = (x) => Math.min(1, Math.max(0, x))
const reverse = (fn) => (t) => 1 - fn(1 - t)
function bezier(x1, y1, x2, y2) {
  if (![x1, y1, x2, y2].every(Number.isFinite) || Math.min(x1, x2) < 0 || Math.max(x1, x2) > 1)
    throw Error('Invalid Bezier controls')
  const cubic = (t, a, b) => t * (3 * (1 - t) * ((1 - t) * a + t * b) + t * t)
  return (x) => {
    if (x <= 0 || x >= 1) return x
    let lo = 0,
      hi = 1
    for (let i = 0; i < 32; i++) {
      const t = (lo + hi) / 2
      if (cubic(t, x1, x2) < x) lo = t
      else hi = t
    }
    return cubic((lo + hi) / 2, y1, y2)
  }
}
function bounce(t) {
  const a = 2.75
  if (t < 1 / a) return 7.5625 * t * t
  if (t < 2 / a) return 7.5625 * (t - 1.5 / a) ** 2 + 0.75
  if (t < 2.5 / a) return 7.5625 * (t - 2.25 / a) ** 2 + 0.9375
  return 7.5625 * (t - 2.625 / a) ** 2 + 0.984375
}
export const Easing = Object.freeze({
  linear,
  bezier,
  bounce,
  ease: bezier(0.42, 0, 1, 1),
  step0: (t) => +(t > 0),
  step1: (t) => +(t >= 1),
  quad: (t) => t * t,
  cubic: (t) => t * t * t,
  poly: (p) => (t) => t ** p,
  sin: (t) => 1 - Math.cos((Math.PI * t) / 2),
  circle: (t) => 1 - Math.sqrt(1 - t * t),
  exp: (t) => (t === 0 ? 0 : 2 ** (10 * (t - 1))),
  back:
    (a = 1.70158) =>
    (t) =>
      t * t * ((a + 1) * t - a),
  elastic:
    (n = 1) =>
    (t) =>
      1 - (1 - t) ** 3 * Math.cos(2 * Math.PI * t * n),
  in: (fn) => fn,
  out: reverse,
  inOut: (fn) => (t) => (t < 0.5 ? fn(2 * t) * 0.5 : 1 - fn(2 - 2 * t) * 0.5)
})
export function interval(value, range, output, options = {}) {
  if (
    !Number.isFinite(value) ||
    range.length !== output.length ||
    range.length < 2 ||
    range.some((v, i) => !Number.isFinite(v) || (i > 0 && v <= range[i - 1]))
  )
    throw Error('Invalid interpolation range')
  const min = range[0],
    max = range.at(-1)
  if (value < min || value > max) {
    const mode = (value < min ? options.extrapolateLeft : options.extrapolateRight) ?? 'extend'
    if (mode === 'identity') return { identity: true }
    if (mode === 'clamp') value = Math.max(min, Math.min(max, value))
    else if (mode === 'wrap') value = min + ((((value - min) % (max - min)) + (max - min)) % (max - min))
    else if (mode !== 'extend') throw Error('Unknown extrapolation mode')
  }
  let i = 0
  while (i + 2 < range.length && value > range[i + 1]) i++
  return { i, t: (options.easing ?? linear)((value - range[i]) / (range[i + 1] - range[i])) }
}
export function interpolate(value, range, output, options) {
  const { i, t, identity } = interval(value, range, output, options)
  if (identity) return value
  if (!output.every(Number.isFinite)) throw Error('Invalid numeric output')
  return output[i] * (1 - t) + output[i + 1] * t
}
// Solve m x'' + c x' + k (x - 1) = 0 directly at playback time.
// The overdamped case has two distinct real roots.
function oscillator(fps, config = {}) {
  const { mass = 1, damping = 10, stiffness = 100, velocity = 0 } = config
  if (
    ![fps, mass, damping, stiffness, velocity].every(Number.isFinite) ||
    fps <= 0 ||
    mass <= 0 ||
    damping < 0 ||
    stiffness <= 0
  )
    throw Error('Invalid spring')
  const a = damping / (2 * mass),
    natural = stiffness / mass
  const d = natural - a * a,
    b = Math.sqrt(Math.abs(d))
  let response
  if (Math.abs(d) < 1e-10 * natural) response = (t) => 1 - Math.exp(-a * t) * (1 + (a - velocity) * t)
  else if (d > 0)
    response = (t) => 1 - Math.exp(-a * t) * (Math.cos(b * t) + ((a - velocity) / b) * Math.sin(b * t))
  else {
    const slow = -natural / (a + b),
      fast = -a - b,
      k = (-velocity - fast) / (slow - fast)
    response = (t) => 1 - k * Math.exp(slow * t) - (1 - k) * Math.exp(fast * t)
  }
  return (frame) => (frame <= 0 ? 0 : response(frame / fps))
}
const durations = new Map()
export function measureSpring({ fps, config = {}, threshold = 0.005 }) {
  if (!(threshold > 0 && threshold < 1)) throw Error('Invalid spring threshold')
  const response = oscillator(fps, config)
  if (config.damping === 0) return Infinity
  const key = JSON.stringify([fps, config, threshold])
  if (durations.has(key)) return durations.get(key)
  const window = Math.ceil(
    Math.max(0.5, Math.PI * Math.sqrt((config.mass ?? 1) / (config.stiffness ?? 100))) * fps
  )
  let last = 0
  for (let frame = 1; frame <= 1000000; frame++) {
    if (Math.abs(response(frame) - 1) > threshold) last = frame
    if (frame - last >= window) {
      if (durations.size > 1024) durations.clear()
      durations.set(key, last + 1)
      return last + 1
    }
  }
  return Infinity
}
export function spring({
  fps,
  frame,
  config = {},
  from = 0,
  to = 1,
  delay = 0,
  reverse = false,
  durationInFrames,
  durationRestThreshold
}) {
  if (![frame, delay, from, to].every(Number.isFinite)) throw Error('Invalid spring time or range')
  const sample = oscillator(fps, config)
  let t = frame - delay
  if (reverse || durationInFrames != null) {
    const real = measureSpring({ fps, config, threshold: durationRestThreshold })
    const duration = durationInFrames ?? real
    if (!Number.isFinite(duration) || duration <= 0 || !Number.isFinite(real))
      throw Error('Spring duration must be finite and positive')
    if (reverse) t = duration - t
    if (t >= duration) return to
    t = (t * real) / duration
  }
  const pos = sample(t)
  return from + (to - from) * (config.overshootClamping ? clamp(pos) : pos)
}
export function sequence(seed) {
  let state = 2166136261
  for (const c of String(seed)) state = Math.imul(state ^ c.codePointAt(0), 16777619)
  return () => {
    state = (state + 0x9e3779b9) | 0
    let x = Math.imul(state ^ (state >>> 16), 0x21f0aaad)
    x = Math.imul(x ^ (x >>> 15), 0x735a2d97)
    return ((x ^ (x >>> 15)) >>> 0) / 4294967296
  }
}
export const random = (seed) => sequence(seed)()

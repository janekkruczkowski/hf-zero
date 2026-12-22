import { Easing } from './tween.mjs'
import { split, camel, length } from './styles.mjs'
import { transform } from './geometry.mjs'
import { interpolateColors } from './color.mjs'

const times = /^[-+]?(?:\d*\.)?\d+m?s$/
const milliseconds = (v) =>
  typeof v === 'number' ? v : parseFloat(v) * (String(v).endsWith('ms') ? 1 : 1000)
const directions = ['normal', 'reverse', 'alternate', 'alternate-reverse']
const fills = ['none', 'forwards', 'backwards', 'both']
const curves = {
  ease: [0.25, 0.1, 0.25, 1],
  'ease-in': [0.42, 0, 1, 1],
  'ease-out': [0, 0, 0.58, 1],
  'ease-in-out': [0.42, 0, 0.58, 1]
}
const numeric = /^-?(?:\d*\.)?\d+(?:e[+-]?\d+)?/i
function easing(name) {
  if (!name || name === 'linear') return (v) => v
  if (Object.hasOwn(curves, name)) return Easing.bezier(...curves[name])
  if (name.startsWith('cubic-bezier(')) {
    const c = split(name.slice(13, -1)).map(Number)
    if (c.length !== 4 || !c.every(Number.isFinite)) throw Error('Invalid cubic-bezier')
    return Easing.bezier(...c)
  }
  if (name === 'step-start' || name === 'step-end') name = 'steps(1,' + name.slice(5) + ')'
  if (name.startsWith('steps(')) {
    const [n, at] = split(name.slice(6, -1))
    if (!Number.isSafeInteger(+n) || +n < 1) throw Error('Invalid animation steps')
    return (t) => Math.min(1, (Math.floor(t * n) + Number(at === 'start' || at === 'jump-start')) / n)
  }
  throw Error('Unsupported keyframe easing ' + name)
}
function interpolateValue(name, a, b, t) {
  if (a === b || t === 0) return a
  if (t === 1) return b
  if (/color|background$/i.test(name)) return interpolateColors(t, [0, 1], [a, b], 'rgb')
  let left = String(a),
    right = String(b)
  if (name === 'transform') {
    const identity = (ref) =>
      ref.replace(
        /([a-zA-Z]+)\(([^)]+)\)/g,
        (_, fn, raw) => fn + '(' + raw.replace(/-?\d*\.?\d+/g, fn.startsWith('scale') ? '1' : '0') + ')'
      )
    if (left === 'none') left = identity(right)
    if (right === 'none') right = identity(left)
  }
  const numbers = /-?(?:\d*\.)?\d+(?:e[+-]?\d+)?/gi
  const x = left.match(numbers)?.map(Number),
    y = right.match(numbers)?.map(Number)
  if (
    x &&
    y &&
    x.length === y.length &&
    left.replace(numbers, '').replace(/\s/g, '') === right.replace(numbers, '').replace(/\s/g, '')
  ) {
    let i = 0
    return left.replace(numbers, () => {
      const n = x[i] + (y[i] - x[i]) * t
      i++
      return String(Math.round(n * 1e7) / 1e7)
    })
  }
  if (numeric.test(left) && numeric.test(right) && (parseFloat(left) === 0 || parseFloat(right) === 0)) {
    return (
      String((1 - t) * parseFloat(left) + t * parseFloat(right)) +
      (parseFloat(left) === 0 ? right : left).replace(numeric, '')
    )
  }
  return t < 0.5 ? a : b
}
function framesOf(input) {
  if (!Array.isArray(input)) {
    const count = Math.max(2, ...Object.values(input).map((v) => (Array.isArray(v) ? v.length : 1)))
    const result = Array.from({ length: count }, () => ({}))
    for (const [key, value] of Object.entries(input)) {
      const values = Array.isArray(value) ? value : [value]
      values.forEach((v, i) => {
        result[values.length === 1 ? count - 1 : Math.round((i * (count - 1)) / (values.length - 1))][
          key
        ] = v
      })
    }
    input = result
  }
  if (!input.length) return []
  const frames = input.map((v) => ({ ...v }))
  if (frames.length === 1) frames.unshift({ offset: 0 })
  frames[0].offset ??= 0
  frames.at(-1).offset ??= 1
  let lo = 0
  for (let i = 1; i < frames.length; i++) {
    const current = frames[i].offset
    if (current == null) continue
    if (!(frames[lo].offset >= 0 && frames[lo].offset <= current && current <= 1))
      throw Error('Invalid keyframe offset')
    for (let k = lo + 1; k < i; k++)
      frames[k].offset = frames[lo].offset + ((current - frames[lo].offset) * (k - lo)) / (i - lo)
    lo = i
  }
  return frames
}
function make(input, timing, css = false) {
  const frames = framesOf(input)
  const fields = new Set(frames.flatMap((frame) => Object.keys(frame)))
  for (const key of ['offset', 'easing', 'animationTimingFunction', 'composite']) fields.delete(key)
  const tracks = []
  for (const prop of fields) {
    const stops = frames
      .filter((frame) => frame[prop] != null)
      .map((frame) => ({
        offset: frame.offset,
        value: frame[prop],
        ease: easing(frame.easing ?? frame.animationTimingFunction ?? (css ? timing.easing : null))
      }))
    if (stops[0].offset > 0) stops.unshift({ offset: 0, ease: easing(css ? timing.easing : null) })
    if (stops.at(-1).offset < 1) stops.push({ offset: 1 })
    tracks.push({ prop: camel(prop), stops })
  }
  const duration = milliseconds(timing.duration ?? 0),
    delay = milliseconds(timing.delay ?? 0)
  const iterations = timing.iterations === 'infinite' ? Infinity : Number(timing.iterations ?? 1)
  if (!Number.isFinite(duration) || duration < 0 || !Number.isFinite(delay) || !(iterations > 0))
    throw Error('Invalid keyframe timing')
  const direction = timing.direction ?? 'normal',
    fill = timing.fill ?? 'none',
    ease = easing(css ? null : timing.easing)
  return function sample(now, o, node) {
    const time = now - delay
    if (time < 0 && !['both', 'backwards'].includes(fill)) return
    const ended = duration === 0 || time >= duration * iterations
    if (ended && !['both', 'forwards'].includes(fill)) return
    const q = ended ? iterations : Math.max(0, time / duration)
    const iteration = ended ? Math.max(0, Math.ceil(q) - 1) : Math.floor(q)
    const reversed =
      direction === 'reverse' ||
      (direction === 'alternate' && iteration % 2 === 1) ||
      (direction === 'alternate-reverse' && iteration % 2 === 0)
    const p = ease(reversed ? 1 - (q - iteration) : q - iteration)
    for (const { prop, stops } of tracks) {
      const key = prop === 'background' ? 'backgroundColor' : prop
      let i = 1
      while (i < stops.length - 1 && stops[i].offset <= p) i++
      const from = stops[i - 1],
        to = stops[i]
      const base = key === 'transform' ? (node.style.transform ?? 'none') : o[key]
      const normal = (v) =>
        v ??
        (typeof base === 'number' && !['opacity', 'scale', 'rotation', 'x', 'y'].includes(key)
          ? base + 'px'
          : base)
      const t = to.offset === from.offset ? 1 : from.ease((p - from.offset) / (to.offset - from.offset))
      const value = interpolateValue(key, normal(from.value), normal(to.value), t)
      if (key === 'transform') {
        Object.assign(o, {
          x: 0,
          y: 0,
          scaleX: 1,
          scaleY: 1,
          scale: 1,
          rotation: 0,
          skewX: 0,
          skewY: 0,
          matrix: null
        })
        transform(o, value)
      } else if (key === 'rotate') o.rotation = parseFloat(value)
      else if (typeof o[key] === 'number')
        o[key] = length(
          value,
          key === 'opacity'
            ? 1
            : ['top', 'height', 'y'].includes(key)
              ? node.parent?.o.height
              : node.parent?.o.width
        )
      else o[key] = value
    }
  }
}
function shorthand(text) {
  const opt = {}
  for (const token of split(text, ' ')) {
    if (times.test(token)) opt[opt.duration == null ? 'duration' : 'delay'] = token
    else if (token === 'infinite' || /^\d*\.?\d+$/.test(token)) opt.iterations = token
    else if (directions.includes(token)) opt.direction = token
    else if (fills.includes(token)) opt.fill = token
    else if (token === 'paused' || token === 'running') opt.playState = token
    else if (
      /^(linear|ease(-in|-out|-in-out)?|step-start|step-end|cubic-bezier\(.+\)|steps\(.+\))$/.test(token)
    )
      opt.easing = token
    else opt.name = token
  }
  return opt
}
export function cssAnimations(style, definitions) {
  if (!style.animation && !style.animationName) return []
  const base = style.animation
    ? split(style.animation).map(shorthand)
    : split(style.animationName).map((name) => ({ name }))
  return base.flatMap((opt, i) => {
    for (const [field, key] of Object.entries({
      name: 'Name',
      duration: 'Duration',
      delay: 'Delay',
      iterations: 'IterationCount',
      direction: 'Direction',
      fill: 'FillMode',
      easing: 'TimingFunction',
      playState: 'PlayState'
    })) {
      if (style['animation' + key]) {
        const list = split(style['animation' + key])
        opt[field] = list[i % list.length]
      }
    }
    if (!opt.name || opt.name === 'none') return []
    const frames = definitions.get(opt.name)
    if (!frames) throw Error('Unknown @keyframes ' + opt.name)
    const apply = make(frames, { easing: 'ease', ...opt }, true)
    return [(t, o, n) => apply(opt.playState === 'paused' ? 0 : t * 1000, o, n)]
  })
}
export function webAnimation(input, options, clock) {
  const timing = typeof options === 'number' ? { duration: options } : { ...options }
  let effect = make(input, timing),
    state = 'running',
    start = clock(),
    hold = null,
    rate = 1
  const api = {
    get currentTime() {
      return hold ?? (clock() - start) * rate
    },
    set currentTime(t) {
      if (state === 'paused' || rate === 0) hold = Number(t)
      else {
        start = clock() - Number(t) / rate
        hold = null
      }
    },
    get playState() {
      return state
    },
    get playbackRate() {
      return rate
    },
    set playbackRate(v) {
      const t = api.currentTime
      rate = Number(v)
      api.currentTime = t
    },
    get ready() {
      return Promise.resolve(api)
    },
    effect: {
      getKeyframes: () => framesOf(input),
      getTiming: () => ({ ...timing }),
      setKeyframes(v) {
        input = v
        effect = make(input, timing)
      },
      updateTiming(v) {
        Object.assign(timing, v)
        effect = make(input, timing)
      }
    },
    play() {
      const t = api.currentTime
      state = 'running'
      api.currentTime = t
    },
    pause() {
      hold = api.currentTime
      state = 'paused'
    },
    reverse() {
      api.playbackRate = -rate
      api.play()
    },
    cancel() {
      state = 'idle'
      hold = 0
    },
    finish() {
      hold = milliseconds(timing.duration) * (timing.iterations ?? 1) + milliseconds(timing.delay ?? 0)
      state = 'finished'
    },
    apply(o, n) {
      if (state !== 'idle') effect(api.currentTime, o, n)
    }
  }
  return api
}

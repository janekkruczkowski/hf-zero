import { interpolate, formatRgb, parse, converter } from 'culori'

const modes = new Map(
  Object.entries({
    rgb: 'rgb',
    srgb: 'rgb',
    linear: 'lrgb',
    'srgb-linear': 'lrgb',
    'linear-rgb': 'lrgb',
    linearrgb: 'lrgb',
    lrgb: 'lrgb',
    hsl: 'hsl',
    oklch: 'oklch',
    oklab: 'oklab'
  })
)
const cache = new Map()
const rgb = converter('rgb')
export function color(value) {
  if (typeof value !== 'string') throw Error('Invalid color ' + value)
  if (cache.has(value)) return cache.get(value)
  const c = rgb(parse(value.trim()))
  if (!c) throw Error('Invalid color ' + value)
  if (cache.size > 4096) cache.clear()
  const b = (n) => Math.min(255, Math.max(0, Math.round(255 * n)))
  const out = (b(c.r) | (b(c.g) << 8) | (b(c.b) << 16) | (b(c.alpha ?? 1) << 24)) >>> 0
  cache.set(value, out)
  return out
}
export function cssColor(value) {
  const n = color(value)
  return (
    'rgba(' +
    (n & 255) +
    ',' +
    ((n >>> 8) & 255) +
    ',' +
    ((n >>> 16) & 255) +
    ',' +
    (n >>> 24) / 255 +
    ')'
  )
}
export function interpolateColors(input, range, colors, options) {
  options ??= 'rgb'
  const requested =
    typeof options === 'string' ? options : (options.colorSpace ?? options.space ?? 'rgb')
  const mode = modes.get(requested.toLowerCase())
  if (!mode) throw Error('Unknown color space ' + requested)
  if (
    !Number.isFinite(input) ||
    range.length !== colors.length ||
    range.length < 2 ||
    range.some((v, i) => !Number.isFinite(v) || (i > 0 && v <= range[i - 1]))
  )
    throw Error('Invalid color range')
  const k = range.findIndex((v) => v >= input)
  const i = k === -1 ? range.length - 2 : Math.max(0, k - 1)
  const t = Math.max(0, Math.min(1, (input - range[i]) / (range[i + 1] - range[i])))
  const pair = colors.slice(i, i + 2).map((c) => {
    const parsed = parse(c)
    if (!parsed) throw Error('Invalid color ' + c)
    return parsed
  })
  return formatRgb(interpolate(pair, mode)(t))
}

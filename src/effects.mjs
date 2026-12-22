export const modes =
  'normal multiply screen overlay darken lighten color-dodge color-burn hard-light soft-light difference exclusion hue saturation color luminosity plus-lighter destination-out destination-in'.split(
    ' '
  )

export function weights(values, sum = 65536) {
  const total = values.reduce((a, b) => a + b, 0)
  const ints = values.map((x) => Math.floor((x / total) * sum))
  ints[ints.length >> 1] += sum - ints.reduce((a, b) => a + b, 0)
  return ints
}
const id = [1, 0, 0, 0, 0, 0, 1, 0, 0, 0, 0, 0, 1, 0, 0, 0, 0, 0, 1, 0]
function matrix(name, t) {
  const m = id.slice()
  const l = [0.2126, 0.7152, 0.0722]
  const sepia = [0.393, 0.769, 0.189, 0.349, 0.686, 0.168, 0.272, 0.534, 0.131]
  const sin = [-0.213, -0.715, 0.928, 0.143, 0.14, -0.283, -0.787, 0.715, 0.072]
  if (name === 'opacity') {
    m[18] = t
    return m
  }
  for (let r = 0; r < 3; r++) {
    const i = r * 5
    if (name === 'brightness') m[i + r] = t
    else if (name === 'contrast') {
      m[i + r] = t
      m[i + 4] = 0.5 * (1 - t)
    } else if (name === 'invert') {
      m[i + r] = 1 - 2 * t
      m[i + 4] = t
    } else
      for (let c = 0; c < 3; c++) {
        const d = +(c === r)
        if (name === 'sepia') m[i + c] = d * (1 - t) + sepia[r * 3 + c] * t
        else if (name === 'saturate' || name === 'grayscale') {
          const q = name === 'saturate' ? t : 1 - t
          m[i + c] = d * q + l[c] * (1 - q)
        } else if (name === 'hue-rotate')
          m[i + c] =
            l[c] +
            Math.cos((t * Math.PI) / 180) * (d - l[c]) +
            Math.sin((t * Math.PI) / 180) * sin[r * 3 + c]
        else throw Error('Unknown filter ' + name)
      }
  }
  return m
}
export function filters(css, emit) {
  if (!css || css === 'none') return
  const rest = css.replace(/([a-z-]+)\(\s*(-?[.\d]+)(%|px|deg)?\s*\)/g, (_, name, s, unit) => {
    const x = Number(s) / (unit === '%' ? 100 : 1)
    if (!Number.isFinite(x)) throw Error('Invalid filter')
    if (name === 'blur') {
      if (x < 0 || x > 42) throw Error('Blur supports 0..42px')
      if (x > 0) {
        const r = Math.ceil(x * 3)
        emit(
          9,
          r,
          ...weights(Array.from({ length: 2 * r + 1 }, (_, i) => Math.exp(-0.5 * ((i - r) / x) ** 2)))
        )
      }
    } else emit(10, ...matrix(name, x).map((v) => Math.round(v * 65536)))
    return ''
  })
  if (rest.trim()) throw Error('Unsupported filter ' + rest)
}
export function shutter(samples, angle, filter) {
  if (!Number.isInteger(samples) || samples < 1 || samples > 64 || !(angle >= 0 && angle <= 360))
    throw Error('Invalid shutter settings')
  if (!['box', 'tent', 'cosine'].includes(filter)) throw Error('Invalid shutter filter')
  const offsets = Array.from(
    { length: angle ? samples : 1 },
    (_, i) => (i + 0.5) / (angle ? samples : 1) - 0.5
  )
  const w = weights(
    offsets.map((x) =>
      filter === 'tent' ? 1 - 2 * Math.abs(x) : filter === 'cosine' ? Math.cos(Math.PI * x) : 1
    )
  )
  return offsets.map((x, i) => ({ time: (x * angle) / 360, weight: w[i] }))
}

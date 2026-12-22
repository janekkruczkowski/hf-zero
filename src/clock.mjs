import { profiles } from './profiles.mjs'
const cache = new Map()
export function clockProfile(fps, sampleRate = 48000) {
  if (
    !(
      Number.isFinite(fps) &&
      fps > 0 &&
      fps <= 240 &&
      Number.isSafeInteger(sampleRate) &&
      sampleRate > 0
    )
  )
    throw Error('Invalid time base')
  const key = fps + '@' + sampleRate
  if (cache.has(key)) return cache.get(key)
  let profile
  for (const [r, [n, d]] of Object.entries(profiles.clocks[sampleRate] || {})) {
    const [a, b = 1] = r.split('/').map(Number)
    if (fps === a / b) {
      profile = Object.freeze({ fps: r, sampleRate, n, d })
      break
    }
  }
  if (cache.size >= 256) cache.clear()
  cache.set(key, profile)
  return profile
}
export function samplesAt(frame, fps, sampleRate = 48000) {
  if (!Number.isSafeInteger(frame) || frame < 0) throw Error('Invalid frame number')
  const p = clockProfile(fps, sampleRate)
  if (!p) return Math.round((frame * sampleRate) / fps)
  const scaled = frame * p.n + Math.floor(p.d / 2)
  if (!Number.isSafeInteger(scaled)) throw Error('Timeline overflow')
  return Math.floor(scaled / p.d)
}
export function surfaceProfile(width, height) {
  if (![width, height].every((n) => Number.isSafeInteger(n) && n > 0 && n <= 8192))
    throw Error('Invalid canvas')
  for (const [name, [w, h, slab, slots, cache]] of Object.entries(profiles.surfaces)) {
    if (width === w && height === h) return { name, slab, slots, cache }
  }
  const bytes = width * height * 4
  const slab = Math.ceil(bytes / 4096) * 4096
  return {
    name: 'custom',
    slab,
    slots: Math.min(33, Math.floor(536870912 / slab)),
    cache: Math.max(1, Math.min(120, Math.floor(67108864 / bytes)))
  }
}

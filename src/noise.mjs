import { createNoise2D, createNoise3D, createNoise4D } from 'simplex-noise'
import { sequence } from './tween.mjs'
function seeded(create) {
  const fields = new Map()
  return (seed, ...coordinates) => {
    const key = String(seed)
    if (!fields.has(key)) {
      if (fields.size >= 64) fields.delete(fields.keys().next().value)
      fields.set(key, create(sequence(key)))
    }
    if (!coordinates.every(Number.isFinite)) throw Error('Invalid noise point')
    return fields.get(key)(...coordinates)
  }
}
export const noise2D = seeded(createNoise2D)
export const noise3D = seeded(createNoise3D)
export const noise4D = seeded(createNoise4D)

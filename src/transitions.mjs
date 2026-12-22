const names = ['fade', 'slide', 'wipe', 'clockWipe', 'iris', 'flip', 'cube', 'none']
const directions = ['left', 'right', 'top', 'bottom', 'tl-br', 'tr-bl', 'bl-tr', 'br-tl']
const aliases = {
  leftToRight: 'left',
  rightToLeft: 'right',
  up: 'top',
  down: 'bottom',
  topToBottom: 'top',
  bottomToTop: 'bottom'
}

export function transition(spec, t) {
  let p = Math.min(1, Math.max(0, t / spec.seconds))
  const type = names.indexOf(spec.kind)
  const dir = directions.indexOf(aliases[spec.direction] ?? spec.direction)
  if (type < 0 || dir < 0) throw Error('Invalid transition or direction')
  if (p === 1) return null
  if (spec.ease === 'smooth') p = p * p * (3 - 2 * p)
  if (spec.ease === 'spring') p = Math.min(1, 1 - Math.exp(-7 * p) * Math.cos(10 * p))
  p = Math.round(65536 * p) / 65536
  const theta = p * Math.PI * (type === 6 ? 0.5 : type === 3 ? 2 : 1)
  return [
    type,
    dir,
    Math.round(p * 65536),
    Math.round(Math.cos(theta) * 65536),
    Math.round(Math.sin(theta) * 65536)
  ]
}

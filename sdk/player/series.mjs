// Each transition overlaps the end of one clip with the next. Frame windows
// are half-open, so subsequent clips have an unambiguous local frame zero.
export function schedule(durations, transitions = []) {
  if (
    !Array.isArray(durations) ||
    !durations.length ||
    !durations.every((v) => Number.isSafeInteger(v) && v > 0)
  )
    throw Error('Positive clip lengths required')
  if (transitions.length > durations.length - 1) throw Error('Too many transitions')
  let cursor = 0
  const clips = durations.map((duration, i) => {
    const incoming = transitions[i - 1] ?? 0,
      outgoing = transitions[i] ?? 0
    if (!Number.isSafeInteger(outgoing) || outgoing < 0 || incoming + outgoing > duration)
      throw Error('Transition exceeds clip length')
    const start = cursor,
      end = start + duration
    if (!Number.isSafeInteger(end)) throw Error('Timeline length overflow')
    cursor = end - outgoing
    return { start, end, duration, incoming, outgoing }
  })
  return { clips, durationInFrames: cursor }
}
export const transitionSeriesDuration = (durations, overlaps) =>
  schedule(durations, overlaps).durationInFrames
export const transitionSeriesStartOffsets = (durations, overlaps) =>
  schedule(durations, overlaps).clips.map((c) => c.start)
export function easeProgressFrames(frame, duration, easing = (x) => x) {
  if (!Number.isFinite(frame) || !Number.isSafeInteger(duration) || duration < 1)
    throw Error('Invalid transition clock')
  const p = easing(Math.max(0, Math.min(1, frame / duration)))
  if (!Number.isFinite(p)) throw Error('Invalid easing output')
  return Math.max(0, Math.min(1, p))
}
export function presentationStyle(kind, progress, incoming, direction = 'left') {
  const p = incoming ? progress : 1 - progress
  const axis = ['top', 'bottom'].includes(direction) ? 'Y' : 'X'
  const sign = (['left', 'top'].includes(direction) ? 1 : -1) * (incoming ? 1 : -1)
  switch (kind) {
    case 'fade':
      return incoming ? { opacity: p } : {}
    case 'none':
      return { opacity: incoming ? 1 : 0 }
    case 'slide':
      return { transform: 'translate' + axis + '(' + (1 - p) * sign * 100 + '%)' }
    case 'wipe': {
      if (!incoming) return {}
      const edge = 100 * (1 - p) + '%'
      return {
        clipPath:
          'inset(' +
          ({
            top: '0 0 ' + edge + ' 0',
            bottom: edge + ' 0 0 0',
            left: '0 ' + edge + ' 0 0',
            right: '0 0 0 ' + edge
          }[direction] ?? '0 ' + edge + ' 0 0') +
          ')'
      }
    }
    case 'iris':
      return incoming ? { clipPath: 'circle(' + p * 71 + '% at center)' } : {}
    case 'clockWipe':
      return incoming ? { maskImage: 'conic-gradient(black ' + p * 360 + 'deg,transparent 0deg)' } : {}
    case 'flip':
    case 'cube': {
      const angle = (1 - p) * sign * (kind === 'flip' ? 180 : 90)
      return {
        transform: 'perspective(1200px) rotate' + (axis === 'X' ? 'Y' : 'X') + '(' + angle + 'deg)',
        transformOrigin:
          kind === 'cube'
            ? axis === 'X'
              ? sign > 0
                ? 'left'
                : 'right'
              : sign > 0
                ? 'top'
                : 'bottom'
            : 'center',
        backfaceVisibility: 'hidden'
      }
    }
    default:
      throw Error('Unknown presentation ' + kind)
  }
}

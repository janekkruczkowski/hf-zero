import React from 'react'
export { spring, measureSpring, interpolate, random, Easing } from '../../src/tween.mjs'
export { interpolateColors } from '../../src/color.mjs'
const timeline = React.createContext(null)
const h = React.createElement
export function useCurrentFrame() {
  return React.useContext(timeline)?.frame ?? 0
}
export function useVideoConfig() {
  return React.useContext(timeline)?.config ?? {}
}
function frameContext(frame, config, children) {
  return h(timeline.Provider, { value: { frame, config } }, children)
}
export function Sequence({ from = 0, durationInFrames = Infinity, children }) {
  const frame = useCurrentFrame() - from,
    config = useVideoConfig()
  if (frame < 0 || frame >= durationInFrames) return null
  return frameContext(
    frame,
    { ...config, durationInFrames: Math.min(config.durationInFrames, durationInFrames) },
    children
  )
}
export function Series({ children }) {
  let start = 0
  return React.Children.map(children, (child) => {
    if (!React.isValidElement(child)) return null
    const from = start + (child.props.offset ?? 0)
    start = from + child.props.durationInFrames
    return React.cloneElement(child, { from })
  })
}
Series.Sequence = Sequence
export function Freeze({ frame, children }) {
  const config = useVideoConfig()
  return frameContext(frame, config, children)
}
export function Loop({ durationInFrames, times = Infinity, children }) {
  const frame = useCurrentFrame(),
    config = useVideoConfig()
  if (!Number.isSafeInteger(durationInFrames) || durationInFrames < 1) throw Error('Invalid loop period')
  if (frame >= times * durationInFrames) return null
  return frameContext(frame % durationInFrames, { ...config, durationInFrames }, children)
}
function css(c) {
  if (!Array.isArray(c)) return c
  return 'rgba(' + c.slice(0, 3).join(',') + ',' + (c[3] ?? 255) / 255 + ')'
}
function primitive(op, i, w, hgt) {
  const style = { mixBlendMode: op.blend === 'add' ? 'plus-lighter' : op.blend || 'normal' }
  const props = { key: i, fill: css(op.color), opacity: op.opacity ?? 1, style }
  switch (op.kind) {
    case 'bg_solid':
    case 'background':
      return h('rect', { ...props, width: w, height: hgt, fill: css(op.color || [op.r, op.g, op.b]) })
    case 'bg_gradient': {
      const id = 'hf-gradient-' + i
      return h(
        'g',
        { key: i },
        h(
          'defs',
          null,
          h(
            'linearGradient',
            {
              id,
              x1: '0%',
              y1: '0%',
              x2: op.dir === 0 ? '0%' : '100%',
              y2: op.dir === 1 ? '0%' : '100%'
            },
            h('stop', { offset: '0%', stopColor: css([op.r0, op.g0, op.b0]) }),
            h('stop', { offset: '100%', stopColor: css([op.r1, op.g1, op.b1]) })
          )
        ),
        h('rect', { width: w, height: hgt, fill: 'url(#' + id + ')' })
      )
    }
    case 'rect':
      return h('rect', { ...props, x: op.x, y: op.y, width: op.w, height: op.h, rx: op.radius ?? op.r })
    case 'circle':
      return h('circle', { ...props, cx: op.cx, cy: op.cy, r: op.r })
    case 'line':
      return h('line', {
        ...props,
        x1: op.x1 ?? op.x0,
        y1: op.y1 ?? op.y0,
        x2: op.x2 ?? op.x1,
        y2: op.y2 ?? op.y1,
        stroke: css(op.color),
        strokeWidth: op.width ?? op.thickness,
        strokeLinecap: 'round'
      })
    case 'image':
      return h('image', { ...props, x: op.x, y: op.y, width: op.w, height: op.h, href: op.src })
    case 'star': {
      const n = op.points ?? 5
      const points = Array.from({ length: 2 * n }, (_, k) => {
        const a = (op.rot || 0) - Math.PI / 2 + (k * Math.PI) / n,
          r = k % 2 ? op.innerR : op.outerR
        return op.cx + Math.cos(a) * r + ',' + (op.cy + Math.sin(a) * r)
      }).join(' ')
      return h('polygon', { ...props, points })
    }
    default:
      throw Error('Unknown preview primitive ' + op.kind)
  }
}
function SceneBody({ component: Component, inputProps, config }) {
  const result = Component(inputProps)
  if (Array.isArray(result) && result.some((v) => v?.kind))
    return h(
      'svg',
      { viewBox: '0 0 ' + config.width + ' ' + config.height, width: '100%', height: '100%' },
      result.map((v, i) => primitive(v, i, config.width, config.height))
    )
  return result
}
const Live = React.forwardRef(function Live(
  {
    component,
    inputProps = {},
    frame,
    initialFrame = 0,
    autoPlay = false,
    loop = false,
    onFrame,
    onEnded,
    style,
    controls,
    ...props
  },
  ref
) {
  const config = {
    width: props.compositionWidth ?? props.width ?? component.meta?.width ?? 1920,
    height: props.compositionHeight ?? props.height ?? component.meta?.height ?? 1080,
    fps: props.fps ?? component.meta?.fps ?? 30,
    durationInFrames: props.durationInFrames ?? component.meta?.durationInFrames ?? 1
  }
  const [current, update] = React.useState(frame ?? initialFrame)
  const [playing, setPlaying] = React.useState(autoPlay)
  const seekTo = (n) => update(Math.max(0, Math.min(config.durationInFrames - 1, Math.floor(n))))
  React.useEffect(() => {
    if (frame != null) seekTo(frame)
  }, [frame])
  React.useEffect(() => {
    onFrame?.(current)
  }, [current])
  React.useEffect(() => {
    if (!playing) return
    let token
    const start = performance.now(),
      first = current
    function tick(now) {
      let next =
        first + Math.max(0, Math.floor(((now - start) * config.fps * (props.playbackRate ?? 1)) / 1000))
      if (next >= config.durationInFrames && !loop) {
        seekTo(config.durationInFrames - 1)
        setPlaying(false)
        onEnded?.()
        return
      }
      seekTo(next % config.durationInFrames)
      token = requestAnimationFrame(tick)
    }
    token = requestAnimationFrame(tick)
    return () => cancelAnimationFrame(token)
  }, [playing, loop, config.fps, config.durationInFrames, props.playbackRate])
  React.useImperativeHandle(ref, () => ({
    seekTo,
    seek: seekTo,
    play: () => setPlaying(true),
    pause: () => setPlaying(false),
    toggle: () => setPlaying((v) => !v),
    getCurrentFrame: () => current,
    isPlaying: () => playing
  }))
  const scene = frameContext(current, config, h(SceneBody, { component, inputProps, config }))
  return h(
    'div',
    {
      style: {
        position: 'relative',
        overflow: 'hidden',
        aspectRatio: config.width + '/' + config.height,
        ...style
      },
      className: props.className
    },
    scene,
    controls
      ? h(
          'button',
          { onClick: () => setPlaying(!playing), style: { position: 'absolute', bottom: 8, left: 8 } },
          playing ? 'Pause' : 'Play'
        )
      : null
  )
})
const Native = React.forwardRef(function Native(
  {
    src,
    frame,
    initialFrame = 0,
    autoPlay,
    autoplay,
    muted,
    loop,
    onFrame,
    onReady,
    onError,
    onPlay,
    onPause,
    onEnded,
    playbackRate,
    controls,
    ...props
  },
  ref
) {
  const element = React.useRef(null)
  const [ready, setReady] = React.useState(false)
  const [count, setCount] = React.useState(1),
    [current, setCurrent] = React.useState(0)
  React.useImperativeHandle(ref, () => element.current, [ready])
  React.useEffect(() => {
    const el = element.current
    const events = {
      frame: (e) => {
        setCurrent(e.detail)
        onFrame?.(e.detail)
      },
      ready: (e) => {
        setCount(e.detail.count)
        onReady?.(e.detail)
      },
      error: (e) => onError?.(e.detail),
      play: onPlay,
      pause: onPause,
      ended: onEnded
    }
    for (const [name, fn] of Object.entries(events)) if (fn) el.addEventListener(name, fn)
    return () => {
      for (const [name, fn] of Object.entries(events)) if (fn) el.removeEventListener(name, fn)
    }
  }, [src, onFrame, onReady, onError, onPlay, onPause, onEnded])
  React.useEffect(() => {
    let mounted = true
    import('./index.mjs').then(() => {
      if (mounted) setReady(true)
    })
    return () => {
      mounted = false
    }
  }, [])
  const el = h('hfz-player', {
    ...props,
    ref: element,
    src: ready ? src : undefined,
    frame: frame ?? initialFrame,
    autoplay: autoPlay || autoplay ? '' : undefined,
    muted: muted ? '' : undefined,
    loop: loop ? '' : undefined,
    'playback-rate': playbackRate
  })
  return controls
    ? h(
        'div',
        null,
        el,
        h('button', { onClick: () => element.current.toggle() }, 'Play / pause'),
        h('input', {
          type: 'range',
          'aria-label': 'Frame',
          min: 0,
          max: count - 1,
          value: current,
          onChange: (e) => element.current.seek(+e.target.value)
        })
      )
    : el
})
export const Player = React.forwardRef(function Player(props, ref) {
  return h(props.component ? Live : Native, { ...props, ref })
})
export const Thumbnail = React.forwardRef(function Thumbnail({ frame = 0, ...rest }, ref) {
  return h(Player, { ...rest, ref, frame, autoPlay: false, autoplay: false, controls: false })
})

import { schedule, easeProgressFrames, presentationStyle } from './series.mjs'
export { transitionSeriesDuration, transitionSeriesStartOffsets, easeProgressFrames } from './series.mjs'
export const withFrameContext = frameContext
export const useFrameContext = () => React.useContext(timeline) ?? { frame: 0, config: {} }
export const getFrameContext = useFrameContext
export const Still = Thumbnail
export const SeriesSequence = Sequence
function Transition() {
  return null
}
export function TransitionSeries({ children }) {
  const frame = useCurrentFrame(),
    config = useVideoConfig()
  const parts = [],
    edges = []
  let edge
  for (const child of React.Children.toArray(children)) {
    if (!React.isValidElement(child)) throw Error('Expected Sequence or Transition')
    if (child.type === Transition) {
      if (!parts.length || edge) throw Error('Place one transition between sequences')
      edge = child.props
    } else {
      if (child.type !== Sequence) throw Error('Expected a sequence')
      if (parts.length) edges.push(edge)
      parts.push(child)
      edge = null
    }
  }
  if (edge) throw Error('Missing final sequence')
  if (!parts.length) return null
  const length = (e) => e?.durationInFrames ?? e?.timing?.getDurationInFrames?.({ fps: config.fps }) ?? 0
  const { clips } = schedule(
    parts.map((c) => c.props.durationInFrames),
    edges.map(length)
  )
  return clips.map(({ start, end, incoming, outgoing }, i) => {
    if (frame < start || frame >= end) return null
    const enter = frame - start < incoming
    const leave = end - frame <= outgoing
    const style = { position: 'absolute', inset: 0 }
    if (enter || leave) {
      const link = edges[enter ? i - 1 : i],
        n = length(link)
      const t = enter ? frame - start : n - (end - frame)
      const easing =
        link.easing ??
        (link.timing?.getProgress
          ? (x) => link.timing.getProgress({ frame: x * n, fps: config.fps, durationInFrames: n })
          : undefined)
      const p = easeProgressFrames(t, n, easing)
      const kind =
        typeof link.presentation === 'string' ? link.presentation : (link.presentation?.kind ?? 'fade')
      Object.assign(style, presentationStyle(kind, p, enter, link.direction))
    }
    return h('div', { key: i, style }, React.cloneElement(parts[i], { from: start }))
  })
}
TransitionSeries.Sequence = Sequence
TransitionSeries.Transition = Transition

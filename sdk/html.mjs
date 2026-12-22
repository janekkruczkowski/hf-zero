// JSX authoring helpers. The output is ordinary Hyperframes HTML.
import React from 'react'
const h = React.createElement
export function Composition({
  id,
  width = 1920,
  height = 1080,
  fps = 30,
  duration,
  variables,
  still = false,
  children,
  style,
  ...rest
}) {
  if (
    !id ||
    ![width, height].every((x) => Number.isInteger(x) && x > 0 && x <= 8192) ||
    !(fps > 0 && fps <= 240) ||
    (!still && !(duration > 0))
  )
    throw Error('Provide a composition id, dimensions and positive duration')
  return h(
    'main',
    {
      id,
      ...rest,
      'data-composition-id': id,
      'data-width': width,
      'data-height': height,
      'data-fps': fps,
      'data-duration': still ? 1 / fps : duration,
      'data-still': still ? '' : undefined,
      'data-composition-variables': variables ? JSON.stringify(variables) : undefined,
      style: { position: 'relative', width: '100%', height: '100%', overflow: 'hidden', ...style }
    },
    children
  )
}
export function Clip({
  as = 'div',
  start = 0,
  duration,
  track = 0,
  children,
  className = '',
  ...attrs
}) {
  return h(
    as,
    {
      ...attrs,
      className: ('clip ' + className).trim(),
      'data-start': start,
      'data-duration': duration,
      'data-track-index': track
    },
    children
  )
}
export function Timeline({ id, children }) {
  if (!id || typeof children !== 'string' || /<\/script[\s>]/i.test(children))
    throw Error('Expected an id and an inline GSAP timeline body')
  const code =
    '(() => { window.__timelines = window.__timelines || {}; const tl = gsap.timeline({paused:true});\n' +
    children +
    '\nwindow.__timelines[' +
    JSON.stringify(id).replaceAll('<', '\\u003c') +
    ']=tl; })();'
  return h('script', { dangerouslySetInnerHTML: { __html: code } })
}

const paths = {
  folder: 'M3 19V5h7l2 3h9v11z M3 10h18',
  file: 'M14 2H5v20h14V7l-5-5v5h5 M12 10v8m-3-3 3 3 3-3',
  export: 'M3 15v5h18v-5M12 16V3M7 8l5-5 5 5',
  undo: 'M9 5 4 10l5 5M4 10h10q6 0 6 6v2',
  redo: 'M15 5l5 5-5 5m5-5H10q-6 0-6 6v2',
  queue: 'M9 6h12M9 12h12M9 18h12M3 6h1M3 12h1m-1 6h1',
  close: 'M6 6l12 12M6 18 18 6',
  magnet: 'M4 4v9a8 8 0 0 0 16 0V4h-5v9a3 3 0 0 1-6 0V4zM4 9h5m6 0h5',
  check: 'm4 8 8-5 8 5-8 5z M4 13l8 5 3-2m0 4 2 2 5-6',
  cpu: 'M5 5h14v14H5zM9 9h6v6H9zM9 2v3m6-3v3M9 19v3m6-3v3M2 9h3m-3 6h3m14-6h3m-3 6h3',
  search: 'M18 10a7.5 7.5 0 1 1-15 0 7.5 7.5 0 0 1 15 0ZM16 16l5 5',
  layers: 'm3 7 9-5 9 5-9 5zM3 12l9 5 9-5M3 17l9 5 9-5',
  guides: 'M3 4h18v16H3zM7 8h10v8H7zM12 2v4m0 12v4M1 12h4m14 0h4',
  expand: 'M9 4H4v5m11-5h5v5M4 15v5h5m11-5v5h-5',
  fit: 'M4 5v14m16-14v14M8 9v6h8V9z',
  sliders:
    'M3 7h3m4 0h11M3 17h11m4 0h3M10 7a2 2 0 1 1-4 0 2 2 0 0 1 4 0Zm8 10a2 2 0 1 1-4 0 2 2 0 0 1 4 0Z',
  play: 'M7 4v16l13-8z',
  pause: 'M7 5h3v14H7zM15 5h3v14h-3z',
  prev: 'M5 5v14m14 0L8 12l11-7z',
  next: 'M19 5v14M5 19l11-7L5 5z',
  loop: 'M3 11V9a3 3 0 0 1 3-3h14l-3-3m3 3-3 3m4 4v2a3 3 0 0 1-3 3H4l3 3m-3-3 3-3',
  volume: 'M3 9h4l5-4v14l-5-4H3zM16 8q4 4 0 8m3-11q7 7 0 14',
  mute: 'M3 9h4l5-4v14l-5-4H3zM16 9l6 6m-6 0 6-6',
  reset: 'M4 10a8 8 0 1 1 1 6M4 4v6h6',
  timeline: 'M3 5h18M3 10h6v4H3zm9 0h9v4h-9zM6 18h12',
  wave: 'M3 11v2m4-6v10m5-15v20m5-15v10m4-6v2',
  minus: 'M5 12h14',
  plus: 'M5 12h14M12 5v14',
  keyboard: 'M2 5h20v14H2zM6 9h.1m3.9 0h.1m3.9 0h.1m3.9 0h.1M6 12h.1m3.9 0h.1m3.9 0h.1m3.9 0h.1M8 15h8',
  text: 'M4 8V5h16v3M12 5v14m-4 0h8',
  shape: 'M4 4h16v16H4z',
  circle: 'M21 12a9 9 0 1 1-18 0 9 9 0 0 1 18 0Z',
  film: 'M3 5h18v14H3zM7 5v14m10-14v14M3 10h4m-4 4h4m10-4h4m-4 4h4',
  image: 'M3 4h18v16H3zM4 18l7-7 4 4 2-2 4 4M9 9a1 1 0 1 1-2 0 1 1 0 0 1 2 0Z',
  eye: 'M2 12q10-15 20 0-10 15-20 0ZM15 12a3 3 0 1 1-6 0 3 3 0 0 1 6 0Z',
  hidden: 'M3 3l18 18M6 6q6-5 16 6l-3 4M3 10l-1 2q6 9 13 7',
  lock: 'M6 10V8a6 6 0 0 1 12 0v2M5 10h14v11H5z',
  down: 'm6 9 6 6 6-6',
  tick: 'm4 12 5 5L20 6',
  clock: 'M21 12a9 9 0 1 1-18 0 9 9 0 0 1 18 0ZM12 6v6l4 2',
  trash: 'M3 6h18M9 3h6M5 6l2 15h10l2-15M10 10v7m4-7v7',
  warn: 'M12 3 2 21h20zM12 9v5m0 3v.1'
}
export function icon(name) {
  const element = document.createElementNS('http://www.w3.org/2000/svg', 'svg')
  const drawing = document.createElementNS(element.namespaceURI, 'path')
  drawing.setAttribute('d', paths[name] || paths.shape)
  for (const [key, value] of Object.entries({
    viewBox: '0 0 24 24',
    fill: ['play', 'pause'].includes(name) ? 'currentColor' : 'none',
    stroke: 'currentColor',
    'stroke-width': '1.65',
    'stroke-linecap': 'round',
    'stroke-linejoin': 'round',
    'aria-hidden': 'true'
  }))
    element.setAttribute(key, value)
  element.append(drawing)
  return element
}
export function setIcon(el, name) {
  el.querySelector('svg')?.remove()
  el.prepend(icon(name))
}
export function decorate() {
  for (const el of document.querySelectorAll('[data-icon]')) {
    setIcon(el, el.dataset.icon)
    if (el.title) el.setAttribute('aria-label', el.title)
  }
}

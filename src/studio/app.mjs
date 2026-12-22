import { decorate } from './icons.mjs'
import { inspector } from './inspector.mjs'
import { timeline } from './timeline.mjs'
import { preview } from './preview.mjs'
import { jobs } from './jobs.mjs'
decorate()
const $ = (id) => document.getElementById(id)
const s = {
  frame: 0,
  playing: false,
  meta: null,
  selected: null,
  client: crypto.randomUUID(),
  analysis: null
}
function make(tag, style = '', text) {
  const el = document.createElement(tag)
  if (style) el.className = style
  if (text != null) el.textContent = text
  return el
}
function status(message, error = false) {
  $('status').textContent = message
  $('status').classList.toggle('error', error)
}
function error(e) {
  if (e.name === 'AbortError') return
  status(e.message, true)
  if ($('dialog').open) $('content').append(make('p', '', e.message))
}
function listen(id, fn) {
  $(id).addEventListener('click', (e) =>
    Promise.resolve()
      .then(() => fn(e))
      .catch(error)
  )
}
function toggle(id, on = $(id).getAttribute('aria-pressed') !== 'true') {
  $(id).setAttribute('aria-pressed', String(on))
  return on
}
async function response(endpoint, opts = {}) {
  const r = await fetch(endpoint, {
    ...opts,
    headers: { ...globalThis.hfzHeaders, 'Content-Type': 'application/json' }
  })
  if (!r.ok) {
    const body = await r.json()
    throw Object.assign(Error(body.error), { status: r.status })
  }
  return r
}
async function request(endpoint, opts) {
  return (await response(endpoint, opts)).json()
}
function binary(endpoint, body, signal) {
  return response(endpoint, {
    method: 'POST',
    body: JSON.stringify({ comp: s.meta?.id, ...body }),
    signal
  })
}
async function post(endpoint, body) {
  return (await binary(endpoint, body)).json()
}
async function download(route, name, data) {
  const resp = await (data ? binary(route, data) : response(route))
  const a = make('a')
  a.href = URL.createObjectURL(await resp.blob())
  a.download = name.replace(/[^\w.-]+/g, '-')
  a.click()
  setTimeout(() => URL.revokeObjectURL(a.href), 2000)
}
function modal(title) {
  const panel = $('content')
  panel.replaceChildren()
  $('dialogTitle').textContent = title
  if (!$('dialog').open) $('dialog').showModal()
  return panel
}
function kind(layer) {
  if (layer.tag === 'audio') return 'wave'
  if (layer.tag === 'video') return 'film'
  if (['svg', 'img', 'hf-layer', 'canvas'].includes(layer.tag)) return 'image'
  if (layer.text || layer.trackKind === 'captions') return 'text'
  return layer.leaf ? 'shape' : 'layers'
}
function layers() {
  return s.meta?.tracks.slice(1).filter((t) => t.id && t.id !== s.meta.tracks[0].id) ?? []
}
function select(key, redraw = true) {
  s.selected = key
  ctx.inspector.selected()
  if (redraw) ctx.time.draw()
  else
    for (const row of $('lanes').children) {
      row.classList.toggle('selected', row.dataset.id === key)
      row.querySelector('.clip')?.setAttribute('aria-selected', String(row.dataset.id === key))
    }
  if (redraw && window.innerWidth < 690) {
    $('sidebar').classList.remove('open')
    $('detail').classList.add('open')
  }
}
function apply(meta, switching = false) {
  s.meta = meta
  if (switching || !layers().some((l) => l.id === s.selected)) {
    s.frame = Math.min(Math.round(meta.fps * 1.5), Math.floor(meta.count / 2))
    const visible = layers().find((l) => l.id === 'title') ?? layers().find((l) => l.clip) ?? layers()[0]
    s.selected = visible?.id
  }
  s.analysis = null
  toggle('beats', false)
  s.frame = Math.max(0, Math.min(meta.count - 1, s.frame))
  $('composition').replaceChildren(
    ...meta.compositions.map((c) => new Option((c.folder ? c.folder + ' / ' : '') + c.id, c.id))
  )
  $('composition').value = meta.id
  $('dimensions').textContent = meta.width + ' × ' + meta.height
  $('rate').textContent = +meta.fps.toFixed(3) + ' fps'
  $('scrub').max = meta.count - 1
  $('undo').disabled = !meta.canUndo
  $('redo').disabled = !meta.canRedo
  $('beats').disabled = !meta.hasAudio
  $('speaker').disabled = !meta.hasAudio
  for (const option of $('backend').options) if (option.value !== 'cpu') option.disabled = !meta.gpu
  ctx.inspector.layers()
  ctx.inspector.draw()
  ctx.time.draw()
  ctx.preview.update()
  ctx.preview.resize()
  status(meta.revision ? 'Draft · revision ' + meta.revision : 'Local preview')
  ctx.preview.show()
}
async function load(comp = s.meta?.id) {
  const meta = await request('/meta' + (comp ? '?comp=' + encodeURIComponent(comp) : ''))
  apply(meta, meta.id !== s.meta?.id)
}
async function commit(change) {
  try {
    const meta = await post('/edit', { ...change, revision: s.meta.revision, client: s.client })
    apply(meta)
  } catch (e) {
    if (e.status === 409) await load()
    error(e)
  }
}
async function patch(id, partial) {
  const edits = { ...s.meta.edits, [id]: { ...s.meta.edits[id], ...partial } }
  return commit({ edits })
}
const ctx = {
  $,
  s,
  make,
  status,
  error,
  listen,
  toggle,
  modal,
  response,
  request,
  post,
  binary,
  download,
  commit,
  patch,
  select,
  kind,
  layers
}
ctx.inspector = inspector(ctx)
ctx.time = timeline(ctx)
ctx.preview = preview(ctx)
ctx.seek = ctx.preview.seek
ctx.pause = ctx.preview.pause
ctx.jobs = jobs(ctx)
$('composition').onchange = (e) => load(e.target.value).catch(error)
listen('undo', () => commit({ action: 'undo' }))
listen('redo', () => commit({ action: 'redo' }))
listen('download', () => download('/source', s.meta.id + '.html', {}))
listen('close', () => $('dialog').close())
for (const [button, panel] of [
  ['showLayers', 'sidebar'],
  ['showInfo', 'detail']
])
  listen(button, () => $(panel).classList.add('open'))
for (const [button, panel] of [
  ['layersClose', 'sidebar'],
  ['infoClose', 'detail']
])
  listen(button, () => $(panel).classList.remove('open'))
listen('help', () => {
  const panel = modal('Keyboard shortcuts')
  for (const [label, key] of [
    ['Play or pause', 'Space'],
    ['Previous or next frame', '←  →'],
    ['Jump ten frames', 'Shift + ←  →'],
    ['Move a focused clip', '←  →'],
    ['Safe margins', 'G'],
    ['Full screen', 'F'],
    ['Snapping', 'S'],
    ['Undo / redo', '⌘ Z / ⇧ ⌘ Z'],
    ['Timeline zoom', '−  +']
  ]) {
    const row = make('div', 'row')
    row.append(make('span', '', label), make('kbd', '', key))
    panel.append(row)
  }
})
document.addEventListener('keydown', (e) => {
  if (!s.meta || $('dialog').open || /INPUT|TEXTAREA|SELECT/.test(e.target.tagName)) return
  if (e.key === 'Escape') {
    $('sidebar').classList.remove('open')
    $('detail').classList.remove('open')
    return
  }
  if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'z') {
    e.preventDefault()
    $(e.shiftKey ? 'redo' : 'undo').click()
    return
  }
  if (e.metaKey || e.ctrlKey || e.altKey) return
  if (e.key === 'ArrowLeft' || e.key === 'ArrowRight') {
    e.preventDefault()
    ctx.seek(s.frame + (e.key === 'ArrowLeft' ? -1 : 1) * (e.shiftKey ? 10 : 1))
    return
  }
  const action = {
    ' ': 'play',
    g: 'guides',
    s: 'snap',
    f: 'expand',
    m: 'speaker',
    '+': 'plus',
    '=': 'plus',
    '-': 'minus',
    '?': 'help'
  }[e.key.toLowerCase()]
  if (action) {
    e.preventDefault()
    $(action).click()
  }
})
function connect() {
  const socket = new WebSocket('ws://' + location.host + '/live', 'hfz.' + hfzHeaders['X-HFZ'])
  socket.onopen = () => {
    $('sync').classList.remove('offline')
    ctx.jobs.refresh().catch(error)
  }
  socket.onmessage = ({ data }) => {
    const e = JSON.parse(data)
    if (e.type === 'presence') $('sync').textContent = e.count > 1 ? e.count + ' editors' : 'In sync'
    if (
      e.type === 'reload' ||
      (e.type === 'revision' &&
        e.client !== s.client &&
        e.comp === s.meta?.id &&
        e.revision > s.meta.revision)
    )
      load().catch(error)
    if (e.type === 'problem') error(Error(e.message))
    if (['job', 'removed'].includes(e.type)) ctx.jobs.event(e)
  }
  socket.onclose = () => {
    $('sync').textContent = 'Reconnecting'
    $('sync').classList.add('offline')
    setTimeout(connect, 2000)
  }
}
window.addEventListener('unhandledrejection', (e) => error(e.reason))
load()
  .then(connect)
  .catch((e) => {
    error(e)
    $('loading').textContent = e.message
  })

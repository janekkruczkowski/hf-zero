import { parse, serialize } from 'parse5'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { createHash } from 'node:crypto'
import { inside, localFile } from './registry.mjs'
const schema = (s) => String(s?.OTIO_SCHEMA || '').split('.')[0]
const escapes = (s) =>
  String(s)
    .replaceAll('&', '&amp;')
    .replaceAll('"', '&quot;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
function seconds(t) {
  if (!t) return 0
  if (!Number.isFinite(t.value) || !Number.isFinite(t.rate) || t.rate <= 0)
    throw Error('Invalid RationalTime')
  return t.value / t.rate
}
const props = (name, metadata = {}) => ({
  name,
  metadata,
  markers: [],
  effects: [],
  enabled: true,
  color: null,
  source_range: null
})
export function timeline(scene, html) {
  const rate = scene.fps
  const time = (s) => ({ OTIO_SCHEMA: 'RationalTime.1', rate, value: Math.round(s * rate) })
  const range = (s, d) => ({ OTIO_SCHEMA: 'TimeRange.1', start_time: time(s), duration: time(d) })
  const tracks = []
  const origin = scene.start ?? 0
  const limit = scene.duration + origin
  for (const [index, item] of scene.tracks.entries()) {
    if (index === 0) continue
    const start = Math.max(origin, item.start),
      end = Math.min(limit, item.end ?? Infinity)
    if (!(end > start)) continue
    const children = []
    if (start > origin)
      children.push({ OTIO_SCHEMA: 'Gap.1', ...props(''), source_range: range(0, start - origin) })
    const source = item.src && !item.src.startsWith('inline-svg:')
    const ref = source
      ? {
          OTIO_SCHEMA: 'ExternalReference.1',
          name: path.basename(item.src),
          metadata: {},
          available_range: null,
          target_url: item.src
        }
      : { OTIO_SCHEMA: 'MissingReference.1', name: '', metadata: {}, available_range: null }
    const rateFactor = item.rate ?? 1
    const effects =
      rateFactor === 1
        ? []
        : [
            {
              OTIO_SCHEMA: 'LinearTimeWarp.1',
              effect_name: 'LinearTimeWarp',
              name: '',
              metadata: {},
              enabled: true,
              time_scalar: rateFactor
            }
          ]
    const meta = { ...item, end: Number.isFinite(item.end) ? item.end : null, index }
    children.push({
      OTIO_SCHEMA: 'Clip.2',
      ...props(item.id || item.tag, { hfz: meta }),
      effects,
      source_range: range(
        Math.max(0, (item.offset ?? 0) + (start - item.start) * rateFactor),
        end - start
      ),
      media_references: { DEFAULT_MEDIA: ref },
      active_media_reference_key: 'DEFAULT_MEDIA'
    })
    if (end < limit)
      children.push({ OTIO_SCHEMA: 'Gap.1', ...props(''), source_range: range(0, limit - end) })
    tracks.push({
      OTIO_SCHEMA: 'Track.1',
      ...props(String(item.track)),
      kind: item.tag === 'audio' ? 'Audio' : 'Video',
      children
    })
  }
  return {
    OTIO_SCHEMA: 'Timeline.1',
    name: scene.id,
    global_start_time: time(0),
    metadata: {
      hfz: { width: scene.width, height: scene.height, duration: scene.duration, fps: rate, html }
    },
    tracks: { OTIO_SCHEMA: 'Stack.1', ...props('tracks'), children: tracks }
  }
}
function media(clip) {
  return (
    clip.media_reference ?? clip.media_references?.[clip.active_media_reference_key ?? 'DEFAULT_MEDIA']
  )
}
function speed(clip) {
  const effect = clip.effects?.find(
    (e) => e.enabled !== false && ['LinearTimeWarp', 'FreezeFrame'].includes(schema(e))
  )
  return effect?.time_scalar ?? (schema(effect) === 'FreezeFrame' ? 0 : 1)
}
function size(node, depth = 0) {
  if (depth > 64) throw Error('OTIO nesting too deep')
  const range = node.source_range?.duration
  if (range) return seconds(range)
  const type = schema(node)
  if (type === 'Transition') return 0
  if (type === 'Clip') return seconds(media(node)?.available_range?.duration)
  const list = (node.children || []).map((c) => size(c, depth + 1))
  return type === 'Stack' ? Math.max(0, ...list) : list.reduce((a, b) => a + b, 0)
}
function flatten(node, items, base = 0, lo = 0, hi = Infinity, lane = 0, kind = 'Video', depth = 0) {
  if (depth > 64 || items.length > 32768) throw Error('OTIO timeline exceeds limits')
  if (node.enabled === false) return
  const type = schema(node),
    duration = size(node)
  if (type === 'Clip') {
    const start = Math.max(lo, base),
      end = Math.min(hi, base + duration)
    if (end > start)
      items.push({
        clip: node,
        start,
        end,
        kind,
        lane,
        offset: seconds(node.source_range?.start_time) + (start - base) * speed(node)
      })
    return
  }
  if (type === 'Gap' || type === 'Transition') return
  if (!['Track', 'Stack'].includes(type)) throw Error('Unsupported OTIO item ' + type)
  const stack = type === 'Stack'
  const first = base - seconds(node.source_range?.start_time)
  let cursor = first,
    transition
  for (const [i, child] of (node.children || []).entries()) {
    if (schema(child) === 'Transition') {
      if (child.enabled === false) continue
      const before = seconds(child.in_offset),
        after = seconds(child.out_offset)
      transition = { before, after, kind: child.metadata?.hfz?.kind || 'fade' }
      const last = items.at(-1)
      if (last && last.lane === lane && last.kind === kind)
        last.end = Math.min(hi, base + duration, last.end + after)
      continue
    }
    const prev = items.length
    flatten(
      child,
      items,
      cursor,
      Math.max(lo, base),
      Math.min(hi, base + duration),
      stack ? i : lane,
      child.kind || kind,
      depth + 1
    )
    if (transition && items.length > prev) {
      const item = items[prev]
      const moved = Math.min(item.start, transition.before)
      item.start -= moved
      item.offset = Math.max(0, item.offset - moved * speed(item.clip))
      item.transition = { kind: transition.kind, duration: moved + transition.after }
    }
    transition = undefined
    if (!stack) cursor += size(child)
  }
}
function set(node, name, value) {
  const p = node.attrs.find((a) => a.name === name)
  if (p) p.value = String(value)
  else node.attrs.push({ name, value: String(value) })
}
function restoreSource(data, items, duration) {
  const page = parse(data.html),
    byId = new Map(),
    byTag = []
  function visit(n) {
    const id = n.attrs?.find((a) => a.name === 'id')?.value
    if (id) byId.set(id, n)
    if (
      n.attrs?.some(
        (a) =>
          a.name === 'data-composition-id' && !n.attrs.some((a) => a.name === 'data-composition-src')
      )
    )
      set(n, 'data-duration', duration)
    if (
      n.tagName &&
      ![
        'head',
        'body',
        'html',
        'script',
        'style',
        'title',
        'link',
        'meta',
        'source',
        'audio',
        'br'
      ].includes(n.tagName)
    )
      byTag.push(n)
    n.childNodes?.forEach(visit)
  }
  visit(page)
  for (const item of items) {
    const { clip, start, end, offset } = item,
      meta = clip.metadata?.hfz
    if (!meta) continue
    const node = byId.get(meta.id) ?? byTag[meta.index]
    if (!node || node.tagName !== meta.tag) continue
    set(node, 'data-start', start)
    set(node, 'data-duration', end - start)
    if (['video', 'audio'].includes(node.tagName)) {
      set(node, 'data-media-start', offset)
      set(node, 'data-playback-rate', speed(clip))
    }
    const url = media(clip)?.target_url
    if (url && url !== meta.src)
      set(
        node,
        node.attrs.some((a) => a.name === 'data-composition-src') ? 'data-composition-src' : 'src',
        url
      )
  }
  return serialize(page)
}
function solid(ref) {
  const value = ref?.parameters?.color ?? ref?.parameters?.Color ?? [0, 0, 0, 1]
  if (typeof value === 'string') return value
  const [r, g, b, a = 1] = Array.isArray(value) ? value : [value.r, value.g, value.b, value.a]
  const rgb = [r, g, b].map((x) => Math.round(x <= 1 ? x * 255 : x))
  return 'rgba(' + [...rgb, a].join(',') + ')'
}
export function importTimeline(input, out, options = {}) {
  const doc = JSON.parse(fs.readFileSync(input, 'utf8'))
  if (schema(doc) !== 'Timeline' || schema(doc.tracks) !== 'Stack')
    throw Error('Expected OTIO Timeline with a Stack')
  const items = [],
    data = doc.metadata?.hfz
  flatten(doc.tracks, items)
  const duration = Math.max(size(doc.tracks), data?.duration || 0)
  if (!(duration > 0)) throw Error('Empty timeline or missing source_range')
  if (data?.html && items.every((x) => x.clip.metadata?.hfz)) return restoreSource(data, items, duration)
  const width = options.width ?? data?.width ?? doc.metadata?.width ?? 1920,
    height = options.height ?? data?.height ?? doc.metadata?.height ?? 1080
  const fps =
    options.fps ??
    data?.fps ??
    doc.global_start_time?.rate ??
    items[0]?.clip.source_range?.duration?.rate ??
    30
  const base = fs.realpathSync(path.dirname(input))
  const root = fs.realpathSync(options.assetRoot ?? base)
  const dest = fs.realpathSync(path.dirname(out))
  const copies = new Map(),
    staged = []
  function asset(url) {
    const source = url.startsWith('file:') ? fileURLToPath(url) : decodeURIComponent(url)
    const real = localFile(root, source, base)
    if (inside(dest, real)) return path.relative(dest, real).split(path.sep).join('/')
    if (!copies.has(real)) {
      const name =
        path.basename(out) +
        '.assets/' +
        createHash('sha256').update(real).digest('hex').slice(0, 12) +
        '-' +
        path.basename(real)
      copies.set(real, name)
    }
    return copies.get(real)
  }
  const html = [
    '<!doctype html><meta charset="utf-8"><main data-no-timeline data-composition-id="' +
      escapes(doc.name || 'timeline') +
      '" data-width="' +
      Number(width) +
      '" data-height="' +
      Number(height) +
      '" data-duration="' +
      duration +
      '" data-fps="' +
      Number(fps) +
      '" style="background:#000">'
  ]
  for (const [i, item] of items.entries()) {
    const { clip, start, end, lane, kind, offset, transition } = item
    const ref = media(clip),
      url = ref?.target_url,
      rate = speed(clip)
    let attributes =
      ' id="clip-' +
      i +
      '" data-start="' +
      start +
      '" data-duration="' +
      (end - start) +
      '" data-track-index="' +
      lane +
      '"'
    if (transition && transition.duration > 0)
      attributes +=
        ' data-transition="' +
        escapes(transition.kind) +
        '" data-transition-duration="' +
        transition.duration +
        '"'
    if (url) {
      const src = asset(url),
        ext = path.extname(src).toLowerCase()
      const tag =
        kind === 'Audio' ? 'audio' : /\.(png|jpe?g|webp|gif|avif|svg)$/.test(ext) ? 'img' : 'video'
      if (tag !== 'img') {
        attributes +=
          ' data-media-start="' +
          Math.max(0, offset) +
          '" data-playback-rate="' +
          Number(rate || 1) +
          '"'
        if (!rate) attributes += ' data-freeze="true"'
      }
      if (tag === 'video') attributes += ' muted'
      if (transition && tag === 'audio') attributes += ' data-fade-in="' + transition.duration + '"'
      html.push(
        '<' +
          tag +
          attributes +
          ' src="' +
          escapes(src) +
          '" style="position:absolute;inset:0;object-fit:contain">' +
          (tag === 'img' ? '' : '</' + tag + '>')
      )
    } else if (kind !== 'Audio') {
      const generator = schema(ref) === 'GeneratorReference'
      const style = generator ? 'background:' + solid(ref) : 'color:white;text-align:center'
      html.push(
        '<div' +
          attributes +
          ' style="' +
          escapes(style) +
          '">' +
          (generator ? '' : escapes(clip.name || 'Missing media')) +
          '</div>'
      )
    }
  }
  try {
    for (const [src, name] of copies) {
      const target = path.join(dest, name)
      fs.mkdirSync(path.dirname(target), { recursive: true })
      fs.copyFileSync(src, target, fs.constants.COPYFILE_EXCL)
      staged.push(target)
    }
    return html.join('\n') + '\n</main>\n'
  } catch (error) {
    for (const file of staged) fs.unlinkSync(file)
    throw error
  }
}

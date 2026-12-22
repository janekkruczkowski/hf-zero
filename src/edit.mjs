import { parse, serialize } from 'parse5'
const isObject = (v) => v != null && typeof v === 'object' && !Array.isArray(v)
const timing = new Set([
  'start',
  'duration',
  'track-index',
  'media-start',
  'playback-rate',
  'volume',
  'fade-in',
  'fade-out'
])
const lengths = new Set([
  'left',
  'right',
  'top',
  'bottom',
  'width',
  'height',
  'font-size',
  'letter-spacing',
  'line-height',
  'border-radius'
])
const booleans = new Set(['hidden', 'muted', 'loop'])
const colors = new Set(['color', 'background-color'])
const excluded = new Set([
  'svg',
  'canvas',
  'audio',
  'video',
  'img',
  'script',
  'head',
  'style',
  'template',
  'link',
  'meta',
  'source',
  'track',
  'defs',
  'br',
  'noscript',
  'hf-captions',
  'hf-layer'
])
const number = /^-?(?:\d*\.)?\d+(?:px|%)?$/
function style(key, value) {
  const str = String(value)
  if (colors.has(key) && /^#(?:[\da-f]{3,4}|[\da-f]{6}|[\da-f]{8})$/i.test(str)) return str
  if (lengths.has(key) && number.test(str) && Number.isFinite(parseFloat(str))) {
    if (
      ['width', 'height', 'font-size', 'line-height', 'border-radius'].includes(key) &&
      parseFloat(str) < 0
    )
      throw Error('Negative size')
    return typeof value === 'number' && key !== 'line-height' ? str + 'px' : str
  }
  if (key === 'opacity' && number.test(str) && +str >= 0 && +str <= 1) return str
  if (key === 'z-index' && Number.isSafeInteger(+str) && Math.abs(+str) <= 100000) return String(+str)
  if (key === 'text-align' && ['left', 'center', 'right', 'start', 'end'].includes(str)) return str
  if (key === 'font-weight' && /^(?:normal|bold|[1-9]00)$/.test(str)) return str
  throw Error('Unsupported style change: ' + key)
}
// Add stable, non-ID handles only to the editable view of the source. CSS id
// matching and scripts see the author's original ids, even after an edit.
export function editedHTML(text, edits, annotate = false, props) {
  const changes = edits ?? {}
  if (!isObject(changes)) throw Error('Expected a map of clip edits')
  if (!annotate && !Object.keys(changes).length && !props) return text
  const page = parse(text),
    seen = new Set()
  let serial = 0
  function visit(node, active = false) {
    const attr = (name) => node.attrs?.find((a) => a.name === name)?.value
    const tag = node.tagName
    const host = attr('data-composition-id') != null && attr('data-composition-src') == null
    const set = (name, value) => {
      const a = node.attrs.find((x) => x.name === name)
      if (a) a.value = String(value)
      else node.attrs.push({ name, value: String(value) })
    }
    if (host && props) {
      const fields = JSON.parse(attr('data-composition-variables') || '[]')
      for (const [key, value] of Object.entries(props)) {
        const field = fields.find((f) => f.id === key)
        if (field) field.default = value
        else fields.push({ id: key, default: value })
      }
      set('data-composition-variables', JSON.stringify(fields))
    }
    let id = attr('id') || attr('data-hfz-edit-id')
    if (tag && active && !['script', 'style', 'link', 'meta', 'source', 'track', 'br'].includes(tag)) {
      serial++
      if (!id) id = '@layer-' + serial
      if (annotate && !attr('id')) set('data-hfz-edit-id', id)
    }
    if (id && Object.hasOwn(changes, id)) {
      if (seen.has(id)) throw Error('Duplicate element id: ' + id)
      seen.add(id)
      const patch = changes[id]
      if (!isObject(patch)) throw Error('Invalid edit')
      for (const [key, value] of Object.entries(patch)) {
        if (timing.has(key)) {
          if (
            !Number.isFinite(value) ||
            (key !== 'playback-rate' && value < 0) ||
            (key === 'duration' && value === 0) ||
            (key === 'track-index' && (!Number.isSafeInteger(value) || value > 1024)) ||
            (key === 'playback-rate' && (value === 0 || Math.abs(value) > 100)) ||
            (key === 'volume' && value > 256)
          )
            throw Error('Invalid clip timing or volume')
          set(
            key === 'media-start' && attr('data-playback-start') != null
              ? 'data-playback-start'
              : 'data-' + key,
            value
          )
        } else if (booleans.has(key)) {
          if (typeof value !== 'boolean') throw Error('Expected a boolean')
          if (key === 'hidden') set('data-hidden', value)
          else if (value) set(key, '')
          else node.attrs = node.attrs.filter((a) => a.name !== key)
        } else if (key === 'text') {
          if (excluded.has(tag) || node.childNodes.some((n) => n.tagName))
            throw Error('Edit leaf text only')
          node.childNodes = [{ nodeName: '#text', value: String(value), parentNode: node }]
        } else set('style', (attr('style') || '') + ';' + key + ':' + style(key, value))
      }
    }
    if (tag && excluded.has(tag) && tag !== 'template') return
    for (const child of (node.content ?? node).childNodes || []) visit(child, active || host)
  }
  visit(page)
  if (seen.size !== Object.keys(changes).length) throw Error('Element not found in source')
  return serialize(page)
}

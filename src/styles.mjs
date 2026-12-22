import postcss from 'postcss'
import selectors from 'postcss-selector-parser'
import { calculate } from 'specificity'
import { GlobalFonts } from '@napi-rs/canvas'
import fs from 'node:fs'
import path from 'node:path'

export const camel = (s) => (s.startsWith('--') ? s : s.replace(/-([a-z])/g, (_, l) => l.toUpperCase()))
// A quoted data URL can include whitespace, opposite quotes and even nested
// url(#filter) references inside SVG markup.
export function cssUrls(value) {
  const re = /url\(\s*(?:"((?:\\.|[^"\\])*)"|'((?:\\.|[^'\\])*)'|((?:\\.|[^)'"])+))\s*\)/gi
  return Array.from(value.matchAll(re), (m) =>
    (m[1] ?? m[2] ?? m[3].trim()).replace(/\\(["'()\\ ])/g, '$1')
  )
}
export function split(value, separator = ',') {
  const output = []
  let depth = 0,
    quote,
    start = 0
  for (let i = 0; i < value.length; i++) {
    const c = value[i]
    if (c === '\\') {
      i++
      continue
    }
    if (quote) {
      if (c === quote) quote = null
      continue
    }
    if (c === '"' || c === "'") {
      quote = c
      continue
    }
    if (c === '(' || c === '[') depth++
    else if (c === ')' || c === ']') depth--
    if (!depth && (separator === ' ' ? /\s/.test(c) : c === separator)) {
      const part = value.slice(start, i).trim()
      if (part) output.push(part)
      start = i + 1
    }
    if (depth < 0) throw Error('Invalid CSS ' + value)
  }
  if (quote || depth) throw Error('Invalid CSS ' + value)
  if (value.slice(start).trim()) output.push(value.slice(start).trim())
  return output
}
export function lengths(value) {
  const [a, b = a, c = a, d = b, ...extra] = split(String(value), ' ')
  if (!a || extra.length) throw Error('Invalid CSS shorthand ' + value)
  return [a, b, c, d]
}
// Evaluate length expressions with CSS percentages relative to the containing
// box. No JS evaluation. Keep unary signs separate from additive operators.
export function length(value, base = 1, font = 16, viewport = { width: 1920, height: 1080 }) {
  if (typeof value === 'number' && Number.isFinite(value)) return value
  const s = String(value).trim()
  if (/^[+-]?(?:\d*\.)?\d+(px|%)?$/.test(s)) return parseFloat(s) * (s.endsWith('%') ? base / 100 : 1)
  let i = 0
  const spaces = () => {
    while (/\s/.test(s[i] || '')) i++
  }
  function test(sym) {
    spaces()
    if (s.startsWith(sym, i)) {
      i += sym.length
      return true
    }
    return false
  }
  function fail() {
    throw Error('Invalid length ' + s)
  }
  function factor() {
    if (test('-')) return -factor()
    if (test('+')) return factor()
    for (const name of ['calc', 'clamp', 'min', 'max', '']) {
      if (!test(name + '(')) continue
      const args = [sum()]
      while (test(',')) args.push(sum())
      if (!test(')')) fail()
      if (name === 'clamp' && args.length === 3) return Math.max(args[0], Math.min(args[1], args[2]))
      if (name === 'min' || name === 'max') return Math[name](...args)
      if (args.length !== 1 || name === 'clamp') fail()
      return args[0]
    }
    const match = s.slice(i).match(/^((?:\d*\.)?\d+)(px|%|rem|em|vh|vw|vmin|vmax|pt)?/)
    if (!match) fail()
    i += match[0].length
    const { width: w, height: h } = viewport
    return (
      +match[1] *
      ({
        '%': base / 100,
        rem: 16,
        em: font,
        vw: w / 100,
        vh: h / 100,
        vmin: Math.min(w, h) / 100,
        vmax: Math.max(w, h) / 100,
        pt: 4 / 3
      }[match[2]] ?? 1)
    )
  }
  function term() {
    let n = factor()
    while (true) {
      if (test('*')) n *= factor()
      else if (test('/')) n /= factor()
      else return n
    }
  }
  function sum() {
    let n = term()
    while (true) {
      if (test('+')) n += term()
      else if (test('-')) n -= term()
      else return n
    }
  }
  if (s.length > 2048) fail()
  const n = sum()
  spaces()
  if (i !== s.length || !Number.isFinite(n)) fail()
  return n
}
const inherit =
  'color fontSize fontFamily fontWeight fontStyle fontVariant fontStretch letterSpacing wordSpacing direction lineHeight textAlign textShadow textTransform whiteSpace overflowWrap wordBreak visibility writingMode'.split(
    ' '
  )
const registered = new Set()
function face(node, local, dir, customFonts) {
  const fields = Object.fromEntries(
    node.nodes.filter((d) => d.type === 'decl').map((d) => [d.prop, d.value])
  )
  const family = fields['font-family']?.replace(/['"]/g, '').trim()
  const src = fields.src?.match(/url\(\s*['"]?([^'")]+)/i)?.[1]?.trim()
  if (!src || !family) throw Error('Missing local @font-face source or family')
  const file = local(src, dir),
    key = file + '\n' + family
  customFonts[family.toLowerCase()] = family
  if (!registered.has(key)) {
    if (!GlobalFonts.registerFromPath(file, family)) throw Error('Invalid local font ' + file)
    registered.add(key)
  }
}
function media(query, view) {
  return split(query).some((part) => {
    const negate = part.startsWith('not ')
    let yes = !/\bprint\b/.test(part)
    for (const [, key, op, value] of part.matchAll(/\((width|height)\s*(>=|<=|>|<)\s*([^)]+)\)/g)) {
      const px = length(value)
      yes &&=
        op === '>='
          ? view[key] >= px
          : op === '<='
            ? view[key] <= px
            : op === '>'
              ? view[key] > px
              : view[key] < px
    }
    for (const [, key, v] of part.matchAll(/\(([\w-]+)\s*:\s*([^)]+)\)/g)) {
      if (key === 'orientation') yes &&= (view.width > view.height ? 'landscape' : 'portrait') === v
      else if (key === 'prefers-color-scheme') yes &&= v === 'light'
      else if (key === 'prefers-reduced-motion') yes &&= v === 'no-preference'
      else if (key.endsWith('width') || key.endsWith('height')) {
        const n = view[key.split('-').at(-1)],
          limit = length(v)
        yes &&= key.startsWith('min-') ? n >= limit : key.startsWith('max-') ? n <= limit : n === limit
      } else yes = false
    }
    return negate ? !yes : yes
  })
}
function values(text, custom, trail = []) {
  let out = '',
    begin = 0
  while (true) {
    const i = text.indexOf('var(', begin)
    if (i === -1) return out + text.slice(begin)
    out += text.slice(begin, i)
    let end = i + 4,
      depth = 1
    for (; end < text.length && depth; end++) {
      if (text[end] === '(') depth++
      if (text[end] === ')') depth--
    }
    if (depth) throw Error('Unclosed var()')
    const [key, ...fallback] = split(text.slice(i + 4, end - 1))
    if (trail.includes(key) || trail.length > 64) throw Error('Cyclic CSS variable ' + key)
    const v = custom[key] ?? (fallback.length ? fallback.join(',') : undefined)
    if (v == null) throw Error('Unknown variable ' + key)
    out += values(String(v), custom, [...trail, key])
    begin = end
  }
}
const compare = (a, b) => {
  for (let i = 0; i < a.length; i++) {
    if (a[i] !== b[i]) return a[i] - b[i]
  }
  return 0
}
const read = (rule) =>
  rule.nodes.filter((x) => x.type === 'decl').map((d) => [camel(d.prop), d.value, d.important === true])
export function stylesheet(doc, file, local, view, vars, tailwind) {
  const customFonts = Object.create(null),
    keyframes = new Map()
  const rules = [],
    inline = new Map(),
    origins = new Map()
  function parseRules(nodes, dir, chain) {
    for (const node of nodes) {
      if (node.type === 'comment') continue
      if (node.type === 'atrule') {
        if (node.name === 'keyframes' || node.name === '-webkit-keyframes') {
          const frames = []
          for (const frame of node.nodes.filter((n) => n.type === 'rule')) {
            for (const position of split(frame.selector)) {
              const offset = position === 'from' ? 0 : position === 'to' ? 1 : length(position)
              frames.push({ offset, ...Object.fromEntries(read(frame).map(([k, v]) => [k, v])) })
            }
          }
          keyframes.set(
            node.params.trim(),
            frames.sort((a, b) => a.offset - b.offset)
          )
        } else if (node.name === 'font-face') face(node, local, dir, customFonts)
        else if (node.name === 'import') {
          const id = node.params.match(/^(?:url\(\s*)?["']?([^"')\s]+)/)?.[1]
          const filename = local(id, dir)
          if (chain.includes(filename) || chain.length > 16) throw Error('Circular @import ' + id)
          parseRules(
            postcss.parse(fs.readFileSync(filename, 'utf8'), { from: filename }).nodes,
            path.dirname(filename),
            [...chain, filename]
          )
        } else if (node.name === 'layer' || (node.name === 'media' && media(node.params, view)))
          parseRules(node.nodes || [], dir, chain)
        else if (!['charset', 'media'].includes(node.name)) throw Error('Unsupported CSS @' + node.name)
        continue
      }
      if (node.type !== 'rule') throw Error('Unexpected declaration outside CSS rule')
      const declarations = read(node)
      for (const rule of selectors().astSync(node.selector).nodes) {
        const selector = rule.toString().trim()
        const { A, B, C } = calculate(selector)
        rules.push({ selector, score: [0, A, B, C, rules.length], declarations, dir })
      }
    }
  }
  if (tailwind) parseRules(tailwind(doc, file), path.dirname(file), [file])
  for (const tag of doc.querySelectorAll('style, link[rel="stylesheet"]')) {
    if (tailwind && tag.getAttribute('type') === 'text/tailwindcss') continue
    if (tag.getAttribute('media') && !media(tag.getAttribute('media'), view)) continue
    const href = tag.getAttribute('href'),
      src = href ? local(href, path.dirname(file)) : file
    parseRules(
      postcss.parse(href ? fs.readFileSync(src, 'utf8') : tag.textContent, { from: src }).nodes,
      path.dirname(src),
      [src]
    )
  }
  const supplied = Object.fromEntries(Object.entries(vars).map(([k, v]) => ['--' + k, v]))
  function compute(el, parent) {
    const winner = new Map()
    const style = Object.create(null)
    for (const k of inherit) if (parent?.[k] != null) style[k] = parent[k]
    const assign = (list, score, dir) => {
      for (const [name, value, important] of list) {
        const k = name === 'background' ? 'backgroundColor' : name
        const priority = [+important, ...score]
        if (!winner.has(k) || compare(priority, winner.get(k).priority) >= 0)
          winner.set(k, { priority, value, dir })
      }
    }
    for (const rule of rules)
      if (el.matches(rule.selector)) assign(rule.declarations, rule.score, rule.dir)
    const css = el.getAttribute('style')
    if (css) {
      if (!inline.has(css)) {
        if (inline.size > 1024) inline.clear()
        inline.set(css, read(postcss.parse('x{' + css + '}', { from: file }).first))
      }
      assign(inline.get(css), [1, 0, 0, 0, 0], path.dirname(file))
    }
    const custom = { ...parent?.custom }
    for (const [key, d] of winner) if (key.startsWith('--')) custom[key] = d.value
    Object.assign(custom, supplied)
    style.customFonts = customFonts
    style.custom = custom
    for (const [key, d] of winner) {
      if (key.startsWith('--')) continue
      let v = values(d.value, custom)
      if (key === 'borderRadius' && /^calc\(infinity\s*\*\s*1px\)$/i.test(v)) v = '50%'
      if (key === 'lineHeight' && /^calc\([.0-9\s/+*()-]+\)$/.test(v)) v = String(length(v))
      if (v === 'inherit') v = parent?.[key]
      if (v == null || v === 'initial' || v === 'unset') {
        if (v !== 'unset' || !inherit.includes(key)) delete style[key]
        continue
      }
      if (/^(margin|padding|inset)(Block|Inline)$/.test(key)) {
        const [one, two = one] = split(v, ' ')
        const isBlock = key.endsWith('Block')
        const name = key.replace(/Block$|Inline$/, '')
        const prop = (s) => (name === 'inset' ? s.toLowerCase() : name + s)
        style[prop(isBlock ? 'Top' : 'Left')] = one
        style[prop(isBlock ? 'Bottom' : 'Right')] = two
      } else if (key === 'inset') {
        const [top, right, bottom, left] = lengths(v)
        Object.assign(style, { left, right, top, bottom })
      } else if ((key === 'backgroundImage' || key === 'backgroundColor') && /^url\(/.test(v)) {
        const [url] = cssUrls(v)
        if (!url) throw Error('Invalid background URL')
        style.backgroundSrc = local(url, d.dir)
        const trailing = v
          .replace(/^url\(\s*(?:"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'|[^)]*)\s*\)\s*/, '')
          .trim()
        if (trailing) {
          const rest = trailing
            .replace(/\b(no-repeat|repeat-x|repeat-y|repeat)\b/, (value) => {
              style.backgroundRepeat = value
              return ''
            })
            .trim()
          const [pos, size] = split(rest, '/')
          if (pos) style.backgroundPosition = pos
          if (size) style.backgroundSize = size
        }
      } else if (key === 'backgroundImage' && v !== 'none') style.backgroundColor = v
      else style[key] = v
    }
    // Inherited percentages and em units refer to the computed parent size.
    // Resolve once so grandchildren do not compound the same relative value.
    if (style.fontSize != null) {
      const base = parseFloat(parent?.fontSize ?? 16)
      style.fontSize = length(style.fontSize, base, base, view) + 'px'
    }
    if (style.color === 'currentColor') style.color = parent?.color || 'black'
    for (const key of ['backgroundColor', 'borderColor', 'boxShadow', 'textShadow'])
      if (style[key]) style[key] = style[key].replace(/currentColor/gi, style.color || 'black')
    origins.set(el, style)
    return style
  }
  return {
    keyframes,
    observesInlineStyle: rules.some((rule) => /\[\s*style\b/i.test(rule.selector)),
    compute,
    computed(el) {
      const s = origins.get(el) || {}
      return {
        ...s,
        getPropertyValue(k) {
          return k.startsWith('--') ? s.custom?.[k] || '' : s[camel(k)] || ''
        }
      }
    }
  }
}

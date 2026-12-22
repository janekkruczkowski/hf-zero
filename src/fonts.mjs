import { GlobalFonts, createCanvas, Path2D } from '@napi-rs/canvas'
import { openSync } from 'fontkit'
import { createRequire } from 'node:module'
import { split } from './styles.mjs'
import fs from 'node:fs'

const require = createRequire(import.meta.url)
const aliases = new Map()
for (const [family, names] of Object.entries({
  inter: [
    'Helvetica',
    'Helvetica Neue',
    'Helvetica Bold',
    'Arial',
    'Inter',
    'Avenir',
    'Avenir Next',
    'Tahoma',
    'Calibri',
    'Verdana',
    'SF Pro',
    'SF Pro Display',
    'SF Pro Text',
    'Noto Sans',
    'DejaVu Sans',
    'Liberation Sans',
    'Trebuchet MS',
    'Lucida Grande',
    'system-ui',
    'sans-serif',
    '-apple-system',
    'BlinkMacSystemFont'
  ],
  'jetbrains-mono': [
    'Courier New',
    'Courier',
    'Menlo',
    'Monaco',
    'Consolas',
    'SF Mono',
    'JetBrains Mono',
    'Liberation Mono',
    'DejaVu Sans Mono',
    'monospace'
  ],
  'eb-garamond': [
    'EB Garamond',
    'Garamond',
    'Georgia',
    'Times',
    'Times New Roman',
    'Cambria',
    'Palatino',
    'Book Antiqua',
    'serif'
  ],
  'league-gothic': ['Bebas Neue', 'League Gothic'],
  montserrat: ['Futura', 'Montserrat', 'Arial Black', 'DIN Alternate'],
  outfit: ['Outfit'],
  roboto: ['Roboto', 'Segoe UI']
}))
  for (const name of names) aliases.set(name.toLowerCase(), family)
const bundled = new Map(),
  loaded = new Map()
function loadFace(file, alias) {
  const key = file + '|' + alias
  if (!loaded.has(key)) {
    const font = GlobalFonts.registerFromPath(file, alias)
    if (!font) throw Error('Failed to register font ' + file)
    loaded.set(key, font)
  }
  return alias
}
export function localFace(file, alias) {
  return loadFace(file, alias)
}
// Hyperframes embeds only the Latin subset and three upright faces for
// these families. Match the available CSS weights before choosing a glyph.
const sansFallback = ['Liberation Sans', 'Arial'].find((name) => GlobalFonts.has(name))
const threeWeights = new Set(['inter', 'montserrat', 'outfit', 'roboto'])
export function linuxTypography() {
  const profile = process.env.HFZ_FONT_PROFILE || 'auto'
  if (profile === 'linux') return true
  if (profile === 'extended') return false
  if (profile !== 'auto') throw Error('HFZ_FONT_PROFILE must be auto, linux or extended')
  return process.platform === 'linux' && sansFallback === 'Liberation Sans'
}
function resolveFamily(family, weight, style, custom) {
  const name = family.replace(/['"]/g, '').trim()
  const id = name.toLowerCase()
  if (custom?.[id]) return [custom[id]]
  const font = aliases.get(id)
  if (!font) return [name]
  const numeric = weight === 'bold' || weight === 'bolder' ? 700 : parseInt(weight) || 400
  const match = linuxTypography() && threeWeights.has(font) && style !== 'italic'
  const w = match
    ? numeric <= 500
      ? 400
      : numeric <= 700
        ? 700
        : 900
    : font === 'league-gothic'
      ? 400
      : Math.max(
          font === 'eb-garamond' ? 400 : 100,
          Math.min(
            ['eb-garamond', 'jetbrains-mono'].includes(font) ? 800 : 900,
            Math.round(numeric / 100) * 100
          )
        )
  const s = style === 'italic' && font !== 'league-gothic' ? 'italic' : 'normal'
  const key = font + '-' + w + '-' + s
  if (!bundled.has(key)) {
    const list = []
    for (const script of ['latin', 'latin-ext', 'cyrillic', 'greek', 'vietnamese']) {
      try {
        const file = require.resolve(
          '@fontsource/' + font + '/files/' + font + '-' + script + '-' + w + '-' + s + '.woff2'
        )
        list.push(loadFace(file, 'HFZ-' + key + '-' + script))
      } catch (error) {
        if (error.code !== 'MODULE_NOT_FOUND') throw error
      }
    }
    bundled.set(key, list.length ? list : [name])
  }
  const faces = bundled.get(key)
  return match && sansFallback ? [faces[0], sansFallback, ...faces.slice(1)] : faces
}
const faceMetrics = new Map()
export function fontPlan(o) {
  const fonts = split(o.fontFamily || 'Helvetica').flatMap((s) =>
    resolveFamily(s, o.fontWeight, o.fontStyle, o.customFonts)
  )
  const family = [...new Set(fonts)].map((f) => '"' + f.replace(/['"]/g, '') + '"').join(', ')
  const prefix = (o.fontStyle || 'normal') + ' ' + (o.fontWeight || 400) + ' ' + o.fontSize + 'px '
  const css = prefix + family + ', sans-serif'
  if (!sansFallback || fonts[1] !== sansFallback) return { css }
  const primary = fonts[0]
  const [, name, weight] = primary.split('-')
  if (!threeWeights.has(name) || !primary.startsWith('HFZ-')) return { css }
  if (!faceMetrics.has(primary)) {
    const face = openSync(fontAsset(name, Number(weight)))
    faceMetrics.set(primary, {
      coverage: new Set(face.characterSet),
      ascent: face.ascent / face.unitsPerEm
    })
  }
  return { css, ...faceMetrics.get(primary), fallback: prefix + '"' + sansFallback + '"' }
}
export function fontString(o) {
  return fontPlan(o).css
}
export function fontAsset(name, weight = 400, subset = 'latin', style = 'normal') {
  const font = aliases.get(name.toLowerCase())
  if (!font) throw Error('Unknown bundled family ' + name)
  if (
    !['latin', 'latin-ext', 'greek', 'greek-ext', 'cyrillic', 'vietnamese'].includes(subset) ||
    !['normal', 'italic'].includes(style) ||
    !Number.isInteger(weight)
  )
    throw Error('Invalid font variant')
  return require.resolve(
    '@fontsource/' + font + '/files/' + font + '-' + subset + '-' + weight + '-' + style + '.woff2'
  )
}
// Pack the glyphs actually used. Shape whole runs to preserve ligatures and
// joining forms. Glyph positions stay in logical units across atlas pages.
export function glyphAtlas(
  files,
  strings,
  { size = 36, pageSize = 1024, padding = 2, maxPages = 16 } = {}
) {
  if (
    !Array.isArray(files) ||
    !files.length ||
    !Array.isArray(strings) ||
    !Number.isInteger(size) ||
    size <= 0 ||
    !Number.isInteger(pageSize) ||
    pageSize < 16 ||
    pageSize > 4096 ||
    !Number.isInteger(padding) ||
    padding < 0 ||
    !Number.isInteger(maxPages) ||
    maxPages < 1 ||
    maxPages * pageSize ** 2 > 67108864
  )
    throw Error('Invalid glyph atlas budget')
  const fonts = files.map((src) => {
    const font = openSync(fs.realpathSync(src))
    return font.fonts?.[0] ?? font
  })
  const glyphs = new Map(),
    pages = [],
    runs = []
  const segmenter = new Intl.Segmenter('und', { granularity: 'grapheme' })
  let x = 0,
    y = 0,
    row = 0
  function page() {
    if (pages.length >= maxPages) throw Error('Glyph atlas is full')
    pages.push(createCanvas(pageSize, pageSize))
    x = y = row = 0
  }
  function place(g, index, scale) {
    const key = index + ':' + g.id
    if (glyphs.has(key)) return key
    const box = g.bbox
    const left = Math.floor(box.minX * scale),
      top = Math.ceil(box.maxY * scale)
    const w = Number.isFinite(left) ? Math.max(1, Math.ceil(box.maxX * scale) - left) + 2 * padding : 1
    const h = Number.isFinite(top) ? Math.max(1, top - Math.floor(box.minY * scale)) + 2 * padding : 1
    if (w > pageSize || h > pageSize) throw Error('Glyph does not fit on page')
    if (x + w > pageSize) {
      x = 0
      y += row
      row = 0
    }
    if (!pages.length || y + h > pageSize) page()
    const ctx = pages.at(-1).getContext('2d')
    if (g.path.commands.length) {
      ctx.save()
      ctx.translate(x + padding - left, y + padding + top)
      ctx.scale(scale, -scale)
      ctx.fillStyle = 'white'
      ctx.fill(new Path2D(g.path.toSVG()))
      ctx.restore()
    }
    glyphs.set(key, {
      page: pages.length - 1,
      x,
      y,
      width: w,
      height: h,
      left: (left || 0) - padding,
      top: (top || 0) + padding,
      advance: g.advanceWidth * scale
    })
    row = Math.max(row, h)
    x += w
    return key
  }
  for (const text of strings) {
    const spans = []
    for (const { segment } of segmenter.segment(String(text))) {
      let index = fonts.findIndex((f) =>
        Array.from(segment).every((ch) => f.hasGlyphForCodePoint(ch.codePointAt(0)))
      )
      if (index < 0) index = 0
      if (spans.at(-1)?.index === index) spans.at(-1).text += segment
      else spans.push({ text: segment, index })
    }
    const positions = []
    let cursor = 0
    for (const { text, index } of spans) {
      const font = fonts[index],
        scale = size / font.unitsPerEm
      const result = font.layout(text)
      result.glyphs.forEach((g, i) => {
        const advance = result.positions[i]
        positions.push({
          key: place(g, index, scale),
          x: cursor + advance.xOffset * scale,
          y: -advance.yOffset * scale
        })
        cursor += advance.xAdvance * scale
      })
    }
    runs.push({ text, positions, advance: cursor })
  }
  return { pages, glyphs, runs, size, pageSize }
}

import Yoga from 'yoga-layout'
import { linuxTypography } from './fonts.mjs'
import { length, split, lengths } from './styles.mjs'
import { paragraph } from './typography.mjs'

const token = (x) => x.toUpperCase().replaceAll('-', '_')
const absolute = (n) => ['fixed', 'absolute'].includes(n.style.position)
const active = (n) => n.o && !n.hidden && !absolute(n)
export function edges(s, prop, width) {
  const values = lengths(s[prop] ?? '0')
  return ['Top', 'Right', 'Bottom', 'Left'].map((key, i) => {
    const size = s[prop + key] ?? values[i]
    return size === 'auto' ? 0 : length(size, width)
  })
}
function gaps(s, width, height) {
  const [row = '0', column = row] = split(s.gap || '0', ' ')
  return [length(s.rowGap ?? row, height), length(s.columnGap ?? column, width)]
}
export function natural(n, width = Infinity) {
  const { o, style: s } = n
  const [t, r, b, l] = o.padding || [0, 0, 0, 0]
  if (s.maxWidth && !s.maxWidth.endsWith('%') && s.maxWidth !== 'none')
    width = Math.min(width, length(s.maxWidth, width))
  const txt = o.textContent ? paragraph(o, Math.max(0, width - r - l)) : { width: 0, height: 0 }
  const items = n.children.filter(active)
  const isRow = s.display === 'flex' && !(s.flexDirection || 'row').startsWith('column')
  let w = txt.width,
    h = txt.height
  for (const child of items) {
    const measured = natural(child, Math.max(0, width - r - l))
    const [mt, mr, mb, ml] = edges(child.style, 'margin', o.width)
    const cw =
      (child.style.width != null && !child.style.width.endsWith('%') && child.style.width !== 'auto'
        ? child.o.width
        : measured.width) +
      ml +
      mr
    const ch =
      (child.style.height != null && !child.style.height.endsWith('%') && child.style.height !== 'auto'
        ? child.o.height
        : measured.height) +
      mt +
      mb
    w = isRow ? w + cw : Math.max(w, cw)
    h = isRow ? Math.max(h, ch) : h + ch
  }
  if (items.length > 1 && (s.display === 'flex' || s.display === 'grid')) {
    const [row, column] = gaps(s, o.width, o.height)
    if (isRow) w += column * (items.length - 1)
    else h += row * (items.length - 1)
  }
  return { width: w + r + l, height: h + t + b }
}
function enumValue(key, value) {
  const v =
    Yoga[
      key +
        '_' +
        token(
          value
            .replace(/^nowrap$/, 'no-wrap')
            .replace(/^start$/, 'flex-start')
            .replace(/^end$/, 'flex-end')
        )
    ]
  if (v == null) throw Error('Invalid ' + key + ' value ' + value)
  return v
}
function assign(n, key, val, base) {
  if (val === 'auto' || String(val).endsWith('%')) n[key](val)
  else n[key](length(val, base))
}
function flex(s) {
  const x = split(s.flex || '', ' ')
  if (!x.length) return {}
  if (x[0] === 'none') return { flexGrow: 0, flexShrink: 0, flexBasis: 'auto' }
  if (x[0] === 'auto') return { flexGrow: 1, flexShrink: 1, flexBasis: 'auto' }
  const [first, second, last] = x
  return {
    flexGrow: Number.isFinite(+first) ? +first : 1,
    flexShrink: second != null && Number.isFinite(+second) ? +second : 1,
    flexBasis:
      last ??
      (second != null && !Number.isFinite(+second) ? second : !Number.isFinite(+first) ? first : '0%')
  }
}
const fractionalLayout = Yoga.Config.create()
fractionalLayout.setPointScaleFactor(0)
export function flexLayout(parent, style, items) {
  const fractional = linuxTypography()
  const makeNode = () => (fractional ? Yoga.Node.createWithConfig(fractionalLayout) : Yoga.Node.create())
  const box = makeNode()
  const { width: w, height: h } = parent
  const list = items.filter(active).sort((a, b) => (+a.style.order || 0) - (+b.style.order || 0))
  const sides = [Yoga.EDGE_TOP, Yoga.EDGE_RIGHT, Yoga.EDGE_BOTTOM, Yoga.EDGE_LEFT]
  try {
    box.setWidth(w)
    box.setHeight(h)
    box.setFlexDirection(enumValue('FLEX_DIRECTION', style.flexDirection || 'row'))
    box.setJustifyContent(enumValue('JUSTIFY', style.justifyContent || 'flex-start'))
    box.setAlignItems(enumValue('ALIGN', style.alignItems || 'stretch'))
    box.setAlignContent(enumValue('ALIGN', style.alignContent || 'stretch'))
    box.setFlexWrap(enumValue('WRAP', style.flexWrap || 'nowrap'))
    const [row, column] = gaps(style, w, h)
    box.setGap(Yoga.GUTTER_ROW, row)
    box.setGap(Yoga.GUTTER_COLUMN, column)
    // Geometry already resolved percentages against the containing block.
    // Recalculating from the padded width would move both axes a second time.
    parent.padding.forEach((v, i) => box.setPadding(sides[i], v))
    list.forEach((item, i) => {
      const n = makeNode()
      box.insertChild(n, i)
      const s = { flexShrink: 1, ...flex(item.style), ...item.style }
      if (!s.width && item.attr.width) s.width = item.attr.width
      if (!s.height && item.attr.height) s.height = item.attr.height
      for (const k of [
        'width',
        'height',
        'flexGrow',
        'flexShrink',
        'flexBasis',
        'minWidth',
        'maxWidth',
        'minHeight',
        'maxHeight'
      ]) {
        if (s[k] != null && !/^(max|min)-content$/.test(s[k]))
          assign(
            n,
            'set' + k[0].toUpperCase() + k.slice(1),
            s[k],
            k.toLowerCase().includes('height') ? h : w
          )
      }
      if (s.aspectRatio) n.setAspectRatio(length('calc(' + s.aspectRatio + ')'))
      const margin = lengths(s.margin ?? '0')
      edges(s, 'margin', w).forEach((v, j) => {
        if ((s['margin' + ['Top', 'Right', 'Bottom', 'Left'][j]] ?? margin[j]) === 'auto')
          n.setMarginAuto(sides[j])
        else n.setMargin(sides[j], v)
      })
      if (s.alignSelf) n.setAlignSelf(enumValue('ALIGN', s.alignSelf))
      if (item.o.textContent || item.children.some(active)) {
        n.setMeasureFunc((width, wm, height, hm) => {
          const measured = natural(item, wm === Yoga.MEASURE_MODE_UNDEFINED ? Infinity : width)
          const limit = (v, m, t) =>
            m === Yoga.MEASURE_MODE_EXACTLY ? t : m === Yoga.MEASURE_MODE_AT_MOST ? Math.min(v, t) : v
          return { width: limit(measured.width, wm, width), height: limit(measured.height, hm, height) }
        })
      }
    })
    box.calculateLayout(w, h, style.direction === 'rtl' ? Yoga.DIRECTION_RTL : Yoga.DIRECTION_LTR)
    list.forEach(({ o }, i) => {
      const { left, top, width, height } = box.getChild(i).getComputedLayout()
      Object.assign(o, { left, top, width, height })
    })
  } finally {
    box.freeRecursive()
  }
}
const MAX_TRACKS = 2048
function definitions(value, size, gap) {
  const units = [],
    named = new Map()
  function append(pattern, level) {
    if (level > 8) throw Error('Grid repeat nesting limit')
    for (const token of split(pattern, ' ')) {
      if (token.startsWith('[')) {
        for (const name of token.slice(1, -1).split(/\s+/)) named.set(name, units.length)
        continue
      }
      if (token.startsWith('repeat(')) {
        const [n, child] = split(token.slice(7, -1))
        let count = Number(n)
        if (n === 'auto-fill' || n === 'auto-fit') {
          const first = split(child, ' ')[0]
          const min = first.startsWith('minmax(') ? split(first.slice(7, -1))[0] : first
          count = Math.max(1, Math.floor((size + gap) / (length(min, size) + gap)))
        }
        if (!Number.isInteger(count) || count < 1 || count > MAX_TRACKS)
          throw Error('Grid repeat exceeds budget')
        for (let i = 0; i < count; i++) append(child, level + 1)
      } else units.push(token)
      if (units.length > MAX_TRACKS) throw Error('Too many grid tracks')
    }
  }
  if (value && value !== 'none') append(value, 0)
  return { units, named }
}
function position(spec, start, end, axis) {
  let [a, b] = split(spec || 'auto', '/')
  a = start ?? a
  b = end ?? b
  function coord(token) {
    if (!token || token === 'auto' || token.startsWith('span ')) return null
    if (axis.named.has(token)) return axis.named.get(token)
    const k = +token
    if (!Number.isInteger(k) || !k || Math.abs(k) > MAX_TRACKS) throw Error('Invalid grid line ' + token)
    return k < 0 ? Math.max(0, axis.units.length + k + 1) : k - 1
  }
  const x = coord(a),
    y = coord(b)
  let span =
    x != null && y != null
      ? y - x
      : parseInt([a, b].find((t) => t?.startsWith('span '))?.slice(5) ?? '1', 10)
  if (!Number.isInteger(span) || span < 1 || span > MAX_TRACKS) throw Error('Invalid grid span')
  return { index: x ?? (y != null ? Math.max(0, y - span) : null), span }
}
function distribute(align, left, n) {
  if (align === 'center') return [left / 2, 0]
  if (align === 'end' || align === 'flex-end') return [left, 0]
  if (align === 'space-between' && n > 1) return [0, Math.max(0, left / (n - 1))]
  if (align === 'space-evenly') return [left / (n + 1), left / (n + 1)]
  if (align === 'space-around') return [left / (2 * n), left / n]
  return [0, 0]
}
function sizeAxis(axis, dimension, size, offset, gap, align, items) {
  const { units } = axis
  const minimum = units.map((_, i) =>
    Math.max(
      0,
      ...items
        .filter((p) => p[dimension].index === i && p[dimension].span === 1)
        .map((p) => p.measure[dimension])
    )
  )
  const list = units.map((unit, i) => {
    const mm = unit.startsWith('minmax(')
    const [min, max] = mm ? split(unit.slice(7, -1)) : [unit, unit]
    const fraction = max.endsWith('fr') ? Number(max.slice(0, -2)) : 0
    const value = (s) =>
      s === 'auto' || s === 'min-content' || s === 'max-content'
        ? minimum[i]
        : s.endsWith('fr')
          ? 0
          : s.startsWith('fit-content(')
            ? Math.min(minimum[i], length(s.slice(12, -1), size))
            : length(s, size)
    const floor = value(min)
    const cap = max === 'auto' || fraction ? Infinity : Math.max(floor, value(max))
    if (!(floor >= 0 && fraction >= 0)) throw Error('Invalid grid track ' + unit)
    return { length: floor, fraction, cap, auto: max === 'auto' }
  })
  const available = () => size - (list.length - 1) * gap - list.reduce((sum, c) => sum + c.length, 0)
  const shares = list.filter((c) => c.fraction > 0)
  while (shares.length) {
    const free = Math.max(0, available() + shares.reduce((sum, c) => sum + c.length, 0))
    const unit =
      free /
      Math.max(
        1,
        shares.reduce((sum, c) => sum + c.fraction, 0)
      )
    const i = shares.findIndex((c) => c.length > unit * c.fraction)
    if (i < 0) {
      for (const c of shares) c.length = unit * c.fraction
      break
    }
    shares.splice(i, 1)
  }
  const growers = list.filter(
    (c) =>
      c.cap > c.length && !c.fraction && (!c.auto || !align || align === 'stretch' || align === 'normal')
  )
  while (growers.length && available() > 0.001) {
    const left = available() / growers.length
    for (const c of growers) c.length = Math.min(c.cap, c.length + left)
    for (let i = growers.length - 1; i >= 0; i--)
      if (growers[i].length >= growers[i].cap) growers.splice(i, 1)
  }
  const [first, extra] = distribute(align, available(), list.length)
  let at = offset + first
  for (const unit of list) {
    unit.start = at
    at += unit.length + gap + extra
  }
  return ({ index, span }) => {
    const start = list[index].start,
      end = list[index + span - 1]
    return { start, length: end.start + end.length - start }
  }
}
export function gridLayout(parent, s, children) {
  const [t, r, b, l] = parent.padding
  const width = parent.width - l - r,
    height = parent.height - t - b
  const [gy, gx] = gaps(s, width, height)
  const cols = definitions(s.gridTemplateColumns, width, gx)
  const rows = definitions(s.gridTemplateRows, height, gy)
  const areas = new Map()
  const strings = [...(s.gridTemplateAreas || '').matchAll(/["']([^"']+)["']/g)].map((m) =>
    m[1].trim().split(/\s+/)
  )
  for (const [y, line] of strings.entries()) {
    if (line.length !== strings[0].length) throw Error('Inconsistent grid-template-areas')
    line.forEach((name, x) => {
      if (/^\.+$/.test(name)) return
      if (!areas.has(name)) areas.set(name, { left: x, right: x, top: y, bottom: y })
      const a = areas.get(name)
      a.right = Math.max(x, a.right)
      a.bottom = y
    })
  }
  function extend(axis, n, implicit) {
    if (n > MAX_TRACKS) throw Error('Too many implicit tracks')
    const values = split(implicit || '1fr', ' ')
    let i = 0
    while (axis.units.length < n) axis.units.push(values[i++ % values.length])
  }
  extend(cols, Math.max(1, strings[0]?.length || 0), s.gridAutoColumns)
  extend(rows, Math.max(1, strings.length), s.gridAutoRows)
  const list = children
    .filter(active)
    .sort((a, b) => (+a.style.order || 0) - (+b.style.order || 0))
    .map((n) => {
      const st = n.style
      const area = areas.get(st.gridArea)
      const [y1, x1, y2, x2] = area ? [] : split(st.gridArea || '', '/')
      const x = area
        ? { index: area.left, span: area.right - area.left + 1 }
        : position(st.gridColumn, st.gridColumnStart ?? x1, st.gridColumnEnd ?? x2, cols)
      const y = area
        ? { index: area.top, span: area.bottom - area.top + 1 }
        : position(st.gridRow, st.gridRowStart ?? y1, st.gridRowEnd ?? y2, rows)
      const measured = natural(n)
      return {
        n,
        width: x,
        height: y,
        measure: {
          width:
            st.width != null && st.width !== 'auto' && !st.width.endsWith('%')
              ? n.o.width
              : measured.width,
          height:
            st.height != null && st.height !== 'auto' && !st.height.endsWith('%')
              ? n.o.height
              : measured.height
        }
      }
    })
  const occupied = new Set(),
    vertical = s.gridAutoFlow?.includes('column'),
    dense = s.gridAutoFlow?.includes('dense')
  const cells = (x, y, w, h, mark = false) => {
    if (w * h > 100000 || x + w > MAX_TRACKS || y + h > MAX_TRACKS)
      throw Error('Grid placement exceeds budget')
    for (let j = y; j < y + h; j++)
      for (let i = x; i < x + w; i++) {
        const key = j * MAX_TRACKS + i
        if (mark) occupied.add(key)
        else if (occupied.has(key)) return false
      }
    return true
  }
  let next = 0
  for (const item of [...list].sort(
    (a, b) =>
      Number(b.width.index != null && b.height.index != null) -
      Number(a.width.index != null && a.height.index != null)
  )) {
    const { width: c, height: r } = item
    extend(cols, (c.index ?? 0) + c.span, s.gridAutoColumns)
    extend(rows, (r.index ?? 0) + r.span, s.gridAutoRows)
    if (c.index == null || r.index == null) {
      const partial = c.index != null || r.index != null
      let attempt = dense || partial ? 0 : next
      for (; attempt < MAX_TRACKS * MAX_TRACKS; attempt++) {
        const x =
          c.index ??
          (partial
            ? attempt
            : vertical
              ? Math.floor(attempt / rows.units.length)
              : attempt % cols.units.length)
        const y =
          r.index ??
          (partial
            ? attempt
            : vertical
              ? attempt % rows.units.length
              : Math.floor(attempt / cols.units.length))
        if (!partial && (vertical ? y + r.span > rows.units.length : x + c.span > cols.units.length))
          continue
        if (!cells(x, y, c.span, r.span)) continue
        c.index = x
        r.index = y
        if (!partial) next = attempt + 1
        break
      }
      if (c.index == null || r.index == null) throw Error('Unable to place grid item')
    }
    extend(cols, c.index + c.span, s.gridAutoColumns)
    extend(rows, r.index + r.span, s.gridAutoRows)
    cells(c.index, r.index, c.span, r.span, true)
  }
  const x = sizeAxis(cols, 'width', width, l, gx, s.justifyContent, list)
  for (const item of list)
    if (item.n.o.textContent && !item.n.style.height)
      item.measure.height = natural(item.n, x(item.width).length).height
  const y = sizeAxis(rows, 'height', height, t, gy, s.alignContent, list)
  const [align, justify = align] = split(s.placeItems || 'stretch', ' ')
  for (const item of list) {
    const { n } = item,
      st = n.style,
      o = n.o
    const [mt, mr, mb, ml] = edges(st, 'margin', width)
    const [ay, ax = ay] = split(st.placeSelf || '', ' ')
    function set(axis, name, pos, before, after, alignment) {
      const room = axis.length - before - after
      const size = st[name] ?? n.attr[name]
      const value =
        size == null || size === 'auto'
          ? alignment === 'stretch' || alignment === 'normal'
            ? room
            : item.measure[name]
          : length(size, room)
      o[name] = Math.max(0, value)
      o[pos] = axis.start + before + distribute(alignment, room - o[name], 1)[0]
    }
    set(x(item.width), 'width', 'left', ml, mr, st.justifySelf ?? ax ?? s.justifyItems ?? justify)
    set(y(item.height), 'height', 'top', mt, mb, st.alignSelf ?? ay ?? s.alignItems ?? align)
  }
}

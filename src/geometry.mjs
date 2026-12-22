import { length, lengths, split } from './styles.mjs'
import { edges, flexLayout, gridLayout, natural } from './layout.mjs'
import { paragraph } from './typography.mjs'

const zero = [0, 0, 0, 0]
const auto = (x) => x == null || x === 'auto'
function rotate(v) {
  if (v.endsWith('turn')) return parseFloat(v) * 360
  if (v.endsWith('rad')) return (parseFloat(v) * 180) / Math.PI
  return length(v.replace(/deg$/, ''))
}
export function transform(obj, css) {
  if (!css || css === 'none') return
  if (typeof css !== 'string') throw Error('Invalid transform')
  const parts = split(css.replace(/\)(?=[a-z])/gi, ') '), ' ')
  const { width: w, height: h } = obj
  for (const part of parts) {
    const m = part.match(/^([a-zA-Z0-9]+)\((.+)\)$/)
    if (!m) throw Error('Invalid transform ' + part)
    const [, name, raw] = m
    const args = split(raw, raw.includes(',') ? ',' : ' ')
    const [a, b] = args
    switch (name) {
      case 'translate':
      case 'translate3d':
        if (name === 'translate3d' && length(args[2]) !== 0)
          throw Error('Non-zero Z translation needs the 3D layer')
        obj.x += length(a, w)
        obj.y += length(b ?? 0, h)
        break
      case 'translateX':
        obj.x += length(a, w)
        break
      case 'translateY':
        obj.y += length(a, h)
        break
      case 'rotate':
      case 'rotateZ':
        obj.rotation += rotate(a)
        break
      case 'scale':
        // A later GSAP scale tween replaces the CSS uniform scale.
        if (b == null || length(a) === length(b)) obj.scale *= length(a)
        else {
          obj.scaleX *= length(a)
          obj.scaleY *= length(b)
        }
        break
      case 'scaleX':
      case 'scaleY':
        obj[name] *= length(a)
        break
      case 'skew':
      case 'skewX':
        obj.skewX += rotate(a)
        if (b) obj.skewY += rotate(b)
        break
      case 'skewY':
        obj.skewY += rotate(a)
        break
      case 'matrix':
        if (args.length !== 6 || args.some((x) => !Number.isFinite(+x)))
          throw Error('Invalid CSS matrix')
        obj.matrix = args.map(Number)
        break
      default:
        throw Error('Unsupported transform ' + name)
    }
  }
}
function compute(node, parent, view, root, override) {
  const a = node.attr,
    s = node.style
  const pw = parent?.width ?? view.width,
    ph = parent?.height ?? view.height
  const size = parent?.fontSize ?? 16
  const fontSize = length(s.fontSize ?? size, size, size, view)
  const px = (v, base = 1) => length(v, base, fontSize, view)
  const padding = edges(s, 'padding', pw)
  const margin = edges(s, 'margin', pw)
  const width = root ? view.width : (s.width ?? a.width ?? a['data-width'])
  const height = root ? view.height : (s.height ?? a.height ?? a['data-height'])
  function dim(v, base, start, end) {
    if (!auto(v) && !['min-content', 'max-content', 'fit-content'].includes(v)) return px(v, base)
    return base - (!auto(start) && !auto(end) ? px(start, base) + px(end, base) : 0)
  }
  const o = {
    id: a.id,
    textContent: node.text,
    width: dim(width, pw, s.left, s.right),
    height: dim(height, ph, s.top, s.bottom),
    x: 0,
    y: 0,
    xPercent: 0,
    yPercent: 0,
    rotation: 0,
    scale: 1,
    scaleX: 1,
    scaleY: 1,
    skewX: 0,
    skewY: 0,
    opacity: px(s.opacity ?? 1),
    visibility: s.visibility || 'visible',
    display: s.display || 'block',
    backgroundImage: s.backgroundSrc,
    backgroundRepeat: s.backgroundRepeat || 'repeat',
    backgroundSize: s.backgroundSize,
    backgroundPosition: s.backgroundPosition,
    clipPath: s.clipPath || s.WebkitClipPath || 'none',
    maskImage: s.maskImage || s.WebkitMaskImage || s.mask || s.WebkitMask || 'none',
    maskKeys: (node.maskKeys ??= { clip: {}, image: {} }),
    layoutKey: node.text ? (node.layoutKey ??= {}) : undefined,
    backgroundColor: s.backgroundColor === 'none' ? 'transparent' : s.backgroundColor || 'transparent',
    customFonts: s.customFonts,
    color: s.color || 'black',
    fontSize,
    fontFamily: s.fontFamily || 'Helvetica',
    fontWeight: s.fontWeight || '400',
    fontStyle: s.fontStyle || 'normal',
    lineHeight: s.lineHeight,
    textAlign: s.textAlign || 'start',
    direction: s.direction || a.dir || parent?.direction || 'ltr',
    whiteSpace: s.whiteSpace,
    textTransform: s.textTransform,
    wordBreak: s.wordBreak,
    overflowWrap: s.overflowWrap,
    textDecoration: s.textDecoration ?? s.textDecorationLine,
    textShadow: s.textShadow,
    textStroke: s.WebkitTextStroke,
    lineClamp: Number(s.WebkitLineClamp ?? s.lineClamp) || 0,
    letterSpacing: s.letterSpacing === 'normal' ? 0 : px(s.letterSpacing ?? 0),
    wordSpacing: s.wordSpacing === 'normal' ? 0 : px(s.wordSpacing ?? 0),
    zIndex: auto(s.zIndex) ? 0 : px(s.zIndex),
    padding,
    boxShadow: s.boxShadow,
    mixBlendMode: s.mixBlendMode || 'normal',
    filter: s.filter || 'none',
    backdropFilter: s.backdropFilter || 'none',
    transformOrigin: s.transformOrigin || '50% 50%',
    objectFit: s.objectFit || 'fill',
    objectPosition: s.objectPosition || '50% 50%',
    border: s.border,
    borderStyle: s.borderStyle,
    borderWidth: s.borderWidth,
    borderColor: s.borderColor
  }
  if (
    (s.backgroundClip === 'text' || s.WebkitBackgroundClip === 'text') &&
    /^(linear|radial|conic)-gradient\(/.test(o.backgroundColor)
  ) {
    o.textGradient = o.backgroundColor
    o.backgroundColor = 'transparent'
  } else if (s.WebkitTextFillColor) o.color = s.WebkitTextFillColor
  if (o.direction === 'auto')
    o.direction = /^[^\p{L}]*[\u0590-\u08ff]/u.test(o.textContent) ? 'rtl' : 'ltr'
  if (s.aspectRatio && s.aspectRatio !== 'auto') {
    const aspect = length('calc(' + s.aspectRatio + ')')
    if (!(aspect > 0)) throw Error('Invalid aspect ratio')
    if (auto(height)) o.height = o.width / aspect
    else if (auto(width)) o.width = o.height * aspect
  }
  const bounds = (value, min, max, base) =>
    Math.max(
      !auto(min) ? px(min, base) : 0,
      Math.min(max && max !== 'none' ? px(max, base) : Infinity, value)
    )
  const positioned = s.position === 'absolute' || s.position === 'fixed'
  const intrinsicWidth =
    !root &&
    o.textContent &&
    (['max-content', 'fit-content', 'min-content'].includes(s.width) ||
      (positioned && auto(width) && (auto(s.left) || auto(s.right))))
  const padX = padding[1] + padding[3],
    padY = padding[0] + padding[2]
  const borderBox = s.boxSizing === 'border-box'
  if (intrinsicWidth) {
    const available = Math.max(
      0,
      pw -
        padX -
        margin[3] -
        margin[1] -
        (auto(s.left) ? 0 : px(s.left, pw)) -
        (auto(s.right) ? 0 : px(s.right, pw))
    )
    const p = paragraph(
      o,
      s.width === 'max-content' ? Infinity : s.width === 'min-content' ? 0 : available
    )
    o.width = p.width + (borderBox ? padX : 0)
  }
  o.width = bounds(o.width, s.minWidth, s.maxWidth, pw)
  if (!root && !borderBox && (!auto(width) || intrinsicWidth)) o.width += padX
  if (
    !root &&
    o.textContent &&
    auto(height) &&
    (s.height === 'auto' || (positioned && (auto(s.top) || auto(s.bottom))))
  ) {
    o.height = paragraph(o, Math.max(0, o.width - padX)).height + padY
  }
  o.height = bounds(o.height, s.minHeight, s.maxHeight, ph)
  if (!root && !borderBox && !auto(height)) o.height += padY
  o.left =
    (auto(s.left) ? (auto(s.right) ? 0 : pw - o.width - px(s.right, pw)) : px(s.left, pw)) + margin[3]
  o.top =
    (auto(s.top) ? (auto(s.bottom) ? 0 : ph - o.height - px(s.bottom, ph)) : px(s.top, ph)) + margin[0]
  if (override) Object.assign(o, override)
  o.borderRadius = px(split(s.borderRadius || '0', ' ')[0], Math.min(o.width, o.height))
  const corners = ['TopLeft', 'TopRight', 'BottomRight', 'BottomLeft']
  if (
    corners.some((name) => s['border' + name + 'Radius'] != null) ||
    (s.borderRadius && split(s.borderRadius, ' ').length > 1 && !s.borderRadius.includes('/'))
  ) {
    const radii = lengths(s.borderRadius || '0')
    o.cornerRadii = corners.map((name, i) =>
      Math.max(0, px(s['border' + name + 'Radius'] ?? radii[i], Math.min(o.width, o.height)))
    )
  } else o.cornerRadii = null
  // A plain text flex item has no DOM child for Yoga to position.
  if (o.textContent && s.display?.endsWith('flex') && !node.children.length) {
    const column = s.flexDirection?.startsWith('column')
    const horizontal = column ? s.alignItems : s.justifyContent
    const vertical = column ? s.justifyContent : s.alignItems
    if (horizontal === 'center') o.textAlign = 'center'
    else if (['end', 'flex-end'].includes(horizontal)) o.textAlign = 'end'
    o.textVertical = vertical
  }
  if (a['data-transition']) {
    const seconds = px(a['data-transition-duration'] ?? 0.5)
    if (!(seconds > 0)) throw Error('Invalid transition duration')
    o.transition = {
      kind: a['data-transition'],
      duration: seconds,
      seconds,
      direction: a['data-direction'] || 'left',
      ease: a['data-ease'] || 'linear'
    }
  }
  if (s.translate) transform(o, 'translate(' + s.translate + ')')
  if (s.rotate) transform(o, 'rotate(' + s.rotate + ')')
  if (s.scale) transform(o, 'scale(' + s.scale + ')')
  transform(o, s.transform)
  if (
    ![o.width, o.height, o.left, o.top, o.opacity, o.fontSize, o.rotation, o.scaleX, o.scaleY].every(
      Number.isFinite
    )
  )
    throw Error('Invalid layout at ' + (a.id || node.tag))
  return o
}
// Measure descendants before resolving tracks. Recompute percentages only
// inside boxes whose used size changed during track assignment.
export function layout(root, view) {
  function arrange(n, parent, forced) {
    n.o = compute(n, parent, view, n === root, forced)
    const display = n.style.display ?? 'block'
    if (
      ![
        'none',
        'block',
        'grid',
        'flex',
        'inline',
        'inline-block',
        'inline-flex',
        'inline-grid',
        'contents',
        'flow-root',
        'list-item'
      ].includes(display)
    )
      throw Error('Unsupported display ' + display)
    n.hidden =
      display === 'none' ||
      'hidden' in n.attr ||
      ('data-hidden' in n.attr && n.attr['data-hidden'] !== 'false')
    n.clip = ['hidden', 'clip', 'scroll', 'auto'].includes(n.style.overflow) || n.tag === 'img'
    for (const child of n.children) arrange(child, n.o)
    const flex = display.endsWith('flex'),
      grid = display.endsWith('grid')
    if (flex || grid) {
      const old = n.children.map((c) => [c.o.width, c.o.height])
      if (flex) flexLayout(n.o, n.style, n.children)
      else gridLayout(n.o, n.style, n.children)
      n.children.forEach((child, i) => {
        const { width, height, left, top } = child.o
        if (old[i][0] !== width || old[i][1] !== height)
          arrange(child, n.o, { width, height, left, top })
      })
    } else if (n.children.length) {
      // Text containers participate in ordinary block and inline flow.
      // Independently timed, positioned and explicitly offset layers use the
      // composition's local coordinate system.
      const flow = n.children.filter(
        (c) =>
          !c.hidden &&
          !c.scene &&
          c.attr['data-start'] == null &&
          !['absolute', 'fixed'].includes(c.style.position) &&
          !['top', 'left', 'right', 'bottom'].some((k) => c.style[k] != null)
      )
      if (flow.some((c) => c.text || ['p', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6'].includes(c.tag))) {
        const [pt, pr, , pl] = n.o.padding
        const room = Math.max(0, n.o.width - pr - pl)
        let x = 0,
          y = 0,
          line = 0
        const newline = () => {
          y += line
          line = 0
          x = 0
        }
        for (const c of flow) {
          const s = c.style
          const inline =
            s.display?.startsWith('inline') ||
            (!s.display &&
              ['span', 'a', 'i', 'b', 'em', 'strong', 'label', 'code', 'small'].includes(c.tag))
          const [top, right, bottom, left] = edges(s, 'margin', room)
          const available = Math.max(0, room - left - right)
          const width = auto(s.width)
            ? inline
              ? Math.min(available, natural(c).width)
              : available
            : c.o.width
          const height = auto(s.height) ? natural(c, width).height : c.o.height
          if (!inline || (x > 0 && x + width + left + right > room)) newline()
          const forced = { left: pl + x + left, top: pt + y + top, width, height }
          if (c.o.width !== width || c.o.height !== height) arrange(c, n.o, forced)
          else Object.assign(c.o, forced)
          line = Math.max(line, height + top + bottom)
          x += width + left + right
          if (!inline) newline()
        }
      }
    }
    n.layers = [...n.children].sort((a, b) => a.o.zIndex - b.o.zIndex)
  }
  arrange(root)
}

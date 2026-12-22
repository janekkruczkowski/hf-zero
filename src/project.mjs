import fs from 'node:fs'
import path from 'node:path'
import vm from 'node:vm'
import { createRequire } from 'node:module'
import { parse, serialize } from 'parse5'
import { parseHTML } from 'linkedom'
import { createCanvas } from '@napi-rs/canvas'
import { readSceneAudio } from './scene-audio.mjs'
import { moduleScript } from './module.mjs'
import { layerConfig } from './extension.mjs'
import { cssAnimations, webAnimation } from './animations.mjs'
import { motion } from './motion.mjs'
import { editedHTML } from './edit.mjs'
import { clipClock, bindVariables } from './timing.mjs'
import { probe } from './media.mjs'
import { stylesheet, length } from './styles.mjs'
import { layout } from './geometry.mjs'
import { captions, createTikTokStyleCaptions } from './captions.mjs'

const require = createRequire(import.meta.url)
const runtime = new vm.Script(fs.readFileSync(new URL('runtime.js', import.meta.url), 'utf8'), {
  filename: 'hfz-runtime.js'
})
const gsap = new vm.Script(fs.readFileSync(require.resolve('gsap/dist/gsap.min.js'), 'utf8'), {
  filename: 'gsap.min.js'
})
const excluded = new Set([
  'script',
  'style',
  'link',
  'title',
  'audio',
  'track',
  'source',
  'meta',
  'template',
  'noscript',
  'defs',
  'br'
])
const attrs = (el) => Object.fromEntries(Array.from(el.attributes, (a) => [a.name, a.value]))
const resultFields =
  'x y scaleX scaleY scale xPercent yPercent rotation skewX skewY width height left top opacity backgroundColor color fontSize letterSpacing borderRadius zIndex visibility'.split(
    ' '
  )
function decorate(el, item) {
  if (!item.bound) {
    item.bound = true
    for (const key of resultFields) {
      if (key in el && ['canvas', 'img', 'video'].includes(el.localName)) continue
      Object.defineProperty(el, key, {
        configurable: true,
        get: () => item.o[key],
        set: (v) => {
          item.o[key] = v
        }
      })
    }
  }
}
function toPage(html) {
  const nodes = parse(html, { sourceCodeLocationInfo: true }),
    locations = []
  function visit(n) {
    if (n.tagName === 'script') locations.push(n.sourceCodeLocation)
    if (n.tagName === 'template') {
      n.tagName = n.nodeName = 'div'
      n.childNodes = n.content.childNodes
      delete n.content
      for (const child of n.childNodes) child.parentNode = n
    }
    n.childNodes?.forEach(visit)
  }
  visit(nodes)
  const { document, window } = parseHTML(serialize(nodes))
  return { document, window, locations }
}
function cueElements(doc, local, timing, root) {
  for (const el of root.querySelectorAll('hf-captions')) {
    const a = attrs(el)
    const cues = captions(local(a.src))
    const shift = timing.windowOf(el).start
    if (a['data-mode'] === 'tiktok') {
      const { pages } = createTikTokStyleCaptions({
        captions: cues,
        combineTokensWithinMilliseconds: Number(a['data-combine-ms'] ?? 1000),
        maxWords: Number(a['data-max-words'] ?? 8)
      })
      for (const page of pages) {
        const group = doc.createElement('section')
        group.setAttribute('data-start', String(shift + page.startMs / 1000))
        group.setAttribute('data-duration', String(page.durationMs / 1000))
        group.setAttribute(
          'style',
          'display:flex;align-items:center;justify-content:center;flex-wrap:wrap;column-gap:' +
            (a['data-gap'] || '0.28em')
        )
        for (const token of page.tokens) {
          const word = doc.createElement('span')
          word.textContent = token.text
          word.caption = {
            page,
            token,
            shift,
            color: a['data-active-color'] || '#c4ff52',
            scale: Number(a['data-active-scale'] ?? 1)
          }
          group.appendChild(word)
        }
        el.appendChild(group)
      }
      continue
    }
    for (const cue of cues) {
      const words = a['data-mode'] === 'word' ? cue.words : [{ time: cue.start, text: cue.text }]
      words.forEach((word, i) => {
        const layer = doc.createElement('div')
        layer.textContent = word.text
        layer.setAttribute('data-start', String(shift + word.time))
        layer.setAttribute('data-duration', String((words[i + 1]?.time ?? cue.end) - word.time))
        layer.style.textAlign = 'center'
        el.appendChild(layer)
      })
    }
  }
}
function audioTrack(el, src, view, timing) {
  const a = attrs(el)
  const window = timing.windowOf(el)
  const track = {
    id: a.id || a['data-hfz-edit-id'] || 'track-' + a.src,
    track: +(a['data-track-index'] ?? a['data-layer'] ?? 0),
    src,
    rate: length(a['data-playback-rate'] ?? 1),
    loop: 'loop' in a,
    fadeIn: length(a['data-fade-in'] ?? 0),
    fadeOut: length(a['data-fade-out'] ?? 0),
    start: window.start,
    duration: window.duration ?? view.duration,
    offset: length(a['data-playback-start'] ?? a['data-media-start'] ?? 0),
    volume: length(a['data-volume'] ?? 1)
  }
  if (
    !track.rate ||
    Math.abs(track.rate) > 100 ||
    track.start < 0 ||
    track.duration <= 0 ||
    track.offset < 0 ||
    track.volume < 0 ||
    track.fadeIn < 0 ||
    track.fadeOut < 0
  )
    throw Error('Invalid audio timing or volume')
  return track
}

export function project(input, local, hooks, options = {}) {
  const fps = options.fps ?? 30
  const lengths = new Map()
  function mount(file, params = {}, slot, chain = []) {
    if (chain.includes(file) || chain.length >= 16)
      throw Error('Composition cycle or nesting limit: ' + file)
    const entry = chain.length === 0
    const resolve = (src) => local(src, path.dirname(file))
    const hf = { ...motion(fps, resolve), frame: 0, time: 0 }
    const text = fs.readFileSync(file, 'utf8')
    const {
      document: doc,
      window,
      locations
    } = toPage(entry ? editedHTML(text, options.edits, options.editable) : text)
    const roots = Array.from(doc.querySelectorAll('[data-composition-id]:not([data-composition-src])'))
    const root = entry
      ? roots.find((el) => el.getAttribute('data-composition-id') === options.sourceId)
      : roots[0]
    if (!root) throw Object.assign(Error('Missing composition in ' + file), { file })
    const id = root.getAttribute('data-composition-id')
    const vars = Object.create(null)
    for (const field of JSON.parse(root.getAttribute('data-composition-variables') || '[]'))
      vars[field.id] = field.default
    Object.assign(vars, params)
    bindVariables(root, vars)
    const meta = entry ? options.meta || {} : {}
    const view = {
      width: +(meta.width ?? root.getAttribute('data-width') ?? root.getAttribute('width') ?? 1920),
      height: +(meta.height ?? root.getAttribute('data-height') ?? root.getAttribute('height') ?? 1080),
      duration: +(
        meta.duration ??
        root.getAttribute('data-duration') ??
        root.getAttribute('data-end') ??
        slot ??
        (root.hasAttribute('data-still') ? 1 / fps : NaN)
      )
    }
    const states = new WeakMap(),
      children = new WeakMap(),
      canvases = new WeakMap()
    function intrinsic(el) {
      if (el.hasAttribute('data-composition-src')) {
        const duration = children.get(el)?.duration
        return Number.isFinite(duration) ? duration : undefined
      }
      const reference = el.getAttribute('src') || el.querySelector('source')?.getAttribute('src')
      if (!reference) return
      const src = resolve(reference)
      if (!lengths.has(src)) {
        const info = probe(src)
        const stream = info.streams.find((s) => s.codec_type === el.localName)
        lengths.set(src, +stream?.duration || +info.format?.duration)
      }
      return lengths.get(src)
    }
    let timing = clipClock(root, intrinsic)
    cueElements(doc, resolve, timing, root)
    let css,
      tree,
      nodes = [],
      dirty = true,
      changedRules = true,
      ready = false,
      clock
    const audio = [],
      tracks = [],
      sources = []
    let styleOnly = false
    function changed(records) {
      if (!records.length) return
      styleOnly =
        (!dirty || styleOnly) &&
        records.every(
          (r) => r.type === 'attributes' && r.attributeName === 'style' && states.has(r.target)
        )
      dirty = true
      if (
        records.some(
          (r) =>
            r.target?.localName === 'style' ||
            (options.tailwind && r.attributeName === 'class') ||
            r.target?.parentElement?.localName === 'style' ||
            Array.from(r.addedNodes || []).some((el) => el.localName === 'style')
        )
      )
        changedRules = true
    }
    const observer = new window.MutationObserver(changed)
    const canvasFor = (el) => {
      const w = +(el.getAttribute('width') || 300),
        h = +(el.getAttribute('height') || 150)
      if (!(w > 0 && h > 0 && w <= 8192 && h <= 8192)) throw Error('Invalid canvas size')
      if (canvases.get(el)?.width !== w || canvases.get(el)?.height !== h)
        canvases.set(el, createCanvas(w, h))
      return canvases.get(el)
    }
    const prepareCanvas = (el) => {
      el.getContext = (name, opts) => (name === '2d' ? canvasFor(el).getContext(name, opts) : null)
      el.toDataURL = (...args) => canvasFor(el).toDataURL(...args)
    }
    // Project code can append, measure and reposition an element synchronously,
    // before a MutationObserver callback or a call to gsap has had a chance to run.
    // Keep these accessors local to this document. LinkeDOM shares prototypes.
    const measured = new WeakSet()
    function attachMetrics(el) {
      if (measured.has(el)) return
      measured.add(el)
      function current() {
        if (el !== root && !root.contains(el)) return
        refresh()
        const item = states.get(el)
        for (let n = item; n; n = n.parent) if (n.hidden) return
        return item
      }
      el.getBoundingClientRect = () => {
        const item = current()
        const { width = 0, height = 0 } = item?.o ?? {}
        let x = 0,
          y = 0
        for (let n = item; n; n = n.parent) {
          x += n.o.left + n.o.x
          y += n.o.top + n.o.y
        }
        return { x, y, left: x, top: y, width, height, right: x + width, bottom: y + height }
      }
      for (const k of [
        'clientWidth',
        'offsetWidth',
        'clientHeight',
        'offsetHeight',
        'offsetLeft',
        'offsetTop'
      ]) {
        const key = k.replace(/^(client|offset)/, '').toLowerCase()
        Object.defineProperty(el, k, {
          configurable: true,
          get: () => Math.round(current()?.o[key] ?? 0)
        })
      }
    }
    const create = doc.createElement.bind(doc)
    doc.createElement = (name, ...args) => {
      const el = create(name, ...args)
      attachMetrics(el)
      if (name.toLowerCase() === 'canvas') prepareCanvas(el)
      return el
    }
    function collect(el, parent, parentStyle) {
      const n = states.get(el) ?? { el }
      states.set(el, n)
      const a = attrs(el)
      const tag = el.localName
      if (['object', 'embed', 'iframe'].includes(tag)) throw Error('Use browser mode for ' + tag)
      n.parent = parent
      n.attr = a
      n.tag = tag
      n.style = css.compute(el, parentStyle)
      n.effects = cssAnimations(n.style, css.keyframes)
      if (!n.animations) {
        n.animations = []
        el.animate = (frames, timing) => {
          const a = webAnimation(frames, timing, () => hf.time * 1000)
          n.animations.push(a)
          return a
        }
        el.getAnimations = () => n.animations.filter((a) => a.playState !== 'idle')
      }
      if (a.dir) n.style.direction = a.dir
      if (['b', 'strong'].includes(tag)) n.style.fontWeight = n.style.fontWeight || 'bold'
      if (['i', 'em'].includes(tag)) n.style.fontStyle = n.style.fontStyle || 'italic'
      n.text = Array.from(el.childNodes, (c) =>
        c.nodeType === 3 ? c.nodeValue : c.localName === 'br' ? '\n' : ''
      ).join('')
      if (el.querySelector(':scope > br') && !n.style.whiteSpace) n.style.whiteSpace = 'pre-line'
      if (!n.style.whiteSpace?.startsWith('pre') && n.style.whiteSpace !== 'break-spaces')
        n.text = n.text.trim().replace(/\s+/gu, ' ')
      const window = timing.windowOf(el)
      n.start = window.start
      n.end = window.end
      n.src = undefined
      if (a['data-composition-src']) {
        if (!children.has(el)) {
          const sc = mount(
            resolve(a['data-composition-src']),
            JSON.parse(a['data-variable-values'] || '{}'),
            window.duration,
            [...chain, file]
          )
          children.set(el, sc)
        }
        n.scene = children.get(el)
        if (Number.isFinite(n.scene.duration)) n.end = Math.min(n.end, n.start + n.scene.duration)
        a['data-width'] ??= String(n.scene.width)
        a['data-height'] ??= String(n.scene.height)
      }
      if (tag === 'img') n.src = resolve(a.src)
      else if (tag === 'svg') {
        // The image decoder sees an isolated SVG. Carry over paint inherited
        // from the document's stylesheet without changing the project's DOM.
        const svg = el.cloneNode(true)
        const paints = {
          fill: 'fill',
          stroke: 'stroke',
          strokeWidth: 'stroke-width',
          fillOpacity: 'fill-opacity',
          strokeOpacity: 'stroke-opacity',
          fillRule: 'fill-rule',
          strokeLinecap: 'stroke-linecap',
          strokeLinejoin: 'stroke-linejoin'
        }
        function styleSVG(source, copy, style) {
          for (const [key, attr] of Object.entries(paints)) {
            if (style[key] != null) copy.setAttribute(attr, style[key])
          }
          for (let i = 0; i < source.children.length; i++) {
            const child = source.children[i]
            styleSVG(child, copy.children[i], css.compute(child, style))
          }
        }
        styleSVG(el, svg, n.style)
        const raw = svg.outerHTML.replace(/currentColor/gi, n.style.color ?? 'black')
        if (/(?:href\s*=\s*|url\(\s*)['"]?(?!#)[a-z./]/i.test(raw))
          throw Error('External resources in SVG are unsupported')
        n.src = 'inline-svg:' + raw
      } else if (tag === 'canvas') {
        prepareCanvas(el)
        n.canvas = canvasFor(el)
      } else if (n.style.backgroundSrc) n.src = n.style.backgroundSrc
      if (n.src) hooks.loadImage(n.src, a['data-decoder'])
      if (tag === 'video') {
        const src = resolve(a.src || el.querySelector('source')?.getAttribute('src'))
        const rate = length(a['data-playback-rate'] ?? 1),
          offset = length(a['data-playback-start'] ?? a['data-media-start'] ?? 0)
        const fit = n.style.objectFit || 'fill'
        if (offset < 0 || !rate || Math.abs(rate) > 100 || !['cover', 'contain', 'fill'].includes(fit))
          throw Error('Invalid video offset, rate or fit')
        const key = JSON.stringify([src, rate, offset, fit, 'loop' in a])
        if (n.video?.key !== key)
          n.video = {
            src,
            rate,
            offset,
            freeze: a['data-freeze'] === 'true',
            loop: 'loop' in a,
            fit,
            key,
            decoder: a['data-video-decoder']
          }
      }
      const count = Number(a['data-trail'] ?? (tag === 'hf-trail' ? (a['data-count'] ?? 4) : 0))
      if (!Number.isInteger(count) || count < 0 || count > 128)
        throw Error('Trail count must be between 0 and 128')
      n.trail = count
      n.delay = Number(a['data-trail-delay'] ?? 1 / fps)
      n.decay = Number(a['data-trail-decay'] ?? 0.65)
      if (!(n.delay > 0 && n.decay >= 0 && n.decay <= 1)) throw Error('Invalid trail parameters')
      nodes.push(n)
      if (nodes.length > 16384) throw Error('Too many scene elements')
      n.children =
        ['svg', 'canvas', 'video', 'img'].includes(tag) || n.scene
          ? []
          : Array.from(el.children)
              .filter((c) => !excluded.has(c.localName))
              .map((child) => collect(child, n, n.style))
      return n
    }
    // Clip and filter animation changes paint, without affecting text wrapping,
    // intrinsic sizes or the parent clock. Commit only after checking every
    // edited node. A selector such as [style] can invalidate other elements.
    const paintFields = new Set([
      'maskImage',
      'WebkitMaskImage',
      'mask',
      'WebkitMask',
      'clipPath',
      'WebkitClipPath',
      'filter',
      'backdropFilter'
    ])
    function refreshPaint() {
      const updates = []
      for (const n of nodes) {
        const raw = n.el.getAttribute('style') ?? undefined
        if (raw === n.attr.style) continue
        if (!n.parent || n.tag === 'svg' || n.effects.length || n.animations.length) return false
        const next = css.compute(n.el, n.parent.style)
        const keys = new Set([...Object.keys(n.style), ...Object.keys(next)])
        for (const key of keys) {
          if (paintFields.has(key) || next[key] === n.style[key]) continue
          if (key === 'custom' && JSON.stringify(next.custom) === JSON.stringify(n.style.custom))
            continue
          return false
        }
        updates.push({ n, raw, next })
      }
      for (const { n, raw, next } of updates) {
        n.style = next
        n.attr.style = raw
        const props = {
          filter: next.filter || 'none',
          backdropFilter: next.backdropFilter || 'none',
          maskImage: next.maskImage || next.WebkitMaskImage || next.mask || next.WebkitMask || 'none',
          clipPath: next.clipPath || next.WebkitClipPath || 'none'
        }
        for (const [k, v] of Object.entries(props)) {
          if (n.base[k] !== v) n.o[k] = n.base[k] = v
        }
      }
      return true
    }
    function refresh(force = false) {
      changed(observer.takeRecords())
      // LinkeDOM only fires the first MutationRecord for some CSSOM updates.
      if (
        !force &&
        !dirty &&
        !nodes.some((n) => (n.el.getAttribute('style') ?? undefined) !== n.attr.style)
      )
        return
      if (
        !force &&
        !changedRules &&
        (!dirty || styleOnly) &&
        !css.observesInlineStyle &&
        refreshPaint()
      ) {
        dirty = false
        return
      }
      if (changedRules) {
        css = stylesheet(doc, file, local, view, vars, options.tailwind)
        changedRules = false
      }
      nodes = []
      let inherited
      const ancestors = []
      for (let p = root.parentElement; p; p = p.parentElement) ancestors.unshift(p)
      let canvasBackground
      for (const a of ancestors) {
        inherited = css.compute(a, inherited)
        if (inherited.backgroundColor && inherited.backgroundColor !== 'transparent')
          canvasBackground = inherited.backgroundColor
      }
      timing = clipClock(root, intrinsic)
      tree = collect(root, null, inherited)
      if (entry && canvasBackground && !tree.style.backgroundColor && !tree.style.backgroundSrc)
        tree.style.backgroundColor = canvasBackground
      const previous = nodes.map((n) => n.o)
      layout(tree, view)
      nodes.forEach((n, i) => {
        const old = previous[i],
          next = n.o
        if (old) {
          for (const key of Object.keys(next)) if (next[key] !== n.base[key]) old[key] = next[key]
          n.o = old
        }
        n.base = { ...next }
        decorate(n.el, n)
        attachMetrics(n.el)
        if ((n.tag === 'hf-layer' || n.attr['data-lottie-src']) && !n.ext) {
          const a = n.attr
          const kind = a['data-lottie-src'] ? 'lottie' : a['data-kind']
          const asset = a['data-lottie-src'] || a.src
          if (!asset || !kind) throw Error('hf-layer needs data-kind and src')
          n.ext = {
            kind,
            src: resolve(asset),
            width: Math.ceil(n.o.width),
            height: Math.ceil(n.o.height),
            loop: a['data-loop'] !== 'false',
            gpu: a['data-backend'] === 'gpu',
            upstream: a['data-backend'] === 'upstream',
            camera: JSON.parse(a['data-camera'] || '{}'),
            animation: a['data-animation'],
            artboard: a['data-artboard'],
            machine: a['data-state-machine'],
            composition: a['data-comp'],
            props: JSON.parse(a['data-props'] || '{}')
          }
          layerConfig(n.ext, a, resolve, local)
          hooks.registerLayer(n.ext)
        }
      })
      dirty = false
    }
    function target(value) {
      refresh()
      if (typeof value === 'string') {
        const found = Array.from(doc.querySelectorAll(value)).filter((el) => states.has(el))
        if (!found.length) throw Error('Unknown target ' + value)
        return found.map((el) => states.get(el).o)
      }
      if (value?.nodeType === 1) return states.get(value)?.o ?? value
      if (Array.isArray(value) || (value?.item && typeof value.length === 'number'))
        return Array.from(value, target)
      return value
    }
    doc.getAnimations = () => nodes.flatMap((n) => n.el.getAnimations())
    function attachLottie(config, dot = false) {
      refresh()
      const el = config.container ?? config.canvas
      const n = states.get(el)
      if (!n) throw Error('Expected a Lottie container in the active composition')
      const data = config.animationData ?? config.data
      const src = config.path ?? config.src
      if (!data && !src) throw Error('Expected local Lottie data or a project asset')
      if (n.ext) throw Error('Duplicate animation for one container')
      n.ext = {
        kind: 'lottie',
        src: src ? resolve(src) : file,
        data:
          data == null ? undefined : typeof data === 'string' ? JSON.parse(data) : structuredClone(data),
        width: Math.ceil(n.o.width),
        height: Math.ceil(n.o.height),
        loop: config.loop ?? !dot,
        animation: config.animationId
      }
      hooks.registerLayer(n.ext)
      return {
        loop: n.ext.loop,
        pause() {},
        goToAndStop(value, frame = false) {
          n.ext.seek = frame ? { frame: Number(value) } : { time: Number(value) / 1000 }
        },
        setFrame(frame) {
          n.ext.seek = { frame: Number(frame) }
        }
      }
    }
    const context = vm.createContext({
      ...hooks,
      hf,
      staticFile: (src) => {
        resolve(src)
        return src
      },
      seed: options.seed ?? id,
      print: console.error,
      innerWidth: view.width,
      innerHeight: view.height,
      devicePixelRatio: 1,
      useVideoConfig: () => ({ ...view, fps, durationInFrames: Math.ceil(view.duration * fps - 1e-9) }),
      getComputedStyle: (el) => {
        refresh()
        return css.computed(el)
      },
      queueMicrotask,
      TextEncoder,
      TextDecoder,
      URL,
      URLSearchParams,
      addEventListener: window.addEventListener.bind(window),
      removeEventListener: window.removeEventListener.bind(window),
      dispatchEvent: window.dispatchEvent.bind(window),
      Event: window.Event,
      CustomEvent: window.CustomEvent,
      HTMLElement: window.HTMLElement,
      Element: window.Element,
      Node: window.Node,
      MutationObserver: window.MutationObserver
    })
    const maxTime = options.timeout ?? 30000
    function run(script, src, location, module = false) {
      let map
      let lineOffset = (location?.startTag.endLine ?? 1) - 1
      if (module) {
        const result = moduleScript(src, script, local, lineOffset)
        lineOffset = 0
        map = result.map
        script = result.code
      }
      try {
        const result = new vm.Script(script, { filename: src, lineOffset }).runInContext(context, {
          timeout: maxTime
        })
        if (result?.then && typeof result.then === 'function' && !result?.totalTime) {
          const token = hooks.delayRender(path.basename(src))
          result.then(() => hooks.continueRender(token), hooks.cancelRender)
        }
      } catch (error) {
        const point = String(error.stack || '')
          .split(src + ':')[1]
          ?.match(/^(\d+)(?::(\d+))?/)
        let line = +(point?.[1] ?? lineOffset + 1),
          column = +(point?.[2] ?? 1)
        if (map) {
          const original = map.findEntry(line - 1, column - 1)
          if (original?.originalSource) {
            src = path.resolve(path.dirname(src), original.originalSource)
            line = original.originalLine + 1
            column = original.originalColumn + 1
          }
        }
        throw Object.assign(Error(error.message), {
          file: src,
          line,
          column,
          code: 'HFZ_SCRIPT',
          cause: error
        })
      }
    }
    try {
      refresh()
      observer.observe(doc, { attributes: true, childList: true, subtree: true, characterData: true })
      runtime.runInContext(context)
      gsap.runInContext(context)
      context.installDOM(doc, target, vars)
      context.lottie = context.bodymovin = { loadAnimation: (config) => attachLottie(config) }
      context.DotLottie = function DotLottie(config) {
        return attachLottie(config, true)
      }
      context.__hfLottie = []
      if (options.tailwind) context.__tailwindReady = Promise.resolve(true)
      doc.fonts = { ready: Promise.resolve(), check: () => true, load: () => Promise.resolve([]) }
      for (const [i, s] of Array.from(doc.querySelectorAll('script')).entries()) {
        const src = s.getAttribute('src'),
          type = s.getAttribute('type')
        if (type && !['text/javascript', 'application/javascript', 'module'].includes(type)) continue
        const scope = s.closest('[data-composition-id]')
        if (scope && scope !== root) continue
        if (
          options.tailwind &&
          (src?.includes('@tailwindcss/browser') ||
            (!src &&
              /window\.__tailwindReady\s*=\s*new Promise/.test(s.textContent) &&
              s.textContent.includes('readTailwindCss')))
        )
          continue
        if (src) {
          if (/(^|\/)gsap(\.min)?\.js(\?.*)?$/.test(src)) continue
          if (
            /(^|\/)(?:lottie(?:_light)?|bodymovin)(?:\.min)?\.js(?:\?.*)?$|\/@lottiefiles\/dotlottie-web(?:@|\/|$)/i.test(
              src
            )
          )
            continue
          const scriptFile = resolve(src)
          run(fs.readFileSync(scriptFile, 'utf8'), scriptFile, null, type === 'module')
        } else run(s.textContent, file, locations[i], type === 'module')
      }
      doc.dispatchEvent(new window.Event('DOMContentLoaded'))
      window.dispatchEvent(new window.Event('load'))
      context.gsap.ticker.sleep()
    } catch (e) {
      e.file ??= file
      throw e
    }

    async function init() {
      if (ready) return
      await options.ready()
      refresh()
      for (const n of nodes) if (n.scene) await n.scene.init()
      if (nodes.some((n) => n.scene && !n.el.hasAttribute('data-duration'))) refresh(true)
      clock = context.__timelines[id]
      if (Number.isNaN(view.duration)) view.duration = timing.infer(clock)
      if (
        !clock &&
        !nodes.some((n) => n.effects.length || n.animations.length) &&
        !nodes.some((n) => n.ext) &&
        !root.hasAttribute('data-no-timeline') &&
        !root.hasAttribute('data-still') &&
        !context.onFrame &&
        !(entry && options.isStill)
      )
        throw Object.assign(Error('Missing timeline for ' + id), { file })
      const localAudio = new Set(),
        soundTracks = []
      for (const el of root.querySelectorAll('audio,video[data-has-audio=true]')) {
        const muted = el.hasAttribute('muted'),
          hidden = !!el.closest('[data-hidden]:not([data-hidden=false]),[hidden]')
        if ((muted || hidden) && !options.editable) continue
        const src = resolve(el.getAttribute('src') || el.querySelector('source')?.getAttribute('src'))
        const clip = audioTrack(el, src, view, timing)
        if (!muted && !hidden) audio.push(clip)
        if (options.editable) {
          localAudio.add(clip)
          if (el.localName === 'audio')
            soundTracks.push({
              ...clip,
              muted,
              hidden,
              clip: true,
              trackKind: 'audio',
              label: el.getAttribute('data-timeline-label') || el.id || path.basename(src),
              locked:
                el.hasAttribute('data-timeline-locked') &&
                el.getAttribute('data-timeline-locked') !== 'false',
              src: path.relative(path.dirname(file), src),
              tag: 'audio',
              end: clip.start + clip.duration
            })
        }
      }
      for (const n of nodes) {
        const a = n.attr
        if (n.scene && !n.hidden)
          for (const track of n.scene.audio) {
            const duration = Math.min(track.duration, n.end - n.start - track.start)
            if (duration > 0) audio.push({ ...track, start: n.start + track.start, duration })
          }
        if (n.ext && !n.hidden && !('muted' in n.attr)) {
          for (const clip of readSceneAudio(n.ext, local)) {
            const duration = Math.min(clip.duration, n.end - n.start - clip.start)
            if (duration > 0)
              audio.push({
                ...clip,
                id: n.attr.id || 'soundtrack',
                start: n.start + clip.start,
                duration
              })
          }
        }
        if (n.video || n.ext) sources.push(n.video?.src ?? n.ext.src)
        const key = a.id || a['data-hfz-edit-id']
        const extra = options.editable
          ? {
              locked: 'data-timeline-locked' in a && a['data-timeline-locked'] !== 'false',
              group: a['data-timeline-group'],
              label:
                a['data-timeline-label'] ||
                a['data-label'] ||
                a['data-name'] ||
                a.id ||
                n.text?.slice(0, 48) ||
                a.src ||
                n.tag,
              parent: n.parent?.parent
                ? n.parent.attr.id || n.parent.attr['data-hfz-edit-id']
                : undefined,
              clip:
                n.el.classList.contains('clip') ||
                a['data-start'] != null ||
                a['data-track-index'] != null,
              trackKind:
                a['data-track-kind'] ||
                (n.tag === 'hf-captions' ? 'captions' : n.tag === 'video' ? 'video' : 'graphics'),
              text: n.text,
              leaf: !n.children.length && !['img', 'video', 'svg', 'hf-layer', 'canvas'].includes(n.tag),
              hidden: n.hidden,
              left: n.o.left,
              top: n.o.top,
              width: n.o.width,
              height: n.o.height,
              opacity: n.o.opacity,
              color: n.o.color,
              fontSize: n.o.fontSize,
              background: n.o.backgroundColor,
              z: n.o.zIndex,
              muted: 'muted' in a,
              ...(n.video
                ? {
                    volume: length(a['data-volume'] ?? 1),
                    fadeIn: length(a['data-fade-in'] ?? 0),
                    fadeOut: length(a['data-fade-out'] ?? 0)
                  }
                : {})
            }
          : {}
        tracks.push({
          id: key,
          tag: n.tag,
          start: n.start,
          end: n.end,
          src: a.src || a['data-composition-src'],
          track: Number(a['data-track-index'] ?? a['data-layer'] ?? 0),
          offset: n.video?.offset,
          rate: n.video?.rate,
          loop: n.video?.loop,
          ...extra
        })
      }
      // Studio and SDK consumers use tracks[0] as the composition root.
      tracks.push(...soundTracks)
      for (const a of audio)
        if (!localAudio.has(a))
          tracks.push({
            ...a,
            src: path.relative(path.dirname(file), a.src),
            tag: 'audio',
            end: a.start + a.duration,
            locked: !!options.editable
          })
      ready = true
    }
    let firstSample = true
    async function seek(t) {
      hf.time = t
      hf.frame = t * fps
      context.resetSeed((options.seed ?? id) + '/' + Math.round(hf.frame * 100000))
      if (clock) {
        // Text and clip state are frequently set by onStart or call(). When
        // scrubbing back, reconstruct the callbacks from the start.
        if (t < clock.totalTime()) clock.totalTime(0, true)
        // A paused timeline is already at 0, so totalTime(0) can skip
        // time-zero set/call operations until the second exported frame.
        if (firstSample && t === 0 && typeof clock.render === 'function') clock.render(0, false, true)
        else clock.totalTime(t, false)
        firstSample = false
      }
      if (context.onFrame) await options.ready(context.onFrame(hf), 'onFrame ' + id)
      context.gsap.ticker.sleep()
      refresh()
    }
    async function draw(n, t, fade = 1, ghost = false) {
      if (n.hidden || n.o.visibility === 'hidden' || n.o.display === 'none' || t < n.start || t >= n.end)
        return
      if (!ghost && n.trail) {
        for (let i = n.trail; i > 0; i--) {
          const before = t - i * n.delay
          if (before < n.start) continue
          await seek(before)
          await draw(n, before, Math.pow(n.decay, i), true)
        }
        await seek(t)
      }
      const { _gsap, ...paint } = n.o
      paint.editId = n.attr.id || n.attr['data-hfz-edit-id']
      for (const effect of n.effects) effect(t, paint, n)
      for (const anim of n.animations) anim.apply(paint, n)
      if (n.el.caption) {
        const { page, token, shift, color, scale } = n.el.caption
        const instant = (t - shift) * 1000
        if (page.tokens.findLast((x) => x.fromMs <= instant && instant < x.toMs) === token) {
          paint.color = color
          paint.scale *= scale
        }
      }
      paint.opacity *= fade
      if (paint.opacity <= 0) return
      paint.children = !!(n.layers.length || n.scene)
      if (n.src) await hooks.ensureImage(n.src, n.attr['data-decoder'])
      hooks.beginLayer(paint, n.clip, n.src, n.video, t - n.start, n.ext, n.ext ? null : n.canvas)
      if (n.scene) await n.scene.frame(t - n.start)
      for (const child of n.layers) await draw(child, t, 1, ghost)
      hooks.endLayer()
    }
    return {
      ...view,
      get duration() {
        return view.duration
      },
      id,
      init,
      sources,
      audio,
      tracks,
      vars,
      async frame(t) {
        try {
          await seek(t)
          await draw(tree, t)
        } catch (e) {
          e.file ??= file
          e.time = t
          throw e
        }
      },
      close() {
        observer.disconnect()
        context.gsap.ticker.sleep()
        for (const n of nodes) n.scene?.close()
      }
    }
  }
  return mount(fs.realpathSync(input), options.props ?? {})
}

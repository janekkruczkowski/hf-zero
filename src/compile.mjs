import { paintText } from './typography.mjs'
import { color as rgba, cssColor } from './color.mjs'
import { resolveEntry, projectFile, inside } from './registry.mjs'
import { barrier } from './barrier.mjs'
import { transition } from './transitions.mjs'
import { openLayer, utilities } from './extension.mjs'
import { modes, filters, shutter } from './effects.mjs'
import { gradient, shadows, border } from './paint.mjs'
import { makeMaskPainter, drawFitted } from './masks.mjs'
import { Video } from './video.mjs'
import fs from 'node:fs'
import path from 'node:path'
import { project } from './project.mjs'
import { decodeImage, imageBytes } from './images.mjs'
import { createCanvas } from '@napi-rs/canvas'

const identity = [1, 0, 0, 1, 0, 0]
function multiply([a, b, c, d, e, f], [g, h, i, j, k, l]) {
  return [
    a * g + c * h,
    b * g + d * h,
    a * i + c * j,
    b * i + d * j,
    a * k + c * l + e,
    b * k + d * l + f
  ]
}
const translate = (x, y) => [1, 0, 0, 1, x, y]
function words(...values) {
  const bytes = Buffer.alloc(values.length * 4)
  values.forEach((v, i) => bytes.writeUInt32LE(v >>> 0, i * 4))
  return bytes
}
const fixed = (v) => {
  const q = Math.round(v * 65536)
  if (!Number.isSafeInteger(q) || q > 2147483647 || q < -2147483648)
    throw Error('Transform exceeds 16.16 range')
  return q
}
export async function compile(input, fps, still, options = {}) {
  const {
    index,
    spec,
    props,
    fps: rate,
    meta,
    dependencies,
    resources
  } = resolveEntry(input, { ...options, fps: fps ?? options.fps })
  fps = rate
  input = spec.src
  const base = options.assetRoot ? fs.realpathSync(options.assetRoot) : index.root
  if (!inside(base, input)) throw Error('Entry outside asset root')
  options = { ...options, meta, props, isStill: spec.type === 'still', sourceId: spec.composition }
  function local(src, from = path.dirname(input)) {
    if (resources.has(src)) src = resources.get(src)
    if (typeof src === 'string' && /^data:image\/(?:png|webp|gif|jpe?g|avif|svg\+xml)(?:;|,)/i.test(src))
      return src
    if (options.html && options.assetRoot && from === path.dirname(input)) from = base
    const real = projectFile(base, src, from)
    dependencies.add(real)
    return real
  }
  const record = options.recorder
  const extensions = new Map()
  const assets = new Map(),
    textures = new Map()
  let state = { matrix: identity, alpha: 1, worldOpacity: 1 },
    stack = [],
    scene,
    used = 0
  const pending = [],
    videos = new Map()
  const stillFilters = new WeakMap()
  const write = (bytes) => pending.push(bytes)
  function texture(key, w, h, paint, update = false) {
    if (textures.has(key) && !update) return textures.get(key)
    const existing = textures.get(key)
    if (!existing) used += w * h * 4
    if (w < 1 || h < 1 || w > 8192 || h > 8192 || used > 268435456 || textures.size >= 65536)
      throw Error('Texture budget exceeded')
    let rgba
    if (Buffer.isBuffer(paint)) rgba = paint
    else {
      const c = createCanvas(w, h).getContext('2d')
      paint(c)
      rgba = Buffer.from(c.getImageData(0, 0, w, h).data.buffer)
    }
    if (rgba.length !== 4 * w * h) throw Error('Incorrect texture size')
    write(existing ? words(6, existing) : words(1, w, h))
    write(rgba)
    const id = existing ?? textures.size + 1
    textures.set(key, id)
    record?.texture(id, w, h, rgba)
    return id
  }
  function draw(m, w, h, r, color, id = 0, recordDraw = true) {
    const [a, b, c, d, e, f] = m,
      det = a * d - b * c
    if (w < 1 / 65536 || h < 1 / 65536 || Math.abs(det) < 1e-9 || state.alpha <= 0) return
    const x0 = Math.max(0, Math.floor(e + Math.min(0, a * w) + Math.min(0, c * h)))
    const x1 = Math.min(scene.width, Math.ceil(e + Math.max(0, a * w) + Math.max(0, c * h)))
    const y0 = Math.max(0, Math.floor(f + Math.min(0, b * w) + Math.min(0, d * h)))
    const y1 = Math.min(scene.height, Math.ceil(f + Math.max(0, b * w) + Math.max(0, d * h)))
    if (x0 >= x1 || y0 >= y1) return
    const x = x0 + 0.5 - e,
      y = y0 + 0.5 - f
    const radius = Math.min(Math.max(0, r), w / 2, h / 2)
    if (recordDraw) record?.draw(m, w, h, r, color, id, state.alpha)
    const aligned = [e, f, w, h].every(Number.isInteger) && a === 1 && d === 1 && b === 0 && c === 0
    const aa = options.antialias !== false && (id !== 0 || radius > 0 || !aligned)
    write(
      words(
        aa ? 13 : 2,
        x0,
        y0,
        x1,
        y1,
        fixed(w),
        fixed(h),
        Math.floor(radius * 65536),
        Math.round(state.alpha * 255),
        color,
        id,
        fixed((d * x - c * y) / det),
        fixed((a * y - b * x) / det),
        fixed(d / det),
        fixed(-b / det),
        fixed(-c / det),
        fixed(a / det)
      )
    )
  }
  const emitWords = (...args) => write(words(...args))
  const shapeMask = makeMaskPainter(texture, draw, multiply, translate, emitWords)
  // CSS filters operate on the local image first, before its transform.
  // Keep that bitmap for a moving still. Never cache animated sources, groups,
  // or unbounded variants of an animated filter or changing image size.
  function filteredStill(o, src, w, h) {
    if (
      !src ||
      o.backgroundImage ||
      o.children ||
      o.textContent ||
      o.boxShadow ||
      o.backgroundColor !== 'transparent' ||
      o.borderRadius ||
      o.cornerRadii ||
      o.border ||
      o.borderWidth ||
      !(w > 0 && h > 0) ||
      assets.get(src)?.pixels
    )
      return
    const match = /^(?:brightness\(\s*(?:\d*\.)?\d+%?\s*\)\s*)?blur\(\s*((?:\d*\.)?\d+)px\s*\)$/.exec(
      o.filter
    )
    if (!match || !(+match[1] > 0 && +match[1] <= 42)) return
    const pad = Math.ceil(3 * Number(match[1])) + 1
    const width = Math.ceil(w) + 2 * pad,
      height = Math.ceil(h) + 2 * pad
    if (width > 8192 || height > 8192 || width * height > 16777216) return
    const key = JSON.stringify(['prepaint', src, w, h, o.objectFit, o.objectPosition, o.filter])
    const prior = stillFilters.get(o.maskKeys.image)
    if (prior) return prior.key === key ? prior : undefined
    const id = texture(key, width, height, (c) => {
      const local = createCanvas(Math.ceil(w), Math.ceil(h))
      drawFitted(
        local.getContext('2d'),
        assets.get(src),
        w,
        h,
        o.objectFit,
        o.objectPosition,
        'no-repeat'
      )
      c.filter = o.filter
      c.drawImage(local, pad, pad)
    })
    const image = { key, id, pad, width, height }
    stillFilters.set(o.maskKeys.image, image)
    return image
  }
  function mask(m, w, h, r) {
    emitWords(7)
    draw(m, w, h, r, 0xffffffff)
    emitWords(8, 18, 255)
  }
  function finish() {
    if (state.group) {
      filters(state.filter, emitWords)
      if (state.clip) mask(...state.clip)
      if (state.shape) shapeMask(state.matrix, state.shape)
      emitWords(8, state.mode, state.opacity)
    }
    if (state.presentation) emitWords(14, ...state.presentation)
    state = stack.pop()
  }
  function beginLayer(o, clip, src, video, time, ext, canvas) {
    stack.push(state)
    if (options.collectOnly) {
      state = { matrix: identity, alpha: 1 }
      return
    }
    const { width: w, height: h } = o,
      angle = (o.rotation * Math.PI) / 180
    const presentation = o.transition ? transition(o.transition, time) : null
    if (presentation) emitWords(7)
    const cos = Math.cos(angle),
      sin = Math.sin(angle),
      sx = o.scaleX * o.scale,
      sy = o.scaleY * o.scale
    const origin = (v, size) =>
      ({ center: size / 2, top: 0, left: 0, bottom: size, right: size })[v] ??
      (v.endsWith('%') ? (size * parseFloat(v)) / 100 : parseFloat(v))
    const [ox, oy = '50%'] = o.transformOrigin.split(/\s+/)
    const ax = origin(ox, w),
      ay = origin(oy, h)
    const x = o.left + o.x + ax + (w * o.xPercent) / 100,
      y = o.top + o.y + ay + (h * o.yPercent) / 100
    const affine = multiply(
      [cos * sx, sin * sx, -sin * sy, cos * sy, x, y],
      multiply(
        [1, Math.tan((o.skewY * Math.PI) / 180), Math.tan((o.skewX * Math.PI) / 180), 1, 0, 0],
        o.matrix || identity
      )
    )
    const m = multiply(state.matrix, multiply(affine, translate(-ax, -ay)))
    const mode = modes.indexOf(o.mixBlendMode)
    if (mode < 0) throw Error('Unknown blend mode ' + o.mixBlendMode)
    const opacity = state.alpha * Math.min(1, Math.max(0, o.opacity))
    const filtered = o.filter !== 'none' && filteredStill(o, src, w, h)
    const filter = filtered ? 'none' : o.filter
    const fullCanvas = w === scene.width && h === scene.height && m.every((v, i) => v === identity[i])
    const crop = clip && (o.children || o.textContent) && (o.borderRadius || !fullCanvas)
    const shape = o.clipPath !== 'none' || o.maskImage !== 'none'
    const group =
      shape ||
      mode !== 0 ||
      crop ||
      filter !== 'none' ||
      (opacity < 1 &&
        (o.children || o.boxShadow || (o.textContent && o.backgroundColor !== 'transparent')))
    const worldOpacity = state.worldOpacity * Math.min(1, Math.max(0, o.opacity))
    if (options.onLayer)
      options.onLayer({ layer: o, matrix: m, alpha: worldOpacity, depth: stack.length })
    state = {
      worldOpacity,
      matrix: m,
      presentation,
      alpha: group ? 1 : opacity,
      group,
      mode,
      shape: shape ? o : null,
      filter,
      clip: crop ? [m, w, h, o.borderRadius] : null,
      opacity: Math.round(opacity * 255)
    }
    if (record && (group || presentation || o.backdropFilter !== 'none'))
      record.fallback('group, transition or effect')
    if (o.backdropFilter !== 'none') {
      emitWords(12)
      filters(o.backdropFilter, emitWords)
      mask(m, w, h, o.borderRadius)
      emitWords(8, 0, 255)
    }
    if (group) emitWords(7)
    const drawTexture = (dx, dy, tw, th, id) => draw(multiply(m, translate(dx, dy)), tw, th, 0, 0, id)
    shadows(o, texture, drawTexture, false)
    if (o.cornerRadii && w > 0 && h > 0 && o.backgroundColor !== 'transparent') {
      const key = JSON.stringify(['corners', w, h, o.cornerRadii, o.backgroundColor])
      const id = texture(key, Math.ceil(w), Math.ceil(h), (c) => {
        c.scale(Math.ceil(w) / w, Math.ceil(h) / h)
        if (/^(linear|radial|conic)-gradient/.test(o.backgroundColor))
          gradient(c, o.backgroundColor, w, h, false)
        else c.fillStyle = cssColor(o.backgroundColor)
        c.beginPath()
        c.roundRect(0, 0, w, h, o.cornerRadii)
        c.fill()
      })
      draw(m, w, h, 0, 0, id)
    } else if (/^(linear|radial|conic)-gradient/.test(o.backgroundColor) && w > 0 && h > 0) {
      const id = texture(JSON.stringify([w, h, o.backgroundColor]), Math.ceil(w), Math.ceil(h), (c) =>
        gradient(c, o.backgroundColor, w, h)
      )
      draw(m, w, h, o.borderRadius, 0, id)
    } else if (o.backgroundColor !== 'transparent') {
      const color = rgba(o.backgroundColor)
      if (
        stack.length === 1 &&
        state.alpha === 1 &&
        color >>> 24 === 255 &&
        m.every((v, i) => v === identity[i]) &&
        w === scene.width &&
        h === scene.height &&
        !o.borderRadius
      ) {
        write(words(4, color))
        record?.clear(color)
      } else draw(m, w, h, o.borderRadius, color)
    }
    shadows(o, texture, drawTexture, true)
    if (ext) {
      const decoder = extensions.get(ext)
      if (!decoder.id) {
        used += decoder.width * decoder.height * 4
        if (used > 268435456 || textures.size >= 65536) throw Error('Extension texture budget exceeded')
        decoder.id = textures.size + 1
        textures.set(ext, decoder.id)
        write(words(1, decoder.width, decoder.height))
      } else emitWords(6, decoder.id)
      const seek = ext.seek
      write(() => decoder.read(time, seek))
      record?.fallback('animated layer')
      draw(m, w, h, o.borderRadius, 0, decoder.id)
    }
    if (video && w > 0 && h > 0) {
      let decoder = videos.get(video)
      if (!decoder) {
        const vw = Math.ceil(w),
          vh = Math.ceil(h)
        used += vw * vh * 4
        if (vw > 8192 || vh > 8192 || used > 268435456 || textures.size >= 65536)
          throw Error('Video texture budget exceeded')
        decoder = new Video(local(video.src), vw, vh, fps / Math.abs(video.rate), video.fit, {
          rate: video.rate,
          decoder: video.decoder ?? options.videoDecoder
        })
        decoder.id = textures.size + 1
        textures.set(video, decoder.id)
        videos.set(video, decoder)
        write(words(1, vw, vh))
      } else write(words(6, decoder.id))
      write(() => decoder.read(video.freeze ? 0 : time, video))
      draw(m, w, h, o.borderRadius, 0, decoder.id)
    }
    if (filtered) {
      drawTexture(-filtered.pad, -filtered.pad, filtered.width, filtered.height, filtered.id)
    } else if (src) {
      const im = assets.get(src)
      const fitted = o.backgroundImage
        ? o.backgroundSize || o.backgroundPosition
        : o.objectFit !== 'fill'
      if (fitted && !im.pixels && w > 0 && h > 0) {
        const size = o.backgroundImage ? o.backgroundSize : o.objectFit
        const position = o.backgroundImage ? o.backgroundPosition || '0% 0%' : o.objectPosition
        const repeat = o.backgroundImage ? o.backgroundRepeat : 'no-repeat'
        const id = texture(
          JSON.stringify(['fitted', src, w, h, size, position, repeat]),
          Math.ceil(w),
          Math.ceil(h),
          (c) => drawFitted(c, im, w, h, size, position, repeat)
        )
        draw(m, w, h, o.borderRadius, 0, id)
      } else if (o.backgroundImage && !im.pixels && w > 0 && h > 0) {
        const repeat = o.backgroundRepeat
        const id = texture(
          JSON.stringify(['paper', src, repeat, w, h]),
          Math.ceil(w),
          Math.ceil(h),
          (c) => {
            c.fillStyle = c.createPattern(im, repeat)
            c.fillRect(0, 0, w, h)
          }
        )
        draw(m, w, h, o.borderRadius, 0, id)
      } else
        draw(
          m,
          w,
          h,
          o.borderRadius,
          0,
          texture(
            'img:' + src,
            im.width,
            im.height,
            im.pixels ? im.pixels(time) : (c) => c.drawImage(im, 0, 0),
            im.count > 1
          )
        )
    }
    if (canvas) {
      const id = texture(canvas, canvas.width, canvas.height, (c) => c.drawImage(canvas, 0, 0), true)
      draw(m, w, h, o.borderRadius, 0, id)
    }
    border(o, texture, drawTexture)
    if (o.textContent && !options.skipText) {
      const editable = record?.text(o, m)
      paintText(
        o,
        texture,
        editable
          ? (dx, dy, tw, th, id) => draw(multiply(m, translate(dx, dy)), tw, th, 0, 0, id, false)
          : drawTexture
      )
    }
  }
  const decoders = new Map()
  async function ensureImage(key, decoder = decoders.get(key)) {
    if (options.collectOnly || assets.get(key)) return
    const bytes = key.startsWith('inline-svg:')
      ? Buffer.from(key.slice(11))
      : /^data:image\//i.test(key)
        ? imageBytes(key)
        : fs.readFileSync(local(key))
    assets.set(
      key,
      await decodeImage(bytes, key.startsWith('inline-svg:') ? 'skia' : (decoder ?? options.decoder))
    )
  }
  const guard = barrier(options.timeout, options.signal)
  try {
    if (options.browser) {
      const token = {}
      scene = await (
        await import('./browser.mjs')
      ).browserProject(input, local, { ...options, root: base, fps, resources }, (w, h, bytes) => {
        const id = texture(token, w, h, bytes, true)
        draw(identity, w, h, 0, 0, id)
      })
    } else
      scene = project(
        input,
        local,
        {
          ...guard.api,
          registerLayer: (ext) => extensions.set(ext, null),
          beginLayer,
          endLayer: finish,
          ensureImage,
          loadImage: (s, decoder) => {
            if (decoder) decoders.set(s, decoder)
            if (!assets.has(s)) assets.set(s, null)
          }
        },
        {
          ...options,
          ready: guard.ready,
          fps,
          tailwind: await utilities(options.tailwind, input, local)
        }
      )
    await scene.init()
    for (const key of assets.keys()) await ensureImage(key)
    for (const track of scene.audio) track.src = local(track.src)
    for (const source of scene.sources) local(source)
    const { width, height, duration, audio } = scene
    const start = options.start ?? 0,
      end = Math.min(duration, options.end ?? duration)
    if (!(start >= 0 && end > start)) throw Error('Invalid render range')
    const count = still == null ? (options.frameCount ?? Math.ceil((end - start) * fps - 1e-9)) : 1
    const offsets = shutter(options.samples ?? 4, options.angle ?? 0, options.filter ?? 'box')
    if (
      ![width, height].every((n) => Number.isInteger(n) && n > 0 && n <= 8192) ||
      !(duration > 0 && count > 0 && count <= 1e7) ||
      (still != null && !(still >= 0 && still < duration))
    )
      throw Error('Invalid dimensions, time or duration')
    async function* stream() {
      try {
        if (!options.collectOnly)
          for (const key of extensions.keys()) extensions.set(key, await openLayer(key, local, fps))
        yield words(0x315a4648, width, height, count)
        for (let i = 0; i < count; i++) {
          record?.start(i)
          if (offsets.length > 1 || options.shader) record?.fallback('motion blur or custom shader')
          for (let k = 0; k < offsets.length; k++) {
            const { time, weight } = offsets[k]
            try {
              await scene.frame(
                Math.max(0, Math.min(duration - 1e-9, (still ?? start + i / fps) + time / fps))
              )
            } catch (error) {
              error.frame = i
              throw error
            }
            await guard.ready()
            if (offsets.length > 1) emitWords(11, weight, +(k === offsets.length - 1))
          }
          write(words(still == null && !options.alpha ? 3 : 5))
          for (const chunk of pending) {
            // A stream may retain a reference after the generator resumes.
            yield typeof chunk === 'function' ? Buffer.from(await chunk()) : chunk
          }
          pending.length = 0
        }
      } finally {
        await scene.close()
        guard.close()
        for (const video of videos.values()) video.stop()
        for (const ext of extensions.values()) ext?.stop()
      }
    }
    const mix = []
    for (const a of audio) {
      const enter = Math.max(start, a.start),
        leave = Math.min(end, a.start + a.duration)
      if (leave > enter)
        mix.push({
          ...a,
          start: enter - start,
          sourceOffset: a.offset,
          skip: enter - a.start,
          originalDuration: a.duration,
          offset: a.offset + (enter - a.start) * (a.rate ?? 1),
          duration: leave - enter
        })
    }
    return {
      dependencies,
      width,
      height,
      duration: end - start,
      start,
      audio: mix,
      count,
      fps,
      stream,
      id: spec.id,
      type: spec.type,
      folder: spec.folder,
      defaultProps: spec.defaultProps,
      schema: spec.schema,
      root: base,
      entry: input,
      close: async () => {
        guard.close()
        await scene.close()
      },
      tracks: scene.tracks,
      vars: scene.vars
    }
  } catch (error) {
    await scene?.close()
    guard.close()
    error.file ??= input
    throw error
  }
}

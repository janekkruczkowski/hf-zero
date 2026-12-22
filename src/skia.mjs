// Translate a local display list to an actual CPU Skia surface. SkSL is
// compiled once per distinct shader program, then sampled at timeline time.
import fs from 'node:fs'
import { color } from './color.mjs'
let initialized
const cap = (s) => s.slice(0, 1).toUpperCase() + s.slice(1)
function enumValue(values, name) {
  const key = cap(name)
  if (!Object.hasOwn(values, key)) throw Error('Unknown Skia parameter ' + name)
  return values[key]
}
function matrix(m) {
  if (!m) return undefined
  if (m.length === 6) return [m[0], m[2], m[4], m[1], m[3], m[5], 0, 0, 1]
  if (m.flat().length !== 9) throw Error('Expected a 3x3 or affine matrix')
  return m.flat()
}
function sksl(C, sh, cache, width, height, fps, time) {
  if (typeof sh.source !== 'string' || sh.source.length > 262144) throw Error('Invalid SkSL source')
  let compiled = cache.get(sh.source)
  if (!compiled) {
    const defaults = {}
    let source = sh.source
      .replace(/\bvec([234])\b/g, 'float$1')
      .replace(/(\buniform\s+\w+\s+(\w+))\s*=\s*([^;]+);/g, (_, prefix, name, value) => {
        const parts = value
          .trim()
          .replace(/^(?:half|float|int)[234]\((.*)\)$/, '$1')
          .split(',')
          .map(Number)
        if (!parts.every(Number.isFinite)) throw Error('Use numeric defaults for SkSL uniforms')
        defaults[name] = parts
        return prefix + ';'
      })
    for (const [name, type] of [
      ['iTime', 'float'],
      ['iFrame', 'float'],
      ['iResolution', 'float2']
    ]) {
      if (
        new RegExp('\\b' + name + '\\b').test(source) &&
        !new RegExp('\\buniform\\s+\\w+\\s+' + name + '\\b').test(source)
      )
        source = 'uniform ' + type + ' ' + name + ';\n' + source
    }
    let detail = ''
    const effect = C.RuntimeEffect.Make(source, (e) => {
      detail = e
    })
    if (!effect) throw Error('SkSL compile failed. ' + detail)
    compiled = { effect, defaults }
    cache.set(sh.source, compiled)
  }
  const { effect, defaults } = compiled
  const values = {
    ...defaults,
    iResolution: [width, height],
    iFrame: Math.round(fps * time),
    iTime: time * (sh.timeScale ?? 1) + (sh.timeOffset ?? 0),
    ...sh.uniforms
  }
  const data = new Float32Array(effect.getUniformFloatCount())
  const integers = new Int32Array(data.buffer)
  for (let i = 0; i < effect.getUniformCount(); i++) {
    const key = effect.getUniformName(i)
    const { columns, rows, slot, isInteger } = effect.getUniform(i)
    const value = values[key] ?? 0
    for (let j = 0; j < columns * rows; j++) {
      const u = Array.isArray(value) ? value[j % value.length] : value
      const v = typeof u === 'object' ? time * (u.timeScale ?? 1) + (u.timeOffset ?? 0) : Number(u)
      if (!Number.isFinite(v)) throw Error('Non-finite shader uniform ' + key)
      if (isInteger) integers[slot + j] = v
      else data[slot + j] = v
    }
  }
  return effect.makeShader(data, matrix(sh.localMatrix))
}
export async function openSkia(layer, fps) {
  initialized ??= import('canvaskit-wasm')
    .then((m) => m.default())
    .catch((e) => {
      throw Error('Install the optional canvaskit-wasm package to render Skia layers. ' + e.message)
    })
  const C = await initialized
  const doc = JSON.parse(fs.readFileSync(layer.src, 'utf8'))
  const { width, height, commands } = doc
  if (
    doc.schema !== 'skia-ir-v1' ||
    !Array.isArray(commands) ||
    commands.length > 65536 ||
    ![width, height].every((v) => Number.isInteger(v) && v > 0 && v <= 8192)
  )
    throw Error('Invalid skia-ir-v1 display list')
  const surface = C.MakeSurface(width, height)
  if (!surface) throw Error('Cannot allocate Skia surface')
  const canvas = surface.getCanvas(),
    cache = new Map()
  const rect = (r) => C.XYWHRect(...r)
  const blend = (v) => enumValue(C.BlendMode, v)
  function paintColor(v) {
    if (Array.isArray(v)) {
      const [r, g, b, a] = v
      return v.some((x) => x > 1) ? C.Color(r, g, b, (a ?? 255) / 255) : C.Color4f(r, g, b, a ?? 1)
    }
    const n = color(v)
    return C.Color(n & 255, (n >>> 8) & 255, (n >>> 16) & 255, (n >>> 24) / 255)
  }
  function shader(s, t) {
    if (s.type === 'sksl') return sksl(C, s, cache, width, height, fps, t)
    if (s.type === 'color') return C.Shader.MakeColor(paintColor(s.color), C.ColorSpace.SRGB)
    const args = [
      s.colors.map(paintColor),
      s.positions ?? null,
      enumValue(C.TileMode, s.tileMode ?? 'clamp'),
      matrix(s.localMatrix)
    ]
    if (s.type === 'linearGradient') return C.Shader.MakeLinearGradient(s.start, s.end, ...args)
    if (s.type === 'radialGradient') return C.Shader.MakeRadialGradient(s.center, s.radius, ...args)
    if (s.type === 'sweepGradient')
      return C.Shader.MakeSweepGradient(...s.center, ...args, 0, s.startAngle ?? 0, s.endAngle ?? 360)
    throw Error('Unknown display-list shader ' + s.type)
  }
  function play(cmd, time) {
    const objects = []
    function keep(obj) {
      if (!obj) throw Error('Skia failed to build ' + cmd.cmd)
      objects.push(obj)
      return obj
    }
    function path() {
      const builder = keep(new C.PathBuilder())
      const segments = cmd.path_cmds ?? cmd.path ?? cmd.points?.map((p, k) => [k ? 'L' : 'M', ...p])
      if (!Array.isArray(segments) || segments.length > 65536) throw Error('Invalid display-list path')
      for (const [verb, ...args] of segments) {
        const op = { M: 'moveTo', L: 'lineTo', Q: 'quadTo', C: 'cubicTo', Z: 'close' }[verb]
        if (!op) throw Error('Unsupported path verb ' + verb)
        builder[op](...args)
      }
      if (cmd.points) builder.close()
      if (cmd.fillType === 'evenOdd') builder.setFillType(C.FillType.EvenOdd)
      return keep(builder.detach())
    }
    try {
      const op = cmd.cmd
      const clip = cmd.clipOp === 'difference' ? C.ClipOp.Difference : C.ClipOp.Intersect
      if (op === 'Save') return canvas.save()
      if (op === 'Restore') {
        if (canvas.getSaveCount() <= 2) throw Error('Unbalanced Skia Restore')
        return canvas.restore()
      }
      if (op === 'Clear') return canvas.clear(paintColor(cmd.color))
      if (op === 'Translate') return canvas.translate(cmd.x, cmd.y)
      if (op === 'Scale') return canvas.scale(cmd.sx, cmd.sy ?? cmd.sx)
      if (op === 'Rotate') return canvas.rotate(cmd.deg, cmd.cx ?? 0, cmd.cy ?? 0)
      if (op === 'Skew') return canvas.skew(cmd.sx, cmd.sy)
      if (op === 'Concat') return canvas.concat(matrix(cmd.matrix))
      if (op === 'ClipRect') return canvas.clipRect(rect(cmd.rect), clip, cmd.antialias !== false)
      if (op === 'ClipPath') return canvas.clipPath(path(), clip, cmd.antialias !== false)
      const p = keep(new C.Paint()),
        cfg = cmd.paint ?? {}
      const color4 = paintColor(cfg.color ?? '#000000')
      color4[3] *= cfg.alpha ?? 1
      p.setColor(color4)
      p.setAntiAlias(cfg.antiAlias !== false)
      p.setBlendMode(blend(cfg.blendMode ?? 'srcOver'))
      p.setStrokeWidth(cfg.strokeWidth ?? 1)
      p.setStrokeCap(enumValue(C.StrokeCap, cfg.strokeCap ?? 'butt'))
      p.setStrokeJoin(enumValue(C.StrokeJoin, cfg.strokeJoin ?? 'miter'))
      p.setStrokeMiter(cfg.strokeMiter ?? 4)
      if (cfg.strokeDash)
        p.setPathEffect(keep(C.PathEffect.MakeDash(cfg.strokeDash.intervals, cfg.strokeDash.phase ?? 0)))
      if (cfg.shader) p.setShader(keep(shader(cfg.shader, time)))
      const cf = cfg.colorFilter
      if (cf) {
        const f =
          cf.type === 'colorMatrix'
            ? C.ColorFilter.MakeMatrix(cf.matrix)
            : cf.type === 'modeColor'
              ? C.ColorFilter.MakeBlend(paintColor(cf.color), blend(cf.mode ?? 'srcOver'))
              : cf.type === 'luminanceToAlpha'
                ? C.ColorFilter.MakeLuma()
                : null
        p.setColorFilter(keep(f))
      }
      if (cfg.maskFilter)
        p.setMaskFilter(keep(C.MaskFilter.MakeBlur(C.BlurStyle.Normal, cfg.maskFilter.sigma, true)))
      const im = cfg.imageFilter
      if (im) {
        const sigma = im.sigma ?? 1
        const image =
          im.type === 'blur'
            ? C.ImageFilter.MakeBlur(im.sigmaX ?? sigma, im.sigmaY ?? sigma, C.TileMode.Decal, null)
            : im.type === 'dropShadow'
              ? C.ImageFilter.MakeDropShadow(im.dx, im.dy, sigma, sigma, paintColor(im.color), null)
              : null
        p.setImageFilter(keep(image))
      }
      if (op === 'SaveLayer') return canvas.saveLayer(p, cmd.bounds ? rect(cmd.bounds) : null)
      function draw() {
        if (op === 'DrawRect') canvas.drawRect(rect(cmd.rect), p)
        else if (op === 'DrawCircle') canvas.drawCircle(cmd.cx, cmd.cy, cmd.r, p)
        else if (op === 'DrawOval') canvas.drawOval(rect(cmd.rect), p)
        else if (op === 'DrawArc')
          canvas.drawArc(rect(cmd.oval ?? cmd.rect), cmd.start, cmd.sweep, !!cmd.useCenter, p)
        else if (op === 'DrawRoundRect')
          canvas.drawRRect(C.RRectXY(rect(cmd.rect), cmd.rx, cmd.ry ?? cmd.rx), p)
        else if (op === 'DrawPath') canvas.drawPath(path(), p)
        else if (op === 'DrawLine') canvas.drawLine(cmd.x0, cmd.y0, cmd.x1, cmd.y1, p)
        else if (op === 'DrawPoints') canvas.drawPoints(C.PointMode.Points, cmd.points.flat(), p)
        else if (op === 'DrawPaint') canvas.drawPaint(p)
        else throw Error('Unsupported Skia command ' + op)
      }
      if (cfg.style !== 'stroke') draw()
      if (['stroke', 'stroke_and_fill'].includes(cfg.style)) {
        p.setStyle(C.PaintStyle.Stroke)
        draw()
      }
    } finally {
      for (const o of objects.reverse()) o.delete()
    }
  }
  return {
    width,
    height,
    stop() {
      for (const c of cache.values()) c.effect.delete()
      surface.dispose()
    },
    read(t) {
      canvas.save()
      try {
        canvas.clear(paintColor(doc.clear ?? 'transparent'))
        for (const cmd of commands) play(cmd, t)
        if (canvas.getSaveCount() !== 2) throw Error('Unbalanced Skia Save')
        surface.flush()
        const bytes = canvas.readPixels(0, 0, {
          width,
          height,
          alphaType: C.AlphaType.Unpremul,
          colorType: C.ColorType.RGBA_8888,
          colorSpace: C.ColorSpace.SRGB
        })
        if (bytes?.length !== width * height * 4) throw Error('Invalid Skia pixel buffer')
        return bytes
      } finally {
        canvas.restoreToCount(1)
      }
    }
  }
}

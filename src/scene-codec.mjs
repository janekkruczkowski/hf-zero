// Reader for the flat, editable scene interchange produced by HF Zero.
// Unsupported operations go to the original tool only on explicit request.
import fs from 'node:fs'
import path from 'node:path'
import { createCanvas, loadImage, ImageData } from '@napi-rs/canvas'
import { localFile } from './registry.mjs'

const arity = Object.freeze({
  BG: 8,
  RECT: 14,
  CIRCLE: 13,
  RING: 10,
  STAR: 12,
  GLOW: 9,
  BAR: 10,
  FADE: 8,
  IMG: 10,
  VTEXT: 10,
  TEXT: 10,
  AUDIO_FILE: 5
})
const needsString = new Set(['IMG', 'VTEXT', 'TEXT', 'AUDIO_FILE'])
export function sceneDirectives() {
  return Object.entries(arity).map(([name, parameters]) => ({
    name,
    parameters,
    string: needsString.has(name)
  }))
}
function distance(a, b) {
  let row = Array.from({ length: b.length + 1 }, (_, k) => k)
  for (let i = 0; i < a.length; i++) {
    const next = [i + 1]
    for (let j = 0; j < b.length; j++)
      next.push(Math.min(row[j + 1] + 1, next[j] + 1, row[j] + Number(a[i] !== b[j])))
    row = next
  }
  return row[b.length]
}
function parseScene(text) {
  const scene = { schema: 'rattle-scene-ir/1', id: 'scene', layers: [] }
  let header = false
  for (const [i, line] of text.split(/\r?\n/).entries()) {
    const s = line.trim()
    if (!s || s.startsWith('#')) continue
    if (!header) {
      if (!/^RSCENE(?:\s+\d+)?$/.test(s))
        throw Object.assign(Error('Missing RSCENE header'), { line: i + 1 })
      header = true
      continue
    }
    const match = /^([^"\n]+?)(?:\s+"([^"\n]*)")?$/.exec(s)
    if (!match) throw Object.assign(Error('Malformed directive'), { line: i + 1 })
    const [directive, ...args] = match[1].trim().split(/\s+/)
    const params = args.map(Number)
    if (directive === 'CONFIG') {
      if (scene.width != null || params.length !== 4)
        throw Object.assign(Error('Invalid CONFIG'), { line: i + 1 })
      ;[scene.width, scene.height, scene.fps, scene.durationInFrames] = params
    } else if (directive !== 'RENDER') {
      scene.layers.push({ type: 'Layer', directive, params, quoted: match[2], line: i + 1 })
    }
  }
  return scene
}

export function readIR(file, { kind, local, repair = false } = {}) {
  const source = fs.readFileSync(file, 'utf8')
  const root = fs.realpathSync(path.dirname(file))
  const doc =
    kind === 'rscene' ||
    (!kind && source.trimStart().startsWith('RSCENE')) ||
    (!kind && file.endsWith('.rscene'))
      ? parseScene(source)
      : JSON.parse(source)
  const { width, height, fps, durationInFrames, layers } = doc
  if (
    doc.schema !== 'rattle-scene-ir/1' ||
    ![width, height].every((x) => Number.isSafeInteger(x) && x > 0 && x <= 8192) ||
    !Number.isInteger(fps) ||
    fps < 1 ||
    fps > 1000000 ||
    !Number.isInteger(durationInFrames) ||
    durationInFrames < 1 ||
    !Array.isArray(layers) ||
    layers.length > 1048576
  )
    throw Object.assign(Error('Invalid scene metadata'), { file, code: 'HFZ_SCENE' })
  const fixes = []
  for (const [index, layer] of layers.entries()) {
    const pointer = '/layers/' + index
    function fail(message, fix) {
      throw Object.assign(Error(message), {
        file,
        code: 'HFZ_SCENE',
        line: layer?.line,
        details: { pointer, fix }
      })
    }
    if (!layer || typeof layer.directive !== 'string' || (layer.type && layer.type !== 'Layer'))
      fail('Expected a flat Layer. Use the optional upstream adapter for timeline trees')
    let op = layer.directive
    if (!Object.hasOwn(arity, op)) {
      const candidates =
        op.length <= 20 ? Object.keys(arity).filter((k) => distance(op.toUpperCase(), k) <= 1) : []
      const suggestion = candidates.length === 1 ? candidates[0] : undefined
      const fix = suggestion
        ? { op: 'replace', path: pointer + '/directive', value: suggestion }
        : undefined
      if (!repair || !fix)
        fail(
          'Unknown local directive ' + op + '. Use data-backend="upstream" for external operations',
          fix
        )
      layer.directive = op = suggestion
      fixes.push(fix)
    }
    if (
      !Array.isArray(layer.params) ||
      layer.params.length < arity[op] ||
      !layer.params.every(Number.isSafeInteger) ||
      layer.params[1] < 1
    )
      fail('Invalid ' + op + ' integer arguments')
    if (needsString.has(op) && typeof layer.quoted !== 'string')
      fail('Expected a quoted value for ' + op)
    if (op === 'IMG' || op === 'AUDIO_FILE') {
      if (local) local(layer.quoted, root)
      else localFile(root, layer.quoted)
    }
  }
  return { doc, fixes }
}

export function validateIR(file, dest) {
  const { doc, fixes } = readIR(file, { repair: !!dest })
  if (dest) {
    if (
      !dest.endsWith('.json') ||
      fs.realpathSync(path.dirname(file)) !== fs.realpathSync(path.dirname(dest))
    )
      throw Error('Write corrected JSON beside the original so media references keep working')
    fs.writeFileSync(dest, JSON.stringify(doc, null, 2) + '\n', { flag: 'wx' })
  }
  return { schema: doc.schema, layers: doc.layers.length, frames: doc.durationInFrames, fixes }
}

// QOI v1 supports direct color, small deltas, luma, run and index opcodes.
function qoi(data) {
  if (data.length < 22 || data.toString('ascii', 0, 4) !== 'qoif') throw Error('Invalid QOI')
  const w = data.readUInt32BE(4),
    h = data.readUInt32BE(8)
  if (!w || !h || w > 8192 || h > 8192 || ![3, 4].includes(data[12]) || data[13] > 1)
    throw Error('Invalid QOI image')
  const table = new Uint8Array(256),
    out = new Uint8ClampedArray(w * h * 4)
  let pos = 14,
    r = 0,
    g = 0,
    b = 0,
    a = 255,
    run = 0
  function read() {
    if (pos >= data.length - 8) throw Error('Truncated QOI')
    return data[pos++]
  }
  for (let i = 0; i < out.length; i += 4) {
    if (run) run--
    else {
      const op = read()
      if (op === 254 || op === 255) {
        r = read()
        g = read()
        b = read()
        if (op === 255) a = read()
      } else if (op < 64) {
        const k = op * 4
        r = table[k]
        g = table[k + 1]
        b = table[k + 2]
        a = table[k + 3]
      } else if (op < 128) {
        r += ((op >> 4) & 3) - 2
        g += ((op >> 2) & 3) - 2
        b += (op & 3) - 2
      } else if (op < 192) {
        const v = read(),
          dg = (op & 63) - 32
        g += dg
        r += dg + (v >> 4) - 8
        b += dg + (v & 15) - 8
      } else run = op & 63
      r &= 255
      g &= 255
      b &= 255
      const index = 4 * ((3 * r + 5 * g + 7 * b + 11 * a) & 63)
      table[index] = r
      table[index + 1] = g
      table[index + 2] = b
      table[index + 3] = a
    }
    out[i] = r
    out[i + 1] = g
    out[i + 2] = b
    out[i + 3] = a
  }
  if (run || pos !== data.length - 8 || data.readBigUInt64BE(pos) !== 1n)
    throw Error('Invalid QOI terminator')
  const canvas = createCanvas(w, h)
  canvas.getContext('2d').putImageData(new ImageData(out, w, h), 0, 0)
  return canvas
}
const mix = (a, b, q) => a + (b - a) * q
const rgb = (p, k, alpha = 255) => 'rgba(' + p.slice(k, k + 3).join(',') + ',' + alpha / 255 + ')'
function ease(t, kind) {
  if (kind === 1) return t * t * (3 - 2 * t)
  if (kind === 2) return t * t
  if (kind === 3) return 1 - (1 - t) ** 3
  if (kind === 4) return 1 - (1 - t) ** 2
  return t
}
export function openScene(layer, local) {
  const { doc } = readIR(layer.src, { kind: layer.kind, local })
  const { width, height, layers, fps, durationInFrames } = doc
  const canvas = createCanvas(width, height)
  const ctx = canvas.getContext('2d')
  const cache = new Map()
  let bytes = 0
  async function image(name) {
    if (cache.has(name)) return cache.get(name)
    const data = fs.readFileSync(local(name, path.dirname(layer.src)))
    const pic = data.toString('ascii', 0, 4) === 'qoif' ? qoi(data) : await loadImage(data)
    const used = pic.width * pic.height * 4
    if (used > 268435456) throw Error('Scene image exceeds 256 MiB')
    while (bytes + used > 268435456) {
      const [first, v] = cache.entries().next().value
      bytes -= v.width * v.height * 4
      cache.delete(first)
    }
    cache.set(name, pic)
    bytes += used
    return pic
  }
  const ordered = layers.map((l, i) => ({ ...l, i })).sort((a, b) => a.params[0] - b.params[0])
  let last = -1,
    next = 0,
    active = []
  return {
    width,
    height,
    stop() {
      cache.clear()
    },
    async read(time) {
      const frame = Math.min(durationInFrames - 1, Math.max(0, Math.floor(time * fps + 1e-7)))
      if (frame < last) {
        next = 0
        active = []
      }
      last = frame
      while (next < ordered.length && ordered[next].params[0] <= frame) active.push(ordered[next++])
      active = active.filter((l) => frame < l.params[0] + l.params[1]).sort((a, b) => a.i - b.i)
      ctx.clearRect(0, 0, width, height)
      for (const { directive: op, params: p, quoted } of active) {
        const [start, duration, x, y, u, v] = p
        const t = ease((frame - start) / Math.max(1, duration - 1), p.at(-1))
        ctx.save()
        if (op === 'BG') {
          const g = ctx.createLinearGradient(0, 0, 0, height)
          g.addColorStop(0, rgb(p, 2))
          g.addColorStop(1, rgb(p, 5))
          ctx.fillStyle = g
          ctx.fillRect(0, 0, width, height)
        } else if (op === 'FADE') {
          ctx.fillStyle = rgb(p, 2, mix(p[5], p[6], t))
          ctx.fillRect(0, 0, width, height)
        } else if (op === 'GLOW') {
          const g = ctx.createRadialGradient(x, y, 0, x, y, u)
          g.addColorStop(0, rgb(p, 5, p[8]))
          g.addColorStop(1, rgb(p, 5, 0))
          ctx.fillStyle = g
          ctx.fillRect(x - u, y - u, 2 * u, 2 * u)
        } else if (op === 'RECT') {
          ctx.fillStyle = rgb(p, 9, p[12])
          ctx.beginPath()
          ctx.roundRect(mix(x, u, t), mix(y, v, t), p[6], p[7], p[8])
          ctx.fill()
        } else if (op === 'BAR') {
          ctx.fillStyle = rgb(p, 6)
          ctx.fillRect(x, y, u * t, v)
        } else if (op === 'CIRCLE') {
          ctx.fillStyle = rgb(p, 8, p[11])
          ctx.beginPath()
          ctx.arc(mix(x, u, t), mix(y, v, t), mix(p[6], p[7], t), 0, 2 * Math.PI)
          ctx.fill()
        } else if (op === 'RING') {
          ctx.fillStyle = rgb(p, 6, p[9])
          ctx.beginPath()
          ctx.arc(x, y, u, 0, 2 * Math.PI)
          ctx.arc(x, y, v, 0, 2 * Math.PI, true)
          ctx.fill('evenodd')
        } else if (op === 'STAR') {
          ctx.fillStyle = rgb(p, 8, p[11])
          ctx.beginPath()
          if (p[6] < 2 || p[6] > 2048) throw Error('Invalid star point count')
          for (let j = 0; j < 2 * p[6]; j++) {
            const angle = Math.PI * (j / p[6] + p[7] / 180 - 0.5),
              r = j % 2 ? v : u
            ctx.lineTo(x + r * Math.cos(angle), y + r * Math.sin(angle))
          }
          ctx.closePath()
          ctx.fill()
        } else if (op === 'IMG') {
          ctx.globalAlpha = p[8] / 255
          ctx.drawImage(await image(quoted), mix(x, u, t), mix(y, v, t), p[6], p[7])
        } else if (op === 'TEXT' || op === 'VTEXT') {
          ctx.textBaseline = 'top'
          ctx.textAlign = 'center'
          ctx.fillStyle = rgb(p, 6)
          ctx.font = 'bold ' + Math.max(1, v * (op === 'TEXT' ? 8 : 1)) + 'px sans-serif'
          ctx.fillText(quoted, x, mix(y, u, t))
        }
        ctx.restore()
      }
      return ctx.getImageData(0, 0, width, height).data
    }
  }
}

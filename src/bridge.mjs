import { createHash } from 'node:crypto'
import path from 'node:path'
import fs from 'node:fs'
import { compile } from './compile.mjs'
import { replay } from './jobs.mjs'
import { exportAudio } from './audio.mjs'
import { color } from './color.mjs'
import { paragraph } from './typography.mjs'

const round = Math.round
const rgb = (c) => [c & 255, (c >>> 8) & 255, (c >>> 16) & 255]
function qoi(width, height, rgba) {
  const out = Buffer.allocUnsafe(22 + width * height * 5)
  out.write('qoif')
  out.writeUInt32BE(width, 4)
  out.writeUInt32BE(height, 8)
  out[12] = 4
  out[13] = 0
  let pos = 14,
    prior = 0xff000000,
    run = 0
  function flush() {
    if (run) {
      out[pos++] = 0xc0 | (run - 1)
      run = 0
    }
  }
  for (let i = 0; i < rgba.length; i += 4) {
    const value = rgba.readUInt32LE(i)
    if (value === prior) {
      if (++run === 62) flush()
      continue
    }
    flush()
    if (value >>> 24 === prior >>> 24) {
      out[pos++] = 0xfe
      out[pos++] = rgba[i]
      out[pos++] = rgba[i + 1]
      out[pos++] = rgba[i + 2]
    } else {
      out[pos++] = 0xff
      out.writeUInt32LE(value, pos)
      pos += 4
    }
    prior = value
  }
  flush()
  out.fill(0, pos, pos + 7)
  out[pos + 7] = 1
  return out.subarray(0, pos + 8)
}
const directive = (directive, params, quoted) => ({ type: 'Layer', directive, params, quoted })
function recorder(dir, opts) {
  const frames = [],
    textures = new Map(),
    assets = new Set()
  let current
  function image(w, h, bytes) {
    const data = qoi(w, h, bytes)
    const name = createHash('sha256').update(data).digest('hex').slice(0, 24) + '.qoi'
    if (!assets.has(name)) {
      fs.writeFileSync(path.join(dir, name), data, { flag: 'wx' })
      assets.add(name)
    }
    return name
  }
  return {
    frames,
    assets,
    image,
    start(index) {
      current = { index, ops: [], reasons: new Set() }
      frames.push(current)
      if (opts.flatten) current.reasons.add('flatten')
    },
    texture(id, w, h, bytes) {
      if (!opts.flatten) textures.set(id, image(w, h, bytes))
    },
    fallback(reason) {
      current.reasons.add(reason)
    },
    clear(value) {
      current.ops.push(directive('BG', [...rgb(value), ...rgb(value)]))
    },
    text(o, m) {
      if (!opts.editableText) return false
      const [a, b, c, d, x, y] = m
      if (b || c || a <= 0 || d <= 0 || !/^([\x20-\x7e]|\n)*$/.test(o.textContent) || o.opacity !== 1)
        return false
      const measured = paragraph(o, o.width)
      for (const [i, line] of measured.lines.entries()) {
        const cx =
          o.textAlign === 'center'
            ? o.width / 2
            : o.textAlign === 'right'
              ? o.width - line.width / 2
              : line.width / 2
        const cy = y + i * measured.lineHeight * d
        current.ops.push(
          directive(
            'VTEXT',
            [
              round(x + cx * a),
              round(cy),
              round(cy),
              Math.max(1, round(o.fontSize * d)),
              ...rgb(color(o.color)),
              0
            ],
            line.text.replaceAll('"', "'")
          )
        )
      }
      return true
    },
    draw(m, w, h, r, value, id, opacity) {
      if (current.reasons.size) return
      const [a, b, c, d, tx, ty] = m
      if (Math.abs(b) > 1e-8 || Math.abs(c) > 1e-8 || a <= 0 || d <= 0) {
        current.reasons.add('affine')
        return
      }
      const x = round(tx),
        y = round(ty),
        width = Math.max(1, round(a * w)),
        height = Math.max(1, round(d * h)),
        radius = round(r * Math.min(a, d))
      if (id) {
        const src = textures.get(id)
        if (!src || r > 0) {
          current.reasons.add('dynamic or masked image')
          return
        }
        current.ops.push(directive('IMG', [x, y, x, y, width, height, round(opacity * 255), 0], src))
      } else {
        const paint = [...rgb(value), round((value >>> 24) * opacity), 0]
        if (radius > 0 && width === height && 2 * radius === width) {
          const cx = x + radius,
            cy = y + radius
          current.ops.push(directive('CIRCLE', [cx, cy, cx, cy, radius, radius, ...paint]))
        } else current.ops.push(directive('RECT', [x, y, x, y, width, height, radius, ...paint]))
      }
    }
  }
}
function writeScene(dir, scene, layers) {
  const { width, height, fps, count, id } = scene
  const lines = ['RSCENE 5', ['CONFIG', width, height, fps, count].join(' ')]
  for (const layer of layers) {
    const base = [layer.directive, ...layer.params].join(' ')
    lines.push(layer.quoted == null ? base : base + ' "' + layer.quoted + '"')
  }
  fs.writeFileSync(path.join(dir, 'main.rscene'), lines.join('\n') + '\n', { flag: 'wx' })
  const json = { schema: 'rattle-scene-ir/1', id, width, height, fps, durationInFrames: count, layers }
  fs.writeFileSync(path.join(dir, 'scene.ir.json'), JSON.stringify(json, null, 2), { flag: 'wx' })
}
// Preserve flat geometry and textures as independent directives. Only frames
// with compositing unsupported by RSCENE require a full RGBA image.
export async function exportScene(input, out, options = {}, engine) {
  if (!out || fs.existsSync(out)) throw Error('Expected a new directory')
  const dir = fs.mkdtempSync(path.resolve(out) + '.partial-')
  const record = recorder(dir, options),
    layers = []
  let scene
  try {
    scene = await compile(input, options.fps, null, { ...options, alpha: true, recorder: record })
    const { width, height, fps, count } = scene
    if (!Number.isInteger(fps)) throw Error('RSCENE requires integer fps')
    let index = 0,
      offset = 0,
      prior = null,
      flattened = 0
    const reasons = {}
    const pixels = Buffer.allocUnsafe(width * height * 4)
    function append(ops) {
      const key = JSON.stringify(ops)
      if (prior?.key === key) {
        for (const op of prior.list) op.params[1]++
        return
      }
      const list = ops.map((op) => ({ ...op, params: [index, 1, ...op.params] }))
      layers.push(...list)
      prior = { key, list }
    }
    for await (const packet of replay(scene, engine, options)) {
      let at = 0
      while (at < packet.length) {
        const n = packet.copy(pixels, offset, at)
        offset += n
        at += n
        if (offset !== pixels.length) continue
        const frame = record.frames[index]
        if (frame.reasons.size) {
          flattened++
          for (const reason of frame.reasons) reasons[reason] = (reasons[reason] ?? 0) + 1
          append([
            directive('IMG', [0, 0, 0, 0, width, height, 255, 0], record.image(width, height, pixels))
          ])
        } else append(frame.ops)
        record.frames[index++] = null
        offset = 0
      }
    }
    if (index !== count || offset) throw Error('Incomplete RSCENE capture')
    const used = new Set(layers.map((l) => l.quoted))
    for (const name of record.assets) if (!used.has(name)) fs.unlinkSync(path.join(dir, name))
    if (!options.mute && scene.audio.length) {
      await exportAudio(scene, path.join(dir, 'soundtrack.wav'), { ...options, engine, rf64: 'never' })
      layers.push(directive('AUDIO_FILE', [0, count, 0, 100, 50], 'soundtrack.wav'))
    }
    writeScene(dir, scene, layers)
    const report = {
      entry: 'main.rscene',
      ir: 'scene.ir.json',
      frames: index,
      flattened,
      reasons,
      directives: layers.length,
      visualOnly: !layers.some((l) => l.directive === 'AUDIO_FILE')
    }
    fs.writeFileSync(path.join(dir, 'export.json'), JSON.stringify(report, null, 2))
    fs.renameSync(dir, out)
    return report
  } finally {
    await scene?.close()
    fs.rmSync(dir, { recursive: true, force: true })
  }
}

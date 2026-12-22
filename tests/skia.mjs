import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { openSkia } from '../src/skia.mjs'
import { render } from '../src/jobs.mjs'
import { enginePath } from '../src/engine.mjs'
const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'hfz-skia-'))
const file = (n) => path.join(folder, n)
const src = file('card.skia')
const layer = async (commands) => {
  fs.writeFileSync(src, JSON.stringify({ schema: 'skia-ir-v1', width: 64, height: 64, commands }))
  return openSkia({ src }, 8)
}
const pixel = (p, x, y) => Array.from(p.slice((64 * y + x) * 4, (64 * y + x + 1) * 4))
try {
  const display = await layer([
    { cmd: 'DrawRect', rect: [0, 0, 64, 64], paint: { color: '#000000' } },
    { cmd: 'Save' },
    { cmd: 'ClipRect', rect: [0, 0, 32, 64] },
    {
      cmd: 'ClipPath',
      points: [
        [5, 5],
        [15, 5],
        [15, 15],
        [5, 15]
      ],
      clipOp: 'difference'
    },
    {
      cmd: 'DrawRect',
      rect: [0, 0, 64, 64],
      paint: { shader: { type: 'linearGradient', start: [0, 0], end: [32, 0], colors: ['red', 'blue'] } }
    },
    { cmd: 'Restore' },
    { cmd: 'SaveLayer', paint: { alpha: 0.5 } },
    { cmd: 'Translate', x: 32, y: 0 },
    { cmd: 'DrawRoundRect', rect: [0, 2, 30, 30], rx: 4, paint: { color: 'white' } },
    { cmd: 'DrawCircle', cx: 14, cy: 15, r: 10, paint: { color: 'white' } },
    { cmd: 'Restore' },
    {
      cmd: 'DrawPath',
      path_cmds: [['M', 34, 34], ['L', 62, 34], ['Q', 64, 52, 62, 62], ['L', 34, 62], ['Z']],
      paint: { color: '#00ff00' }
    }
  ])
  try {
    const p = display.read(0)
    assert.deepEqual(pixel(p, 10, 10), [0, 0, 0, 255])
    assert.ok(pixel(p, 1, 32)[0] > 200 && pixel(p, 30, 32)[2] > 200)
    assert.ok(Math.abs(pixel(p, 46, 15)[0] - 128) <= 1)
    assert.deepEqual(pixel(p, 48, 48), [0, 255, 0, 255])
  } finally {
    display.stop()
  }
  const effects = await layer([
    { cmd: 'Save' },
    { cmd: 'Rotate', deg: 90, cx: 32, cy: 32 },
    {
      cmd: 'DrawArc',
      oval: [6, 6, 44, 44],
      start: 0,
      sweep: 180,
      useCenter: true,
      paint: { shader: { type: 'sweepGradient', center: [32, 32], colors: ['red', 'blue'] } }
    },
    { cmd: 'Restore' },
    {
      cmd: 'DrawOval',
      rect: [20, 20, 28, 28],
      paint: {
        color: 'red',
        imageFilter: { type: 'blur', sigma: 2 },
        colorFilter: { type: 'luminanceToAlpha' }
      }
    },
    {
      cmd: 'DrawLine',
      x0: 2,
      y0: 6,
      x1: 50,
      y1: 6,
      paint: { color: '#66ccff', style: 'stroke', strokeWidth: 4, strokeDash: { intervals: [5, 5] } }
    },
    {
      cmd: 'DrawPoints',
      points: [
        [12, 12],
        [24, 20],
        [38, 18]
      ],
      paint: { color: 'white', strokeWidth: 4, strokeCap: 'round' }
    },
    {
      cmd: 'DrawCircle',
      cx: 48,
      cy: 48,
      r: 9,
      paint: {
        imageFilter: { type: 'dropShadow', dx: 4, dy: 2, sigma: 1, color: 'blue' },
        shader: { type: 'radialGradient', center: [48, 48], radius: 9, colors: ['white', 'red'] }
      }
    }
  ])
  try {
    assert.ok(pixel(effects.read(0), 48, 48)[0] > 220)
  } finally {
    effects.stop()
  }
  console.log('OK Skia groups, clips, alpha, paths, gradients, strokes and image filters')
  const shader = await layer([
    {
      cmd: 'DrawRect',
      rect: [0, 0, 64, 64],
      paint: {
        shader: {
          type: 'sksl',
          source: 'uniform float u; half4 main(float2 p){return half4(p.x/iResolution.x, iTime, u, 1);}',
          uniforms: { u: { timeScale: 0.5, timeOffset: 0.25 } }
        }
      }
    }
  ])
  try {
    const a = Buffer.from(shader.read(0)),
      b = shader.read(0.75)
    assert.deepEqual(pixel(a, 1, 1), [6, 0, 64, 255])
    assert.ok(Math.abs(pixel(b, 63, 0)[1] - 191) <= 1)
    assert.ok(Math.abs(pixel(b, 63, 0)[2] - 159) <= 1)
    assert.deepEqual(Buffer.from(shader.read(0)), a)
  } finally {
    shader.stop()
  }
  fs.writeFileSync(
    file('index.html'),
    '<main id="scene" data-composition-id="a" data-duration="1" data-width="64" data-height="64"><hf-layer data-kind="skia" src="card.skia"></hf-layer></main>'
  )
  await render(folder, 'raw', file('test.rgba'), { fps: 4 }, enginePath())
  const all = fs.readFileSync(file('test.rgba'))
  assert.equal(all.length, 4 * 64 * 64 * 4)
  assert.ok(Math.abs(all[64 * 64 * 4 * 3 + 1] - 191) <= 1)
  console.log('OK compiled SkSL, timeline uniforms, repeated seek and HTML to RGBA')
} finally {
  fs.rmSync(folder, { recursive: true, force: true })
}

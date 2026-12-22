import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import os from 'node:os'
import { createCanvas } from '@napi-rs/canvas'
import { execFileSync } from 'node:child_process'
import { enginePath } from '../src/engine.mjs'
import { compile } from '../src/compile.mjs'
import { compatibility } from '../src/compat.mjs'
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'hfz-paint-'))
async function show(style, body = '', head = '', html) {
  const page =
    '<html><head><style>body{margin:0}#s{position:relative;width:96px;height:64px;background:black}#box{position:absolute;left:0;top:0;width:96px;height:64px;background:red;' +
    style +
    '}' +
    head +
    '</style></head><body><main id="s" data-no-timeline data-composition-id="s" data-width="96" data-height="64" data-duration="1">' +
    (html ?? '<div id="box">' + body + '</div>') +
    '</main></body></html>'
  fs.writeFileSync(path.join(tmp, 'index.html'), page)
  const plan = compatibility(tmp)
  assert.equal(plan.route, 'native', JSON.stringify(plan.findings))
  const scene = await compile(tmp, 4)
  const commands = []
  for await (const data of scene.stream()) commands.push(data)
  const pixels = execFileSync(enginePath(), { input: Buffer.concat(commands) })
  assert.equal(pixels.length, 96 * 64 * 4 * 4)
  return (x, y, frame = 0) => {
    const i = 4 * (96 * (64 * frame + y) + x)
    return Array.from(pixels.subarray(i, i + 3))
  }
}
try {
  const red = [255, 0, 0],
    black = [0, 0, 0]
  for (const shape of [
    'circle(20px at 50% 50%)',
    'ellipse(25% 40% at 50% 50%)',
    'inset(8px 15px round 6px)',
    'polygon(50% 0%,100% 100%,0% 100%)',
    'path("M20 16H76V48H20Z")'
  ]) {
    const pixel = await show('clip-path:' + shape)
    assert.deepEqual(pixel(2, 2), black, shape)
    assert.deepEqual(pixel(48, 32), red, shape)
  }
  const gradient = await show('mask-image:linear-gradient(to right,transparent,#000)')
  assert.ok(gradient(2, 15)[0] < 12 && gradient(92, 15)[0] > 235)
  const anim = await show(
    'animation:reveal 1s linear both',
    '',
    '@keyframes reveal{from{clip-path:polygon(0% 0%,1% 0%,1% 100%,0% 100%)}to{clip-path:polygon(0% 0%,100% 0%,100% 100%,0% 100%)}}'
  )
  assert.deepEqual(anim(38, 30, 1), black)
  assert.deepEqual(anim(38, 30, 2), red)
  assert.deepEqual(anim(93, 30, 3), black)
  console.log('OK shape clipping, gradient alpha masks and keyframed polygon texture updates')
  const tex = createCanvas(100, 50),
    ctx = tex.getContext('2d')
  ctx.fillStyle = 'red'
  ctx.fillRect(0, 0, 50, 50)
  ctx.fillStyle = 'blue'
  ctx.fillRect(50, 0, 50, 50)
  fs.writeFileSync(path.join(tmp, 'stripe.png'), tex.toBuffer('image/png'))
  const image = await show(
    'background:transparent;object-fit:contain;object-position:center',
    '',
    '',
    '<img id="box" src="stripe.png">'
  )
  assert.deepEqual(image(25, 3), black)
  assert.deepEqual(image(25, 15), red)
  assert.deepEqual(image(70, 15), [0, 0, 255])
  const cached = await show(
    'background:transparent;filter:brightness(.5) blur(2px);transform:scale(1.05)',
    '',
    '',
    '<img id="box" src="stripe.png">'
  )
  for (const i of [0, 3]) {
    const [r, , b] = cached(16, 32, i)
    assert.ok(r >= 124 && r <= 130 && b === 0)
    const [a, , z] = cached(48, 32, i)
    assert.ok(a > 20 && z > 20, 'Keep the actual blur on a cached image')
  }
  const corners = await show('border-radius:24px;border-bottom-left-radius:0')
  assert.deepEqual(corners(1, 1), black)
  assert.deepEqual(corners(1, 62), red)
  assert.deepEqual(corners(94, 62), black)
  const svg = await show(
    'background:transparent',
    '<svg viewBox="0 0 96 64"><path d="M0 0H96V64H0Z"/></svg>',
    '#box svg {width:96px;height:64px} #box svg path{fill:blue}'
  )
  assert.deepEqual(svg(20, 20), [0, 0, 255])
  const avatar = await show(
    'display:flex;align-items:center;justify-content:center;color:white;font-size:16px;background:black',
    'A'
  )
  const ink = []
  for (let y = 0; y < 64; y++) for (let x = 0; x < 96; x++) if (avatar(x, y)[0] > 80) ink.push([x, y])
  assert.ok(ink.length && ink.every(([x, y]) => Math.abs(x - 48) < 14 && Math.abs(y - 32) < 14))
  console.log('OK reusable filter, independent corners, document CSS in SVG and centered flex text')
  const bg = await show('background:url(stripe.png) center / 50% auto no-repeat')
  assert.deepEqual(bg(26, 29), red)
  assert.deepEqual(bg(73, 29), black)
  const conic = await show(
    'background:conic-gradient(from 0deg at 50% 50%,red 0deg 180deg,blue 180deg 360deg)'
  )
  assert.notDeepEqual(conic(18, 32), conic(79, 32))
  const text = await show(
    'font-size:34px;color:transparent;background:linear-gradient(to right,red,blue);-webkit-background-clip:text',
    'Test'
  )
  assert.deepEqual(text(87, 63), black)
  const colors = Array.from({ length: 36 * 96 }, (_, i) => text(i % 96, Math.floor(i / 96)))
  assert.ok(
    colors.some(([r, g, b]) => r > 170 && b < 60) && colors.some(([r, g, b]) => b > 170 && r < 60)
  )
  console.log('OK object-fit and position, CSS background sizing, conic stops and gradient text')
} finally {
  fs.rmSync(tmp, { recursive: true, force: true })
}

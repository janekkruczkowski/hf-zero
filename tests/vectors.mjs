import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { execFileSync } from 'node:child_process'
import { zipSync, strToU8 } from 'fflate'
import { compile } from '../src/compile.mjs'
import { compatibility } from '../src/compat.mjs'
import { enginePath } from '../src/engine.mjs'
import { openVector } from '../src/vector.mjs'

const base = fs.mkdtempSync(path.join(os.tmpdir(), 'hfz-vector-'))
const file = (name) => path.join(base, name)
const create = (body, head = '', script = '') =>
  fs.writeFileSync(
    file('index.html'),
    '<!doctype html><html><head>' +
      head +
      '</head><body><main id="main" data-composition-id="main" data-no-timeline data-width="96" data-height="64" data-duration="1" style="background:black">' +
      body +
      '</main>' +
      script +
      '</body></html>'
  )
async function draw(at, options = {}) {
  const result = await compile(base, 8, at, options)
  const commands = []
  for await (const part of result.stream()) commands.push(part)
  const pixels = execFileSync(enginePath(), { input: Buffer.concat(commands) })
  assert.equal(pixels.length, 96 * 64 * 4)
  return {
    pixels,
    tracks: result.tracks,
    rgb(x, y) {
      const i = 4 * (y * 96 + x)
      return pixels.subarray(i, i + 3).toString('hex')
    }
  }
}
try {
  const html = '<div id="square" class="absolute left-2 top-2 w-[48px] h-4 md:left-10 bg-brand"></div>'
  create(
    html,
    '<script src="https://cdn.jsdelivr.net/npm/@tailwindcss/browser@4.2.4"></script><style type="text/tailwindcss">@theme {--color-brand:#c4ff52;}</style>'
  )
  assert.equal(compatibility(base).route, 'native')
  const tw = await draw(0.5, { editable: true })
  const box = tw.tracks.find((el) => el.id === 'square')
  assert.deepEqual([box.left, box.top, box.width, box.height], [8, 8, 48, 16])
  assert.equal(tw.rgb(9, 10), 'c4ff52')
  assert.equal(tw.rgb(56, 10), '000000')
  create(
    '<div class="absolute inset-0 flex items-center justify-center"><div class="w-8 h-8 bg-white rounded-full"></div></div>'
  )
  const pill = await draw(0.5, { tailwind: true })
  assert.equal(pill.rgb(48, 32), 'ffffff')
  assert.equal(pill.rgb(33, 17), '000000')
  console.log('OK offline Tailwind 4.2.4, theme variables, responsive and arbitrary values, Yoga')
  const anim = {
    v: '5.7.4',
    fr: 16,
    ip: 0,
    op: 16,
    w: 96,
    h: 64,
    assets: [],
    layers: [
      {
        ty: 1,
        ind: 1,
        nm: 'test',
        sw: 18,
        sh: 24,
        sc: '#ff0000',
        ip: 0,
        op: 16,
        st: 0,
        sr: 1,
        ks: {
          o: { a: 0, k: 100 },
          r: { a: 0, k: 0 },
          a: { a: 0, k: [0, 0, 0] },
          s: { a: 0, k: [100, 100, 100] },
          p: {
            a: 1,
            k: [
              {
                t: 0,
                s: [0, 10, 0],
                e: [70, 10, 0],
                i: { x: [0.7], y: [0.7] },
                o: { x: [0.3], y: [0.3] }
              },
              { t: 15, s: [70, 10, 0] }
            ]
          }
        }
      }
    ]
  }
  fs.writeFileSync(file('bar.json'), JSON.stringify(anim))
  create('<div data-lottie-src="bar.json" data-loop="false"></div>')
  assert.equal(compatibility(base).route, 'native')
  const early = await draw(0),
    late = await draw(0.875)
  assert.equal(early.rgb(4, 15), 'ff0000')
  assert.equal(early.rgb(70, 15), '000000')
  assert.equal(late.rgb(4, 15), '000000')
  assert.equal(late.rgb(70, 15), 'ff0000')
  create(
    '<div id="animation"></div>',
    '<script src="https://cdnjs.cloudflare.com/ajax/libs/bodymovin/5.12.2/lottie.min.js"></script>',
    '<script>const p=lottie.loadAnimation({container:document.getElementById("animation"),path:"bar.json",loop:false,autoplay:false});window.__hfLottie.push(p)</script>'
  )
  assert.equal(compatibility(base).route, 'native')
  assert.deepEqual((await draw(0.875)).pixels, late.pixels)
  fs.writeFileSync(
    file('bar.lottie'),
    zipSync({
      'manifest.json': strToU8(JSON.stringify({ version: '2', animations: [{ id: 'bar' }] })),
      'a/bar.json': strToU8(JSON.stringify(anim))
    })
  )
  create(
    '<canvas id="c" width="96" height="64"></canvas>',
    '<script src="https://unpkg.com/@lottiefiles/dotlottie-web"></script>',
    '<script>const p=new DotLottie({canvas:document.getElementById("c"),src:"bar.lottie",loop:false});window.__hfLottie.push(p);p.setFrame(0)</script>'
  )
  assert.equal(compatibility(base).route, 'native')
  assert.deepEqual((await draw(0.875)).pixels, early.pixels)
  console.log('OK Lottie JSON, lottie.loadAnimation, dotLottie archive and manual seek')
  fs.writeFileSync(file('light.json'), '{"seed":67,"hue":20}')
  create('<hf-layer data-kind="light-leak" src="light.json"></hf-layer>')
  const light = await draw(0.5)
  assert.deepEqual((await draw(0.5)).pixels, light.pixels)
  assert.notDeepEqual((await draw(0.2)).pixels, light.pixels)
  console.log('OK deterministic animated light leak')
  const assets = 'build/reference/tools/rive/fixtures/'
  if (fs.existsSync(assets + 'juice.riv')) {
    const art = await openVector(
      { kind: 'rive', src: assets + 'juice.riv', animation: 'walk', width: 96, height: 96, loop: true },
      null,
      30
    )
    try {
      const a = await art.read(0.2),
        b = await art.read(0.95)
      assert.notDeepEqual(a, b)
      assert.deepEqual(await art.read(0.2), a)
    } finally {
      art.stop()
    }
    const machine = await openVector(
      {
        kind: 'rive',
        src: assets + 'lock_icon_demo.riv',
        machine: 'State Machine 1',
        props: { inputs: { isOpen: true } },
        width: 96,
        height: 96
      },
      null,
      30
    )
    try {
      const a = await machine.read(0),
        b = await machine.read(0.9)
      assert.notDeepEqual(a, b)
      assert.deepEqual(await machine.read(0), a)
      assert.deepEqual(await machine.read(0.9), b)
    } finally {
      machine.stop()
    }
    console.log('OK Rive linear animation, state machine, boolean input and exact backward seek')
  } else console.log('SKIP Rive fixture files from the optional test corpus')
} finally {
  fs.rmSync(base, { recursive: true, force: true })
}

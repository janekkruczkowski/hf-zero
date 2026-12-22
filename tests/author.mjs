import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { compile } from '../src/compile.mjs'
import { render } from '../src/jobs.mjs'
import { color, interpolateColors } from '../src/color.mjs'
import { measureText, fontMetrics } from '../src/typography.mjs'
import { length } from '../src/styles.mjs'
import { createCanvas } from '@napi-rs/canvas'
import { fontPlan } from '../src/fonts.mjs'
const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'hfz-author-'))
const file = (name) => path.join(folder, name)
const write = (name, value) => fs.writeFileSync(file(name), value)
const engine =
  process.env.HFZ_ENGINE ??
  path.resolve('build/hfz-portable' + (process.platform === 'win32' ? '.exe' : ''))
const scene = (body, style = '', extra = '', script = '') =>
  write(
    'index.html',
    '<!doctype html><html><head>' +
      extra +
      '</head><body><main data-composition-id="main" id="root" data-width="100" data-height="40" data-duration="1" data-no-timeline style="background:black;' +
      style +
      '">' +
      body +
      '</main><script>' +
      script +
      '</script></body></html>'
  )
async function raw(time = 0, opts = {}, name = 'index.html') {
  const c = await compile(file(name), 4, time, { ...opts, alpha: true })
  const commands = []
  for await (const part of c.stream()) commands.push(part)
  const pixels = execFileSync(engine, { input: Buffer.concat(commands) })
  assert.equal(pixels.length, c.width * c.height * 4 * c.count)
  return (x, y = 0, f = 0) =>
    pixels
      .subarray(
        (x + y * c.width + f * c.width * c.height) * 4,
        (x + y * c.width + f * c.width * c.height) * 4 + 4
      )
      .toString('hex')
}
const red = 'ff0000ff',
  blue = '0000ffff',
  green = '00ff00ff',
  black = '000000ff',
  white = 'ffffffff'
try {
  scene('<div data-var-text="title"></div>')
  write(
    'props.json',
    JSON.stringify({
      type: 'object',
      properties: { title: { type: 'string' }, frames: { type: 'integer', minimum: 1, default: 5 } },
      required: ['title'],
      additionalProperties: false
    })
  )
  write(
    'hfz.json',
    JSON.stringify({
      default: 'splash',
      compositions: [
        {
          id: 'splash',
          src: 'index.html',
          defaultProps: { title: 'hello' },
          durationInFrames: { prop: 'frames' },
          schema: 'props.json',
          fps: '24000/1001'
        }
      ],
      folders: [
        {
          name: 'Cards',
          folders: [
            {
              name: 'Launch',
              compositions: [{ id: 'logo', src: 'index.html', type: 'still', width: 140 }]
            }
          ]
        }
      ]
    })
  )
  const list = await render(folder, 'compositions', null, {})
  assert.deepEqual(
    list.map((c) => [c.id, c.count, c.width, c.folder]),
    [
      ['splash', 5, 100, ''],
      ['logo', 1, 140, 'Cards/Launch']
    ]
  )
  assert.equal(list[0].vars.title, 'hello')
  assert.equal((await render(folder, 'inspect', null, { props: { frames: 7 } })).count, 7)
  await assert.rejects(compile(folder, 30, 0, { props: { title: 1 } }), { code: 'HFZ_PROPS' })
  await assert.rejects(compile(folder, 30, 0, { comp: 'bad' }), /Unknown composition/)
  console.log('OK registry, nested folders, dynamic frame count, still selection and JSON schema')
  write(
    'more.css',
    '#root > section[data-kind] :where(.mark) { background: red } @media (min-width: 99px) { main#root > section > :is(b,i):nth-child(2){ background: var(--fg) !important } }'
  )
  write(
    'base.css',
    '@import "more.css";:root{--fg:#00f}section{display:flex} section > * {flex:1} b + i { background:#0f0 }'
  )
  scene(
    '<section data-kind="a"><b class="mark"></b><i style="background:white"></i></section>',
    '',
    '<link rel="stylesheet" href="base.css">'
  )
  let pix = await raw()
  assert.equal(pix(24), red)
  assert.equal(pix(75), blue)
  assert.equal(length('clamp(4px,calc(50% - 2em),100px)', 160, 20), 40)
  scene(
    '<div id="item"></div>',
    '',
    '<style>.ok + [data-on="yes"] {background:blue;width:calc(100% - 40px);left:40px}</style>',
    `
    const node=document.getElementById('item')
    node.classList.add('ok')
    node.style.width="40px"
    node.style.backgroundColor="#f00"
    const box=document.createElement('div')
    box.dataset.on='yes'
    node.parentNode.appendChild(box)
    onFrame=async ({frame})=>{await Promise.resolve();box.style.opacity=frame>0?0:1}
  `
  )
  pix = await raw(null)
  assert.equal(pix(10), red)
  assert.equal(pix(40), blue)
  assert.equal(pix(51, 2, 1), black)
  scene(
    '<canvas width="100" height="40"></canvas>',
    '',
    '',
    'const c=document.querySelector("canvas").getContext("2d");onFrame=({frame})=>{c.fillStyle=frame?"blue":"red";c.fillRect(0,0,100,40)}'
  )
  pix = await raw(null)
  assert.equal(pix(12), red)
  assert.equal(pix(12, 0, 2), blue)
  console.log(
    'OK general selectors, cascade, inherited variables, @import, @media, DOM mutation and canvas updates'
  )
  write(
    'timer.js',
    `const token=delayRender('late asset');setTimeout(()=>{document.querySelector('#root').style.background='red';continueRender(token)},15)
   window.onFrame=({frame})=>{const ticket=delayRender('apply '+frame);setTimeout(()=>{if(frame)document.querySelector('#root').style.background='blue';continueRender(ticket)},5)}`
  )
  scene('', '', '<script src="timer.js"></script>')
  pix = await raw(null)
  assert.equal(pix(1), red)
  assert.equal(pix(1, 1, 2), blue)
  scene('', '', '', 'delayRender("stuck")')
  await assert.rejects(raw(0, { timeout: 45 }), /timeout: stuck/)
  scene('', '', '', 'onFrame=()=>cancelRender("intentional")')
  await assert.rejects(raw(), /intentional/)
  scene('', '', '', 'onFrame=()=>new Promise(()=>{})')
  await assert.rejects(raw(0, { timeout: 45 }), /timeout: onFrame/)
  const controller = new AbortController()
  setTimeout(() => controller.abort(Error('stop')), 25)
  await assert.rejects(raw(0, { signal: controller.signal, timeout: 500 }), /stop/)
  console.log('OK script and frame timers, cancellation, hung Promise, AbortSignal')
  // Reading geometry before the first GSAP call must also work for nodes
  // added after a font barrier, inside a zero-height scrolling track.
  scene(
    '<div id="track" style="position:absolute;width:100px;height:0"></div>',
    '',
    '',
    `document.fonts.ready.then(() => {
      const track = document.getElementById('track')
      const line = document.createElement('div')
      line.style.cssText = 'position:absolute;right:0;width:max-content;max-width:44px;padding:2px 3px;font-size:10px;line-height:12px;box-sizing:border-box'
      line.textContent = 'Hi'
      if (line.offsetHeight !== 0) throw Error('Detached node has a height')
      track.appendChild(line)
      if (line.offsetHeight !== 16 || line.offsetWidth > 44) throw Error('Initial layout')
      line.textContent = 'Hello Hello'
      if (line.offsetHeight !== 28) throw Error('Reflow after text change: ' + line.offsetHeight)
      line.style.top = '2px'
      if (line.offsetTop !== 2 || line.getBoundingClientRect().top !== 2) throw Error('Reflow after CSS change')
      const bar = document.createElement('div')
      bar.style.cssText = 'position:absolute;background:blue;width:100px;height:3px;top:' + (line.offsetHeight + line.offsetTop) + 'px'
      track.appendChild(bar)
      line.remove()
      if (line.offsetWidth !== 0) throw Error('Detached width')
    })`
  )
  pix = await raw()
  assert.equal(pix(77, 29), black)
  assert.equal(pix(77, 30), blue)
  assert.equal(pix(77, 33), black)
  console.log('OK synchronous measurements of new, wrapped, changed and detached DOM elements')
  scene(
    '<div style="background:red;grid-area:hero"></div><div style="background:blue;grid-area:nav"></div><div style="background:#0f0;grid-area:cta"></div>',
    "display:grid;grid-template-columns:[first] minmax(16px, 1fr) [split] 2fr;grid-template-rows:10px 1fr;grid-template-areas:'hero hero' 'nav cta';gap:4px"
  )
  pix = await raw()
  assert.equal(pix(90, 4), red)
  assert.equal(pix(30, 21), blue)
  assert.equal(pix(34, 18), black)
  assert.equal(pix(37, 18), green)
  scene(
    '<div style="background:red;grid-column:l / span 2"></div><div style="background:blue"></div>',
    'display:grid;grid-template-columns:[l] repeat(3,1fr);gap:2px'
  )
  pix = await raw()
  assert.equal(pix(64), red)
  assert.equal(pix(69), blue)
  scene(
    '<section style="display:flex;flex:1 1 0"><div style="width:50%;background:red"></div><div style="flex:1;background:blue"></div></section><div style="flex:1;background:#0f0"></div>',
    'display:flex'
  )
  pix = await raw()
  assert.equal(pix(22), red)
  assert.equal(pix(27), blue)
  assert.equal(pix(52), green)
  for (const display of ['flex', 'grid']) {
    for (const [sizing, width] of [
      ['content-box', '100%'],
      ['border-box', '60%']
    ]) {
      scene(
        `<section style="display:${display};width:${width};height:30px;box-sizing:${sizing};padding:10% 0 0 20%">
          <div style="width:12px;height:8px;background:red"></div>
        </section>`
      )
      pix = await raw()
      assert.equal(pix(20, 10), red, display + ' ' + sizing + ' padding origin')
      assert.equal(pix(19, 10), black)
      assert.equal(pix(20, 9), black)
      assert.equal(pix(31, 17), red)
      assert.equal(pix(32, 17), black)
    }
  }
  console.log('OK percentage padding uses the containing block, including on the vertical axis')
  scene(
    '<section style="width:40px;background:red;box-shadow:inset 5px 0 0 blue,4px 0 0 1px #0f0,10px 0 0 white"></section>'
  )
  pix = await raw()
  assert.equal(pix(2, 20), blue)
  assert.equal(pix(21, 20), red)
  assert.equal(pix(44, 20), green)
  assert.equal(pix(48, 20), white)
  console.log(
    'OK grid areas, implicit rows, named lines, spans, nested flex, stacked inset and spread shadows'
  )
  assert.equal(interpolateColors(0.5, [0, 1], ['black', 'white'], 'linear-rgb'), 'rgb(188, 188, 188)')
  assert.equal(color(interpolateColors(0.5, [0, 1], ['red', 'blue'], 'hsl')), 0xffff00ff)
  assert.equal(interpolateColors(0.5, [0, 1], ['red', 'blue'], 'oklch'), 'rgb(186, 0, 194)')
  assert.ok(measureText('WWWW').width > measureText('iiii').width)
  const savedProfile = process.env.HFZ_FONT_PROFILE
  try {
    process.env.HFZ_FONT_PROFILE = 'linux'
    const base = { fontFamily: 'Inter', fontSize: 42, lineHeight: 1.28 }
    for (const [weight, expected] of [
      [400, 400],
      [500, 400],
      [600, 700],
      [700, 700],
      [800, 900],
      [900, 900]
    ]) {
      assert.ok(
        fontPlan({ ...base, fontWeight: weight }).css.includes(
          'HFZ-inter-' + expected + '-normal-latin"'
        )
      )
    }
    const custom = fontPlan({ ...base, customFonts: { inter: 'Project Sans' } })
    assert.ok(custom.css.includes('Project Sans') && !custom.fallback)
    const fixture = measureText('The quick brown fox', base)
    if (fontPlan(base).fallback) assert.equal(fixture.lineHeight, 53.75)
    assert.ok(Math.abs(fixture.width - 405.5625) < 0.2)
    if (fontPlan(base).fallback) {
      const label = measureText('Test ą', {
        ...base,
        fontSize: 52,
        lineHeight: 1.22,
        fontWeight: 800
      })
      // Windows Arial has different glyph advances from Liberation Sans.
      // Independently verify the exact primary and fallback runs on this host.
      const probe = createCanvas(1, 1).getContext('2d')
      const heading = fontPlan({ ...base, fontSize: 52, fontWeight: 800 })
      probe.font = heading.css
      const latinWidth = probe.measureText('Test ').width
      probe.font = heading.fallback
      assert.ok(Math.abs(label.width - latinWidth - probe.measureText('ą').width) < 0.05)
      if (process.platform !== 'win32') assert.ok(Math.abs(label.width - 153.791) < 0.35)
      assert.equal(label.baseline, 50)
      const mixed = measureText('ćśź', base)
      const pieces = Array.from('ćśź', (letter) => measureText(letter, base).width).reduce(
        (a, b) => a + b
      )
      assert.ok(Math.abs(mixed.width - pieces) < 0.2)
    }
    process.env.HFZ_FONT_PROFILE = 'extended'
    assert.ok(fontPlan({ ...base, fontWeight: 800 }).css.includes('HFZ-inter-800-normal-latin"'))
    console.log(
      'OK bundled CSS weights, Polish fallback, custom font precedence and fractional line boxes'
    )
  } finally {
    if (savedProfile === undefined) delete process.env.HFZ_FONT_PROFILE
    else process.env.HFZ_FONT_PROFILE = savedProfile
  }
  const metric = measureText('Zażółć Ελληνικά العربية עברית 日本語', {
    width: 90,
    fontSize: 20,
    lineHeight: 1.5
  })
  assert.ok(metric.lines.length >= 3)
  assert.equal(metric.height, metric.lines.length * 30)
  const font = [
    '/System/Library/Fonts/Supplemental/Arial.ttf',
    '/usr/share/fonts/truetype/dejavu/DejaVuSans.ttf'
  ].find((p) => fs.existsSync(p))
  if (font) {
    const f = fontMetrics(font, 'AV abc', 42)
    assert.ok(f.advance > 45 && f.ascent > 10 && f.glyphs.length >= 4)
  }
  scene(
    '<div id="bar" data-trail="3" data-trail-delay=".25" data-trail-decay=".5" style="width:10px;background:white"></div>',
    '',
    '',
    'window.onFrame=({time})=>document.getElementById("bar").x=time*100'
  )
  pix = await raw(0.75)
  assert.equal(pix(76), white)
  assert.equal(pix(51), '808080ff')
  assert.equal(pix(26), '404040ff')
  assert.equal(pix(1), '202020ff')
  console.log('OK linear RGB, HSL, Oklch, glyph shaping, paragraph wrapping and sampled trails')
} finally {
  fs.rmSync(folder, { recursive: true, force: true })
}

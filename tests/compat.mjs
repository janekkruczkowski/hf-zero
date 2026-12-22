import { strict as assert } from 'node:assert'
import { mkdirSync, mkdtempSync, writeFileSync, rmSync, readFileSync, existsSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { execFileSync } from 'node:child_process'
import { compile, renderStill, compatibility, glyphAtlas, fontAsset } from '../sdk/index.mjs'
const folder = mkdtempSync(path.join(tmpdir(), 'hfz-compat-'))
const file = (n) => path.join(folder, n),
  html = file('index.html')
const engine = process.env.HFZ_ENGINE ?? 'build/hfz-portable'
const scene = (body, css = '', script = '') =>
  writeFileSync(
    html,
    '<!doctype html><html><head><style>body{margin:0}#s{background:black;width:64px;height:32px;position:relative}#bar{position:absolute;background:red;width:8px;height:32px}' +
      css +
      '</style></head><body><main id="s" data-duration="1" data-no-timeline data-width="64" data-height="32" data-composition-id="card">' +
      body +
      '</main><script>' +
      script +
      '</script></body></html>'
  )
async function pixels(t) {
  const scene = await compile(html, 8, t)
  const data = []
  for await (const part of scene.stream()) data.push(part)
  const bytes = execFileSync(engine, { input: Buffer.concat(data) })
  return (x) => bytes.subarray(x * 4, x * 4 + 4).toString('hex')
}
try {
  mkdirSync(file('assets'))
  mkdirSync(file('compositions'))
  writeFileSync(
    file('assets/mark.svg'),
    '<svg width="64" height="32" xmlns="http://www.w3.org/2000/svg"><rect width="64" height="32" fill="#00ff00"/></svg>'
  )
  writeFileSync(
    file('compositions/part.html'),
    '<template><div data-composition-id="part" data-width="64" data-height="32" data-duration="1" data-no-timeline><img src="assets/mark.svg" width="64" height="32"></div></template>'
  )
  scene(
    '<div data-composition-id="part" data-composition-src="compositions/part.html" data-duration="1"></div>'
  )
  assert.equal(compatibility(html).route, 'native')
  assert.equal((await pixels(0))(24), '00ff00ff')
  scene(
    '<div data-composition-id="part" data-composition-src="compositions/part.html" data-duration="1"></div>',
    '#s::before { content:"x" }'
  )
  const nestedPlan = compatibility(html)
  assert.equal(nestedPlan.route, 'hyperframes')
  assert.ok(nestedPlan.findings.some((f) => f.code === 'NESTED_BROWSER'))
  console.log('OK nested HTML resolves bare assets/ from the project root')
  const face = glyphAtlas(
    [fontAsset('Inter', 700), fontAsset('Inter', 700, 'latin-ext'), fontAsset('Inter', 700, 'greek')],
    ['AVATAR', 'Zażółć', 'Αθήνα'],
    { size: 44, pageSize: 128 }
  )
  assert.ok(face.pages.length > 1 && face.runs.length === 3 && face.runs[1].advance > 100)
  assert.ok(face.glyphs.size < face.runs.flatMap((r) => r.positions).length)
  assert.ok(
    face.pages[0]
      .getContext('2d')
      .getImageData(0, 0, 128, 128)
      .data.some((x) => x === 255)
  )
  const bar = '<div id="bar"></div>'
  scene(
    bar,
    '@keyframes slide { from { transform: translateX(0px) } 50% { transform:translateX(24px) } to{transform:translateX(48px)} } #bar{animation:slide 1s linear both}'
  )
  assert.equal(compatibility(html).route, 'native')
  assert.equal((await pixels(0.5))(25), 'ff0000ff')
  assert.equal((await pixels(0.25))(15), 'ff0000ff')
  scene(
    bar,
    '',
    'const a=document.querySelector("#bar").animate([{opacity:0,left:"0px"},{opacity:1,left:"48px"}],{duration:1000,fill:"both"});'
  )
  assert.equal((await pixels(0.5))(25), '800000ff')
  scene(
    bar,
    '',
    'const a=document.getElementById("bar").animate({transform:["translateX(0px)","translateX(40px)"]},1000);a.pause();a.currentTime=250;'
  )
  assert.equal((await pixels(0.65))(11), 'ff0000ff')
  console.log(
    'OK native CSS @keyframes, WAAPI seek and pause, shared glyph atlas across Latin, Polish and Greek'
  )
  scene(bar, '#bar{clip-path:circle(40%)}')
  assert.equal(compatibility(html).route, 'native')
  scene(bar, '#bar{clip-path:url(#custom)}')
  assert.equal(compatibility(html).route, 'browser')
  scene(bar, '', 'window.renderer = new THREE.WebGLRenderer()')
  assert.equal(compatibility(html).route, 'hyperframes')
  scene('<img src="absent.png">')
  assert.equal(compatibility(html).route, 'error')
  assert.equal(compatibility('example/index.html').route, 'native')
  console.log('OK native, browser, official Hyperframes and missing-asset diagnostics')
  if (process.env.HFZ_STOCK === '1') {
    const source = readFileSync('example/index.html', 'utf8')
    writeFileSync(
      html,
      source.replace('<main id="stage"', '<main data-color-group="primary" id="stage"')
    )
    const res = await renderStill({
      input: html,
      engine,
      compat: 'auto',
      output: file('probe.png'),
      frame: 45
    })
    assert.equal(res.backend, 'hyperframes')
    assert.ok(readFileSync(file('probe.png')).byteLength > 1000)
    assert.equal(existsSync(file('.hyperframes')), false)
    console.log('OK isolated stock 0.9.21 snapshot routed by compatibility scan')
  }
} finally {
  rmSync(folder, { recursive: true, force: true })
}

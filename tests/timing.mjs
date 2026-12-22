import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { execFileSync } from 'node:child_process'
import { compile } from '../src/compile.mjs'
import { enginePath } from '../src/engine.mjs'
import { compatibility } from '../src/compat.mjs'
import { parseHTML } from 'linkedom'
import { clipClock, bindVariables } from '../src/timing.mjs'
import { render } from '../src/jobs.mjs'
import { loadImage, createCanvas } from '@napi-rs/canvas'

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hfz-timing-'))
const file = (n) => path.join(dir, n)
const scene = (body, attrs = '', script = '') =>
  fs.writeFileSync(
    file('index.html'),
    '<!doctype html><html><head><style>body{margin:0}main{width:160px;height:90px;position:relative;background:black} .clip{position:absolute;left:0;top:0;width:20px;height:20px}</style></head><body>' +
      '<main id="stage" data-composition-id="main" data-width="160" data-height="90" data-fps="8" ' +
      attrs +
      '>' +
      body +
      '</main>' +
      script +
      '</body></html>'
  )
const track = (p, id) => p.tracks.find((t) => t.id === id)
async function get(options = {}) {
  const p = await compile(dir, 8, null, options)
  const data = []
  for await (const packet of p.stream()) data.push(packet)
  const bytes = execFileSync(enginePath(), { input: Buffer.concat(data), maxBuffer: 4 << 20 })
  function color(i) {
    const k = 4 * (160 * 90 * i + 160 * 9 + 9)
    return bytes.subarray(k, k + 3).toString('hex')
  }
  return { p, color }
}
try {
  scene(
    '<div class="clip" id="first" style="opacity:0;background:red"></div>',
    'data-duration="1"',
    `<script>
      const timeline=gsap.timeline({paused:true})
      let visits=0
      timeline.set('#first',{opacity:1},0)
        .call(()=>{if(++visits>1)throw Error('Repeated initial callback')},[],0)
        .to('#first',{x:80,duration:.25},.5)
      window.__timelines.main=timeline
    </script>`
  )
  const initial = await get()
  assert.equal(initial.color(0), 'ff0000', 'Apply time-zero GSAP set on the first frame')
  assert.equal(initial.color(1), 'ff0000')
  console.log('OK initial GSAP set and callback, including frame zero')
  const { document } = parseHTML(
    '<html><body><main><div id="message" data-var-text="s">old<b>!</b> text</div><div id="intro-0.5" data-start=".25"></div><div id="tag" data-start="intro-0.5"></div><div id="c" data-start="d"></div><div id="d" data-start="c"></div><div id="e" data-start="typo + 3"></div></main></body></html>'
  )
  const host = document.querySelector('main')
  const clock = clipClock(host)
  const resolve = (id) => clock.windowOf(document.getElementById(id))
  assert.equal(resolve('tag').start, 0.25)
  assert.equal(resolve('c').start, 0)
  assert.equal(resolve('d').start, 0)
  assert.equal(resolve('e').start, 0)
  bindVariables(host, { s: 'Żółć' })
  assert.equal(document.getElementById('message').textContent, 'Żółć!')
  assert.ok(host.querySelector('#message > b'))
  console.log('OK dashed id, cycles and missing references, variable text keeps child nodes')
  const clips =
    '<div class="clip" id="intro" data-start=".25" data-duration=".5" data-track-index="0" style="background:red"></div>' +
    '<div class="clip" id="second" data-start="intro + 0.25" data-duration=".5" data-track-index="1" style="background:lime"></div>' +
    '<div class="clip" id="third" data-start="second - 0.25" data-duration=".75" data-track-index="2" style="background:blue"></div>'
  scene(clips, 'data-no-timeline')
  assert.equal(compatibility(dir).route, 'native')
  assert.ok(compatibility(dir).features.includes('relative timing'))
  const { p, color } = await get()
  assert.equal(p.duration, 2)
  assert.equal(p.count, 16)
  assert.equal(track(p, 'third').start, 1.25)
  assert.deepEqual([1, 2, 5, 6, 7, 8, 9, 10, 15].map(color), [
    '000000',
    'ff0000',
    'ff0000',
    '000000',
    '000000',
    '00ff00',
    '00ff00',
    '0000ff',
    '0000ff'
  ])
  console.log('OK 16 native frames with chained starts, negative overlap and inferred root length')
  if (process.env.HFZ_STOCK === '1') {
    scene(clips, 'data-no-timeline data-duration="2"')
    const browser = await get({ browser: true })
    for (let i = 0; i < 16; i++) assert.equal(browser.color(i), color(i), 'browser frame ' + i)
    const png = file('check.png')
    const official = await render(
      dir,
      'still',
      png,
      { time: 1.125, compat: 'hyperframes' },
      enginePath()
    )
    assert.equal(official.backend, 'hyperframes')
    const ctx = createCanvas(160, 90).getContext('2d')
    ctx.drawImage(await loadImage(png), 0, 0)
    assert.equal(
      Buffer.from(ctx.getImageData(9, 9, 1, 1).data)
        .subarray(0, 3)
        .toString('hex'),
      color(9)
    )
    console.log('OK same timing via native, Chrome and official Hyperframes snapshot')
  }
  execFileSync('ffmpeg', [
    '-v',
    'error',
    '-f',
    'lavfi',
    '-i',
    'sine=frequency=390:duration=2',
    file('sound.wav')
  ])
  scene(
    '<audio id="a" src="sound.wav" data-start=".25" data-media-start=".5" data-playback-rate="2"></audio>' +
      '<div id="b" data-start="a" data-end="1.5"></div>' +
      '<audio id="c" src="sound.wav" data-start="b + 0.25" data-duration=".5"></audio>' +
      '<section data-start=".75"><audio id="inherited" src="sound.wav" data-duration=".25"></audio></section>' +
      '<div data-hidden><audio id="hidden" src="sound.wav" data-start=".5" data-duration=".25"></audio></div>',
    'data-no-timeline'
  )
  const s = await compile(dir, 8)
  assert.equal(s.duration, 2.25)
  assert.equal(track(s, 'b').start, 1)
  assert.equal(track(s, 'b').end, 1.5)
  assert.deepEqual(
    s.audio.map((a) => [a.id, a.start, a.duration]),
    [
      ['a', 0.25, 0.75],
      ['c', 1.75, 0.5],
      ['inherited', 0.75, 0.25]
    ]
  )
  await s.close()
  scene(
    '<div id="motion" class="clip" style="background:red"></div>',
    '',
    '<script>window.__timelines.main = gsap.timeline({paused:true}).to("#motion", {x:30,duration:1.25});</script>'
  )
  const inferred = await compile(dir, 8)
  assert.equal(inferred.count, 10)
  await inferred.close()
  fs.writeFileSync(
    file('child.html'),
    '<template><main data-composition-id="child" data-width="160" data-height="90" data-no-timeline><div data-start=".25" data-duration=".75"></div></main></template>'
  )
  scene(
    '<div id="host" data-start=".5" data-composition-id="child" data-composition-src="child.html"></div><div id="after" data-start="child" data-duration=".25"></div>',
    'data-no-timeline'
  )
  const nested = await compile(dir, 8)
  assert.equal(nested.duration, 1.75)
  assert.equal(track(nested, 'after').start, 1.5)
  await nested.close()
  console.log(
    'OK audio lengths, legacy end, trim, playback rate, inherited clocks, GSAP and child timeline'
  )
} finally {
  fs.rmSync(dir, { recursive: true, force: true })
}

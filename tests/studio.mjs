import { strict as assert } from 'node:assert'
import { once } from 'node:events'
import { mkdtempSync, writeFileSync, rmSync, readFileSync, existsSync } from 'node:fs'
import { execFileSync } from 'node:child_process'
import { tmpdir } from 'node:os'
import path from 'node:path'
import puppeteer from 'puppeteer-core'
import { studio } from '../src/server.mjs'
import { chromePath } from '../src/browser.mjs'
const folder = mkdtempSync(path.join(tmpdir(), 'hfz-live-')),
  file = (name) => path.join(folder, name)
const html = `<main id="stage" data-width="320" data-height="180" data-composition-id="main" data-no-timeline data-duration="3" data-fps="12" style="background:#111">
 <div id="title" class="clip" data-start=".5" data-duration="1.5" style="color:#191919;left:48px;top:24px;font-size:30px">ALPHA</div>
 <div data-track-index="1" style="background:red;top:100px;height:20px"></div>
 <audio id="track" data-track-index="2" data-duration="3" loop src="sound.wav"></audio></main>`
const source = file('index.html')
writeFileSync(source, html)
writeFileSync(
  file('scene2.html'),
  '<main data-width="144" data-height="80" data-duration=".5" data-no-timeline data-composition-id="other" style="background:white"></main>'
)
writeFileSync(
  file('hfz.json'),
  JSON.stringify({
    compositions: [
      {
        src: 'index.html',
        defaultProps: { title: 'Intro' },
        schema: { type: 'object', properties: { title: { type: 'string', minLength: 2 } } }
      },
      { src: 'scene2.html' }
    ]
  })
)
execFileSync('ffmpeg', [
  '-v',
  'error',
  '-f',
  'lavfi',
  '-i',
  'sine=frequency=110:duration=1',
  file('sound.wav')
])
const engine = process.env.HFZ_ENGINE ?? path.resolve('build/hfz-portable')
const server = studio(folder, engine, 0)
await once(server, 'listening')
const url = 'http://127.0.0.1:' + server.address().port
let browser
try {
  browser = await puppeteer.launch({
    executablePath: chromePath(),
    headless: true,
    args: ['--disable-background-networking', '--disable-extensions']
  })
  const errors = []
  async function tab() {
    const page = await browser.newPage()
    page.setDefaultTimeout(18000)
    page.on('pageerror', (e) => {
      errors.push(e.message)
      console.error(e.message.slice(0, 200))
    })
    await page.setViewport({ width: 1320, height: 840 })
    await page.goto(url)
    await page.waitForFunction(() => document.querySelector('#still').naturalWidth === 320)
    return page
  }
  const a = await tab(),
    b = await tab()
  await a.waitForFunction(() => document.querySelector('#sync').textContent.includes('2 editors'))
  const headers = await a.evaluate(() => window.hfzHeaders)
  const get = async (route) => fetch(url + route, { headers })
  const post = async (route, body = {}, extra = {}) =>
    fetch(url + route, { method: 'POST', headers: { ...headers, ...extra }, body: JSON.stringify(body) })
  assert.equal((await fetch(url + '/jobs')).status, 403)
  assert.equal((await get('/health')).status, 200)
  assert.equal((await post('/edit', { revision: 0, props: { title: 'x' } })).status, 400)
  const frame = await post('/frame', { time: 0 })
  assert.equal(frame.headers.get('x-hfz-cache'), 'miss')
  await frame.arrayBuffer()
  const repeat = await post('/frame', { time: 0 })
  assert.equal(repeat.headers.get('x-hfz-cache'), 'hit')
  await repeat.arrayBuffer()
  await a.$eval('#text', (el) => {
    el.value = 'CHANGED'
  })
  await a.click('#update')
  await b.waitForFunction(() => document.querySelector('#text')?.value === 'CHANGED')
  assert.equal((await post('/edit', { revision: 0, edits: {} })).status, 409)
  await b.click('#undo')
  await a.waitForFunction(() => document.querySelector('#text')?.value === 'ALPHA')
  await a.click('#redo')
  await b.waitForFunction(() => document.querySelector('#text')?.value === 'CHANGED')
  assert.ok((await (await post('/source')).text()).includes('CHANGED'))
  assert.equal(readFileSync(source, 'utf8'), html)
  console.log('OK dual-tab edits, schema, stale update rejection, undo, redo, cache and draft download')
  const clip = await a.$('.lane[data-id="title"] .clip')
  const box = await clip.boundingBox()
  await a.mouse.move(box.x + 25, box.y + 13)
  await a.mouse.down()
  await a.mouse.move(box.x + 128, box.y + 13, { steps: 6 })
  await a.mouse.up()
  await b.waitForFunction(() => +document.getElementById('start')?.value > 0.5)
  const grip = await a.$('.lane[data-id="title"] .right')
  const r = await grip.boundingBox()
  await a.mouse.move(r.x + 3, r.y + 8)
  await a.mouse.down()
  await a.mouse.move(r.x - 110, r.y + 8, { steps: 4 })
  await a.mouse.up()
  await b.waitForFunction(() => +document.getElementById('duration')?.value < 1.5)
  await a.click('#plus')
  assert.ok(await a.$eval('#tracks', (el) => el.scrollWidth > el.clientWidth))
  await a.click('#fit')
  await a.click('#guides')
  assert.ok(await a.$eval('#actionSafe', (el) => !el.hidden))
  await a.click('#beats')
  await a.waitForFunction(() => document.getElementById('status').textContent.includes('LUFS'))
  assert.ok(await a.$('.clip.wave canvas'))
  await a.click('#play')
  await a.waitForFunction(() => !document.querySelector('#video').paused)
  await a.click('#play')
  console.log('OK drag, trim, zoom, safe guides, beat/waveform track, playback and pause')
  await a.click('#check')
  await a.waitForFunction(() => document.querySelector('#content').textContent.includes('Text contrast'))
  await a.evaluate(() =>
    Array.from(document.querySelectorAll('#content button'))
      .find((e) => e.textContent.includes('Test suggested'))
      ?.click()
  )
  await a.waitForFunction(() =>
    document.querySelector('#content').textContent.includes('Apply verified changes')
  )
  await a.click('#content .primary')
  await b.waitForFunction(() => document.getElementById('field-color')?.value === '#ffffff')
  await a.click('#export')
  await a.click('#startExport')
  await a.waitForFunction(() => document.getElementById('content').textContent.includes('completed'))
  const list = await (await get('/jobs')).json()
  const id = list[0].id
  const download = await get('/jobs/' + id + '/download')
  assert.equal(download.status, 200)
  assert.ok((await download.arrayBuffer()).byteLength > 1000)
  const body = { format: 'mp4' }
  const first = await (await post('/jobs', body, { 'Idempotency-Key': 'retry-safe' })).json()
  assert.equal(
    (await (await post('/jobs', body, { 'Idempotency-Key': 'retry-safe' })).json()).id,
    first.id
  )
  const second = await (await post('/jobs', body)).json()
  await post('/jobs/' + second.id + '/cancel')
  await post('/jobs/' + first.id + '/cancel')
  await a.waitForFunction(() => document.querySelector('#content').textContent.includes('cancelled'))
  const retried = await (await post('/jobs/' + second.id + '/retry')).json()
  assert.equal(retried.attempt, 2)
  await a.waitForFunction(
    async (id) =>
      (await (await fetch('/jobs/' + id, { headers: hfzHeaders })).json()).status === 'completed',
    {},
    retried.id
  )
  assert.equal((await fetch(url + '/jobs/' + id, { method: 'DELETE', headers })).status, 200)
  assert.equal((await get('/jobs/' + id)).status, 404)
  console.log(
    'OK self-heal from Studio, actual MP4 export, job download, idempotency, cancellation and retry'
  )
  await a.click('#close')
  await a.select('#composition', 'other')
  await a.waitForFunction(() => document.querySelector('#still').naturalWidth === 144)
  writeFileSync(file('scene2.html'), readFileSync(file('scene2.html'), 'utf8').replace('144', '152'))
  await a.waitForFunction(() => document.querySelector('#still').naturalWidth === 152)
  for (const [width, height] of [
    [1440, 900],
    [1024, 760],
    [768, 940],
    [390, 844],
    [320, 640]
  ]) {
    await a.setViewport({ width, height })
    await a.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))))
    assert.ok(
      await a.evaluate(
        () => document.body.scrollWidth === innerWidth && document.body.scrollHeight <= innerHeight + 1
      )
    )
  }
  assert.ok(existsSync(source))
  assert.deepEqual(errors, [])
  console.log('OK composition switch, HMR from disk and five viewport sizes')
} catch (e) {
  if (browser)
    for (const page of (await browser.pages()).slice(1))
      console.error(
        await page.evaluate(() => [
          document.getElementById('status')?.textContent,
          document.getElementById('content')?.textContent?.slice(0, 220),
          document.getElementById('start')?.value,
          document.getElementById('duration')?.value
        ])
      )
  throw e
} finally {
  await browser?.close()
  server.close()
  rmSync(folder, { recursive: true, force: true })
}

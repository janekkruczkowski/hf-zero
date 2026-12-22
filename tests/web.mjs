import http from 'node:http'
import fs from 'node:fs'
import { once } from 'node:events'
import { execFileSync } from 'node:child_process'
import { build } from 'esbuild'
import { strict as assert } from 'node:assert'
import puppeteer from 'puppeteer-core'
import { chromePath } from '../src/browser.mjs'
import { compile } from '../src/compile.mjs'
import { probe } from '../src/media.mjs'
const scene = await compile('example/index.html', 6, null, { alpha: true })
const parts = []
for await (const chunk of scene.stream()) parts.push(chunk)
const compiled = Buffer.concat(parts)
const { outputFiles } = await build({
  stdin: {
    contents: `
import * as wc from './sdk/player/webcodecs.mjs'
import React from 'react'
import {createRoot} from 'react-dom/client'
import {Player,Thumbnail,useCurrentFrame,useVideoConfig} from './sdk/player/react.mjs'
import './sdk/player/index.mjs'
const h=React.createElement
window.wc=wc
window.errors=[]
window.readyFrames=[]
window.frames=[]
window.onPaint=f=>window.frames.push(f)
const ref=React.createRef()
function Component({label}){
  return h('span',{id:'demo'},label+' '+useCurrentFrame()+' / '+useVideoConfig().durationInFrames)
}
Component.meta={fps:10,durationInFrames:20,width:160,height:90}
const onReady=e=>window.readyFrames.push(e.count)
const onError=e=>window.errors.push(e)
const root=createRoot(document.querySelector('#root'))
root.render(h(React.Fragment,null,h(Player,{ref,src:'/movie.hfz',worker:'/worker.mjs',wasm:'/hfz.wasm',onReady,onFrame:window.onPaint,onError,fps:6,frame:22}),
  h(Thumbnail,{frame:6,component:Component,inputProps:{label:'Card'}})))
window.ref=ref;`,
    resolveDir: process.cwd()
  },
  bundle: true,
  format: 'esm',
  platform: 'browser',
  write: false,
  define: { 'process.env.NODE_ENV': '"production"' }
})
const video = execFileSync('ffmpeg', [
  '-v',
  'error',
  '-f',
  'lavfi',
  '-i',
  'testsrc2=size=128x72:duration=1:rate=12',
  '-c:v',
  'libx264',
  '-y',
  'build/web-source.mp4'
])
const files = {
  '/': Buffer.from(
    '<!doctype html><meta charset="utf-8"><div id="root"></div><script type="module" src="/demo.mjs"></script>'
  ),
  '/hfz.wasm': fs.readFileSync('build/hfz.wasm'),
  '/demo.mjs': outputFiles[0].contents,
  '/worker.mjs': fs.readFileSync('sdk/player/worker.mjs'),
  '/decode.mjs': fs.readFileSync('sdk/player/decode.mjs'),
  '/movie.hfz': compiled,
  '/video.mp4': fs.readFileSync('build/web-source.mp4')
}
let fetches = 0
const server = http.createServer((req, res) => {
  if (!Object.hasOwn(files, req.url)) {
    res.writeHead(404)
    res.end()
    return
  }
  if (req.url === '/movie.hfz') fetches++
  const type =
    req.url === '/'
      ? 'text/html'
      : req.url.endsWith('.mjs')
        ? 'application/javascript'
        : req.url.endsWith('.wasm')
          ? 'application/wasm'
          : req.url.endsWith('.mp4')
            ? 'video/mp4'
            : 'application/octet-stream'
  res.setHeader('content-type', type)
  res.end(files[req.url])
})
server.listen(0, '127.0.0.1')
await once(server, 'listening')
let chrome
try {
  chrome = await puppeteer.launch({
    executablePath: chromePath(),
    headless: true,
    args: ['--disable-background-networking', '--disable-extensions']
  })
  const tab = await chrome.newPage()
  const errors = []
  tab.on('pageerror', (e) => {
    errors.push(e.message)
    console.error(e.message.slice(0, 320))
  })
  await tab.goto('http://127.0.0.1:' + server.address().port)
  await tab.waitForFunction(() => window.frames?.includes(22) || window.errors?.length, {
    timeout: 15000
  })
  const loaded = await tab.evaluate(() => ({
    frame: ref.current.getCurrentFrame(),
    errors: window.errors,
    text: document.querySelector('#demo').textContent,
    count: window.readyFrames
  }))
  assert.deepEqual(loaded, { frame: 22, errors: [], text: 'Card 6 / 20', count: [24] })
  await tab.evaluate(() => ref.current.seekTo(1))
  await tab.waitForFunction(() => window.frames.includes(1))
  await tab.evaluate(() => ref.current.play())
  await tab.waitForFunction(() => window.frames.includes(3))
  await tab.evaluate(() => ref.current.pause())
  assert.equal(fetches, 1)
  assert.deepEqual(errors, [])
  console.log('OK React Player and Thumbnail, Web Component, backward seek, single stream fetch')
  const result = await tab.evaluate(async () => {
    if (!wc.canUseWebCodecs()) throw Error('Missing WebCodecs')
    const bytes = await (await fetch('/video.mp4')).arrayBuffer()
    const extracted = await wc.extractFrames({ src: bytes, timestampsMs: [750, 0, 500, 1100] })
    const frames = Array.from({ length: 12 }, (_, i) => extracted.frames[i % 4])
    const encoded = await wc.convertMedia({
      frames,
      width: 128,
      height: 72,
      fps: 12,
      videoCodec: 'vp8',
      keyframeInterval: 4
    })
    const parsed = await wc.parseMedia(encoded.bytes)
    const verify = await wc.extractFrames({ src: encoded.bytes, timestampsMs: [0, 250, 750] })
    const mp4 = await wc.convertMedia({
      frames,
      width: 128,
      height: 72,
      fps: 12,
      videoCodec: 'h264',
      container: 'mp4'
    })
    return {
      vp8: Array.from(encoded.bytes),
      mp4: Array.from(mp4.bytes),
      count: parsed.numberOfFrames,
      decoded: extracted.decodedFrameCount,
      ts: extracted.frames.map((f) => Math.round(f.actualTimestampMs)),
      redecoded: verify.decodedFrameCount
    }
  })
  assert.equal(result.count, 12)
  assert.equal(result.decoded, 12)
  assert.equal(result.redecoded, 12)
  assert.deepEqual(result.ts, [750, 0, 500, 917])
  for (const [name, data] of [
    ['webm', result.vp8],
    ['mp4', result.mp4]
  ]) {
    const file = 'build/web-encoded.' + name
    fs.writeFileSync(file, Buffer.from(data))
    const stream = probe(file).streams[0]
    assert.equal(stream.codec_name, name === 'mp4' ? 'h264' : 'vp8')
    const decoded = execFileSync('ffmpeg', [
      '-v',
      'error',
      '-i',
      file,
      '-f',
      'rawvideo',
      '-pix_fmt',
      'rgba',
      'pipe:1'
    ])
    assert.equal(decoded.length, 12 * 128 * 72 * 4)
  }
  console.log(
    'OK real WebCodecs MP4/H.264 decode, nearest frame, WebM/VP8 and MP4 encode, 12 frames re-decoded by FFmpeg'
  )
} finally {
  await chrome?.close()
  server.close()
}

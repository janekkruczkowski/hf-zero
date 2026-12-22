import { strict as assert } from 'node:assert'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { render } from '../src/jobs.mjs'
import { enginePath } from '../src/engine.mjs'
import { replay } from '../sdk/player/decode.mjs'
import { captions, probe, srt } from '../src/media.mjs'
import { exchange } from '../src/exchange.mjs'
import { modes } from '../src/effects.mjs'
import { motion } from '../src/motion.mjs'
import { compile } from '../src/compile.mjs'
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hfz-parity-'))
const file = (n) => path.join(dir, n)
const bin = process.env.HFZ_ENGINE
  ? enginePath()
  : path.resolve('build/hfz-portable' + (process.platform === 'win32' ? '.exe' : ''))
const input = file('index.html')
const box = (css, child = '') => '<div style="' + css + '">' + child + '</div>'
const scene = (html, style = 'background:#000') =>
  fs.writeFileSync(
    input,
    '<main id="root" data-composition-id="c" data-no-timeline data-duration="1" data-width="64" data-height="32" style="' +
      style +
      '">' +
      html +
      '</main>'
  )
const run = (mode, out, opts = {}) =>
  render(input, mode, file(out), { fps: 8, alpha: true, ...opts }, bin)
const frames = async (opts = {}) => {
  const data = []
  const scene = await compile(input, 8, null, { alpha: true, ...opts })
  for await (const c of scene.stream()) data.push(c)
  const bytes = Buffer.concat(data)
  const output = execFileSync(bin, { input: bytes, maxBuffer: 1024 * 1024 })
  if (fs.existsSync('build/hfz.wasm')) {
    const hash = createHash('sha256')
    await replay(fs.readFileSync('build/hfz.wasm'), Uint8Array.from(bytes).buffer, (buf) =>
      hash.update(buf)
    )
    assert.equal(hash.digest('hex'), createHash('sha256').update(output).digest('hex'))
  }
  return output
}
const pixel = (buf, x, y = 0) => buf.subarray((x + 64 * y) * 4, (x + 64 * y) * 4 + 4).toString('hex')
try {
  scene(
    box(
      'opacity:.5;overflow:hidden;width:32px',
      box('background:red;width:64px') + box('background:blue;width:16px')
    )
  )
  const group = await frames()
  assert.equal(pixel(group, 2), '000080ff')
  assert.equal(pixel(group, 18), '800000ff')
  assert.equal(pixel(group, 40), '000000ff')
  for (const mode of modes) {
    scene(box('background:#996644;mix-blend-mode:' + mode), 'background:#334455')
    const bytes = await frames()
    assert.equal(bytes.length, 64 * 32 * 4 * 8)
    if (mode === 'multiply') assert.equal(pixel(bytes, 0), '1f1b17ff')
    if (mode === 'destination-out') assert.equal(pixel(bytes, 0), '00000000')
  }
  console.log('OK: group opacity, mask and ' + modes.length + ' blend operations')
  scene(box('background:#ff0000;filter:invert(1) blur(1px);width:16px'))
  const filtered = await frames()
  assert.equal(pixel(filtered, 8, 10), '00ffffff')
  assert.ok(filtered[(10 * 64 + 16) * 4 + 1] > 0)
  scene(box('background:red;flex:1') + box('background:blue;flex:3'), 'display:flex')
  const flex = await frames()
  assert.equal(pixel(flex, 10), 'ff0000ff')
  assert.equal(pixel(flex, 17), '0000ffff')
  scene(
    '<div id="ball" style="width:4px;background:white"></div><script>window.onFrame=({time})=>document.getElementById("ball").x=time*48</script>'
  )
  const single = await frames()
  assert.notDeepEqual(await frames({ samples: 4, angle: 180 }), single)
  for (const pass of [0, 1]) {
    const filename = 'test-' + pass + '.rgba'
    const meta = await run('raw', filename, { resume: file('cache'), concurrency: 2, chunkSize: 2 })
    assert.deepEqual(fs.readFileSync(file(filename)), single)
    assert.equal(meta.cacheHits, 4 * pass)
  }
  const damaged = fs.readdirSync(file('cache')).find((f) => f.endsWith('.rgba'))
  fs.writeFileSync(file('cache/' + damaged), 'bad')
  assert.equal(
    (await run('raw', 'repaired', { resume: file('cache'), concurrency: 2, chunkSize: 2 })).cacheHits,
    3
  )
  console.log('OK: matrices, Gaussian blur, flex, shutter, parallel replay, cache corruption recovery')
  await exchange(input, 'export-otio', file('scene.otio'), { fps: 8 })
  await exchange(file('scene.otio'), 'import-otio', file('roundtrip.html'), {})
  assert.equal((await compile(file('roundtrip.html'), 8, null)).count, 8)
  const hf = motion(30, (x) => x)
  assert.equal(hf.paths.getLength('M0 0 L3 4'), 5)
  assert.equal(hf.spring({ frame: 0 }), 0)
  assert.equal(hf.interpolate(2, [0, 4], [0, 6]), 3)
  assert.ok(hf.fitText('hello', 120) > 12)
  assert.equal(hf.random('a'), hf.random('a'))
  assert.ok(Number.isFinite(hf.noise.noise2D('a', 0.2, 0.1)))
  execFileSync('ffmpeg', [
    '-v',
    'error',
    '-f',
    'lavfi',
    '-i',
    'sine=frequency=750:duration=1',
    file('tone.wav')
  ])
  const bins = hf.spectrum(file('tone.wav'), 0.4, 64)
  assert.equal(bins.indexOf(Math.max(...bins)), 4)
  fs.writeFileSync(file('captions.vtt'), 'WEBVTT\n\n00:00.000 --> 00:01.000\nONE <00:00.500>TWO\n')
  const cues = captions(file('captions.vtt'))
  assert.equal(cues[0].words[1].time, 0.5)
  assert.match(srt(cues), /00:00:01,000/)
  scene('<hf-captions src="captions.vtt" data-mode="word" style="color:white"></hf-captions>')
  const cc = await frames()
  assert.notDeepEqual(cc.subarray(0, 8192), cc.subarray(4 * 8192, 5 * 8192))
  console.log('OK: OTIO roundtrip, animation math, paths, text fitting, FFT, word-timed VTT')
  scene(box('background:#ff0000;opacity:.5;width:32px'), 'background:transparent')
  for (const [ext, codec] of [
    ['mov', 'prores'],
    ['webm', 'vp9'],
    ['gif', 'gif'],
    ['mkv', 'ffv1']
  ]) {
    await run('render', 'clip.' + ext)
    assert.equal(probe(file('clip.' + ext)).streams[0].codec_name, codec)
    if (['mov', 'webm'].includes(ext)) {
      const raw = execFileSync('ffmpeg', [
        '-v',
        'error',
        ...(ext === 'webm' ? ['-c:v', 'libvpx-vp9'] : []),
        '-i',
        file('clip.' + ext),
        '-frames:v',
        '1',
        '-pix_fmt',
        'rgba',
        '-f',
        'rawvideo',
        '-'
      ])
      assert.ok(Math.abs(raw[3] - 128) < 6 && raw[63 * 4 + 3] < 6)
    }
  }
  await run('frames', 'sequence', { format: 'webp' })
  assert.equal(fs.readdirSync(file('sequence')).length, 8)
  console.log('OK: ProRes + VP9 alpha, GIF, FFV1, WebP sequence')
} finally {
  fs.rmSync(dir, { recursive: true, force: true })
}

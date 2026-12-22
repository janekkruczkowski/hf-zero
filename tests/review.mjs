import fs from 'node:fs'
import path from 'node:path'
import os from 'node:os'
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { createCanvas, loadImage } from '@napi-rs/canvas'
import { contactSheet, normalizeAudio, keyframes } from '../src/review.mjs'
import { render } from '../src/jobs.mjs'
import { diffFrames, auditVideo } from '../src/quality.mjs'
const root = fs.mkdtempSync(path.join(os.tmpdir(), 'hfz-review-'))
const f = (n) => path.join(root, n)
const ff = (args) => execFileSync('ffmpeg', ['-nostdin', '-v', 'error', ...args])
try {
  const src = f('index.html')
  fs.writeFileSync(
    src,
    '<main data-composition-id="colors" data-width="160" data-height="90" data-fps="6" data-duration="1" data-no-timeline style="background:var(--color,red)"></main>'
  )
  const variants = [
    { label: 'A', variables: { color: '#ff0000' } },
    { label: 'B', props: { color: '#0000ff' } },
    { label: 'C', grade: { grayscale: 1 } }
  ]
  const sheet = await contactSheet(src, f('comp.png'), { variants, cellWidth: 160, columns: 3 })
  assert.equal(sheet.items.length, 3)
  const ctx = createCanvas(sheet.width, sheet.height).getContext('2d')
  ctx.drawImage(await loadImage(f('comp.png')), 0, 0)
  const levels = sheet.items.map(({ region: [x, y] }) => [...ctx.getImageData(x + 2, y + 2, 1, 1).data])
  assert.deepEqual(levels[0], [255, 0, 0, 255])
  assert.deepEqual(levels[1], [0, 0, 255, 255])
  assert.ok(levels[2][0] > 0 && levels[2][0] === levels[2][2], String(levels[2]))
  assert.equal((await keyframes(src, f('timing.png'), { frames: 4 })).items.at(-1).time, 5 / 6)
  await render(src, 'render', f('red.mp4'))
  await render(src, 'render', f('blue.mp4'), { props: { color: 'blue' } })
  const delta = await diffFrames(f('red.mp4'), f('blue.mp4'), { heatmap: f('diff.png') })
  assert.ok(delta.ssim < 0.97 && delta.frames === 6 && delta.psnr < 20)
  assert.equal((await auditVideo(f('red.mp4'))).decoded, 6)
  console.log('OK labeled variants, grading, keyframe sampling, video audit and frame difference')
  for (const [name, v] of [
    ['ref', 0.4],
    ['source', 1.4]
  ]) {
    ff([
      '-f',
      'lavfi',
      '-i',
      'sine=frequency=330:duration=3:sample_rate=48000',
      '-af',
      'volume=' + v,
      f(name + '.wav')
    ])
  }
  const normalized = await normalizeAudio(f('source.wav'), f('adjusted.wav'), {
    reference: f('ref.wav')
  })
  assert.ok(Math.abs(normalized.afterLufs - normalized.targetLufs) < 0.5)
  assert.ok(Math.abs(normalized.beforeLufs - normalized.targetLufs) > 8)
  await assert.rejects(normalizeAudio(f('source.wav'), f('adjusted.wav'), {}))
  console.log('OK measured two-pass reference loudness matching, error below 0.5 LU')
} finally {
  fs.rmSync(root, { recursive: true, force: true })
}

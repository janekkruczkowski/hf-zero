import { strict as assert } from 'node:assert'
import { mkdtempSync, writeFileSync, readFileSync, existsSync, rmSync, readdirSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import * as hf from '../sdk/index.mjs'
const folder = mkdtempSync(path.join(tmpdir(), 'hfz-sdk-'))
const file = (name) => path.join(folder, name)
const engine = process.env.HFZ_ENGINE ?? path.resolve('build/hfz-portable')
try {
  const html =
    '<main data-fps="12" data-no-timeline data-composition-id="card" data-width="64" data-height="48" data-duration="1" style="background:#002244"><div data-var-text="title" style="color:white"></div></main>'
  const input = file('entry.html')
  writeFileSync(input, html)
  const [comp] = await hf.getCompositions({ entryPoint: input, inputProps: { title: 'test' } })
  assert.equal(comp.id, 'card')
  assert.equal(comp.durationInFrames, 12)
  assert.equal((await hf.selectComposition({ serveUrl: input, id: 'card' })).fps, 12)
  await assert.rejects(hf.selectComposition({ input, id: 'none' }), /Unknown composition/)
  const still = await hf.renderStill({
    html,
    engine,
    frame: 1,
    imageFormat: 'png',
    inputProps: { title: 'żółw' }
  })
  assert.equal(still.data.readUInt32BE(), 0x89504e47)
  assert.equal(still.width, 64)
  const steps = [],
    frames = []
  const result = await hf.renderFrames({
    input,
    engine,
    composition: comp,
    outputDir: file('frames'),
    frameRange: [2, 8],
    onProgress: (e) => steps.push(e.progress),
    onFrame: (e) => {
      assert.ok(existsSync(e.output))
      frames.push(e.frame)
    }
  })
  assert.deepEqual(frames, [2, 3, 4, 5, 6, 7])
  assert.equal(result.frames.length, 6)
  assert.equal(steps[0], 0)
  assert.equal(steps.at(-1), 1)
  assert.ok(steps.every((p, i) => !i || steps[i - 1] < p))
  const stitched = await hf.stitchFramesToVideo({
    framesDir: file('frames'),
    fps: 12,
    outputLocation: file('movie.mp4')
  })
  assert.equal(hf.probe(stitched.outputPath).streams[0].nb_frames, '6')
  const media = await hf.renderMedia({
    serveUrl: input,
    engine,
    frameRange: '3-8',
    concurrency: 2,
    outputLocation: file('parallel.mp4')
  })
  assert.equal(media.frames, 5)
  assert.equal(media.sizeInBytes, readFileSync(media.outputPath).length)
  assert.equal(hf.probe(media.outputPath).streams[0].nb_frames, '5')
  const { cancelSignal, cancel } = hf.makeCancelSignal()
  await assert.rejects(
    hf.renderMedia({
      input,
      engine,
      outputLocation: file('cancelled.mp4'),
      cancelSignal,
      onProgress: ({ progress }) => {
        if (progress > 0) cancel()
      }
    }),
    { name: 'AbortError' }
  )
  assert.ok(!existsSync(file('cancelled.mp4')))
  assert.ok(!readdirSync(folder).some((n) => n.startsWith('.hfz-')))
  await assert.rejects(hf.renderStill({ input, engine, cancelSignal }), { name: 'AbortError' })
  const concurrent = await Promise.allSettled([
    hf.renderStill(input, file('one.png'), { engine }),
    hf.renderStill(input, file('one.png'), { engine })
  ])
  assert.equal(concurrent.filter((x) => x.status === 'fulfilled').length, 1)
  console.log(
    'OK SDK selection, in-memory still, callbacks, ranges, ordered frame stitching, cancellation, concurrent writers'
  )
} finally {
  rmSync(folder, { recursive: true, force: true })
}

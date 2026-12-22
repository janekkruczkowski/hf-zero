import fs from 'node:fs'
import { surfaceProfile, clockProfile, samplesAt } from './clock.mjs'
import { bundle } from './bundle.mjs'
import { compile } from './compile.mjs'
import { partitions } from './jobs.mjs'
import { timeline, importTimeline } from './otio.mjs'
export async function exchange(input, mode, out, options) {
  if (!out || fs.existsSync(out)) throw Error('Expected a new output path')
  const write = (value) => fs.writeFileSync(out, value, { flag: 'wx' })
  if (mode === 'import-otio') return write(importTimeline(input, out, options))
  if (mode === 'bundle') return bundle(input, out, options)
  const scene = await compile(input, options.fps, null, options)
  await scene.close()
  if (mode === 'plan') {
    const jobs = partitions(scene.count, options.chunkSize ?? 60).map(({ first, count }) => ({
      first,
      count,
      firstSample: samplesAt(first, scene.fps, options.sampleRate),
      samples:
        samplesAt(first + count, scene.fps, options.sampleRate) -
        samplesAt(first, scene.fps, options.sampleRate),
      start: (options.start || 0) + first / scene.fps,
      end: Math.min(
        (options.start || 0) + scene.duration,
        (options.start || 0) + (first + count) / scene.fps
      )
    }))
    return write(
      JSON.stringify(
        {
          width: scene.width,
          height: scene.height,
          fps: scene.fps,
          surface: surfaceProfile(scene.width, scene.height),
          clock: clockProfile(scene.fps, options.sampleRate),
          jobs
        },
        null,
        2
      )
    )
  }
  const doc = timeline(scene, fs.readFileSync(scene.entry, 'utf8'))
  write(JSON.stringify(doc, null, 2))
}

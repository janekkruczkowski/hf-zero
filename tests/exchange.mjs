import { strict as assert } from 'node:assert'
import { execFileSync, spawnSync } from 'node:child_process'
import { createCanvas } from '@napi-rs/canvas'
import fs from 'node:fs'
import path from 'node:path'
import os from 'node:os'
import { exchange } from '../src/exchange.mjs'
import { bundle, verifyBundle } from '../src/bundle.mjs'
import { compile } from '../src/compile.mjs'
const engine = process.env.HFZ_ENGINE || path.resolve('build/hfz-portable')
const temp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'hfz-exchange-')))
const file = (name) => path.join(temp, name)
const save = (name, data) => fs.writeFileSync(file(name), data)
const T = (s) => ({ OTIO_SCHEMA: 'RationalTime.1', value: Math.round(s * 24), rate: 24 })
const range = (t, d) => ({ OTIO_SCHEMA: 'TimeRange.1', start_time: T(t), duration: T(d) })
const clip = (name, src, d) => ({
  OTIO_SCHEMA: 'Clip.1',
  name,
  source_range: range(0, d),
  media_reference: { OTIO_SCHEMA: 'ExternalReference.1', target_url: src }
})
const empty = (d) => ({ OTIO_SCHEMA: 'Gap.1', source_range: range(0, d) })
const track = (kind, ...children) => ({ OTIO_SCHEMA: 'Track.1', name: 'Lane', kind, children })
const stack = (...children) => ({ OTIO_SCHEMA: 'Stack.1', children })
const html = (content) =>
  '<main data-composition-id="card" data-no-timeline data-width="60" data-height="40" data-duration="1">' +
  content +
  '</main>'
async function pixel(src, at) {
  const scene = await compile(src, 24, at)
  const program = []
  for await (const p of scene.stream()) program.push(p)
  return execFileSync(engine, { input: Buffer.concat(program) })
    .subarray(0, 4)
    .toString('hex')
}
try {
  const c = createCanvas(60, 40),
    ctx = c.getContext('2d')
  for (const name of ['red', 'blue']) {
    ctx.fillStyle = name
    ctx.fillRect(0, 0, 60, 40)
    save(name + '.png', await c.encode('png'))
  }
  save('selection.js', 'export const clip=t=>t<.5?"red.png":"blue.png";')
  save(
    'boot.js',
    'import {clip} from "./selection.js";window.onFrame=({time})=>document.querySelector("img").setAttribute("src",clip(time))'
  )
  save('extra.json', '{}')
  save('unused.json', '{}')
  save('style.css', 'main img {width:100%;height:100%}')
  save(
    'card.html',
    '<link rel="stylesheet" href="style.css">' +
      html('<img src="red.png">') +
      '<script type="module" src="boot.js"></script>'
  )
  save('hfz.json', JSON.stringify({ compositions: [{ src: 'card.html', assets: ['extra.json'] }] }))
  const output = file('dist')
  const result = await bundle(temp, output, { fps: 4 })
  assert.equal(result.files, 8)
  const manifest = await verifyBundle(output)
  assert.equal(manifest.entry, 'hfz.json')
  assert.ok(!fs.existsSync(file('dist/unused.json')))
  assert.equal(await pixel(output, 0), 'ff0000ff')
  assert.equal(await pixel(output, 0.75), '0000ffff')
  save('dist/extra.json', 'changed')
  await assert.rejects(verifyBundle(output), /Invalid bundle entry/)
  console.log('OK transitive module graph, CSS, dynamic assets, declared assets and integrity checks')
  save(
    'source.html',
    html('<div id="red" data-start=".1" data-duration=".5" style="background:red"></div>')
  )
  await exchange(file('source.html'), 'export-otio', file('out.otio'), { fps: 10 })
  const doc = JSON.parse(fs.readFileSync(file('out.otio')))
  doc.tracks.children[0].children[0].source_range.duration.value = 3
  save('out.otio', JSON.stringify(doc))
  await exchange(file('out.otio'), 'import-otio', file('return.html'), {})
  assert.equal(await pixel(file('return.html'), 0.25), '00000000')
  assert.equal(await pixel(file('return.html'), 0.35), 'ff0000ff')
  const other = {
    OTIO_SCHEMA: 'Timeline.1',
    name: 'External',
    metadata: { width: 60, height: 40 },
    global_start_time: T(0),
    tracks: stack(
      track(
        'Video',
        clip('A', 'red.png', 1),
        empty(0.5),
        stack(track('Video', clip('B', 'blue.png', 0.5)))
      )
    )
  }
  save('external.otio', JSON.stringify(other))
  await exchange(file('external.otio'), 'import-otio', file('foreign.html'), {})
  assert.equal(await pixel(file('foreign.html'), 0), 'ff0000ff')
  assert.equal(await pixel(file('foreign.html'), 1.25), '000000ff')
  assert.equal(await pixel(file('foreign.html'), 1.75), '0000ffff')
  if (fs.existsSync('build/otio-env/bin/python')) {
    execFileSync('build/otio-env/bin/python', [
      '-c',
      `import opentimelineio as otio,sys
timeline=otio.adapters.read_from_file(sys.argv[1])
assert len(list(timeline.find_clips()))==1
ref=otio.schema.ExternalReference(target_url="blue.png")
item=otio.schema.Clip(name="Blue",media_reference=ref,source_range=otio.opentime.TimeRange(otio.opentime.RationalTime(0,24),otio.opentime.RationalTime(12,24)))
track=otio.schema.Track(kind=otio.schema.TrackKind.Video)
track.append(item)
tl=otio.schema.Timeline(name="Imported",tracks=[track])
otio.adapters.write_to_file(tl,sys.argv[2])`,
      file('out.otio'),
      file('official.otio')
    ])
    await exchange(file('official.otio'), 'import-otio', file('official.html'), {
      width: 60,
      height: 40
    })
    assert.equal(await pixel(file('official.html'), 0.25), '0000ffff')
    console.log('OK round-trip through the official OpenTimelineIO adapter')
  }
  console.log('OK OTIO trim, gaps, stack nesting, external references, both Clip.1 and Clip.2')
  save('error.html', html('') + '\n<script>\nthrow Error("broken scene")\n</script>')
  const error = spawnSync(process.execPath, ['src/cli.mjs', file('error.html'), 'check'], {
    encoding: 'utf8'
  })
  assert.notEqual(error.status, 0)
  const detail = JSON.parse(error.stderr)
  assert.equal(detail.line, 3)
  assert.equal(detail.code, 'HFZ_SCRIPT')
  assert.match(detail.excerpt, /broken scene/)
  console.log('OK structured error code, file, line, source excerpt')
} finally {
  fs.rmSync(temp, { recursive: true, force: true })
}

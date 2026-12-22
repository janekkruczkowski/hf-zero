import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import os from 'node:os'
import { execFileSync, spawnSync } from 'node:child_process'
import { createCanvas } from '@napi-rs/canvas'
import { probe } from '../src/media.mjs'
import { compile } from '../src/compile.mjs'
import { compatibility } from '../src/compat.mjs'
import { enginePath } from '../src/engine.mjs'
import { editedHTML } from '../src/edit.mjs'
const test = fs.mkdtempSync(path.join(os.tmpdir(), 'hfz-cli-')),
  file = (name) => path.join(test, name)
const project = file('My project')
fs.mkdirSync(project)
const p = (name) => path.join(project, name)
const cli = (...args) => {
  const proc = spawnSync(process.execPath, ['src/cli.mjs', ...args, '--json'], {
    encoding: 'utf8',
    timeout: 120000
  })
  if (proc.status !== 0) throw Error(proc.stderr.slice(-1200))
  return JSON.parse(proc.stdout)
}
const ff = (...args) => execFileSync('ffmpeg', ['-v', 'error', ...args], { maxBuffer: 36 << 20 })
const save = (name, value) => fs.writeFileSync(p(name), value)
const vars = JSON.stringify([{ id: 'bg', default: '#112234' }])
function page(body, head = '') {
  const html =
    '<!DOCTYPE html><html><head>' +
    head +
    '</head><body><main id="s" data-composition-id="title" data-no-timeline data-composition-variables=\'' +
    vars +
    '\' data-duration="2" data-fps="8" data-width="160" data-height="90" style="background:var(--bg)">' +
    body +
    '</main></body></html>'
  save('index.html', html)
  return html
}
async function pixels(t = 0) {
  const input = await compile(project, 8, t, { alpha: true })
  const body = []
  for await (const packet of input.stream()) body.push(packet)
  const data = execFileSync(enginePath(), { input: Buffer.concat(body) })
  return (x, y = 4) => data.subarray(4 * (x + 160 * y), 4 * (x + 160 * y + 1)).toString('hex')
}
try {
  ff('-f', 'lavfi', '-i', 'sine=frequency=700:duration=2', p('a.wav'))
  const html = page(
    '<audio id="a" muted loop src="a.wav" data-playback-start=".1"></audio><div style="font-size:2em"><div id="label">Two</div></div>'
  )
  const info = cli('info', project)
  assert.equal(info.count, 16)
  const clips = cli('timeline', project),
    audio = clips.find((t) => t.id === 'a')
  assert.equal(clips[0].id, 's')
  assert.equal(audio.muted, true)
  assert.equal(audio.loop, true)
  assert.equal(clips.find((t) => t.id === 'label').fontSize, 32)
  assert.equal(clips.filter((t) => t.id === 'a').length, 1)
  save('index.html', editedHTML(html, { a: { muted: false, 'media-start': 0.2 } }))
  assert.equal(cli(project, 'inspect').tracks.find((t) => t.id === 'a').offset, 0.2)
  assert.equal(cli('doctor').ready, true)
  const hp = cli('render', project, '-o', file('vod'), '--format', 'hls', '--hls-segment-seconds', '1')
  assert.equal(hp.count, 16)
  assert.equal(fs.readdirSync(file('vod')).filter((n) => n.endsWith('.ts')).length, 2)
  const ts = fs.readFileSync(file('vod/index.m3u8'), 'utf8')
  assert.match(ts, /#EXT-X-ENDLIST/)
  const raw = ff('-i', file('vod/index.m3u8'), '-an', '-pix_fmt', 'rgb24', '-f', 'rawvideo', '-')
  assert.equal(raw.length, 16 * 160 * 90 * 3)
  assert.equal(
    cli('render', project, '-f', '5', '-o', file('sequence'), '--format', 'png-sequence', '--end', '.4')
      .count,
    2
  )
  assert.equal(fs.readdirSync(file('sequence')).length, 2)
  const hq = cli(
    'render',
    project,
    '--end',
    '.125',
    '-o',
    file('full.mp4'),
    '--resolution',
    'landscape',
    '--video-bitrate',
    '2M',
    '--max-bitrate',
    '3M',
    '--keyframe-interval',
    '1'
  )
  assert.deepEqual([hq.width, hq.height], [1920, 1080])
  assert.equal(probe(file('full.mp4')).streams[0].width, 1920)
  const hd = probe(file('full.mp4')).streams.find((stream) => stream.codec_type === 'video')
  assert.deepEqual(
    [hd.color_space, hd.color_range, hd.color_primaries, hd.color_transfer],
    ['bt709', 'tv', 'bt709', 'bt709']
  )
  if (process.platform !== 'win32') {
    const orig = process.env.HFZ_DIRECT_PIPE
    try {
      for (const value of ['0', '1']) {
        process.env.HFZ_DIRECT_PIPE = value
        const result = cli('render', project, '--end', '1', '-o', file('pipe-' + value + '.mp4'))
        assert.equal(result.transfer === 'direct', value === '1')
        assert.equal(result.count, 8)
      }
      for (const flags of [
        ['-an', '-pix_fmt', 'rgb24', '-f', 'rawvideo'],
        ['-vn', '-f', 's16le']
      ]) {
        const samples = (value) => ff('-i', file('pipe-' + value + '.mp4'), ...flags, '-')
        assert.deepEqual(samples('0'), samples('1'))
      }
    } finally {
      if (orig == null) delete process.env.HFZ_DIRECT_PIPE
      else process.env.HFZ_DIRECT_PIPE = orig
    }
    console.log('OK matching RGB and PCM with a direct compositor-to-encoder pipe')
  }
  console.log(
    'OK project directory, muted audio editing, nested em, VOD HLS, resolution, bitrate, PNG sequence'
  )
  page('<div id="bar" style="height:8px;background:#fff;width:80px"></div>')
  const batch = file('rows.json')
  fs.writeFileSync(batch, JSON.stringify([{ bg: 'red' }, { bg: 'blue' }]))
  const rows = cli(
    'render',
    project,
    '--batch',
    batch,
    '--batch-concurrency',
    '2',
    '--strict-variables',
    '--start',
    '.5',
    '--end',
    '1',
    '-o',
    file('batch')
  )
  assert.equal(rows.failed, 0)
  assert.deepEqual(
    rows.results.map((x) => x.count),
    [4, 4]
  )
  for (const [i, row] of rows.results.entries()) {
    const pix = ff('-i', row.file, '-frames:v', '1', '-pix_fmt', 'rgb24', '-f', 'rawvideo', '-')
    assert.ok(pix[3 * 160 * 50 + i * 2] > 200)
  }
  assert.throws(
    () =>
      cli(
        'render',
        project,
        '--variables',
        '{"missing":"a"}',
        '--strict-variables',
        '-o',
        file('no.mp4')
      ),
    /Undeclared variable/
  )
  const movie = cli(
    'cloud-render',
    project,
    '--provider',
    'local',
    '--root',
    file('objects'),
    '--frames-per-chunk',
    '4',
    '-o',
    file('cloud.mp4')
  )
  assert.equal(movie.status, 'completed')
  assert.equal(movie.completedChunks, 4)
  assert.equal(probe(file('cloud.mp4')).streams[0].nb_frames, '16')
  console.log('OK two variable-driven videos, strict variables and four-part local cloud coordinator')
  page('<script type="module">import "./a.mjs"</script>')
  save('a.mjs', '// No need for THREE here.\nexport { scene } from "./b.mjs"')
  save('b.mjs', 'export const scene = 5')
  assert.equal(compatibility(project).route, 'native')
  save('b.mjs', 'export const scene = new THREE.Scene()')
  const report = compatibility(project)
  assert.equal(report.route, 'hyperframes')
  assert.equal(report.findings[0].file, 'b.mjs')
  const texture = createCanvas(3, 2),
    ctx = texture.getContext('2d')
  ctx.fillStyle = '#cdffab'
  ctx.fillRect(0, 0, 3, 2)
  const bytes = texture.toBuffer('image/png')
  save('tile.png', bytes)
  page('<div id="block" style="height:45px;background:url(https://invalid.test/file.png)"></div>')
  assert.equal(compatibility(project).route, 'hyperframes')
  save('hfz.assets.json', JSON.stringify({ 'https://invalid.test/file.png': 'tile.png' }))
  assert.equal(compatibility(project).route, 'native')
  assert.equal((await pixels())(112), 'cdffabff')
  page(
    '<img style="width:20px;height:20px" src="data:image/png;base64,' + bytes.toString('base64') + '">'
  )
  assert.equal((await pixels())(12), 'cdffabff')
  page(
    "<div style=\"height:16px;background:url(&quot;data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' width='20' height='20'%3E%3Crect width='20' height='20' fill='%23ff0000'/%3E%3C/svg%3E&quot;)\"></div>"
  )
  assert.equal((await pixels())(53), 'ff0000ff')
  console.log('OK static module imports, ignored comments, URL mapping, tiled data SVG and inline PNG')
} finally {
  fs.rmSync(test, { recursive: true, force: true })
}

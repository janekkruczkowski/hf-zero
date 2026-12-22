// Use the actual Hyperframes templates installed by pnpm. None are vendored.
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import os from 'node:os'
import { spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { createCanvas, loadImage } from '@napi-rs/canvas'
import { render } from '../src/jobs.mjs'
import { compatibility } from '../src/compat.mjs'
import { probe } from '../src/media.mjs'
import { enginePath } from '../src/engine.mjs'
const base = fs.mkdtempSync(path.join(os.tmpdir(), 'hfz-official-'))
const key = (n) => path.join(base, n)
const directory = path.resolve(process.env.HFZ_HF_ROOT ?? 'node_modules/hyperframes')
const root = path.join(directory, 'dist/templates')
const engine = enginePath()
const result = {
  version: JSON.parse(fs.readFileSync(path.join(directory, 'package.json'))).version,
  templates: [],
  engine: path.basename(engine)
}
function run(bin, args) {
  const p = spawnSync(bin, args, {
    encoding: 'utf8',
    timeout: 150000,
    env: { ...process.env, HFZ_ENGINE: engine }
  })
  if (p.error || p.status !== 0) throw Error(p.error?.message ?? p.stderr.slice(-1400))
  return p.stdout.trim()
}
const cli = (...args) => JSON.parse(run(process.execPath, ['src/cli.mjs', ...args, '--json']))
const ff = (...args) => run('ffmpeg', ['-v', 'error', ...args])
const read = (file) => fs.readFileSync(file, 'utf8')
async function sample(image) {
  const pic = await loadImage(image)
  const { width, height } = pic
  const ctx = createCanvas(width, height).getContext('2d')
  ctx.drawImage(pic, 0, 0)
  const rgba = ctx.getImageData(0, 0, width, height).data
  let count = 0,
    light = 0,
    cx = 0,
    cy = 0
  for (let i = 0; i < rgba.length; i += 4) {
    if (rgba[i + 3] > 200) count++
    if (rgba[i] > 80 && rgba[i + 1] > 80 && rgba[i + 2] > 80 && rgba[i + 3] > 200) {
      light++
      cx += (i / 4) % width
      cy += Math.floor(i / 4 / width)
    }
  }
  return {
    width,
    height,
    opaque: count,
    light,
    cx: Math.round(cx / Math.max(light, 1)),
    cy: Math.round(cy / Math.max(light, 1))
  }
}
async function evaluate(name, input, at, extras = {}) {
  const plan = compatibility(input)
  assert.equal(plan.route, 'native', JSON.stringify(plan.findings))
  const out = key(name + '-native.png')
  const meta = await render(input, 'still', out, { time: at }, engine)
  const raw = await sample(out)
  assert.equal(meta.backend, 'native')
  assert.equal(raw.width, 1920)
  assert.equal(raw.height, 1080)
  assert.equal(raw.opaque, 1920 * 1080)
  assert.ok(raw.light > 200)
  const item = {
    name,
    route: meta.backend,
    width: meta.width,
    height: meta.height,
    time: at,
    raw,
    ...extras
  }
  if (process.env.HFZ_STOCK === '1') {
    const reference = key(name + '-stock.png')
    const ref = await render(input, 'still', reference, { time: at, compat: 'hyperframes' }, engine)
    assert.equal(ref.backend, 'hyperframes')
    item.reference = await sample(reference)
    const ssim = spawnSync(
      'ffmpeg',
      [
        '-hide_banner',
        '-i',
        out,
        '-i',
        reference,
        '-lavfi',
        '[0:v]format=yuv444p[a];[1:v]format=yuv444p[b];[a][b]ssim',
        '-f',
        'null',
        '-'
      ],
      { encoding: 'utf8' }
    )
    if (ssim.status) throw Error(ssim.stderr)
    item.ssim = Number(ssim.stderr.match(/All:([.0-9]+)/)[1])
  }
  if (process.env.HFZ_SHOTS) {
    fs.mkdirSync(process.env.HFZ_SHOTS, { recursive: true })
    for (const name of fs.readdirSync(base).filter((f) => f.endsWith('.png')))
      fs.copyFileSync(key(name), path.join(process.env.HFZ_SHOTS, name))
  }
  console.log(name, JSON.stringify(item))
  if (name === 'blank') {
    assert.ok(Math.abs(raw.cx - 960) < 50 && Math.abs(raw.cy - 540) < 50)
    if (item.reference)
      assert.ok(Math.abs(raw.cx - item.reference.cx) < 28 && Math.abs(raw.cy - item.reference.cy) < 32)
  }
  if (item.ssim != null) assert.ok(item.ssim > (name === 'blank' ? 0.99 : 0.93))
  result.templates.push(item)
}
try {
  if (!process.env.HFZ_HF_ROOT) assert.equal(result.version, '0.9.21')
  const blank = path.join(root, 'blank')
  const info = cli('info', blank)
  assert.deepEqual(
    [info.id, info.width, info.height, info.count, info.duration],
    ['main', 1920, 1080, 300, 10]
  )
  await evaluate('blank', blank, 1)
  const files = key('from-file')
  fs.mkdirSync(files)
  ff(
    '-f',
    'lavfi',
    '-i',
    'testsrc2=duration=1:size=320x180:rate=30',
    '-f',
    'lavfi',
    '-i',
    'sine=frequency=440:duration=1',
    '-pix_fmt',
    'yuv420p',
    '-c:v',
    'libx264',
    '-c:a',
    'aac',
    files + '/source.mp4'
  )
  ff('-f', 'lavfi', '-i', 'sine=frequency=550:duration=1:sample_rate=48000', files + '/tone.wav')
  const populate = (s) =>
    s
      .replaceAll('__VIDEO_DURATION__', '1')
      .replaceAll('__VIDEO_SRC__', 'source.mp4')
      .replaceAll('__AUDIO_SRC__', 'tone.wav')
  fs.writeFileSync(files + '/index.html', populate(read(root + '/from-file/index.html')))
  await evaluate('from-file', files, 0.5)
  const mp4 = key('output.mp4')
  const movie = cli(
    'render',
    files,
    '-o',
    mp4,
    '-f',
    '12',
    '--workers',
    'auto',
    '--crf',
    '17',
    '--quiet'
  )
  const streams = probe(mp4).streams
  assert.equal(streams.find((t) => t.codec_type === 'video').nb_frames, '12')
  assert.equal(streams.find((t) => t.codec_type === 'audio').codec_name, 'aac')
  assert.equal(movie.backend, 'native')
  console.log('OK official starter, hosted file placeholders, 12 frames H.264 and AAC')
  const warm = key('warm-grain')
  fs.cpSync(root + '/warm-grain', warm, { recursive: true })
  ff(
    '-f',
    'lavfi',
    '-i',
    'testsrc2=duration=14:size=320x180:rate=8',
    '-f',
    'lavfi',
    '-i',
    'sine=frequency=440:duration=14',
    '-pix_fmt',
    'yuv420p',
    '-c:v',
    'libx264',
    '-c:a',
    'aac',
    warm + '/source.mp4'
  )
  for (const f of ['index.html', 'compositions/captions.html']) {
    fs.writeFileSync(
      warm + '/' + f,
      populate(read(warm + '/' + f).replaceAll('__VIDEO_DURATION__', '14'))
    )
  }
  const report = compatibility(warm)
  const asset = 'https://www.transparenttextures.com/patterns/natural-paper.png'
  const remote = read(warm + '/index.html').includes(asset)
  if (remote) {
    assert.equal(report.route, 'hyperframes')
    assert.ok(report.findings.some((r) => r.code === 'REMOTE_CSS'))
  } else {
    assert.equal(report.route, 'native', JSON.stringify(report.findings))
    assert.ok(report.features.includes('inline image'))
  }
  const pattern = process.env.HFZ_WARM_PAPER ?? 'build/hf-warm-grain-paper.png'
  let paper, source
  if (!remote) source = 'embedded SVG'
  else if (fs.existsSync(pattern)) {
    paper = fs.readFileSync(pattern)
    const digest = createHash('sha256').update(paper).digest('hex')
    assert.equal(digest, '446de3d93d3c3007d99c2007b6b97c0425b76d41bf8405449e0740dcaa41b8e2')
    source = 'original ' + digest
  } else {
    const canvas = createCanvas(128, 128),
      ctx = canvas.getContext('2d')
    ctx.fillStyle = 'rgba(60,80,70,.12)'
    for (let i = 0; i < 113; i++) ctx.fillRect((i * 37) % 127, (i * i * 101) % 127, 1, 1)
    paper = canvas.toBuffer('image/png')
    source = 'offline test pattern'
  }
  if (remote) {
    fs.writeFileSync(warm + '/paper.png', paper)
    fs.writeFileSync(warm + '/hfz.assets.json', JSON.stringify({ [asset]: 'paper.png' }))
  }
  for (const at of [1, 3.5, 6, 10.2]) await evaluate('warm-grain-' + at, warm, at, { paper: source })
  const input = key('stdin')
  const created = cli('init', input)
  assert.ok(fs.existsSync(created.entry))
  assert.equal(cli('compat', input).route, 'native')
  const shots = cli('snapshot', input, '--at', '0,1.5,3', '--no-end', '-o', key('shots'))
  assert.equal(shots.files.length, 3)
  assert.ok(shots.files.every((f) => fs.statSync(f.file).size > 900))
  console.log('OK warm-grain resource diagnostics, init and snapshot --at')
  fs.mkdirSync('build', { recursive: true })
  const suffix = process.env.HFZ_HF_ROOT ? '-' + result.version : ''
  fs.writeFileSync(
    'build/official' + suffix + (process.env.HFZ_STOCK === '1' ? '-compare' : '') + '.json',
    JSON.stringify(result, null, 2) + '\n'
  )
} finally {
  fs.rmSync(base, { recursive: true, force: true })
}

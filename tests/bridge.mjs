import { strict as assert } from 'node:assert'
import { exportScene } from '../src/bridge.mjs'
import { validateIR, sceneDirectives } from '../src/scene-codec.mjs'
import { compile } from '../src/compile.mjs'
import { render } from '../src/jobs.mjs'
import { execFileSync } from 'node:child_process'
import { realpathSync, mkdtempSync, writeFileSync, readFileSync, rmSync, existsSync } from 'node:fs'
import path from 'node:path'
import { tmpdir } from 'node:os'
const engine = process.env.HFZ_ENGINE ?? path.resolve('build/hfz-portable')
const temp = mkdtempSync(path.join(tmpdir(), 'hfz-bridge-')),
  file = (name) => path.join(temp, name)
const html = (body) =>
  '<main data-width="128" data-height="64" data-duration="1" data-no-timeline data-composition-id="card" style="background:#152231">' +
  body +
  '</main>'
try {
  execFileSync('ffmpeg', [
    '-v',
    'error',
    '-f',
    'lavfi',
    '-i',
    'sine=frequency=750:duration=1',
    file('tone.wav')
  ])
  const content =
    '<div style="width:28px;height:40px;left:8px;top:14px;background:red"></div><div style="left:71px;top:15px;width:40px;height:40px;background:blue;border-radius:20px"></div><div style="color:white;font-size:12px">TEST</div><audio src="tone.wav"></audio>'
  writeFileSync(file('scene.html'), html(content))
  const report = await exportScene(
    file('scene.html'),
    file('export'),
    { fps: 10, editableText: true },
    engine
  )
  assert.equal(report.flattened, 0)
  assert.equal(report.visualOnly, false)
  const text = readFileSync(file('export/main.rscene'), 'utf8')
  for (const kind of ['RECT', 'BG', 'CIRCLE', 'VTEXT', 'AUDIO_FILE'])
    assert.ok(text.includes(kind + ' 0 10 '), kind)
  assert.equal(JSON.parse(readFileSync(file('export/scene.ir.json'))).layers.length, 5)
  writeFileSync(
    file('back.html'),
    html('<hf-layer data-kind="rscene" src="export/main.rscene"></hf-layer>')
  )
  const back = await compile(file('back.html'), 10)
  assert.equal(back.audio[0].src, realpathSync(file('export/soundtrack.wav')))
  assert.equal(back.audio[0].duration, 1)
  back.close()
  console.log('OK editable RSCENE + IR, deduplication, separate soundtrack and sound import')
  writeFileSync(
    file('complex.html'),
    html('<div style="background:#ff00cc;filter:blur(1px);width:80px"></div>')
  )
  const other = await exportScene(file('complex.html'), file('baked'), { fps: 10 }, engine)
  assert.equal(other.flattened, 10)
  assert.equal(other.directives, 1)
  assert.equal(sceneDirectives().length, 12)
  assert.equal(validateIR(file('export/main.rscene')).layers, 5)
  const mistyped = JSON.parse(readFileSync(file('export/scene.ir.json')))
  mistyped.layers.find((l) => l.directive === 'RECT').directive = 'REKT'
  writeFileSync(file('export/typo.json'), JSON.stringify(mistyped))
  assert.throws(
    () => validateIR(file('export/typo.json')),
    (e) => e.details?.fix?.value === 'RECT'
  )
  const repaired = validateIR(file('export/typo.json'), file('export/fixed.json'))
  assert.equal(repaired.fixes.length, 1)
  assert.throws(() => validateIR(file('export/typo.json'), file('export/fixed.json')), /EEXIST/)
  assert.equal(validateIR(file('export/fixed.json')).layers, 5)
  console.log('OK local scene directive registry, validation, repair and no overwriting')
  for (const backend of [
    'cpu',
    ...(existsSync('build/reference/build/remotion-rattle') ? ['upstream'] : [])
  ]) {
    for (const [type, src] of [
      ['rscene', 'export/main.rscene'],
      ['scene-ir', 'export/scene.ir.json'],
      ['rscene', 'baked/main.rscene']
    ]) {
      writeFileSync(
        file('back.html'),
        html(
          '<hf-layer data-backend="' +
            backend +
            '" data-kind="' +
            type +
            '" src="' +
            src +
            '"></hf-layer>'
        )
      )
      const output = file(backend + '-' + type + '-' + src.split('/')[0] + '.raw')
      await render(file('back.html'), 'raw', output, { fps: 10, end: 0.1 }, engine)
      const pixels = readFileSync(output)
      assert.equal(pixels.length, 128 * 64 * 4)
      const x = 4 * (31 * 128 + 18)
      assert.ok(
        pixels[x] > 200 && pixels[x + 1] < 24,
        src + ' ' + pixels.subarray(x, x + 3).toString('hex')
      )
    }
    console.log('OK real RSCENE and IR imports for editable and QOI exports', backend)
  }
} finally {
  rmSync(temp, { recursive: true, force: true })
}

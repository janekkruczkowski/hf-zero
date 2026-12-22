import { strict as assert } from 'node:assert'
import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import os from 'node:os'
import { compile } from '../src/compile.mjs'
import { gpuEnv, selectEngine } from '../src/engine.mjs'
import { modes } from '../src/effects.mjs'
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hfz-gpu-'))
const gpu = selectEngine({ gpu: true }),
  cpu = process.env.HFZ_ENGINE || path.resolve('build/hfz-portable')
const file = path.join(dir, 'index.html')
const env = gpuEnv({
  backend: process.env.HFZ_GPU_API || 'vulkan',
  hardware: process.env.HFZ_REQUIRE_HARDWARE === '1',
  fps: 8
})
function execute(binary, program, extra = {}) {
  const r = spawnSync(binary, [], {
    input: program,
    env: { ...env, ...extra },
    maxBuffer: 64 << 20,
    timeout: 90000
  })
  if (r.status !== 0) throw Error(r.stderr.toString() + ' ' + r.error)
  return r.stdout
}
const profile = spawnSync(gpu, ['--info'], { encoding: 'utf8', env })
if (profile.status) throw Error(profile.stderr)
const data = { adapter: JSON.parse(profile.stdout), cases: {} }
console.log(data.adapter)
if (env.HFZ_GPU_HARDWARE) assert.ok(data.adapter.hardware)
async function stream(content, opts = {}) {
  fs.writeFileSync(
    file,
    '<main style="background:#192434" data-composition-id="demo" data-width="96" data-height="64" data-no-timeline data-duration="1">' +
      content +
      '</main>'
  )
  const c = await compile(file, 8, null, { alpha: true, ...opts })
  const a = []
  for await (const chunk of c.stream()) a.push(chunk)
  return Buffer.concat(a)
}
function test(name, program) {
  if (process.env.HFZ_CASE_DIR)
    fs.writeFileSync(path.join(process.env.HFZ_CASE_DIR, name + '.hfz'), program)
  const host = execute(cpu, program)
  const result = execute(gpu, program)
  assert.equal(host.length, result.length)
  assert.ok(result.length)
  let square = 0,
    max = 0,
    delta = 0
  for (let i = 0; i < result.length; i++) {
    const d = Math.abs(host[i] - result[i])
    if (d) delta++
    square += d * d
    max = Math.max(max, d)
  }
  const psnr = square ? 10 * Math.log10((255 * 255 * result.length) / square) : Infinity
  data.cases[name] = { bytes: result.length, max, delta, psnr: square ? psnr : 'exact' }
  console.log(name, data.cases[name])
  assert.ok(psnr >= 48, name + ' below 48dB')
  return result
}
try {
  const box = (css, inside = '') => '<div style="' + css + '">' + inside + '</div>'
  const base = box(
    'width:70px;height:38px;left:4px;top:6px;background:linear-gradient(90deg,#456,#ef2 70%,#fa2);border-radius:9px;transform:rotate(12deg)'
  )
  const basic = await stream(
    base +
      box(
        'opacity:.75;overflow:hidden;width:50px',
        box('background:#ce2287;left:25px;height:20px') +
          box('left:37px;width:17px;background:#579b32;top:10px')
      )
  )
  test('textures-clip', basic)
  test('point', await stream(base, { antialias: false }))
  test(
    'blur-backdrop-matrix',
    await stream(
      base +
        box('backdrop-filter:blur(1.5px);left:21px;width:55px') +
        box(
          'opacity:.55;filter:invert(0.7) contrast(1.2) saturate(1.5) blur(2px);background:red;left:27px;width:29px'
        )
    )
  )
  test(
    'temporal',
    await stream(
      '<div style="width:20px;height:20px;background:#ff0088" id="dot"></div><script>window.onFrame=hf=>{document.getElementById("dot").x=hf.time*58}</script>',
      { angle: 180, samples: 4 }
    )
  )
  test(
    'texture-updates',
    await stream(`<canvas width="96" height="64"></canvas><script>
 const c=document.querySelector("canvas").getContext("2d")
 onFrame=({frame})=>{c.fillStyle=frame%2?"#ab10e0":"#976532";c.fillRect(frame*5,3,41,34)}
 </script>`)
  )
  test(
    'blend',
    await stream(
      modes
        .map((mode, i) =>
          box('top:' + i * 3 + 'px;height:3px;mix-blend-mode:' + mode + ';background:#CC3090;opacity:.7')
        )
        .join('')
    )
  )
  for (const kind of ['fade', 'wipe', 'slide', 'iris', 'clockWipe', 'flip', 'cube', 'none']) {
    const title =
      '<div data-transition="' +
      kind +
      '" data-transition-duration="1" style="background:#df1048">' +
      base +
      '</div>'
    test(kind, await stream(title))
  }
  const effect = execute(gpu, basic, {
    HFZ_SHADER: path.resolve(env.HFZ_GPU_API === 'opencl' ? 'example/grade.cl' : 'example/grade.wgsl')
  })
  const clean = execute(gpu, basic)
  assert.notDeepEqual(effect, clean)
  assert.equal(effect[3], clean[3])
  assert.ok(Math.abs(clean[95 * 4] + effect[95 * 4] - 255) <= 1)
  data.customShader = true
  console.log('OK custom shader')
} finally {
  fs.rmSync(dir, { recursive: true, force: true })
  fs.writeFileSync(process.env.HFZ_GPU_REPORT || 'build/gpu-report.json', JSON.stringify(data, null, 2))
}

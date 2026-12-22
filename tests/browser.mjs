import { strict as assert } from 'node:assert'
import { mkdtempSync, writeFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { compile } from '../src/compile.mjs'
import { execFileSync } from 'node:child_process'
const temp = mkdtempSync(path.join(tmpdir(), 'hfz-dom-')),
  html = path.join(temp, 'index.html')
try {
  writeFileSync(
    html,
    `<style>main{display:table;background:black} span {display:table-cell;width:16px;}span:nth-child(even){background:blue}
  span:nth-child(odd):has(i){background:red}</style>
  <main data-width="64" data-height="32" data-composition-id="card" data-duration="1">
  <span><i></i></span><span data-start=".5"></span><span><i></i></span><span></span></main>
  <script>const wait=delayRender("timer");setTimeout(()=>continueRender(wait),20)</script>`
  )
  await assert.rejects(compile(html, 4), /Unsupported display/)
  const scene = await compile(html, 4, null, { browser: true })
  const program = []
  for await (const packet of scene.stream()) program.push(packet)
  const output = execFileSync(process.env.HFZ_ENGINE ?? 'build/hfz-portable', {
    input: Buffer.concat(program)
  })
  const sample = (x, frame) =>
    output
      .subarray(frame * 8192 + 4 * (64 * 14 + x), frame * 8192 + 4 * (64 * 14 + x) + 4)
      .toString('hex')
  assert.equal(sample(8, 0), 'ff0000ff')
  assert.equal(sample(26, 0), '000000ff')
  assert.equal(sample(26, 2), '0000ffff')
  assert.equal(sample(56, 1), '0000ffff')
  console.log(
    'OK explicitly selected browser engine, table CSS, :has(), script barriers and clip boundaries'
  )
} finally {
  rmSync(temp, { recursive: true, force: true })
}

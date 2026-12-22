import assert from 'node:assert/strict'
import { mkdtempSync, writeFileSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { auditProject, repairProject } from '../src/director.mjs'
const engine = process.env.HFZ_ENGINE || 'build/hfz-portable'
const dir = mkdtempSync(path.join(tmpdir(), 'hfz-director-'))
const src = path.join(dir, 'source.html'),
  out = path.join(dir, 'fixed.html')
const html =
  '<main data-duration="2" data-no-timeline data-width="640" data-height="360" data-composition-id="qa" style="background:#111"><p id="one" style="left:-14px;top:-8px;color:#242424;font-size:30px">Clip title</p><p id="two" style="left:72px;top:125px;color:white;font-size:20px">First line</p><p id="three" style="left:72px;top:132px;color:white;font-size:20px">Second line</p><div id="outside" data-start="3" data-duration="1"></div></main>'
try {
  writeFileSync(src, html)
  const result = await repairProject(src, out, {}, engine)
  assert.deepEqual(
    new Set(result.before.issues.map((i) => i.kind)),
    new Set(['timing', 'bounds', 'contrast', 'overlap'])
  )
  assert.ok(result.changed)
  assert.equal(result.after.score, 0)
  assert.equal((await auditProject(out, {}, engine)).score, 0)
  assert.equal(readFileSync(src, 'utf8'), html)
  await assert.rejects(repairProject(src, out, {}, engine), /already exists/)
  console.log(
    'OK native render audit and verified repair of timing, contrast, margin and overlap. Score ' +
      result.before.score +
      ' -> ' +
      result.after.score
  )
} finally {
  rmSync(dir, { recursive: true, force: true })
}

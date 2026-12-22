import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import os from 'node:os'
import fs from 'node:fs'
import path from 'node:path'
import { once } from 'node:events'
import { studio } from '../src/server.mjs'
import { renderStill, renderMedia, inspect } from '../sdk/index.mjs'
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'hfzero-'))
const engine =
  process.env.HFZ_ENGINE ||
  path.resolve('build/hfz-portable' + (process.platform === 'win32' ? '.exe' : ''))
const input = path.join(tmp, 'index.html'),
  png = path.join(tmp, 'preview.png')
const scene = (kind) =>
  fs.writeFileSync(
    input,
    `<div data-width="64" data-height="32" data-no-timeline data-duration="1" data-composition-id="Example">
<div id="rect" data-transition="${kind}" style="background:red"></div></div>`
  )
scene('slide')
const server = studio(input, engine, 0)
try {
  await once(server, 'listening')
  const url = 'http://127.0.0.1:' + server.address().port
  const page = await (await fetch(url)).text()
  const headers = { 'X-HFZ': page.match(/['"]X-HFZ['"]\s*:\s*['"]([^'"]+)['"]/)[1] }
  assert.equal((await fetch(url + '/meta')).status, 403)
  assert.equal((await (await fetch(url + '/meta', { headers })).json()).count, 30)
  const response = await fetch(url + '/frame', { method: 'POST', headers, body: '{"time":0.5}' })
  assert.equal(response.status, 200)
  assert.equal(Buffer.from(await response.arrayBuffer()).readUInt32BE(0), 0x89504e47)
  assert.equal((await inspect(input)).width, 64)
  const edit = await fetch(url + '/source', {
    method: 'POST',
    headers,
    body: JSON.stringify({ edits: { rect: { start: 0.1, duration: 0.8, text: '<SAFE>' } } })
  })
  const source = await edit.text()
  assert.ok(source.includes('data-duration="0.8"') && source.includes('&lt;SAFE&gt;'))
  assert.ok(!fs.readFileSync(input, 'utf8').includes('SAFE'))
  console.log('OK: Studio authorization, metadata, preview and non-destructive source export')
  for (const kind of ['slide', 'fade', 'iris', 'wipe', 'clockWipe', 'cube', 'flip', 'none']) {
    scene(kind)
    await renderStill(input, path.join(tmp, kind + '.png'), { engine, time: 0.25 })
  }
  await renderMedia(input, path.join(tmp, 'movie.mp4'), { engine, fps: 5 })
  console.log('OK: eight incoming transitions, Node SDK')
  const request = (id, method, params) => JSON.stringify({ id, jsonrpc: '2.0', method, params })
  const result = spawnSync('node', ['src/cli.mjs', 'mcp', tmp], {
    env: { ...process.env, HFZ_ENGINE: engine },
    encoding: 'utf8',
    input:
      [
        request(1, 'initialize', {}),
        request(2, 'tools/list', {}),
        request(3, 'tools/call', {
          name: 'hfz_still',
          arguments: { input: 'index.html', output: 'preview.png' }
        }),
        request(4, 'tools/call', { name: 'hfz_check', arguments: { input: '../index.html' } }),
        request(5, 'tools/call', { name: 'hfz_compat', arguments: { input: '.' } }),
        request(6, 'tools/call', { name: 'hfz_audit', arguments: { input: 'movie.mp4' } }),
        request(7, 'tools/call', {
          name: 'hfz_diff',
          arguments: { input: 'movie.mp4', candidate: 'movie.mp4', output: 'heat.png' }
        }),
        request(8, 'tools/call', { name: 'hfz_timeline', arguments: { input: 'index.html' } })
      ].join('\n') + '\n'
  })
  const answers = result.stdout
    .trim()
    .split('\n')
    .map((s) => JSON.parse(s))
  assert.equal(answers[1].result.tools.length, 24)
  assert.ok(answers[2].result && fs.existsSync(png))
  assert.ok(answers[3].error)
  const read = (i) => {
    assert.ok(answers[i].result, JSON.stringify(answers[i]))
    return JSON.parse(answers[i].result.content[0].text).data
  }
  assert.equal(read(4).route, 'native')
  assert.equal(read(5).decoded, 5)
  assert.equal(read(6).ssim, 1)
  assert.equal(read(6).psnr, 'exact')
  assert.ok(fs.statSync(path.join(tmp, 'heat.png')).size > 0)
  assert.ok(read(7).some((c) => c.id === 'rect'))
  console.log('OK: MCP initialize, discover, render and path rejection')
} finally {
  server.close()
  fs.rmSync(tmp, { recursive: true, force: true })
}

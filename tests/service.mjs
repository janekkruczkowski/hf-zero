import http from 'node:http'
import { strict as assert } from 'node:assert'
import { once } from 'node:events'
import { createHmac, randomBytes } from 'node:crypto'
import { setTimeout as delay } from 'node:timers/promises'
import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { serve } from '../src/service.mjs'
import { Metrics, trace, webhook } from '../src/telemetry.mjs'
import { packageDirectory, containerArgs, validatePackage } from '../src/isolation.mjs'
import { JobQueue } from '../src/queue.mjs'

const token = randomBytes(32).toString('hex'),
  secret = randomBytes(32).toString('hex')
const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'hfz-api-')),
  file = (n) => path.join(temp, n)
fs.writeFileSync(
  file('index.html'),
  '<main data-no-timeline data-duration="1" data-composition-id="clip" data-width="128" data-height="96" style="background:#de0"></main>'
)
fs.writeFileSync(file('.env'), 'unused\n')
fs.writeFileSync(file('keys.env'), 'unused\n')
const pack = packageDirectory(temp)
assert.equal(pack.files.length, 1)
assert.throws(() => validatePackage({ ...pack, files: [...pack.files, ...pack.files] }))
const flags = containerArgs('hfz-test')
assert.ok(
  flags.includes('--network=none') &&
    flags.includes('--read-only') &&
    flags.includes('--cap-drop=ALL') &&
    !flags.some((x) => x.includes('mount'))
)
const spans = [],
  hooks = []
const collector = http.createServer(async (req, res) => {
  let body = ''
  for await (const part of req) body += part
  if (req.url === '/webhook') {
    const expected =
      'sha256=' +
      createHmac('sha256', secret)
        .update(req.headers['x-hfz-time'] + '.' + body)
        .digest('hex')
    if (req.headers['x-hfz-signature'] !== expected) {
      res.writeHead(403)
      res.end()
      return
    }
    hooks.push(JSON.parse(body))
    if (hooks.length === 1) res.writeHead(503)
  } else if (req.url === '/v1/traces') spans.push(JSON.parse(body))
  res.end('{}')
})
collector.listen(0, '127.0.0.1')
await once(collector, 'listening')
const sink = 'http://127.0.0.1:' + collector.address().port
const server = await serve({
  port: 0,
  token,
  timeout: 30000,
  capacity: 3,
  otlp: { url: sink + '/v1/traces' },
  notify: { url: sink + '/webhook', secret, backoff: 5 }
})
const base = 'http://127.0.0.1:' + server.address().port
function send(route, method = 'GET', body, extra = {}) {
  return fetch(base + route, {
    method,
    headers: { Authorization: 'Bearer ' + token, 'Content-Type': 'application/json', ...extra },
    body: body ? JSON.stringify(body) : undefined
  })
}
try {
  const t = await trace('test', { url: sink + '/v1/traces', strict: true }, async () => ({
    width: 12,
    count: 4
  }))
  assert.equal(t.width, 12)
  assert.equal(spans[0].resourceSpans[0].scopeSpans[0].spans[0].status.code, 1)
  assert.deepEqual(await webhook(sink + '/webhook', { job: 'local' }, { secret, backoff: 10 }), {
    ok: true,
    attempts: 2
  })
  const m = new Metrics()
  m.observe('completed', 1.5, 12)
  m.observe('failed', 0.8)
  let calls = 0
  await m.publish({
    async send(cmd) {
      assert.equal(cmd.input.MetricData[0].Value, 1)
      calls++
    }
  })
  assert.equal(calls, 1)
  assert.equal(m.cloudwatch().RenderedFrames, 12)
  assert.match(m.prometheus(), /hfz_render_seconds_count 2/)
  console.log(
    'OK OTLP JSON receiver, signed webhook retry, CloudWatch EMF and SDK command shape, Prometheus counters'
  )
  const queue = new JobQueue(
    async (n, { signal, progress }) => {
      progress(0.1)
      await delay(150, null, { signal })
      progress(0.8)
      return n
    },
    { capacity: 2 }
  )
  const j = queue.add(1, 'a', 'key'),
    same = queue.add(2, 'duplicate', 'key')
  assert.equal(j.id, same.id)
  const b = queue.add(2, 'b')
  assert.throws(() => queue.add(3), /full/)
  await delay(5)
  queue.cancel(j.id)
  assert.equal((await queue.wait(j.id)).status, 'cancelled')
  assert.equal((await queue.wait(b.id)).result, 2)
  await queue.close()
  assert.equal((await fetch(base + '/v1/jobs')).status, 401)
  const slot = await (await send('/v1/uploads', 'POST')).json()
  const upload = () => fetch(base + slot.url, { method: 'PUT', body: JSON.stringify(pack) })
  assert.equal((await upload()).status, 201)
  assert.equal((await upload()).status, 409)
  assert.equal((await send('/v1/jobs', 'POST', { uploadId: slot.id, mode: 'not-a-mode' })).status, 400)
  console.log('OK bounded queue, cancel, auth and one-use signed upload')
  if (process.env.HFZ_DOCKER_TEST === '1') {
    const check = execFileSync(
      'docker',
      [
        ...flags.slice(0, -1),
        '-e',
        `
      const fs=require("fs")
      const status=fs.readFileSync("/proc/self/status","utf8")
      console.log(JSON.stringify({uid:process.getuid(),network:Object.keys(require("os").networkInterfaces()),caps:status.match(/^CapEff:\\s*(\\S+)/m)[1],seccomp:status.match(/^Seccomp:\\s*(\\d+)/m)[1],noNewPrivileges:status.match(/^NoNewPrivs:\\s*(\\d+)/m)[1],readonly:fs.readFileSync("/proc/mounts","utf8").split("\\n").some(line=>line.split(" ")[1]==="/"&&line.split(" ")[3].split(",").includes("ro"))}))
    `
      ],
      { encoding: 'utf8' }
    )
    const details = JSON.parse(check)
    assert.equal(details.uid, 65532)
    assert.deepEqual(details.network, ['lo'])
    assert.match(details.caps, /^0+$/)
    assert.equal(details.seccomp, '2')
    assert.equal(details.noNewPrivileges, '1')
    assert.ok(details.readonly)
    console.log('OK Docker policy in running worker', details)
    const submit = () =>
      send(
        '/v1/jobs',
        'POST',
        { uploadId: slot.id, mode: 'still', ext: 'png', options: { time: 0.125 } },
        { 'Idempotency-Key': 'first' }
      )
    const start = await (await submit()).json()
    assert.equal((await (await submit()).json()).id, start.id)
    const route = '/v1/jobs/' + start.id
    let job
    for (let i = 0; i < 200; i++) {
      job = await (await send(route)).json()
      if (job.status === 'failed' || job.status === 'completed') break
      await delay(180)
    }
    assert.equal(job.status, 'completed', job.error)
    const download = await (await send(route + '/artifact')).json()
    const png = Buffer.from(await (await fetch(base + download.url)).arrayBuffer())
    assert.equal(png.readUInt32BE(), 0x89504e47)
    assert.equal(png.readUInt32BE(16), 128)
    assert.equal(png.readUInt32BE(20), 96)
    assert.ok((await (await send('/metrics')).text()).includes('status="completed"} 1'))
    assert.equal((await (await send('/metrics/cloudwatch')).json()).Completed, 1)
    assert.equal((await (await send('/metrics/cloudwatch')).json()).RenderedFrames, 1)
    assert.equal((await send(route, 'DELETE')).status, 200)
    assert.equal((await send(route)).status, 404)
    assert.ok(hooks.length >= 3 && spans.length >= 2)
    console.log('OK real HTTP upload -> Docker -> Rattle -> signed PNG -> metrics, webhook, deletion')
  }
} finally {
  server.close()
  collector.close()
  fs.rmSync(temp, { recursive: true, force: true })
}

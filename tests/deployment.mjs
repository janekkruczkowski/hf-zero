import assert from 'node:assert/strict'
import path from 'node:path'
import os from 'node:os'
import fs from 'node:fs'
import { createHash, randomBytes, randomUUID } from 'node:crypto'
import { spawn, execFileSync } from 'node:child_process'
import http from 'node:http'
import { once } from 'node:events'
import { unzipSync } from 'fflate'
import { compile } from '../src/compile.mjs'
import { enginePath } from '../src/engine.mjs'
import * as aws from '../cloud/lambda.mjs'
import * as gcp from '../cloud/cloudrun.mjs'
import { fileStore, startRender, deleteRender, waitForCompletion } from '../cloud/index.mjs'
const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'hfz-site-')),
  file = (n) => path.join(temp, n)
const project = file('project'),
  store = fileStore(file('bucket'))
const settings = {
  bucket: 'hfz-test',
  region: 'us-east-1',
  role: 'arn:aws:iam::000000000000:role/render',
  name: 'hfz-local'
}
const engine = enginePath()
try {
  fs.mkdirSync(project)
  fs.writeFileSync(
    project + '/index.html',
    '<main data-composition-id="test" data-no-timeline data-duration=".5" data-fps="10" data-width="64" data-height="36" style="background:#248ecb"></main>'
  )
  const site = await aws.deploySite({ store, input: project, name: 'Example' })
  assert.deepEqual(await gcp.getSites({ store }), [site])
  await assert.rejects(deleteRender({ store, id: site.siteId }), /Unknown render/)
  await assert.rejects(startRender({ store, siteId: site.siteId, renderId: site.siteId }), /exists/)
  const opts = { store, engine, ...site, mode: 'still', output: file('scene.png') }
  const job = await startRender(opts)
  assert.equal((await waitForCompletion(job, { interval: 40 })).status, 'completed')
  assert.ok(fs.statSync(opts.output).size > 20)
  const corrupt = await startRender({ ...opts, siteSha256: '0'.repeat(64), output: file('corrupt.png') })
  const detail = await corrupt.done
  assert.equal(detail.status, 'failed')
  assert.match(detail.error, /checksum/)
  await aws.deleteSite({ store, siteId: site.siteId })
  assert.equal((await aws.getSites({ store })).length, 0)
  console.log('OK private site upload, list, render from pinned source, progress, checksum and deletion')
  assert.deepEqual(aws.splitFrameRange([4, 9], 3), [
    { index: 0, first: 4, count: 3, end: 7 },
    { index: 1, first: 7, count: 2, end: 9 }
  ])
  assert.deepEqual(gcp.parseGsUri(gcp.formatGsUri('my-bucket', 'a/b.png')), {
    bucket: 'my-bucket',
    key: 'a/b.png'
  })
  const key = randomBytes(32),
    body = '{"status":"completed"}'
  const headers = aws.signWebhook(body, key)
  assert.ok(gcp.verifyCloudrunWebhook(body, headers, key))
  assert.ok(aws.verifyWebhook(Buffer.from(body), new Headers(headers), key))
  assert.equal(aws.verifyWebhook('changed', headers, key), false)
  assert.equal(aws.verifyWebhook(body, headers, key, { now: 0 }), false)
  const req = gcp.buildServiceRequest({
    ...settings,
    projectId: 'hfz-test',
    serviceAccount: 'local@example.invalid',
    image: 'test.invalid/image'
  })
  assert.match(req.name, /hfz-local$/)
  assert.equal(gcp.speculateServiceName({}), gcp.speculateServiceName({ cpu: 2 }))
  assert.throws(() => gcp.normalizeServiceConfig({ cpu: 0 }))
  assert.equal(
    aws.lambdaComputeCost({ seconds: 5, memorySizeInMb: 2048, prices: { gbSecond: 0.02 } }),
    0.2
  )
  assert.equal(
    aws.allPolicies({
      bucket: 'hfzero-test',
      functionArn: 'arn:aws:lambda:us-east-1:000000000000:function:hfz-test'
    }).trust.Statement[0].Action,
    'sts:AssumeRole'
  )
  console.log(
    'OK service configuration, frame ranges, webhook roundtrip, clock skew and modified body rejection'
  )
  if (fs.existsSync('build/hfz-linux-x86_64')) {
    const elf = fs.readFileSync('build/hfz-linux-x86_64')
    assert.equal(aws.detectElfArchitecture(elf), 'x86_64')
    assert.throws(() => aws.detectElfArchitecture(Buffer.alloc(64)))
    const zip = await aws.buildLambdaZipBuffer()
    const files = unzipSync(zip)
    assert.ok(Buffer.from(files['bin/hfz']).equals(elf))
    fs.writeFileSync(file('index.mjs'), files['index.mjs'])
    const release = await aws.deployFunction({ ...settings, zip })
    assert.equal(release.body.Handler, 'index.handler')
    assert.equal(release.dryRun, true)
    const custom = await aws.writeDeploymentArtifacts({
      ...settings,
      dir: file('bundle'),
      runtime: aws.CUSTOM_RUNTIME
    })
    assert.deepEqual(custom.requiresLayer, ['ffmpeg', 'ffprobe', 'node'])
    const boot = unzipSync(fs.readFileSync(custom.filename)).bootstrap
    assert.ok(Buffer.from(boot).toString('utf8').includes('HFZ_CUSTOM_RUNTIME'))
    const check =
      'import {handler} from "./index.mjs"; try{await handler({});process.exitCode=2}catch(e){if(!e.message.includes("Invalid worker"))throw e}'
    execFileSync(process.execPath, ['--input-type=module', '-e', check], { cwd: temp, timeout: 10000 })
    console.log(
      'OK two real Lambda ZIPs, ELF validation, bundled Node handler and custom runtime bootstrap'
    )
    if (process.platform === 'linux' && process.arch === 'x64') {
      fs.mkdirSync(file('bin'))
      fs.writeFileSync(file('bin/hfz'), files['bin/hfz'], { mode: 0o700 })
      const scene = await compile(project, 10, 0.1)
      const list = []
      for await (const buf of scene.stream()) list.push(buf)
      const bytes = Buffer.concat(list)
      const event = {
        schema: 'hfzero-worker/1',
        op: 'still',
        id: randomUUID(),
        width: 64,
        height: 36,
        count: 1,
        fps: 10,
        index: 0,
        sha256: createHash('sha256').update(bytes).digest('hex')
      }
      const received = []
      const server = http.createServer(async (req, res) => {
        if (!req.headers.authorization?.startsWith('AWS4-HMAC-SHA256 ')) {
          res.writeHead(403)
          res.end()
          return
        }
        if (req.method === 'HEAD') {
          res.writeHead(404)
          res.end()
          return
        }
        if (req.method === 'GET' && req.url.includes('program-0.hfz')) {
          res.setHeader('Content-Length', bytes.length)
          res.end(bytes)
          return
        }
        if (req.method === 'PUT' && req.url.includes('result.png')) {
          const chunks = []
          for await (const b of req) chunks.push(b)
          received.push(Buffer.concat(chunks))
          res.end()
          return
        }
        res.writeHead(400)
        res.end()
      })
      server.listen(0, '127.0.0.1')
      await once(server, 'listening')
      try {
        const env = {
          PATH: process.env.PATH,
          HOME: temp,
          HFZ_BUCKET: 'hfz-test',
          LAMBDA_TASK_ROOT: temp,
          AWS_REGION: 'us-east-1',
          AWS_EC2_METADATA_DISABLED: 'true',
          AWS_ACCESS_KEY_ID: 'HFZLOCAL',
          AWS_SECRET_ACCESS_KEY: randomBytes(32).toString('hex'),
          AWS_ENDPOINT_URL_S3: 'http://127.0.0.1:' + server.address().port,
          AWS_REQUEST_CHECKSUM_CALCULATION: 'WHEN_REQUIRED'
        }
        const code = 'import {handler} from "./index.mjs"; await handler(' + JSON.stringify(event) + ')'
        const child = spawn(process.execPath, ['--input-type=module', '-e', code], {
          cwd: temp,
          env,
          timeout: 25000,
          stdio: ['ignore', 'ignore', 'pipe']
        })
        let logs = ''
        child.stderr.on('data', (s) => (logs = (logs + s).slice(-900)))
        const [status] = await once(child, 'close')
        assert.equal(status, 0, logs)
        assert.ok(received[0].subarray(0, 8).equals(Buffer.from('89504e470d0a1a0a', 'hex')))
        console.log('OK packaged handler on Linux, local signed S3 requests and native Rattle PNG')
      } finally {
        server.close()
      }
    }
  }
} finally {
  fs.rmSync(temp, { recursive: true, force: true })
}

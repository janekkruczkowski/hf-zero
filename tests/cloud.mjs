import assert from 'node:assert/strict'
import fs from 'node:fs'
import http from 'node:http'
import path from 'node:path'
import { once } from 'node:events'
import { tmpdir } from 'node:os'
import { execFileSync } from 'node:child_process'
import { randomUUID, randomBytes, createHash } from 'node:crypto'
import {
  startEmulator,
  s3Store,
  gcsStore,
  fileStore,
  keyFor,
  getRenderProgress,
  deleteRender,
  cancelRender,
  renderMediaOnCloudRun,
  renderMediaOnLambda,
  renderStillOnLambda,
  renderStillOnCloudRun,
  deploy,
  lambdaPolicy,
  estimateCost
} from '../cloud/index.mjs'
import { lambdaRuntime } from '../cloud/providers.mjs'
import { probe } from '../src/media.mjs'
import { compile } from '../src/compile.mjs'
import { render } from '../src/jobs.mjs'
const temp = fs.mkdtempSync(path.join(tmpdir(), 'hfz-cloud-test-')),
  file = (n) => path.join(temp, n)
const engine = process.env.HFZ_ENGINE ?? path.resolve('build/hfz-portable'),
  input = file('index.html')
const store = fileStore(file('objects'))
const config = {
  region: 'us-east-1',
  bucket: 'hfz-fixtures',
  image: 'test.invalid/hfz:latest',
  name: 'hfz-worker'
}
const identity = randomBytes(32).toString('hex')
execFileSync('ffmpeg', [
  '-v',
  'error',
  '-f',
  'lavfi',
  '-i',
  'sine=frequency=550:duration=2',
  file('tone.wav')
])
fs.writeFileSync(
  input,
  '<main data-composition-id="cloud" data-width="160" data-height="90" data-no-timeline data-duration="2" data-fps="24" style="background:#122333"><div id="bar" style="background:red;width:32px"></div><audio src="tone.wav" data-duration="2"></audio><script>window.onFrame=({frame})=>document.querySelector("#bar").x=frame*2</script></main>'
)
const decoded = (path) =>
  execFileSync('ffmpeg', ['-v', 'error', '-i', path, '-an', '-pix_fmt', 'rgba', '-f', 'rawvideo', '-'], {
    maxBuffer: 8 << 20
  })
try {
  const aws = await deploy({
    ...config,
    provider: 'lambda',
    role: 'arn:aws:iam::000000000000:role/hfz-worker'
  })
  const google = await deploy({
    ...config,
    provider: 'cloudrun',
    region: 'us-central1',
    projectId: 'hfz-test',
    serviceAccount: 'hfz@example.invalid'
  })
  assert.equal(aws.body.Architectures[0], 'x86_64')
  assert.equal(aws.dryRun, true)
  assert.equal(google.body.template.containers[0].ports[0].containerPort, 8080)
  assert.ok(lambdaPolicy(config.bucket).Statement[0].Resource.endsWith('/hfzero/*'))
  assert.equal(estimateCost({ seconds: 10, memoryGiB: 2, workers: 4, prices: { gbSecond: 0.01 } }), 0.8)
  const key = keyFor(randomUUID(), 'input.hfz')
  const s3 = await s3Store({
    ...config,
    credentials: { accessKeyId: 'HFZLOCAL', secretAccessKey: identity }
  })
  const signed = new URL(await s3.sign(key, 'PUT', 120))
  assert.equal(signed.searchParams.get('X-Amz-Expires'), '120')
  assert.equal(signed.searchParams.get('X-Amz-Algorithm'), 'AWS4-HMAC-SHA256')
  assert.ok(signed.searchParams.has('X-Amz-Signature'))
  const requests = []
  const gcs = await gcsStore({
    ...config,
    client: {
      bucket: (b) => ({
        file: (name) => ({
          getSignedUrl: async (cfg) => {
            requests.push({ b, name, cfg })
            return ['https://storage.invalid/upload']
          }
        })
      })
    }
  })
  await gcs.sign(key, 'PUT')
  assert.equal(requests[0].cfg.version, 'v4')
  assert.equal(requests[0].cfg.action, 'write')
  console.log(
    'OK deploy dry runs, least-privilege object prefix, SDK SigV4 URL and GCS signed request parameters'
  )
  await render(input, 'render', file('local.mp4'), { fps: 24, audioEngine: engine }, engine)
  const direct = decoded(file('local.mp4'))
  for (const provider of ['lambda', 'cloudrun']) {
    const mock = await startEmulator({ provider, store, engine })
    try {
      const send = provider === 'lambda' ? renderMediaOnLambda : renderMediaOnCloudRun
      const still = provider === 'lambda' ? renderStillOnLambda : renderStillOnCloudRun
      const output = file(provider + '.mp4'),
        steps = []
      const handle = await send({
        ...mock,
        input,
        output,
        framesPerChunk: 12,
        concurrency: 2,
        onProgress: (r) => steps.push(r.progress)
      })
      const job = await handle.done
      assert.equal(job.status, 'completed', job.error)
      assert.ok(steps.every((n, i) => !i || n >= steps[i - 1]))
      assert.equal(steps.at(-1), 1)
      assert.equal(job.completedChunks, 4)
      assert.equal((await getRenderProgress(handle)).outputFile, job.outputFile)
      const info = probe(output)
      assert.equal(+info.streams[0].nb_frames, 48)
      assert.ok(info.streams.some((x) => x.codec_type === 'audio'))
      const raw = decoded(output)
      assert.equal(raw.length, direct.length)
      for (let i = 0; i < 48; i++) {
        const offset = i * 160 * 90 * 4 + 160 * 24 * 4
        assert.ok(raw[offset + (i * 2 + 7) * 4] > 190)
        assert.ok(raw[offset + (i * 2 + 35) * 4] < 80)
      }
      assert.equal(
        createHash('sha256').update(raw).digest('hex'),
        createHash('sha256').update(direct).digest('hex')
      )
      const shot = await still({ ...mock, input, frame: 17, output: file(provider + '.png') })
      assert.equal((await shot.done).status, 'completed')
      assert.equal(fs.readFileSync(file(provider + '.png')).readUInt32BE(), 0x89504e47)
      const aborted = await send({ ...mock, input, framesPerChunk: 2, concurrency: 1 })
      const cancelled = await cancelRender(aborted)
      assert.equal(cancelled.cancelled, true)
      await deleteRender(handle)
      assert.equal(await store.has(job.outputFile), false)
      await assert.rejects(getRenderProgress(handle))
      console.log(
        'OK ' +
          provider +
          ' HTTP emulator, 4 workers/chunks, 48 decoded frames equal to direct render, audio, PNG, cancellation and deletion'
      )
    } finally {
      await mock.close()
    }
  }
  const c = await compile(input, 24, 0.3),
    parts = []
  for await (const p of c.stream()) parts.push(p)
  const program = Buffer.concat(parts)
  const id = randomUUID()
  await store.put(keyFor(id, 'program-0.hfz'), program)
  const msg = {
    schema: 'hfzero-worker/1',
    op: 'still',
    id,
    index: 0,
    width: c.width,
    height: c.height,
    fps: 24,
    count: 1,
    sha256: createHash('sha256').update(program).digest('hex')
  }
  const posted = []
  let serial = 0
  const api = http.createServer(async (req, res) => {
    if (req.url.endsWith('/next')) {
      res.setHeader('lambda-runtime-aws-request-id', String(++serial))
      res.end(JSON.stringify(serial === 1 ? msg : { op: 'bad' }))
    } else {
      let body = ''
      for await (const data of req) body += data
      posted.push({
        route: req.url,
        data: JSON.parse(body),
        header: req.headers['lambda-runtime-function-error-type']
      })
      res.writeHead(202)
      res.end()
    }
  })
  api.listen(0, '127.0.0.1')
  await once(api, 'listening')
  try {
    await lambdaRuntime({ store, limit: 2, api: '127.0.0.1:' + api.address().port, engine })
    assert.match(posted[0].route, /1\/response$/)
    assert.match(posted[1].route, /2\/error$/)
    assert.equal(posted[1].header, 'HFZWorkerError')
    console.log('OK Lambda runtime poll, response and handled error')
  } finally {
    api.close()
  }
} finally {
  fs.rmSync(temp, { recursive: true, force: true })
}

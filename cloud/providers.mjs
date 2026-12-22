import { createServer } from 'node:http'
import { once } from 'node:events'
import { randomBytes } from 'node:crypto'
import { worker } from './worker.mjs'
import { objectStore } from './storage.mjs'

export async function providerInvocation(opts) {
  if (opts.invoke) return opts.invoke
  if (opts.provider === 'local') return (event, signal) => worker(event, { ...opts, signal })
  if (opts.provider === 'lambda') {
    const { LambdaClient, InvokeCommand } = await import('@aws-sdk/client-lambda')
    if (!opts.functionName) throw Error('Lambda functionName required')
    const sdk =
      opts.lambdaClient ??
      new LambdaClient({
        region: opts.region,
        endpoint: opts.lambdaEndpoint,
        credentials: opts.credentials,
        maxAttempts: 1
      })
    return async (event, signal) => {
      const result = await sdk.send(
        new InvokeCommand({
          FunctionName: opts.functionName,
          InvocationType: 'RequestResponse',
          Payload: Buffer.from(JSON.stringify(event))
        }),
        { abortSignal: signal }
      )
      const data = JSON.parse(Buffer.from(result.Payload ?? []).toString('utf8'))
      if (result.FunctionError || result.StatusCode !== 200)
        throw Error(data.errorMessage || 'Lambda invocation failed')
      return data
    }
  }
  if (opts.provider === 'cloudrun') {
    const url = new URL(opts.serviceUrl)
    if (url.protocol !== 'https:' && !(opts.emulator && url.hostname === '127.0.0.1'))
      throw Error('Expected HTTPS Cloud Run service')
    const target = new URL('/invoke', url)
    let auth
    if (!opts.emulator) {
      const { GoogleAuth } = await import('google-auth-library')
      auth = await (opts.auth ?? new GoogleAuth()).getIdTokenClient(url.origin)
    }
    return async (event, signal) => {
      const headers = new Headers(
        auth ? await auth.getRequestHeaders(target) : { authorization: 'Bearer ' + opts.emulator.token }
      )
      headers.set('content-type', 'application/json')
      const response = await fetch(target, {
        method: 'POST',
        headers,
        signal,
        redirect: 'error',
        body: JSON.stringify(event)
      })
      if (!response.ok)
        throw Error(
          'Cloud Run invocation failed, status ' +
            response.status +
            ': ' +
            (await response.text()).slice(-280)
        )
      return response.json()
    }
  }
  throw Error('Unknown render provider')
}
// Generate a reviewable deployment request. Image upload and account changes
// happen only when the caller makes a separate explicit apply request.
export function deploymentRequest(opts) {
  if (!opts.image || !opts.name || !opts.region || !opts.bucket)
    throw Error('Image, name, region and bucket required')
  if (!/^[a-z][a-z0-9-]{0,60}$/.test(opts.name)) throw Error('Invalid service name')
  const env = { HFZ_BUCKET: opts.bucket, HFZ_PROVIDER: opts.provider }
  if (opts.provider === 'lambda') {
    if (!opts.role) throw Error('Execution role required')
    if (opts.architecture && !['x86_64', 'arm64'].includes(opts.architecture))
      throw Error('Unsupported Lambda architecture')
    return {
      FunctionName: opts.name,
      Role: opts.role,
      PackageType: 'Image',
      Code: { ImageUri: opts.image },
      Architectures: [opts.architecture ?? 'x86_64'],
      Timeout: opts.timeout ?? 600,
      MemorySize: opts.memory ?? 4096,
      EphemeralStorage: { Size: opts.scratch ?? 4096 },
      Environment: { Variables: env }
    }
  }
  if (opts.provider === 'cloudrun') {
    if (!opts.projectId || !opts.serviceAccount) throw Error('Project and service account required')
    const name = 'projects/' + opts.projectId + '/locations/' + opts.region + '/services/' + opts.name
    return {
      name,
      ingress: 'INGRESS_TRAFFIC_ALL',
      template: {
        serviceAccount: opts.serviceAccount,
        timeout: (opts.timeout ?? 600) + 's',
        maxInstanceRequestConcurrency: 1,
        scaling: { minInstanceCount: 0, maxInstanceCount: opts.maxInstances ?? 4 },
        containers: [
          {
            image: opts.image,
            ports: [{ containerPort: 8080 }],
            resources: { limits: { cpu: String(opts.cpu ?? 2), memory: opts.memory ?? '4Gi' } },
            env: Object.entries(env).map(([name, value]) => ({ name, value }))
          }
        ]
      }
    }
  }
  throw Error('Unknown provider')
}
export function lambdaPolicy(bucket) {
  if (!/^[a-z0-9][a-z0-9.-]{1,61}[a-z0-9]$/.test(bucket)) throw Error('Invalid bucket name')
  return {
    Version: '2012-10-17',
    Statement: [
      {
        Effect: 'Allow',
        Action: ['s3:GetObject', 's3:PutObject', 's3:DeleteObject'],
        Resource: 'arn:aws:s3:::' + bucket + '/hfzero/*'
      },
      {
        Effect: 'Allow',
        Action: ['s3:ListBucket'],
        Resource: 'arn:aws:s3:::' + bucket,
        Condition: { StringLike: { 's3:prefix': ['hfzero/*'] } }
      },
      {
        Effect: 'Allow',
        Action: ['logs:CreateLogStream', 'logs:PutLogEvents'],
        Resource: 'arn:aws:logs:*:*:log-group:/aws/lambda/hfz-*:*'
      }
    ]
  }
}
export async function deploy(opts) {
  const body = deploymentRequest(opts)
  if (opts.apply !== true) return { dryRun: true, body }
  if (opts.provider === 'lambda') {
    const { LambdaClient, CreateFunctionCommand } = await import('@aws-sdk/client-lambda')
    const client = opts.lambdaClient ?? new LambdaClient({ region: opts.region })
    return client.send(new CreateFunctionCommand(body))
  }
  const { GoogleAuth } = await import('google-auth-library')
  const client = await (
    opts.auth ?? new GoogleAuth({ scopes: ['https://www.googleapis.com/auth/cloud-platform'] })
  ).getClient()
  const url =
    'https://run.googleapis.com/v2/projects/' +
    encodeURIComponent(opts.projectId) +
    '/locations/' +
    encodeURIComponent(opts.region) +
    '/services?serviceId=' +
    encodeURIComponent(opts.name)
  return (await client.request({ url, method: 'POST', data: body })).data
}
export async function serveWorker({
  store,
  port = 0,
  host = '127.0.0.1',
  engine,
  token,
  lambdaEmulator = false,
  otlp
}) {
  // On Cloud Run IAM validates the caller at the service edge. Never enable
  // unauthenticated invocations. The local emulator uses a private bearer.
  const server = createServer(async (req, res) => {
    const lambda = lambdaEmulator && /^\/2015-03-31\/functions\/[^/]+\/invocations$/.test(req.url)
    function send(code, obj) {
      res.writeHead(code, { 'Content-Type': 'application/json' })
      res.end(JSON.stringify(obj))
    }
    if (req.method === 'GET' && req.url === '/healthz') return send(200, { ready: true })
    if (req.method !== 'POST' || (req.url !== '/invoke' && !lambda))
      return send(404, { error: 'Unknown endpoint' })
    if (
      lambda
        ? !req.headers.authorization?.startsWith('AWS4-HMAC-SHA256 ')
        : token && req.headers.authorization !== 'Bearer ' + token
    )
      return send(403, { error: 'Authentication required' })
    const controller = new AbortController()
    res.on('close', () => {
      if (!res.writableEnded) controller.abort()
    })
    try {
      const data = []
      let length = 0
      for await (const block of req) {
        length += block.length
        if (length > 2097152) throw Error('Request too large')
        data.push(block)
      }
      const result = await worker(JSON.parse(Buffer.concat(data).toString('utf8')), {
        store,
        signal: controller.signal,
        engine,
        otlp
      })
      send(200, result)
    } catch (error) {
      if (res.destroyed) return
      if (lambda) res.setHeader('X-Amz-Function-Error', 'Handled')
      send(lambda ? 200 : 400, { errorMessage: error.message })
    }
  })
  server.listen(port, host)
  await once(server, 'listening')
  return server
}
export async function startEmulator({ provider, store, engine }) {
  if (!['cloudrun', 'lambda'].includes(provider)) throw Error('Unknown emulator')
  const token = randomBytes(24).toString('hex')
  const server = await serveWorker({ store, engine, token, lambdaEmulator: provider === 'lambda' })
  const endpoint = 'http://127.0.0.1:' + server.address().port
  const connection =
    provider === 'lambda'
      ? {
          lambdaEndpoint: endpoint,
          region: 'us-east-1',
          functionName: 'hfz-test',
          credentials: { accessKeyId: 'HFZLOCAL', secretAccessKey: token }
        }
      : { serviceUrl: endpoint, emulator: { token } }
  return {
    provider,
    store,
    engine,
    ...connection,
    close: () =>
      new Promise((resolve) => {
        server.close(resolve)
        server.closeIdleConnections()
      })
  }
}
export async function lambdaRuntime({
  api = process.env.AWS_LAMBDA_RUNTIME_API,
  store,
  engine,
  limit = Infinity,
  otlp
} = {}) {
  if (!api) throw Error('Missing Lambda runtime API')
  const url = 'http://' + api + '/2018-06-01/runtime/invocation/'
  for (let i = 0; i < limit; i++) {
    const response = await fetch(url + 'next', { signal: AbortSignal.timeout(900000) })
    if (!response.ok) throw Error('Runtime API unavailable')
    const id = response.headers.get('lambda-runtime-aws-request-id')
    if (!id) throw Error('Missing Lambda invocation id')
    const deadline = Number(response.headers.get('lambda-runtime-deadline-ms'))
    let path = 'response',
      payload
    try {
      const signal = deadline
        ? AbortSignal.timeout(Math.max(1, deadline - Date.now() - 1000))
        : undefined
      payload = await worker(await response.json(), { store, engine, signal, otlp })
    } catch (e) {
      payload = { errorMessage: e.message, errorType: 'HFZWorkerError' }
      path = 'error'
    }
    const sent = await fetch(url + encodeURIComponent(id) + '/' + path, {
      method: 'POST',
      body: JSON.stringify(payload),
      headers: {
        'content-type': 'application/json',
        ...(path === 'error' ? { 'Lambda-Runtime-Function-Error-Type': 'HFZWorkerError' } : {})
      }
    })
    if (!sent.ok) throw Error('Failed to submit Lambda response')
  }
}
export async function runCloudWorker() {
  const provider = process.env.HFZ_PROVIDER
  const store = await objectStore({
    provider,
    bucket: process.env.HFZ_BUCKET,
    region: process.env.AWS_REGION,
    projectId: process.env.GOOGLE_CLOUD_PROJECT
  })
  const otlp = process.env.OTEL_EXPORTER_OTLP_TRACES_ENDPOINT
    ? { url: process.env.OTEL_EXPORTER_OTLP_TRACES_ENDPOINT }
    : null
  if (provider === 'lambda') return lambdaRuntime({ store, otlp })
  if (provider === 'cloudrun')
    return serveWorker({
      store,
      host: '0.0.0.0',
      port: Number(process.env.PORT || 8080),
      token: process.env.HFZ_WORKER_TOKEN,
      otlp
    })
  throw Error('Set HFZ_PROVIDER to lambda or cloudrun')
}

import { createServer } from 'node:http'
import { createHmac, randomBytes, randomUUID, timingSafeEqual } from 'node:crypto'
import { once } from 'node:events'
import { pipeline } from 'node:stream/promises'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { JobQueue, ended } from './queue.mjs'
import { Metrics, trace, webhook } from './telemetry.mjs'
import { isolated, validatePackage, sanitizeRender } from './isolation.mjs'
const match = (a, b) => {
  const left = Buffer.from(String(a)),
    right = Buffer.from(String(b))
  return left.length === right.length && timingSafeEqual(left, right)
}
const fail = (status, message) => {
  throw Object.assign(Error(message), { status })
}
async function body(req, limit = 65536) {
  if (+req.headers['content-length'] > limit) fail(413, 'Body too large')
  let n = 0
  const parts = []
  for await (const bytes of req) {
    n += bytes.length
    if (n > limit) fail(413, 'Body too large')
    parts.push(bytes)
  }
  return n ? JSON.parse(Buffer.concat(parts).toString('utf8')) : {}
}
export async function serve({
  port = 4174,
  host = '127.0.0.1',
  token = process.env.HFZ_SERVER_TOKEN,
  capacity = 8,
  concurrency = 1,
  image = 'hfzero:local',
  timeout = 180000,
  ttl = 900,
  otlp,
  notify,
  log
} = {}) {
  if (typeof token !== 'string' || token.length < 32)
    throw Error('Set HFZ_SERVER_TOKEN to a random API token of 32 or more characters')
  if (!Number.isInteger(ttl) || ttl < 1 || ttl > 86400)
    throw Error('TTL must be between one second and one day')
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hfz-service-'))
  const dataDir = (id) => path.join(dir, id)
  const metrics = new Metrics(),
    slots = new Map(),
    webhooks = new Map()
  const key = randomBytes(32)
  function sign(method, route, expires) {
    return createHmac('sha256', key)
      .update(method + '\n' + route + '\n' + expires)
      .digest('base64url')
  }
  function urlFor(method, route, expires) {
    return route + '?expires=' + expires + '&sig=' + sign(method, route, expires)
  }
  function authorize(req, url) {
    const expires = Number(url.searchParams.get('expires'))
    if (
      !Number.isSafeInteger(expires) ||
      expires <= Date.now() ||
      !match(url.searchParams.get('sig'), sign(req.method, url.pathname, expires))
    )
      fail(403, 'Invalid or expired URL')
  }
  const queue = new JobQueue(
    async (data, { id, signal, progress }) => {
      const pack = JSON.parse(fs.readFileSync(dataDir(data.slot), 'utf8'))
      return trace('isolated', otlp, () =>
        isolated(pack, data.request, dataDir(id), { signal, progress, image, timeout })
      )
    },
    {
      capacity,
      concurrency,
      retention: capacity * 3,
      dispose(id) {
        fs.rmSync(dataDir(id), { force: true })
        webhooks.delete(id)
      }
    }
  )
  queue.on('change', (job) => {
    if (!ended(job.status)) return
    const seconds = (job.finished - (job.started ?? job.created)) / 1000
    metrics.observe(job.status, seconds, job.result?.count ?? 0)
    if (log)
      fs.appendFileSync(
        log,
        JSON.stringify({ id: job.id, status: job.status, seconds, bytes: job.result?.bytes }) + '\n',
        { mode: 0o600 }
      )
    if (notify && job.status !== 'cancelled')
      webhook(notify.url, { id: job.id, status: job.status, result: job.result }, notify)
        .then((delivery) => webhooks.set(job.id, delivery))
        .catch(() => webhooks.set(job.id, { ok: false }))
  })
  function cleanup() {
    const now = Date.now()
    for (const job of queue.list())
      if (ended(job.status) && job.finished < now - ttl * 1000) queue.remove(job.id)
    const used = new Set([...queue.jobs.values()].map((job) => job.data.slot))
    for (const [id, slot] of slots)
      if (slot.expires <= now && !used.has(id)) {
        fs.rmSync(dataDir(id), { force: true })
        slots.delete(id)
      }
  }
  const timer = setInterval(cleanup, Math.min(30000, ttl * 1000))
  timer.unref()
  const server = createServer(async (req, res) => {
    res.setHeader('Cache-Control', 'no-store')
    res.setHeader('X-Content-Type-Options', 'nosniff')
    const send = (code, value, type = 'application/json') => {
      res.writeHead(code, { 'Content-Type': type })
      res.end(type === 'application/json' ? JSON.stringify(value) : value)
    }
    try {
      const url = new URL(req.url, 'http://localhost'),
        route = url.pathname,
        method = req.method
      if (route === '/healthz' && method === 'GET') return send(200, { status: 'ok' })
      const signed = route.match(/^\/v1\/(upload|download)\/([0-9a-f-]{36})$/)
      if (signed) {
        authorize(req, url)
        const [, op, id] = signed
        if (op === 'upload' && method === 'PUT') {
          const slot = slots.get(id)
          if (!slot || slot.expires <= Date.now()) fail(404, 'Unknown upload')
          if (slot.busy || slot.ready) fail(409, 'Upload already used')
          slot.busy = true
          try {
            const data = await body(req, 135 * 1024 * 1024)
            const bytes = validatePackage(data)
            fs.writeFileSync(dataDir(id), JSON.stringify(data), { flag: 'wx', mode: 0o600 })
            slot.ready = true
            return send(201, { id, bytes })
          } finally {
            slot.busy = false
          }
        }
        if (op === 'download' && method === 'GET') {
          const job = queue.get(id)
          if (!job.result) fail(409, 'Not ready')
          res.writeHead(200, {
            'Content-Type': 'application/octet-stream',
            'Content-Disposition': 'attachment; filename="output.' + job.result.ext + '"',
            'Content-Length': job.result.bytes
          })
          await pipeline(fs.createReadStream(dataDir(id)), res)
          return
        }
        fail(405, 'Wrong method')
      }
      if (!match(req.headers.authorization, 'Bearer ' + token)) fail(401, 'Authentication required')
      if (method === 'GET' && route === '/metrics')
        return send(
          200,
          metrics.prometheus({
            running: queue.active.size,
            queued: queue.list().filter((j) => j.status === 'queued').length
          }),
          'text/plain; version=0.0.4'
        )
      if (method === 'GET' && route === '/metrics/cloudwatch') return send(200, metrics.cloudwatch())
      if (method === 'POST' && route === '/v1/uploads') {
        cleanup()
        if (slots.size >= capacity * 4) fail(429, 'Too many outstanding uploads')
        const id = randomUUID(),
          expires = Date.now() + ttl * 1000
        slots.set(id, { expires })
        return send(201, { id, expires, url: urlFor('PUT', '/v1/upload/' + id, expires) })
      }
      if (route === '/v1/jobs' && method === 'POST') {
        const data = await body(req)
        const slot = slots.get(data.uploadId)
        if (!slot?.ready || slot.expires <= Date.now()) fail(400, 'Upload required')
        const request = sanitizeRender(data)
        const job = queue.add(
          { slot: data.uploadId, request },
          request.mode,
          req.headers['idempotency-key']
        )
        return send(202, job)
      }
      if (route === '/v1/jobs' && method === 'GET') return send(200, queue.list())
      const item = route.match(/^\/v1\/jobs\/([a-f0-9-]{36})(?:\/(cancel|retry|artifact))?$/)
      if (item) {
        const [, id, action] = item
        if (!action && method === 'GET')
          return send(200, { ...queue.get(id), webhook: webhooks.get(id) })
        if (!action && method === 'DELETE') {
          queue.remove(id)
          return send(200, { removed: true })
        }
        if (method === 'POST' && action === 'cancel') return send(200, queue.cancel(id))
        if (method === 'POST' && action === 'retry') return send(202, queue.retry(id))
        if (method === 'GET' && action === 'artifact') {
          const job = queue.get(id)
          if (job.status !== 'completed') fail(409, 'Not ready')
          const expires = Math.min(Date.now() + 300000, job.finished + ttl * 1000)
          return send(200, { expires, url: urlFor('GET', '/v1/download/' + id, expires), ...job.result })
        }
      }
      fail(404, 'Unknown endpoint')
    } catch (e) {
      if (!res.headersSent)
        send(e.status || 400, {
          error: e.status || e instanceof SyntaxError ? e.message : 'Invalid render request'
        })
    }
  })
  server.requestTimeout = 120000
  server.headersTimeout = 15000
  server.once('close', async () => {
    clearInterval(timer)
    await queue.close()
    fs.rmSync(dir, { recursive: true, force: true })
  })
  server.listen(port, host)
  await once(server, 'listening')
  return server
}

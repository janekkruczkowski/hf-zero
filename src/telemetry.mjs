import { randomBytes, createHmac, timingSafeEqual } from 'node:crypto'
import { appendFileSync } from 'node:fs'
import { setTimeout as delay } from 'node:timers/promises'
const nanos = () => String(BigInt(Date.now()) * 1000000n)
const hex = (n) => randomBytes(n).toString('hex')
const attributes = (meta) =>
  ['count', 'width', 'height', 'fps', 'cacheHits', 'bytes']
    .filter((k) => Number.isFinite(meta?.[k]))
    .map((key) => ({ key: 'hfz.' + key, value: { doubleValue: meta[key] } }))
function endpoint(url) {
  const target = new URL(url)
  if (
    target.protocol !== 'https:' &&
    !(target.protocol === 'http:' && ['127.0.0.1', 'localhost', '[::1]'].includes(target.hostname))
  )
    throw Error('Use HTTPS or a loopback telemetry endpoint')
  if (target.username || target.password) throw Error('Do not put credentials in an endpoint URL')
  return target.href
}
async function send(url, body, headers, timeout) {
  const result = await fetch(endpoint(url), {
    method: 'POST',
    body,
    redirect: 'error',
    headers: { 'Content-Type': 'application/json', ...headers },
    signal: AbortSignal.timeout(timeout)
  })
  await result.body?.cancel()
  if (!result.ok) throw Error('Delivery failed with HTTP ' + result.status)
}
export const WEBHOOK_SIGNATURE_HEADER = 'X-HFZ-Signature'
const rawBody = (x) => (Buffer.isBuffer(x) || typeof x === 'string' ? x : JSON.stringify(x))
export function createWebhookSignature(body, secret, timestamp) {
  if (!secret || !Number.isSafeInteger(Number(timestamp)))
    throw Error('A webhook secret and integer timestamp are required')
  return (
    'sha256=' +
    createHmac('sha256', secret)
      .update(String(timestamp) + '.')
      .update(rawBody(body))
      .digest('hex')
  )
}
export function signWebhook(
  body,
  secret,
  { id = hex(16), timestamp = Math.floor(Date.now() / 1000) } = {}
) {
  return {
    'X-HFZ-Event': id,
    'X-HFZ-Time': String(timestamp),
    [WEBHOOK_SIGNATURE_HEADER]: createWebhookSignature(body, secret, timestamp)
  }
}
export function verifyWebhook(
  body,
  headers,
  secret,
  { now = Math.floor(Date.now() / 1000), tolerance = 300 } = {}
) {
  const value = (k) => headers?.get?.(k) ?? headers?.[k] ?? headers?.[k.toLowerCase()]
  const stamp = value('X-HFZ-Time'),
    signature = value(WEBHOOK_SIGNATURE_HEADER)
  if (
    !secret ||
    !Number.isSafeInteger(now) ||
    !Number.isFinite(tolerance) ||
    tolerance < 0 ||
    !/^\d{1,15}$/.test(stamp) ||
    Math.abs(now - Number(stamp)) > tolerance ||
    !/^sha256=[a-f0-9]{64}$/.test(signature)
  )
    return false
  return timingSafeEqual(
    Buffer.from(signature),
    Buffer.from(createWebhookSignature(body, secret, stamp))
  )
}
export async function webhook(url, event, { secret, attempts = 3, backoff = 200, timeout = 5000 } = {}) {
  if (!secret) throw Error('A webhook signing secret is required')
  if (
    !Number.isInteger(attempts) ||
    attempts < 1 ||
    attempts > 10 ||
    !Number.isSafeInteger(backoff) ||
    backoff < 0 ||
    backoff > 60000
  )
    throw Error('Invalid webhook retry policy')
  const body = JSON.stringify(event),
    id = hex(16)
  for (let attempt = 1; attempt <= attempts; attempt++) {
    try {
      await send(url, body, signWebhook(body, secret, { id }), timeout)
      return { ok: true, attempts: attempt }
    } catch (error) {
      if (attempt === attempts) return { ok: false, attempts: attempt, error: error.message }
      await delay(backoff * 2 ** (attempt - 1))
    }
  }
}
export class Metrics {
  constructor() {
    this.total = { completed: 0, failed: 0, cancelled: 0 }
    this.frames = 0
    this.seconds = 0
    this.buckets = [0.1, 0.5, 1, 2, 5, 15, 60, 300, 900, Infinity].map((le) => ({ le, n: 0 }))
  }
  observe(status, seconds, frames = 0) {
    if (!Object.hasOwn(this.total, status) || seconds < 0 || !Number.isFinite(seconds))
      throw Error('Invalid render observation')
    this.total[status]++
    this.seconds += seconds
    this.frames += frames
    for (const box of this.buckets) if (seconds <= box.le) box.n++
  }
  prometheus({ running = 0, queued = 0 } = {}) {
    return [
      '# TYPE hfz_render_jobs_total counter',
      ...Object.entries(this.total).map(
        ([status, v]) => 'hfz_render_jobs_total{status="' + status + '"} ' + v
      ),
      '# TYPE hfz_render_frames_total counter',
      'hfz_render_frames_total ' + this.frames,
      '# TYPE hfz_render_seconds histogram',
      ...this.buckets.map(
        ({ le, n }) => 'hfz_render_seconds_bucket{le="' + (le === Infinity ? '+Inf' : le) + '"} ' + n
      ),
      'hfz_render_seconds_count ' + this.buckets.at(-1).n,
      'hfz_render_seconds_sum ' + this.seconds,
      '# TYPE hfz_active_jobs gauge',
      'hfz_active_jobs ' + running,
      '# TYPE hfz_queued_jobs gauge',
      'hfz_queued_jobs ' + queued,
      ''
    ].join('\n')
  }
  cloudwatch(namespace = 'HFZero') {
    const values = {
      Completed: this.total.completed,
      Failed: this.total.failed,
      Cancelled: this.total.cancelled,
      RenderedFrames: this.frames,
      RenderSeconds: this.seconds
    }
    const metrics = Object.keys(values).map((Name) => ({
      Name,
      Unit: Name === 'RenderSeconds' ? 'Seconds' : 'Count'
    }))
    return {
      _aws: {
        Timestamp: Date.now(),
        CloudWatchMetrics: [{ Namespace: namespace, Dimensions: [['Service']], Metrics: metrics }]
      },
      Service: 'hf-zero',
      ...values
    }
  }
  async publish(client, namespace = 'HFZero') {
    const { PutMetricDataCommand } = await import('@aws-sdk/client-cloudwatch')
    const data = this.cloudwatch(namespace)
    const MetricData = data._aws.CloudWatchMetrics[0].Metrics.map(({ Name, Unit }) => ({
      MetricName: Name,
      Unit,
      Value: data[Name],
      Dimensions: [{ Name: 'Service', Value: data.Service }]
    }))
    return client.send(new PutMetricDataCommand({ Namespace: namespace, MetricData }))
  }
}
export async function trace(name, config, task) {
  if (!config) return task()
  const settings = typeof config === 'string' ? { file: config } : config
  const span = {
    traceId: settings.traceId ?? hex(16),
    spanId: hex(8),
    name: 'hfz.' + name,
    kind: 1,
    startTimeUnixNano: nanos(),
    ...(settings.parent ? { parentSpanId: settings.parent } : {})
  }
  try {
    const result = await task(span)
    span.attributes = attributes(result)
    span.status = { code: 1 }
    return result
  } catch (error) {
    span.status = { code: 2, message: String(error.code ?? 'render failed') }
    throw error
  } finally {
    span.endTimeUnixNano = nanos()
    const data = {
      resourceSpans: [
        {
          resource: { attributes: [{ key: 'service.name', value: { stringValue: 'hf-zero' } }] },
          scopeSpans: [{ scope: { name: 'hfz' }, spans: [span] }]
        }
      ]
    }
    const body = JSON.stringify(data)
    try {
      if (settings.file) appendFileSync(settings.file, body + '\n', { mode: 0o600 })
      if (settings.url) await send(settings.url, body, settings.headers ?? {}, settings.timeout ?? 3500)
    } catch (error) {
      if (settings.strict && span.status.code === 1) throw error
      settings.onError?.(error)
    }
  }
}

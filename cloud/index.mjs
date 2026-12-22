import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { randomUUID } from 'node:crypto'
import { setTimeout as sleep } from 'node:timers/promises'
import { compile } from '../src/compile.mjs'
import { partitions } from '../src/jobs.mjs'
import { exportAudio } from '../src/audio.mjs'
import { trace, webhook } from '../src/telemetry.mjs'
import { keyFor, objectStore } from './storage.mjs'
import { providerInvocation } from './providers.mjs'
import { hash } from './worker.mjs'
import { unpackSite } from './sites.mjs'
export { deploySite, deleteSite, getSites } from './sites.mjs'
export {
  createWebhookSignature,
  signWebhook,
  verifyWebhook,
  verifyWebhook as verifyCloudrunWebhook,
  webhook as sendWebhook,
  WEBHOOK_SIGNATURE_HEADER
} from '../src/telemetry.mjs'
export { fileStore, s3Store, gcsStore, keyFor } from './storage.mjs'
export { startEmulator, deploy, deploymentRequest, lambdaPolicy } from './providers.mjs'

const active = new Map()
const stateKey = (id) => keyFor(id, 'progress.json')
async function save(store, state) {
  await store.put(stateKey(state.id), Buffer.from(JSON.stringify(state)), 'application/json')
}
async function writeFresh(file, data) {
  await fs.mkdir(path.dirname(path.resolve(file)), { recursive: true })
  await fs.writeFile(file, data, { flag: 'wx' })
}
export function estimateCost({ seconds, workers = 1, cpu = 1, memoryGiB, prices }) {
  const { cpuSecond = 0, gbSecond = 0, request = 0 } = prices ?? {}
  if (
    ![seconds, workers, cpu, memoryGiB, cpuSecond, gbSecond, request].every(
      (x) => Number.isFinite(x) && x >= 0
    )
  )
    throw Error('Non-negative price and resource values required')
  return workers * (seconds * (cpu * cpuSecond + memoryGiB * gbSecond) + request)
}
async function collect(scene) {
  const chunks = []
  let bytes = 0
  for await (const packet of scene.stream()) {
    bytes += packet.length
    if (bytes > 268435456) throw Error('Reduce framesPerChunk. Program exceeds 256 MiB')
    chunks.push(packet)
  }
  return Buffer.concat(chunks)
}
function source(opts) {
  return opts.input ?? opts.entryPoint ?? opts.serveUrl
}
function configuration(options) {
  const input = source(options)
  if (!input && !options.siteId) throw Error('Missing composition source')
  if (input && options.siteId) throw Error('Choose a local input or a site id')
  const concurrency = options.concurrency ?? 3
  const framesPerChunk = options.framesPerChunk ?? options.framesPerLambda ?? 30
  if (!Number.isSafeInteger(concurrency) || concurrency < 1 || concurrency > 32)
    throw Error('Expected 1–32 concurrent workers')
  if (!Number.isSafeInteger(framesPerChunk) || framesPerChunk <= 0) throw Error('Invalid chunk length')
  const retries = options.retries ?? 2
  if (!Number.isSafeInteger(retries) || retries < 0 || retries > 5) throw Error('Invalid retry budget')
  return { input, concurrency, framesPerChunk, retries }
}
export async function startRender(options) {
  const { input: entry, concurrency, framesPerChunk, retries } = configuration(options)
  const provider = options.provider ?? 'local'
  const id = options.renderId ?? randomUUID()
  const store = await objectStore({ ...options, provider })
  if (active.has(id) || (await store.has(stateKey(id))) || (await store.has(keyFor(id, 'site.json'))))
    throw Error('Render id already exists')
  const invoke = await providerInvocation({ ...options, provider, store })
  const controller = new AbortController()
  const signal = options.signal
    ? AbortSignal.any([controller.signal, options.signal])
    : controller.signal
  signal.throwIfAborted()
  const state = {
    id,
    renderId: id,
    provider,
    status: 'queued',
    done: false,
    cancelled: false,
    progress: 0,
    overallProgress: 0,
    completedFrames: 0,
    completedChunks: 0,
    createdAt: Date.now()
  }
  await save(store, state)
  let chain = Promise.resolve()
  function update(values) {
    const next = { ...values }
    chain = chain.then(async () => {
      Object.assign(state, next)
      state.overallProgress = state.progress
      await save(store, state)
      await options.onProgress?.({ ...state })
    })
    return chain
  }
  async function check() {
    signal.throwIfAborted()
    if (await store.has(keyFor(id, 'cancelled'))) {
      controller.abort()
      signal.throwIfAborted()
    }
  }
  async function dispatch(event) {
    for (let attempt = 0; ; attempt++) {
      await check()
      try {
        return await invoke(event, signal)
      } catch (error) {
        if (attempt >= retries || signal.aborted) throw error
        await sleep(120 * 2 ** attempt, undefined, { signal })
      }
    }
  }
  async function work() {
    const temp = await fs.mkdtemp(path.join(os.tmpdir(), 'hfz-coordinator-'))
    const still = options.mode === 'still'
    const opts = {
      ...options,
      props: options.props ?? options.inputProps,
      comp: options.comp ?? options.compositionId ?? options.composition?.id,
      signal,
      alpha: still
    }
    let base
    try {
      await update({ status: 'preparing' })
      const input = entry ?? (await unpackSite(store, options.siteId, options.siteSha256, temp))
      base = await compile(input, opts.fps, null, opts)
      if (options.frameRange) {
        const [a, b] = options.frameRange
        if (![a, b].every(Number.isSafeInteger) || a < 0 || a >= b || b > base.count)
          throw Error('Invalid frame range')
        opts.start = (opts.start ?? 0) + a / base.fps
        opts.end = Math.min((options.start ?? 0) + base.duration, (options.start ?? 0) + b / base.fps)
        await base.close()
        base = await compile(input, opts.fps, null, opts)
      }
      const { width, height, fps } = base
      const count = still ? 1 : base.count
      if (!still && (width % 2 || height % 2)) throw Error('Cloud MP4 requires even dimensions')
      const chunks = partitions(count, framesPerChunk)
      if (chunks.length > 10000) throw Error('Too many cloud chunks')
      const message = { schema: 'hfzero-worker/1', id, width, height, fps }
      await update({ status: 'rendering', count, width, height, fps, totalChunks: chunks.length })
      let audioHash
      if (!still && !options.mute && base.audio.length) {
        const wav = path.join(temp, 'audio.wav')
        await exportAudio(base, wav, { ...opts, rf64: 'auto' })
        const data = await fs.readFile(wav)
        audioHash = hash(data)
        await store.put(keyFor(id, 'audio.wav'), data, 'audio/wav')
      }
      const parts = []
      let cursor = 0,
        rendered = 0,
        finished = 0,
        problem
      async function runner() {
        while (cursor < chunks.length && !problem) {
          const index = cursor++,
            chunk = chunks[index]
          await check()
          const start = (opts.start ?? 0) + chunk.first / fps
          const time = still ? (opts.time ?? (opts.frame ?? 0) / fps) : null
          const scene = await compile(input, fps, time, { ...opts, start, frameCount: chunk.count })
          let data
          try {
            data = await collect(scene)
          } finally {
            await scene.close()
          }
          const program = keyFor(id, 'program-' + index + '.hfz')
          await store.put(program, data)
          const output = await dispatch({
            ...message,
            op: still ? 'still' : 'chunk',
            index,
            count: chunk.count,
            sha256: hash(data)
          })
          if (
            output.count !== chunk.count ||
            output.index !== index ||
            output.key !== keyFor(id, still ? 'result.png' : 'chunk-' + index + '.mkv')
          )
            throw Error('Invalid worker response')
          parts[index] = output
          if (!options.keepPrograms) await store.delete(program)
          rendered += chunk.count
          finished++
          await update({
            completedFrames: rendered,
            completedChunks: finished,
            progress: (0.95 * rendered) / count
          })
        }
      }
      await Promise.all(
        Array.from({ length: Math.min(concurrency, chunks.length) }, () =>
          runner().catch((e) => {
            problem ??= e
          })
        )
      )
      if (problem) throw problem
      await check()
      let result = parts[0]
      if (!still) {
        await update({ status: 'stitching' })
        result = await dispatch({
          ...message,
          op: 'finalize',
          parts: parts.map(({ count, sha256 }) => ({ count, sha256 })),
          audioHash,
          count,
          crf: options.crf ?? 17
        })
      }
      await check()
      const key = keyFor(id, still ? 'result.png' : 'result.mp4')
      if (key !== result.key || result.count !== count) throw Error('Invalid final result')
      if (options.output || options.outputLocation) {
        const bytes = await store.get(key)
        if (hash(bytes) !== result.sha256) throw Error('Output checksum mismatch')
        await writeFresh(options.output ?? options.outputLocation, bytes)
      }
      if (!options.keepChunks && !still) {
        for (const p of parts) await store.delete(p.key)
        if (audioHash) await store.delete(keyFor(id, 'audio.wav'))
      }
      await update({
        status: 'completed',
        progress: 1,
        done: true,
        outputFile: key,
        bytes: result.bytes,
        sha256: result.sha256,
        finishedAt: Date.now()
      })
      return { ...state }
    } finally {
      await base?.close()
      await fs.rm(temp, { recursive: true, force: true })
    }
  }
  const handle = { id, renderId: id, provider, store, controller }
  active.set(id, handle)
  handle.done = (async () => {
    try {
      await trace('cloud.render', options.otlp, work)
    } catch (error) {
      await chain.catch(() => {})
      Object.assign(state, {
        status: signal.aborted ? 'cancelled' : 'failed',
        done: false,
        cancelled: signal.aborted,
        error: signal.aborted ? undefined : error.message,
        finishedAt: Date.now()
      })
      if (signal.aborted) await store.put(keyFor(id, 'cancelled'), Buffer.alloc(0))
      await save(store, state)
      try {
        await options.onProgress?.({ ...state })
      } catch {}
    } finally {
      active.delete(id)
    }
    if (options.webhook && state.status !== 'cancelled') {
      const target = options.webhook
      state.webhook = await webhook(
        target.url,
        { id, status: state.status, outputFile: state.outputFile },
        target
      )
      await save(store, state)
    }
    return { ...state }
  })()
  handle.done.catch(() => {})
  return handle
}
export async function getRenderProgress(options) {
  const id = options.renderId ?? options.id
  const store = options.store ?? active.get(id)?.store ?? (await objectStore(options))
  return JSON.parse((await store.get(stateKey(id))).toString('utf8'))
}
export async function cancelRender(options) {
  const id = options.renderId ?? options.id
  const activeJob = active.get(id)
  const store = options.store ?? activeJob?.store ?? (await objectStore(options))
  const state = await getRenderProgress({ id, store })
  if (['completed', 'cancelled', 'failed'].includes(state.status)) return state
  activeJob?.controller.abort()
  await store.put(keyFor(id, 'cancelled'), Buffer.alloc(0))
  return activeJob?.done ?? { ...state, status: 'cancelling' }
}
export async function deleteRender(options) {
  const id = options.renderId ?? options.id
  const store = options.store ?? active.get(id)?.store ?? (await objectStore(options))
  if (!(await store.has(stateKey(id)))) throw Error('Unknown render')
  if (active.has(id)) await cancelRender({ id, store })
  await store.clear(id)
  return { deleted: true, renderId: id }
}
export async function renderCloud(opts) {
  const job = await startRender(opts),
    result = await job.done
  if (result.status !== 'completed') throw Error(result.error ?? 'Cloud render cancelled')
  return result
}
export const renderMediaOnLambda = (opts) => startRender({ ...opts, provider: 'lambda' })
export const renderStillOnLambda = (opts) => startRender({ ...opts, provider: 'lambda', mode: 'still' })
export const renderMediaOnCloudRun = (opts) => startRender({ ...opts, provider: 'cloudrun' })
export const renderStillOnCloudRun = (opts) =>
  startRender({ ...opts, provider: 'cloudrun', mode: 'still' })
export const renderStillOnCloudrun = renderStillOnCloudRun
export const renderMediaOnCloudrun = renderMediaOnCloudRun
export async function waitForCompletion(
  job,
  { timeout = 900000, interval = 500, signal, onProgress } = {}
) {
  if (!Number.isSafeInteger(timeout) || timeout <= 0 || !Number.isSafeInteger(interval) || interval <= 0)
    throw Error('Invalid polling interval or timeout')
  const until = signal
    ? AbortSignal.any([signal, AbortSignal.timeout(timeout)])
    : AbortSignal.timeout(timeout)
  for (;;) {
    until.throwIfAborted()
    const state = await getRenderProgress(job)
    await onProgress?.(state)
    if (['completed', 'cancelled', 'failed'].includes(state.status)) return state
    await sleep(interval, undefined, { signal: until })
  }
}

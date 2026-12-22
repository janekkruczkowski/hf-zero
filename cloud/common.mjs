import { createHash } from 'node:crypto'
import fs from 'node:fs/promises'
import { partitions, render } from '../src/jobs.mjs'
import { resolveEntry } from '../src/registry.mjs'
import { normalizeFrameRange } from '../sdk/index.mjs'
export { resolveEntry }
export {
  getRenderProgress,
  waitForCompletion,
  cancelRender,
  deleteRender,
  estimateCost,
  estimateCost as estimatePrice,
  signWebhook,
  createWebhookSignature,
  verifyWebhook,
  sendWebhook,
  WEBHOOK_SIGNATURE_HEADER
} from './index.mjs'
export const resolveFrameRange = (range, count) =>
  range == null ? [0, count] : normalizeFrameRange(range, count)
export function splitFrameRange(range, framesPerChunk) {
  const [first, end] = range
  if (!Number.isSafeInteger(first) || first < 0 || !Number.isSafeInteger(end) || end <= first)
    throw Error('Invalid frame range')
  return partitions(end - first, framesPerChunk).map(({ first: start, count }, index) => ({
    index,
    first: first + start,
    count,
    end: first + start + count
  }))
}
export function serviceName(prefix, settings) {
  const fields = Object.keys(settings)
    .sort()
    .map((k) => [k, settings[k]])
  const key = createHash('sha256').update(JSON.stringify(fields)).digest('hex').slice(0, 12)
  return prefix + '-' + key
}
export function positive(n, min, max, field) {
  if (!Number.isInteger(n) || n < min || n > max) throw Error('Invalid ' + field)
  return n
}
export async function readSceneText(input, opts = {}) {
  return fs.readFile(resolveEntry(input, opts).spec.src, 'utf8')
}
export const parseSceneConfig = (input, opts = {}) => render(input, 'inspect', null, opts)
export function forProvider(provider, fn) {
  return (opts) => fn({ ...opts, provider })
}

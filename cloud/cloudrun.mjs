import { deploymentRequest, deploy, startEmulator, serveWorker } from './providers.mjs'
import { deploySite as create, getSites as list, deleteSite as drop } from './sites.mjs'
import { objectStore } from './storage.mjs'
import { forProvider, serviceName, positive } from './common.mjs'
export * from './common.mjs'
export {
  renderMediaOnCloudRun,
  renderStillOnCloudRun,
  renderMediaOnCloudrun,
  renderStillOnCloudrun,
  verifyCloudrunWebhook,
  getRenderProgress as fetchCloudRunProgress
} from './index.mjs'
export { fileStore, gcsStore } from './storage.mjs'
export const DEFAULT_REGION = 'us-central1',
  DEFAULT_CPU = 2,
  DEFAULT_MEMORY = '4Gi',
  DEFAULT_CONCURRENCY = 1,
  DEFAULT_TIMEOUT_IN_SECONDS = 600,
  DEFAULT_FRAMES_PER_CLOUDRUN = 30
export function parseGsUri(uri) {
  if (typeof uri !== 'string' || !/^gs:\/\/[a-z0-9][a-z0-9._-]+\//.test(uri))
    throw Error('Invalid gs:// URI')
  const parts = uri.slice(5).split('/')
  return { bucket: parts.shift(), key: parts.join('/') }
}
export function formatGsUri(bucket, key) {
  const href = 'gs://' + bucket + '/' + key
  const parsed = parseGsUri(href)
  if (parsed.bucket !== bucket || parsed.key !== key) throw Error('Invalid Cloud Storage object')
  return href
}
export function normalizeServiceConfig(opts = {}) {
  return {
    region: opts.region ?? DEFAULT_REGION,
    cpu: positive(opts.cpu ?? DEFAULT_CPU, 1, 8, 'vCPU count'),
    memory: opts.memory ?? DEFAULT_MEMORY,
    timeout: positive(opts.timeout ?? DEFAULT_TIMEOUT_IN_SECONDS, 1, 3600, 'request timeout'),
    maxInstances: positive(opts.maxInstances ?? 4, 1, 1000, 'worker count')
  }
}
export const speculateServiceName = (opts) => serviceName('hfz-render', normalizeServiceConfig(opts))
const config = (opts) => ({
  ...opts,
  ...normalizeServiceConfig(opts),
  provider: 'cloudrun',
  name: opts.name ?? speculateServiceName(opts)
})
export const buildServiceRequest = (opts) => deploymentRequest(config(opts))
export const deployService = (opts) => deploy(config(opts))
export const deploySite = forProvider('cloudrun', create),
  getSites = forProvider('cloudrun', list),
  deleteSite = forProvider('cloudrun', drop)
export const resolveGcsStorage = forProvider('cloudrun', objectStore)
export const createCloudRunService = serveWorker
export const startCloudRunEmulator = forProvider('cloudrun', startEmulator)

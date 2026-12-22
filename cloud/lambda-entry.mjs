import path from 'node:path'
import { s3Store } from './storage.mjs'
import { worker, validate } from './worker.mjs'
import { lambdaRuntime } from './providers.mjs'

const root = process.env.LAMBDA_TASK_ROOT || process.cwd()
const engine = path.join(root, 'bin', 'hfz')
process.env.PATH = [path.join(root, 'bin'), '/opt/bin', process.env.PATH].join(':')
let store
async function storage() {
  return (store ??= await s3Store({ bucket: process.env.HFZ_BUCKET, region: process.env.AWS_REGION }))
}
export async function handler(event, context) {
  validate(event)
  const remaining = context?.getRemainingTimeInMillis?.()
  const signal = remaining ? AbortSignal.timeout(Math.max(1, remaining - 1000)) : undefined
  return worker(event, { store: await storage(), engine, signal })
}
if (process.env.HFZ_CUSTOM_RUNTIME === '1') await lambdaRuntime({ store: await storage(), engine })

import { deploy, startEmulator, lambdaPolicy, deploymentRequest } from './providers.mjs'
import { deploySite as create, getSites as list, deleteSite as drop } from './sites.mjs'
import { forProvider, serviceName, positive } from './common.mjs'
import { estimateCost } from './index.mjs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import fs from 'node:fs/promises'
import { zipSync, strToU8 } from 'fflate'
export * from './common.mjs'
export { renderMediaOnLambda, renderStillOnLambda } from './index.mjs'
export { fileStore, s3Store } from './storage.mjs'
export { lambdaPolicy }
export const DEFAULT_REGION = 'us-east-1',
  DEFAULT_MEMORY_SIZE_IN_MB = 4096,
  DEFAULT_TIMEOUT_IN_SECONDS = 600,
  DEFAULT_FRAMES_PER_LAMBDA = 30,
  DEFAULT_MAX_LAMBDA_CONCURRENCY = 32
export const CUSTOM_RUNTIME = 'provided.al2023',
  NODEJS_RUNTIME = 'nodejs22.x'
export const SUPPORTED_ARCHITECTURES = ['x86_64', 'arm64'],
  SUPPORTED_RUNTIME_MODES = ['image', NODEJS_RUNTIME, 'nodejs24.x', CUSTOM_RUNTIME]
export const DEFAULT_DIST_DIR = 'build/lambda'
const root = fileURLToPath(new URL('../', import.meta.url))
function normalize(opts = {}) {
  const architecture = opts.architecture ?? 'x86_64',
    runtime = opts.runtime ?? (opts.image ? 'image' : NODEJS_RUNTIME)
  if (!SUPPORTED_ARCHITECTURES.includes(architecture) || !SUPPORTED_RUNTIME_MODES.includes(runtime))
    throw Error('Unsupported Lambda architecture or runtime')
  return {
    architecture,
    runtime,
    memory: positive(
      opts.memory ?? opts.memorySizeInMb ?? DEFAULT_MEMORY_SIZE_IN_MB,
      128,
      10240,
      'memory'
    ),
    timeout: positive(opts.timeout ?? DEFAULT_TIMEOUT_IN_SECONDS, 1, 900, 'timeout'),
    scratch: positive(opts.scratch ?? 4096, 512, 10240, 'scratch storage'),
    region: opts.region ?? DEFAULT_REGION
  }
}
export function speculateFunctionName(options) {
  return serviceName('hfz-lambda', normalize(options))
}
export const deploySite = forProvider('lambda', create),
  getSites = forProvider('lambda', list),
  deleteSite = forProvider('lambda', drop)
export const startLambdaEmulator = forProvider('lambda', startEmulator)
export function trustPolicy() {
  return {
    Version: '2012-10-17',
    Statement: [
      { Effect: 'Allow', Principal: { Service: 'lambda.amazonaws.com' }, Action: 'sts:AssumeRole' }
    ]
  }
}
export function userPolicy(functionArn) {
  if (!/^arn:aws(?:-us-gov|-cn)?:lambda:[a-z0-9-]+:[0-9]{12}:function:[a-zA-Z0-9_-]+$/.test(functionArn))
    throw Error('Expected a single Lambda function ARN')
  return {
    Version: '2012-10-17',
    Statement: [{ Effect: 'Allow', Action: 'lambda:InvokeFunction', Resource: functionArn }]
  }
}
export const allPolicies = ({ bucket, functionArn }) => ({
  trust: trustPolicy(),
  worker: lambdaPolicy(bucket),
  invoke: userPolicy(functionArn)
})
export const lambdaComputeCost = ({ memorySizeInMb = 4096, seconds, workers = 1, prices }) =>
  estimateCost({ memoryGiB: memorySizeInMb / 1024, cpu: 0, seconds, workers, prices })
export function detectElfArchitecture(data) {
  const buf = Buffer.from(data)
  if (buf.length < 64 || buf.readUInt32BE(0) !== 0x7f454c46 || buf[4] !== 2 || buf[5] !== 1)
    throw Error('Expected a 64-bit little endian ELF executable')
  const tag = buf.readUInt16LE(18)
  if (tag === 62) return 'x86_64'
  if (tag === 183) return 'arm64'
  throw Error('Unknown ELF architecture')
}
export async function buildLambdaZipBuffer(opts = {}) {
  const config = normalize(opts)
  if (config.runtime === 'image') throw Error('Choose a ZIP runtime')
  const { build } = await import('esbuild')
  const bundled = await build({
    entryPoints: [path.join(root, 'cloud/lambda-entry.mjs')],
    bundle: true,
    write: false,
    platform: 'node',
    format: 'esm',
    target: 'node22',
    minify: true,
    legalComments: 'inline',
    banner: {
      js: 'import { createRequire as hfzCreateRequire } from "node:module";const require=hfzCreateRequire(import.meta.url);'
    },
    external: [
      '@google-cloud/storage',
      'google-auth-library',
      '@aws-sdk/client-lambda',
      '@aws-sdk/client-cloudwatch'
    ]
  })
  const code = bundled.outputFiles[0].contents
  const files = { 'index.mjs': code, LICENSE: await fs.readFile(path.join(root, 'LICENSE')) }
  const exec = (bytes) => [bytes, { os: 3, attrs: 0o100755 << 16 }]
  for (const [name, file] of Object.entries({
    hfz: opts.engine ?? path.join(root, 'build/hfz-linux-x86_64'),
    ffmpeg: opts.ffmpeg,
    ffprobe: opts.ffprobe,
    node: opts.node
  })) {
    if (!file) continue
    const bytes = await fs.readFile(file)
    if (detectElfArchitecture(bytes) !== config.architecture)
      throw Error('Architecture mismatch for ' + name)
    files['bin/' + name] = exec(bytes)
  }
  if (config.runtime === CUSTOM_RUNTIME) {
    files.bootstrap = exec(
      strToU8(
        '#!/bin/sh\nset -eu\nexport HFZ_CUSTOM_RUNTIME=1\nexec ' +
          (opts.node ? '"${LAMBDA_TASK_ROOT}/bin/node"' : '/opt/bin/node') +
          ' "${LAMBDA_TASK_ROOT}/index.mjs"\n'
      )
    )
  }
  const notices = path.join(root, 'build/notices')
  const names = await fs.readdir(notices).catch((e) => {
    if (e.code === 'ENOENT') return []
    throw e
  })
  for (const name of names)
    if (name.endsWith('.txt')) files['notices/' + name] = await fs.readFile(path.join(notices, name))
  if (
    Object.values(files).reduce((n, v) => n + (Array.isArray(v) ? v[0] : v).byteLength, 0) >
    250 * 1024 * 1024
  )
    throw Error('Lambda uncompressed package exceeds 250 MiB')
  return Buffer.from(zipSync(files, { level: 6, mtime: new Date('2020-01-01T00:00:00Z') }))
}
export async function writeDeploymentArtifacts(opts) {
  const dir = path.resolve(opts.dir ?? DEFAULT_DIST_DIR)
  const zip = await buildLambdaZipBuffer(opts)
  await fs.mkdir(path.dirname(dir), { recursive: true })
  await fs.mkdir(dir, { mode: 0o700 })
  const filename = path.join(dir, 'function.zip')
  await fs.writeFile(filename, zip, { flag: 'wx' })
  const sidecar = {
    ...normalize(opts),
    name: opts.name ?? speculateFunctionName(opts),
    bytes: zip.length,
    requiresLayer: [
      ...(!opts.ffmpeg ? ['ffmpeg'] : []),
      ...(!opts.ffprobe ? ['ffprobe'] : []),
      ...(!opts.node && opts.runtime === CUSTOM_RUNTIME ? ['node'] : [])
    ]
  }
  await fs.writeFile(path.join(dir, 'manifest.json'), JSON.stringify(sidecar, null, 2) + '\n', {
    flag: 'wx'
  })
  return { filename, ...sidecar }
}
export async function deployFunction(opts) {
  const config = normalize(opts)
  const settings = {
    ...opts,
    ...config,
    name: opts.name ?? speculateFunctionName(opts),
    provider: 'lambda'
  }
  if (config.runtime === 'image') return deploy(settings)
  const zip = opts.zip ?? (await buildLambdaZipBuffer(opts))
  if (zip.length > 50 * 1024 * 1024)
    throw Error('Upload large ZIP packages to a bucket before deployment')
  const body = deploymentRequest({ ...settings, image: 'zip' })
  body.PackageType = 'Zip'
  body.Code = { ZipFile: zip }
  body.Runtime = config.runtime
  if (config.runtime !== CUSTOM_RUNTIME) body.Handler = 'index.handler'
  if (opts.layers) body.Layers = opts.layers
  if (opts.apply !== true) return { dryRun: true, body }
  const { LambdaClient, CreateFunctionCommand } = await import('@aws-sdk/client-lambda')
  return (opts.lambdaClient ?? new LambdaClient({ region: settings.region })).send(
    new CreateFunctionCommand(body)
  )
}

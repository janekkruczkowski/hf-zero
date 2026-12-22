import path from 'node:path'
import fs from 'node:fs'
import { fileURLToPath } from 'node:url'
const root = fileURLToPath(new URL('../', import.meta.url))
function binary(names) {
  const suffix = process.platform === 'win32' ? '.exe' : ''
  const candidates = names
    .filter(Boolean)
    .map((name) => path.join(root, name.endsWith('.wasm') ? name : name + suffix))
  return candidates.find((p) => fs.existsSync(p)) ?? candidates[0]
}
function canRunRattle() {
  const linuxX64 = process.platform === 'linux' && process.arch === 'x64'
  let native = linuxX64 && fs.existsSync('/proc/cpuinfo')
  if (native) {
    try {
      native = /\bavx2\b/.test(fs.readFileSync('/proc/cpuinfo', 'utf8'))
    } catch {
      native = false
    }
  }
  return native
}
function companion(name, folder, env) {
  if (env) return path.resolve(env)
  const native = canRunRattle()
  const prefix = 'build/hfz-' + name
  return binary([
    native && 'bazel-bin/engine/' + folder + '/hfz_' + name,
    native && prefix + '-linux-x86_64',
    prefix + '-portable',
    prefix + '-portable-' + process.platform + '-' + process.arch,
    prefix + '.wasm'
  ])
}
export const meshPath = () => companion('mesh', 'mesh', process.env.HFZ_MESH)
export const dspPath = () => companion('dsp', 'analysis', process.env.HFZ_DSP)
export const imagePath = () => companion('image', 'media', process.env.HFZ_IMAGE)
export function enginePath() {
  if (process.env.HFZ_ENGINE) return path.resolve(process.env.HFZ_ENGINE)
  const native = canRunRattle()
  return binary([
    process.platform === 'darwin' && process.arch === 'arm64' && 'build/hfz-mac',
    native && 'bazel-bin/engine/hfz',
    native && 'build/hfz-linux-x86_64',
    'build/hfz-portable',
    'build/hfz-portable-' + process.platform + '-' + process.arch,
    'build/hfz.wasm'
  ])
}
export function engineCommand(file, args = []) {
  if (!String(file).endsWith('.wasm')) return [file, args]
  return [process.execPath, [path.join(root, 'src/wasm-stdio.mjs'), file, ...args]]
}

// Select explicitly. No silent hardware-to-CPU fallback.
export function selectEngine(options = {}) {
  if (options.backend === 'wasm') {
    if (options.gpu || options.shader || options.hardware)
      throw Error('WASM cannot use native GPU options')
    return path.resolve(options.engine ?? path.join(root, 'build/hfz.wasm'))
  }
  if (options.gpu || options.shader || (options.backend && options.backend !== 'cpu')) {
    if (options.engine) throw Error('Choose either --engine or a GPU backend')
    return (
      process.env.HFZ_GPU_BIN ||
      binary([
        'build/hfz-gpu',
        'build/hfz-gpu-' +
          process.platform +
          '-' +
          (process.platform === 'linux' && process.arch === 'x64' ? 'x86_64' : process.arch)
      ])
    )
  }
  return options.engine || enginePath()
}
export function gpuEnv(opts = {}) {
  const env = {
    ...process.env,
    HFZ_FPS: String(opts.fps ?? 30),
    HFZ_START: String(opts.time ?? opts.start ?? 0)
  }
  if (opts.backend && opts.backend !== 'cpu') env.HFZ_GPU_API = opts.backend
  if (opts.hardware) env.HFZ_GPU_HARDWARE = '1'
  if (opts.shader) env.HFZ_SHADER = path.resolve(opts.shader)
  if (process.platform === 'darwin' && env.HFZ_GPU_API === 'vulkan') {
    env.DYLD_FALLBACK_LIBRARY_PATH =
      env.DYLD_FALLBACK_LIBRARY_PATH || '/opt/homebrew/lib:/usr/local/lib:/usr/lib'
    const icd = path.join(root, 'build/molten/MoltenVK/MoltenVK/dynamic/dylib/macOS/MoltenVK_icd.json')
    if (fs.existsSync(icd)) env.VK_DRIVER_FILES = env.VK_DRIVER_FILES || icd
    env.MVK_CONFIG_LOG_LEVEL = env.MVK_CONFIG_LOG_LEVEL || '1'
  }
  return env
}

import { spawn } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import fs from 'node:fs'
import path from 'node:path'

export async function utilities(enabled, input, local) {
  if (!enabled && !/@tailwindcss\/browser|text\/tailwindcss/.test(fs.readFileSync(input, 'utf8'))) return
  return (await import('./utilities.mjs')).loadUtilities(input, local, enabled)
}

export async function openLayer(layer, local, fps) {
  if (!layer.upstream && !layer.gpu && ['rscene', 'scene-ir'].includes(layer.kind))
    return (await import('./scene-codec.mjs')).openScene(layer, local)
  if (!layer.upstream && layer.kind === 'skia') return (await import('./skia.mjs')).openSkia(layer, fps)
  if (!layer.upstream && layer.kind === 'gltf')
    return (await import('./mesh.mjs')).openMesh(layer, local, fps)
  if (!layer.upstream && ['lottie', 'rive', 'light-leak'].includes(layer.kind))
    return (await import('./vector.mjs')).openVector(layer, local, fps)
  if (
    layer.kind === 'tsx' &&
    !fs.existsSync(
      new URL('../build/reference/tools/tsx_compiler/node_modules/typescript', import.meta.url)
    )
  ) {
    throw Error('TSX import requires the optional pnpm extensions:tsx package')
  }
  const source = local(layer.src)
  const child = spawn(
    process.env.HFZ_PYTHON || 'python3',
    [
      '-u',
      fileURLToPath(new URL('../integrations/layer.py', import.meta.url)),
      layer.kind,
      source,
      JSON.stringify({ ...layer, fps })
    ],
    { stdio: ['pipe', 'pipe', 'inherit'] }
  )
  let failure
  child.on('error', (e) => {
    failure = e
  })
  child.stdin.on('error', (e) => {
    failure = e
  })
  const iter = child.stdout[Symbol.asyncIterator]()
  let chunk = Buffer.alloc(0)
  async function read(n) {
    const buf = Buffer.allocUnsafe(n)
    let i = 0
    while (i < n) {
      if (!chunk.length) {
        const next = await iter.next()
        if (next.done) throw failure || Error('Backend stopped: ' + layer.kind)
        chunk = next.value
      }
      const size = chunk.copy(buf, i)
      i += size
      chunk = chunk.subarray(size)
    }
    return buf
  }
  try {
    const head = await read(8)
    const width = head.readUInt32LE(),
      height = head.readUInt32LE(4)
    if (width < 1 || height < 1 || width > 8192 || height > 8192)
      throw Error('Invalid extension dimensions')
    return {
      width,
      height,
      stop() {
        child.stdin.end()
        child.kill()
      },
      async read(t) {
        if (failure) throw failure
        child.stdin.write(t + '\n')
        return read(width * height * 4)
      }
    }
  } catch (e) {
    child.kill()
    throw e
  }
}

// Resolve paths at the project boundary, before any external renderer
// receives them. A sidecar can animate material, light and camera properties.
export function layerConfig(layer, attrs, resolve, local) {
  if (layer.kind !== 'gltf') return
  const sidecar = attrs['data-scene'] ? resolve(attrs['data-scene']) : null
  const side = sidecar ? JSON.parse(fs.readFileSync(sidecar, 'utf8')) : {}
  const cfg = (layer.props = { ...side, ...layer.props })
  for (const [key, name] of [
    ['materials', 'data-materials'],
    ['lights', 'data-lights'],
    ['shadow', 'data-shadow'],
    ['textures', 'data-textures']
  ]) {
    if (attrs[name]) cfg[key] = JSON.parse(attrs[name])
  }
  if (attrs['data-shading']) cfg.shading = attrs['data-shading']
  for (const texture of Object.values(cfg.textures || {})) {
    texture.src = sidecar ? local(texture.src, path.dirname(sidecar)) : resolve(texture.src)
  }
  const bytes = fs.readFileSync(layer.src)
  let json
  if (bytes.subarray(0, 4).toString() === 'glTF') {
    if (bytes.readUInt32LE(16) !== 0x4e4f534a) throw Error('Missing GLB JSON chunk')
    json = JSON.parse(
      bytes
        .subarray(20, 20 + bytes.readUInt32LE(12))
        .toString()
        .replace(/\0+$/, '')
    )
  } else json = JSON.parse(bytes.toString())
  for (const item of [...(json.buffers || []), ...(json.images || [])]) {
    if (item.uri && !item.uri.startsWith('data:'))
      local(decodeURIComponent(item.uri), path.dirname(layer.src))
  }
}

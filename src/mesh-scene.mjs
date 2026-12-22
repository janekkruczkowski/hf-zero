// Resolve glTF data, clip animation and local material tracks on the host.
// Per-sample texture filtering, depth and shadow tests run in Rattle.
import { NodeIO, getBounds } from '@gltf-transform/core'
import { vec3, mat3, mat4, quat } from 'gl-matrix'
import { createCanvas, loadImage } from '@napi-rs/canvas'
import fs from 'node:fs'
import { Video } from './video.mjs'

const lerp = (a, b, t) => a + (b - a) * t
function blend(a, b, t) {
  if (Array.isArray(a) && Array.isArray(b) && a.length === b.length)
    return a.map((v, i) => blend(v, b[i], t))
  return Number.isFinite(a) && Number.isFinite(b) ? lerp(a, b, t) : t < 1 ? a : b
}
export function at(v, t) {
  if (Array.isArray(v)) return v.map((q) => at(q, t))
  if (v == null || typeof v !== 'object') return v
  if (!v.keyframes) return Object.fromEntries(Object.entries(v).map(([k, q]) => [k, at(q, t)]))
  const keys = v.keyframes
  if (
    !Array.isArray(keys) ||
    !keys.length ||
    keys.length > 65536 ||
    keys.some((k, i) => !Number.isFinite(k.time) || (i && k.time <= keys[i - 1].time))
  )
    throw Error('Invalid mesh keyframes')
  const end = keys.findIndex((k) => k.time > t)
  if (end < 0) return keys.at(-1).value
  if (end === 0) return keys[0].value
  const a = keys[end - 1],
    b = keys[end]
  let f = (t - a.time) / (b.time - a.time)
  if (a.ease === 'hold') f = 0
  if (a.ease === 'smooth') f = f * f * (3 - 2 * f)
  return blend(a.value, b.value, f)
}

function animation(root, name, loop) {
  const clips = root.listAnimations()
  const clip = name ? clips.find((c) => c.getName() === name) : clips[0]
  if (name && !clip) throw Error('Unknown glTF animation ' + name)
  if (!clip) return () => {}
  let duration = 0
  const channels = clip.listChannels().map((c) => {
    const sampler = c.getSampler(),
      node = c.getTargetNode(),
      prop = c.getTargetPath()
    const times = sampler.getInput().getArray(),
      values = sampler.getOutput().getArray()
    const mode = sampler.getInterpolation(),
      cubic = mode === 'CUBICSPLINE'
    const n = values.length / times.length / (cubic ? 3 : 1)
    if (!node || !times.length || !Number.isInteger(n) || n < 1 || n > 1024)
      throw Error('Invalid glTF animation channel')
    duration = Math.max(duration, times.at(-1))
    const key = (i, k = 1) => {
      const begin = (cubic ? 3 * i + k : i) * n
      return values.subarray(begin, begin + n)
    }
    return (t) => {
      let lo = 0,
        hi = times.length
      while (lo + 1 < hi) {
        const mid = (lo + hi) >> 1
        if (times[mid] <= t) lo = mid
        else hi = mid
      }
      const a = key(lo)
      let next = Array.from(a)
      if (hi < times.length && mode !== 'STEP') {
        const b = key(hi),
          dt = times[hi] - times[lo],
          p = Math.max(0, (t - times[lo]) / dt)
        if (cubic) {
          const left = key(lo, 2),
            right = key(hi, 0)
          const q = p * p,
            r = q * p
          next = next.map(
            (v, i) =>
              (2 * r - 3 * q + 1) * v +
              (r - 2 * q + p) * dt * left[i] +
              (3 * q - 2 * r) * b[i] +
              (r - q) * dt * right[i]
          )
        } else if (prop === 'rotation') next = quat.slerp([], a, b, p)
        else next = next.map((v, i) => lerp(v, b[i], p))
      }
      if (prop === 'rotation') node.setRotation(quat.normalize([], next))
      else if (prop === 'translation') node.setTranslation(next)
      else if (prop === 'scale') node.setScale(next)
      else if (prop === 'weights') node.setWeights(next)
    }
  })
  return (time) => {
    for (const channel of channels) channel(loop && duration > 0 ? time % duration : time)
  }
}

async function imageTexture(data) {
  const img = await loadImage(data)
  const { width, height } = img
  if (!width || !height || width > 8192 || height > 8192) throw Error('Invalid mesh texture size')
  const context = createCanvas(width, height).getContext('2d')
  context.drawImage(img, 0, 0)
  return { width, height, pixels: Buffer.from(context.getImageData(0, 0, width, height).data.buffer) }
}

export async function loadMesh(layer, local, fps) {
  class ProjectIO extends NodeIO {
    async readURI(url, type) {
      return super.readURI(local(url), type)
    }
  }
  const doc = await new ProjectIO().read(layer.src)
  const root = doc.getRoot()
  const scene = root.getDefaultScene() ?? root.listScenes()[0]
  if (!scene) throw Error('No glTF scene')
  const seek = animation(root, layer.animation, layer.loop)
  const { min, max } = getBounds(scene)
  const center = vec3.lerp([], min, max, 0.5)
  const radius = Math.max(0.001, vec3.distance(min, max) / 2)
  if (!Number.isFinite(radius)) throw Error('Empty glTF bounds')
  const props = layer.props ?? {}
  const materials = root.listMaterials()
  const byName = (key) => {
    const i = /^\d+$/.test(key) ? Number(key) : materials.findIndex((m) => m.getName() === key)
    if (i < 0 || i >= Math.max(1, materials.length)) throw Error('Unknown material ' + key)
    return i
  }
  const overrides = new Map(Object.entries(props.materials ?? {}).map(([k, v]) => [byName(k), v]))
  const textureKeys = new Map(Object.entries(props.textures ?? {}).map(([k, v]) => [byName(k), v]))
  const chunks = []
  let vertices = 0,
    triangles = 0
  scene.traverse((node) => {
    for (const primitive of node.getMesh()?.listPrimitives() ?? []) {
      const mode = primitive.getMode()
      if (![4, 5, 6].includes(mode)) throw Error('Use a triangle list, strip or fan for glTF')
      const position = primitive.getAttribute('POSITION')
      if (!position) throw Error('Missing vertex positions')
      const indices = primitive.getIndices()?.getArray()
      const n = indices?.length ?? position.getCount()
      const count = mode === 4 ? Math.floor(n / 3) : n - 2
      vertices += position.getCount()
      triangles += count
      if (vertices > 1048576 || triangles > 524288 || count < 1)
        throw Error('Mesh exceeds the triangle or vertex limit')
      const normals = primitive.getAttribute('NORMAL')
      const uv = primitive.getAttribute('TEXCOORD_0')
      const colors = primitive.getAttribute('COLOR_0')
      const material = primitive.getMaterial()
      const index = material ? materials.indexOf(material) : materials.length || 0
      chunks.push({ node, primitive, mode, position, normals, uv, colors, indices, count, index })
    }
  })
  const textures = []
  let bytes = 0
  const base = []
  for (let i = 0; i <= materials.length; i++) {
    if (!chunks.some((c) => c.index === i)) continue
    const mat = materials[i],
      cfg = textureKeys.get(i),
      info = mat?.getBaseColorTextureInfo()
    const tex = mat?.getBaseColorTexture()?.getImage()
    const value = {
      slot: 0,
      baseColor: mat?.getBaseColorFactor() ?? [1, 1, 1, 1],
      emissive: mat?.getEmissiveFactor() ?? [0, 0, 0],
      roughness: mat?.getRoughnessFactor() ?? 1,
      metallic: mat?.getMetallicFactor() ?? 0,
      alphaMode: mat?.getAlphaMode() ?? 'OPAQUE',
      alphaCutoff: mat?.getAlphaCutoff() ?? 0.5,
      doubleSided: mat?.getDoubleSided() ?? false,
      clampS: info?.getWrapS() === 33071,
      clampT: info?.getWrapT() === 33071
    }
    if (cfg || tex) {
      let source
      if (cfg?.kind === 'video') {
        const { width = 256, height = 256 } = cfg
        if (![width, height].every((q) => Number.isInteger(q) && q > 0 && q <= 4096))
          throw Error('Invalid video texture size')
        source = {
          width,
          height,
          config: cfg,
          video: new Video(local(cfg.src), width, height, fps, 'fill', { rate: cfg.rate })
        }
      } else source = await imageTexture(cfg ? fs.readFileSync(local(cfg.src)) : tex)
      bytes += source.width * source.height * 4
      if (bytes > 268435456 || textures.length >= 4096) throw Error('Mesh texture budget exceeded')
      value.slot = textures.push(source)
    }
    base[i] = value
  }
  function frame(time) {
    seek(time)
    const surfaces = base.map((m, i) => {
      const v = { ...m, ...at(overrides.get(i), time) }
      if (![v.metallic, v.roughness, v.alphaCutoff].every((x) => x >= 0 && x <= 1))
        throw Error('Invalid material coefficient')
      if (v.uvTransform && v.uvTransform.length !== 4) throw Error('Expected four UV transform values')
      const alpha = ['OPAQUE', 'MASK', 'BLEND'].indexOf(v.alphaMode)
      if (alpha < 0) throw Error('Invalid material alpha mode')
      v.flags = alpha + (v.clampS || v.wrapClamp ? 4 : 0) + (v.clampT || v.wrapClamp ? 8 : 0)
      return v
    })
    return surfaces
  }
  return { center, radius, textures, chunks, triangles, frame }
}

// Convert world-space positions and normals once per vertex. Morph targets
// and skinning are evaluated before projection and the near/far clip.
export function points(chunk, model) {
  const { node, position, normals, colors, uv, primitive } = chunk
  const world = mat4.multiply([], model, node.getWorldMatrix())
  const normalMat = mat3.normalFromMat4([], world)
  const skin = node.getSkin()
  const joints = primitive.getAttribute('JOINTS_0'),
    weights = primitive.getAttribute('WEIGHTS_0')
  const transforms = skin?.listJoints().map((joint, i) => {
    const bind = skin.getInverseBindMatrices()?.getElement(i, []) ?? mat4.create()
    return mat4.multiply([], model, mat4.multiply([], joint.getWorldMatrix(), bind))
  })
  const morph = primitive.listTargets(),
    influence = node.getWeights().length ? node.getWeights() : node.getMesh().getWeights()
  const out = []
  for (let i = 0; i < position.getCount(); i++) {
    const p = position.getElement(i, [])
    const n = normals?.getElement(i, [])
    for (let m = 0; m < morph.length; m++) {
      const w = influence[m] ?? 0
      if (!w) continue
      const dp = morph[m].getAttribute('POSITION')?.getElement(i, [])
      const dn = morph[m].getAttribute('NORMAL')?.getElement(i, [])
      if (dp) vec3.scaleAndAdd(p, p, dp, w)
      if (n && dn) vec3.scaleAndAdd(n, n, dn, w)
    }
    let matrix = world,
      orientation = normalMat
    if (transforms && joints && weights) {
      const js = joints.getElement(i, []),
        amount = weights.getElement(i, [])
      matrix = new Float64Array(16)
      for (let k = 0; k < js.length; k++) {
        if (!amount[k]) continue
        const joint = transforms[js[k]]
        if (!joint) throw Error('Invalid joint index')
        for (let e = 0; e < 16; e++) matrix[e] += amount[k] * joint[e]
      }
      orientation = mat3.normalFromMat4([], matrix)
    }
    const normal = n && orientation ? vec3.normalize([], vec3.transformMat3([], n, orientation)) : null
    out.push({
      world: vec3.transformMat4([], p, matrix),
      normal,
      uv: uv?.getElement(i, []) ?? [0, 0],
      color: colors?.getElement(i, []) ?? [1, 1, 1, 1]
    })
  }
  return out
}

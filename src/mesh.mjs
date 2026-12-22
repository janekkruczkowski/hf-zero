import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { mat4, vec3 } from 'gl-matrix'
import { meshPath, engineCommand } from './engine.mjs'
import { at, loadMesh, points } from './mesh-scene.mjs'

const deg = Math.PI / 180
const dot = vec3.dot,
  sub = (a, b) => vec3.subtract([], a, b),
  norm = (a) => vec3.normalize([], a)
const mix = (a, b, t) => a + (b - a) * t
const gamma = Buffer.from(
  Array.from({ length: 8193 }, (_, i) => {
    const x = i / 8192
    return Math.round(255 * (x <= 0.0031308 ? 12.92 * x : 1.055 * Math.pow(x, 1 / 2.4) - 0.055))
  })
)

function words(...args) {
  const arr = Buffer.alloc(4 * args.length)
  args.forEach((x, i) => arr.writeUInt32LE(x >>> 0, 4 * i))
  return arr
}
function fixed(value, size) {
  if (!value || value.length !== size || !value.every(Number.isFinite))
    throw Error('Expected ' + size + ' mesh components')
  return value
}
function camera(layer, geometry, t, fps) {
  const { center, radius } = geometry
  const cfg = at({ ...layer.camera, ...layer.props?.camera }, t)
  const target = fixed(cfg.target ?? center, 3)
  const pitch = (cfg.pitch_deg ?? cfg.elevation ?? 0) * deg
  const yaw = ((cfg.yaw_deg ?? cfg.azimuth ?? 0) + (cfg.orbit_deg_per_frame ?? 0) * t * fps) * deg
  const r = cfg.distance ?? 3 * radius
  const pos = cfg.eye ??
    cfg.position ?? [
      target[0] + r * Math.sin(yaw) * Math.cos(pitch),
      target[1] + r * Math.sin(pitch),
      target[2] + r * Math.cos(yaw) * Math.cos(pitch)
    ]
  const view = mat4.lookAt([], fixed(pos, 3), target, cfg.up ?? [0, 1, 0])
  const fov = cfg.fov_deg ?? cfg.fov ?? 45
  const near = cfg.near ?? Math.max(0.0001, radius * 0.01),
    far = cfg.far ?? Math.max(100, 10 * radius)
  if (!(fov > 0 && fov < 180 && near > 0 && far > near && vec3.distance(pos, target) > 0))
    throw Error('Invalid mesh camera')
  return { pos, view, near, far, scale: (0.5 * layer.height) / Math.tan(0.5 * fov * deg) }
}
function shadowSetup(settings, lights, { center, radius }) {
  if (!settings) return { size: 0, bias: 0 }
  const size = settings.size ?? 512
  if (!(Number.isInteger(size) && size >= 16 && size <= 4096)) throw Error('Invalid shadow map size')
  const light = lights[settings.lightIndex ?? 0]
  if (!light?.direction) throw Error('A shadow map needs a directional light')
  const direction = norm(light.direction)
  const distance = settings.distance ?? 4 * radius
  const extent = settings.extent ?? 2 * radius
  const focus = settings.center ?? center
  const eye = vec3.scaleAndAdd([], focus, direction, -distance)
  const view = mat4.lookAt([], eye, focus, Math.abs(direction[1]) > 0.995 ? [0, 0, 1] : [0, 1, 0])
  const ortho = mat4.ortho([], -extent, extent, -extent, extent, 0.00001, 2 * distance + 2 * radius)
  const matrix = settings.matrix ?? mat4.multiply([], ortho, view)
  return { size, matrix: fixed(matrix, 16), bias: settings.bias ?? 0.002 }
}
function lighting(point, normal, material, style, env, lights, eye) {
  const { world, color } = point
  const factor = material.baseColor
  const base = [factor[0] * color[0], factor[1] * color[1], factor[2] * color[2]]
  const emission = Array.from(material.emissive)
  if (style === 'unlit' || material.unlit) return [...base, ...emission]
  const V = norm(sub(eye, world))
  let N = normal
  if (dot(N, V) < 0 && material.doubleSided) N = vec3.negate([], N)
  const ndv = Math.max(0.0001, dot(N, V))
  const diffuse = base.map((x, k) => x * env[k])
  const metallic = material.metallic,
    rough = Math.max(0.08, material.roughness)
  const a2 = rough ** 4,
    k = (rough + 1) ** 2 / 8
  for (const light of lights) {
    const offset = light.position ? sub(light.position, world) : vec3.negate([], light.direction)
    const L = norm(offset),
      ndl = Math.max(0, dot(N, L))
    if (!ndl) continue
    const H = norm(vec3.add([], L, V))
    const ndh = Math.max(0, dot(N, H)),
      vdh = Math.min(1, Math.max(0, dot(V, H)))
    const atten = light.position ? 1 / Math.max(0.01, dot(offset, offset)) : 1
    const scale = ndl * (light.intensity ?? 1) * atten
    const G = ((ndl / (ndl * (1 - k) + k)) * ndv) / (ndv * (1 - k) + k)
    const D = a2 / (Math.PI * (ndh * ndh * (a2 - 1) + 1) ** 2)
    for (let c = 0; c < 3; c++) {
      const incoming = scale * (light.color?.[c] ?? 1)
      if (style === 'pbr') {
        const F = mix(mix(0.04, base[c], metallic), 1, (1 - vdh) ** 5)
        diffuse[c] += (base[c] * (1 - F) * (1 - metallic) * incoming) / Math.PI
        emission[c] += (incoming * D * F * G) / (4 * ndv * ndl)
      } else {
        diffuse[c] += base[c] * incoming
        emission[c] += incoming * ndh ** (material.shininess ?? 32) * 0.28
      }
    }
  }
  return [...diffuse, ...emission]
}
// Sutherland-Hodgman clipping in camera space avoids stretching fragments
// across the screen as a camera crosses a triangle's near plane.
function clip(poly, limit, sign) {
  const out = []
  let a = poly.at(-1)
  for (const b of poly) {
    const insideA = sign * (a[2] - limit) >= 0,
      insideB = sign * (b[2] - limit) >= 0
    if (insideA !== insideB) {
      const t = (limit - a[2]) / (b[2] - a[2])
      out.push(a.map((x, i) => mix(x, b[i], t)))
    }
    if (insideB) out.push(b)
    a = b
  }
  return out
}
function packets(geometry, layer, t, fps, samples) {
  const { width, height, props: options = {} } = layer
  const style = options.shading ?? 'unlit'
  if (!['unlit', 'blinn-phong', 'pbr'].includes(style)) throw Error('Invalid shading model')
  const materials = geometry.frame(t)
  const lights = at(options.lights ?? [{ direction: [-0.5, -0.8, -1] }], t)
  if (!Array.isArray(lights) || lights.length > 64) throw Error('Invalid mesh light list')
  for (const l of lights) fixed(l.position ?? l.direction, 3)
  const shadow = shadowSetup(at(options.shadow, t), lights, geometry)
  const ambient = fixed(at(options.ambient ?? [0.05, 0.05, 0.05], t), 3)
  const model = fixed(options.model ? at(options.model, t) : mat4.create(), 16)
  const C = camera(layer, geometry, t, fps)
  const triangles = [],
    blends = []
  function project(p) {
    const reciprocal = 1 / p[2]
    return [
      (width * 0.5 + C.scale * p[0] * reciprocal) * samples,
      (height * 0.5 - C.scale * p[1] * reciprocal) * samples,
      reciprocal,
      ...p.slice(3)
    ]
  }
  for (const chunk of geometry.chunks) {
    const surface = materials[chunk.index]
    const vertices = points(chunk, model)
    const [du, dv, su, sv] = surface.uvTransform ?? [0, 0, 1, 1]
    function shape(p, face) {
      if (p.result) return p.result
      const xyz = vec3.transformMat4([], p.world, C.view)
      const shine = lighting(p, p.normal ?? face, surface, style, ambient, lights, C.pos)
      const light = shadow.size ? vec3.transformMat4([], p.world, shadow.matrix) : [0, 0, 0]
      const alpha = (p.color[3] ?? 1) * (surface.baseColor[3] ?? 1)
      const v = [
        xyz[0],
        xyz[1],
        -xyz[2],
        p.uv[0] * su + du,
        p.uv[1] * sv + dv,
        ...shine,
        (light[0] + 1) * 0.5 * shadow.size,
        (1 - light[1]) * 0.5 * shadow.size,
        light[2],
        alpha
      ]
      if (p.normal) p.result = v
      return v
    }
    const vertex = (i) => vertices[chunk.indices?.[i] ?? i]
    for (let j = 0; j < chunk.count; j++) {
      const a = vertex(chunk.mode === 4 ? j * 3 : chunk.mode === 6 ? 0 : j + (j % 2))
      const b = vertex(chunk.mode === 4 ? j * 3 + 1 : chunk.mode === 6 ? j + 1 : j + 1 - (j % 2))
      const c = vertex(chunk.mode === 4 ? j * 3 + 2 : j + 2)
      if (!a || !b || !c) throw Error('glTF triangle index outside vertex buffer')
      const face = norm(vec3.cross([], sub(b.world, a.world), sub(c.world, a.world)))
      if (options.cull && !surface.doubleSided && dot(face, sub(C.pos, a.world)) <= 0) continue
      let poly = [shape(a, face), shape(b, face), shape(c, face)]
      if (poly.some((v) => v[2] < C.near)) poly = clip(poly, C.near, 1)
      if (poly.some((v) => v[2] > C.far)) poly = clip(poly, C.far, -1)
      const mapped = poly.map(project)
      for (let i = 1; i + 1 < mapped.length; i++) {
        const triangle = [
          surface.slot,
          surface.flags,
          surface.alphaCutoff,
          ...mapped[0],
          ...mapped[i],
          ...mapped[i + 1]
        ]
        if (triangle.length !== 48 || !triangle.every(Number.isFinite))
          throw Error('Non-finite mesh data')
        if (triangles.length + blends.length >= 524288) throw Error('Too many clipped triangles')
        if (surface.alphaMode === 'BLEND') blends.push(triangle)
        else triangles.push(triangle)
      }
    }
  }
  const depth = (t) => t[5] + t[20] + t[35]
  blends.sort((a, b) => depth(a) - depth(b))
  const n = triangles.length + blends.length
  const arr = new Float32Array(n * 48)
  let offset = 0
  for (const group of [triangles, blends])
    for (const tri of group) {
      arr.set(tri, offset)
      offset += 48
    }
  const clear = at(options.clear ?? [0, 0, 0, 0], t)
  const alpha = Math.max(0, Math.min(1, clear[3] ?? 1))
  const header = words(2, n, shadow.size, 0, 0)
  for (let c = 0; c < 3; c++)
    header[12 + c] = Math.round(255 * alpha * Math.max(0, Math.min(1, clear[c])))
  header[15] = Math.round(255 * alpha)
  header.writeFloatLE(shadow.bias, 16)
  return [header, Buffer.from(arr.buffer)]
}
export async function openMesh(layer, local, fps) {
  const { width, height } = layer
  const samples = layer.props?.aa === false ? 1 : 2
  if (
    ![width, height].every((n) => Number.isInteger(n) && n > 0 && n <= 8192) ||
    width * height * samples * samples > 33554432
  )
    throw Error('Mesh dimensions exceed the sample budget')
  const geometry = await loadMesh(layer, local, fps)
  const child = spawn(...engineCommand(meshPath()), { stdio: ['pipe', 'pipe', 'inherit'] })
  let failure,
    closed = false
  child.on('error', (error) => {
    failure = error
  })
  child.stdin.on('error', (error) => {
    failure = error
  })
  const frames = child.stdout[Symbol.asyncIterator]()
  async function send(bytes) {
    if (failure) throw failure
    if (child.stdin.destroyed) throw Error('Mesh renderer closed')
    if (!child.stdin.write(bytes)) await once(child.stdin, 'drain')
  }
  function stop() {
    if (closed) return
    closed = true
    for (const tex of geometry.textures) tex.video?.stop()
    if (!child.stdin.destroyed) child.stdin.end(words(0))
    const timer = setTimeout(() => child.kill(), 1000)
    timer.unref()
    child.once('close', () => clearTimeout(timer))
  }
  try {
    await send(words(0x44334648, width, height, samples))
    await send(gamma)
    return {
      width,
      height,
      stop,
      async read(t) {
        for (const [i, tex] of geometry.textures.entries()) {
          if (tex.sent && !tex.video) continue
          const rgba = tex.video ? await tex.video.read(t, { loop: true, ...tex.config }) : tex.pixels
          if (rgba.length !== tex.width * tex.height * 4) throw Error('Invalid mesh texture data')
          await send(words(1, i + 1, tex.width, tex.height))
          await send(rgba)
          tex.sent = true
        }
        for (const part of packets(geometry, layer, t, fps, samples)) await send(part)
        const out = Buffer.allocUnsafe(width * height * 4)
        let used = 0
        while (used < out.length) {
          const { value, done } = await frames.next()
          if (done) throw failure ?? Error('Incomplete mesh frame')
          if (value.length > out.length - used) throw Error('Oversized mesh frame')
          used += value.copy(out, used)
        }
        return out
      }
    }
  } catch (error) {
    stop()
    throw error
  }
}

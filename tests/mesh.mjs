import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import os from 'node:os'
import { Document, NodeIO } from '@gltf-transform/core'
import { createCanvas } from '@napi-rs/canvas'
import { render } from '../src/jobs.mjs'
import { enginePath, meshPath } from '../src/engine.mjs'
import { openMesh } from '../src/mesh.mjs'
import { execFileSync } from 'node:child_process'
import { localFile } from '../src/registry.mjs'

const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'hfz-mesh-')))
const file = (n) => path.join(dir, n)
const local = (name) => localFile(dir, name)
const rgba = (buf, x, y) => buf.subarray((y * 96 + x) * 4, (y * 96 + x + 1) * 4).toString('hex')
const frames = async (extra) => {
  const decoder = await openMesh(
    {
      kind: 'gltf',
      width: 96,
      height: 96,
      src: file('example.glb'),
      props: { aa: true },
      loop: false,
      ...extra
    },
    local,
    8
  )
  try {
    const a = await decoder.read(0)
    const b = await decoder.read(0.99)
    const c = await decoder.read(0)
    assert.deepEqual(a, c, 'different output on repeated seek')
    return [a, b]
  } finally {
    decoder.stop()
  }
}
try {
  const doc = new Document(),
    bin = doc.createBuffer(),
    scene = doc.createScene()
  const attr = (type, values) =>
    doc.createAccessor().setType(type).setArray(Float32Array.from(values)).setBuffer(bin)
  const uv = attr('VEC2', [0, 0, 1, 0, 0.5, 1])
  const canvas = createCanvas(8, 8)
  const ctx = canvas.getContext('2d')
  ctx.fillStyle = '#ff0000'
  ctx.fillRect(0, 0, 8, 8)
  const texture = doc.createTexture().setMimeType('image/png').setImage(canvas.toBuffer('image/png'))
  const front = doc.createMaterial('card').setBaseColorTexture(texture)
  const back = doc.createMaterial('wall').setBaseColorFactor([0, 0, 1, 1])
  const add = (mat, z, h) => {
    const tri = doc
      .createPrimitive()
      .setMaterial(mat)
      .setAttribute('POSITION', attr('VEC3', [-h, -h, z, h, -h, z, 0, h, z]))
      .setAttribute('TEXCOORD_0', uv)
    const node = doc.createNode().setMesh(doc.createMesh().addPrimitive(tri))
    scene.addChild(node)
    return node
  }
  // Draw the closer red triangle first. Blue must not overwrite its pixels.
  const node = add(front, 0.25, 0.36)
  add(back, -0.25, 1)
  const sampler = doc
    .createAnimationSampler()
    .setInput(attr('SCALAR', [0, 1]))
    .setOutput(attr('VEC3', [0, 0, 0, 1, 0, 0]))
  const channel = doc
    .createAnimationChannel()
    .setTargetNode(node)
    .setTargetPath('translation')
    .setSampler(sampler)
  doc.createAnimation('slide').addSampler(sampler).addChannel(channel)
  const io = new NodeIO()
  await io.write(file('example.glb'), doc)
  await io.write(file('example.gltf'), doc)
  const glb = await frames({})
  assert.equal(rgba(glb[0], 48, 48), 'ff0000ff')
  assert.equal(rgba(glb[1], 48, 48), '0000ffff')
  assert.equal(rgba(glb[0], 2, 2), '00000000')
  assert.equal(rgba(glb[0], 48, 65), '0000ffff')
  const gltf = await frames({ src: file('example.gltf'), animation: 'slide' })
  assert.deepEqual(gltf, glb)
  const sha = createHash('sha256').update(glb[0]).update(glb[1]).digest('hex')
  console.log(
    'OK glTF and GLB, sampled texture, z-buffer, animation and reverse seek',
    path.basename(meshPath()),
    sha
  )
  const props = {
    shading: 'pbr',
    lights: [{ direction: [0, 0, -1] }, { kind: 'point', position: [1, 1, 2] }],
    shadow: { size: 64 },
    camera: {
      yaw_deg: {
        keyframes: [
          { time: 0, value: 0 },
          { time: 1, value: 30 }
        ]
      }
    },
    materials: { card: { emissive: [0, 1, 0], metallic: 0.2, roughness: 0.85 } }
  }
  const pbr = await frames({ props })
  assert.equal(pbr[0][(48 * 96 + 48) * 4 + 1], 255)
  assert.notDeepEqual(pbr[0], pbr[1])
  fs.writeFileSync(
    file('index.html'),
    '<main data-composition-id="hf" data-no-timeline data-width="96" data-height="96" data-duration="1"><hf-layer data-kind="gltf" src="example.glb"></hf-layer></main>'
  )
  const output = file('main.rgba')
  await render(dir, 'raw', output, { fps: 8, end: 0.25, alpha: true }, enginePath())
  const first = fs.readFileSync(output).subarray(0, 96 * 96 * 4)
  assert.equal(rgba(first, 48, 48), 'ff0000ff')
  const raw = Buffer.concat([Buffer.from([0, 255, 0]), Buffer.from([255, 0, 0])])
  execFileSync(
    'ffmpeg',
    [
      '-v',
      'error',
      '-f',
      'rawvideo',
      '-pix_fmt',
      'rgb24',
      '-s',
      '1x1',
      '-r',
      '2',
      '-i',
      'pipe:0',
      '-c:v',
      'ffv1',
      file('tex.mkv')
    ],
    { input: raw }
  )
  const v = await frames({
    props: {
      textures: { wall: { kind: 'video', src: file('tex.mkv'), width: 4, height: 4 } },
      materials: { wall: { baseColor: [1, 1, 1, 1] } }
    }
  })
  assert.equal(rgba(v[0], 48, 65), '00ff00ff')
  assert.equal(rgba(v[1], 48, 65), 'ff0000ff')
  console.log('OK two lights, shadows, PBR, animated camera and video texture in Rattle')
  const wasm = path.resolve('build/hfz-mesh.wasm')
  if (fs.existsSync(wasm)) {
    process.env.HFZ_MESH = wasm
    assert.deepEqual(await frames({}), glb)
    assert.deepEqual(await frames({ props }), pbr)
    console.log('OK exact CPU and WASM mesh replay')
  }
} finally {
  fs.rmSync(dir, { recursive: true, force: true })
}

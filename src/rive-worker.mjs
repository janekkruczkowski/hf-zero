import { parentPort, workerData } from 'node:worker_threads'
import { createCanvas, Image, DOMMatrix, Path2D, ImageData } from '@napi-rs/canvas'
import fs from 'node:fs'
import Rive from '@rive-app/canvas-advanced'
const { width, height, src, artboard, animation, loop, machine, props, fps } = workerData
Object.assign(globalThis, {
  Image,
  DOMMatrix,
  Path2D,
  ImageData,
  document: { createElement: () => createCanvas(2, 2), addEventListener() {}, removeEventListener() {} },
  fetch: async () => {
    throw Error('Rive uses embedded assets only')
  }
})
const wasm = new URL(import.meta.resolve('@rive-app/canvas-advanced/rive.wasm'))
const rive = await Rive({ wasmBinary: fs.readFileSync(wasm) })
const file = await rive.load(new Uint8Array(fs.readFileSync(src)), undefined, false)
if (!file) throw Error('Invalid Rive file')
const canvas = createCanvas(width, height)
const ctx = canvas.getContext('2d')
const renderer = rive.makeRenderer(canvas)
let board, clip, duration, tick
function reset() {
  clip?.delete()
  board?.delete()
  board = artboard ? file.artboardByName(artboard) : file.defaultArtboard()
  if (!board) throw Error('Unknown Rive artboard ' + artboard)
  if (machine) {
    const m = board.stateMachineByName(machine)
    if (!m) throw Error('Unknown Rive state machine ' + machine)
    clip = new rive.StateMachineInstance(m, board)
    const inputs = new Map()
    for (let i = 0; i < clip.inputCount(); i++) {
      const input = clip.input(i)
      inputs.set(input.name, input)
    }
    for (const [key, value] of Object.entries(props?.inputs ?? {})) {
      const input = inputs.get(key)
      if (!input) throw Error('Unknown Rive input ' + key)
      if (input.type === rive.SMIInput.bool && typeof value === 'boolean') input.asBool().value = value
      else if (input.type === rive.SMIInput.number && Number.isFinite(value))
        input.asNumber().value = value
      else if (input.type === rive.SMIInput.trigger && value === true) input.asTrigger().fire()
      else throw Error('Invalid Rive input ' + key)
    }
    tick = 0
    clip.advanceAndApply(0)
  } else if (animation || board.animationCount()) {
    const action = animation ? board.animationByName(animation) : board.animationByIndex(0)
    if (!action) throw Error('Unknown Rive animation ' + animation)
    clip = new rive.LinearAnimationInstance(action, board)
    duration = action.duration / action.fps
  }
}
reset()
parentPort.on('message', (t) => {
  try {
    if (!Number.isFinite(t) || t < 0) throw Error('Invalid Rive time')
    if (machine) {
      // State machines integrate history. Reconstruct the exact same tick
      // sequence for a backward seek or a fresh chunk.
      const target = Math.floor(t * fps + 1e-7)
      if (target < tick) reset()
      if (target - tick > 100000) throw Error('Rive state-machine seek exceeds 100000 ticks')
      while (tick < target) {
        clip.advanceAndApply(1 / fps)
        tick++
      }
    } else if (clip) {
      clip.time = duration ? (loop ? t % duration : Math.min(t, Math.max(0, duration - 1e-6))) : 0
      clip.advance(0)
      clip.apply(1)
    }
    board.advance(0)
    renderer.clear()
    renderer.save()
    renderer.align(
      rive.Fit.contain,
      rive.Alignment.center,
      { minX: 0, minY: 0, maxX: width, maxY: height },
      board.bounds
    )
    board.draw(renderer)
    renderer.restore()
    renderer.flush()
    rive.resolveAnimationFrame()
    // The canvas backing store is an external, non-transferable N-API buffer.
    const pixels = ctx.getImageData(0, 0, width, height).data.slice()
    parentPort.postMessage(pixels, [pixels.buffer])
  } catch (e) {
    parentPort.postMessage({ error: e.message })
  }
})

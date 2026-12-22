import fs from 'node:fs'
import path from 'node:path'
import { Worker } from 'node:worker_threads'
import { createCanvas } from '@napi-rs/canvas'

// Do not change the process-wide browser globals. Rive's DOM dependencies
// live in one dedicated worker per artboard.
function riveLayer({ src, width, height, animation, artboard, loop, machine, props }, fps) {
  const worker = new Worker(new URL('./rive-worker.mjs', import.meta.url), {
    workerData: { src, width, height, animation, artboard, loop, machine, props, fps },
    execArgv: []
  })
  let failure, pending
  const fail = (error) => {
    failure = error
    pending?.reject(error)
    pending = undefined
  }
  worker.on('error', fail)
  worker.on('exit', () => fail(failure ?? Error('Rive worker exited')))
  worker.on('message', (result) => {
    if (result.error) return fail(Error(result.error))
    if (!(result instanceof Uint8ClampedArray) || result.length !== width * height * 4)
      return fail(Error('Invalid Rive frame'))
    pending?.resolve(Buffer.from(result.buffer, result.byteOffset, result.byteLength))
    pending = undefined
  })
  return {
    width,
    height,
    stop() {
      void worker.terminate()
    },
    async read(time) {
      if (failure) throw failure
      if (pending) throw Error('Concurrent reads from one Rive artboard')
      return new Promise((resolve, reject) => {
        const timer = setTimeout(() => fail(Error('Rive frame timeout')), 30000)
        pending = {
          resolve(value) {
            clearTimeout(timer)
            resolve(value)
          },
          reject(err) {
            clearTimeout(timer)
            reject(err)
          }
        }
        worker.postMessage(time)
      })
    }
  }
}

let lottieModule
async function lottieLayer(layer, local) {
  lottieModule ??= import('@lottiefiles/dotlottie-web').then(async ({ DotLottie }) => {
    // Pin the WebAssembly bytes to the installed package, including offline use.
    const wasm = new URL(import.meta.resolve('@lottiefiles/dotlottie-web/dotlottie-player.wasm'))
    DotLottie.setWasmUrl('data:application/wasm;base64,' + fs.readFileSync(wasm).toString('base64'))
    await DotLottie.preload()
    return DotLottie
  })
  const DotLottie = await lottieModule
  const { width, height, src, animation, loop } = layer
  const bytes = layer.data ? null : fs.readFileSync(src)
  const data =
    layer.data ??
    (bytes[0] === 0x50 && bytes[1] === 0x4b
      ? bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.length)
      : JSON.parse(bytes.toString('utf8')))
  let assetFailure
  const player = new DotLottie({
    data,
    canvas: { width, height },
    autoplay: false,
    loop: false,
    useFrameInterpolation: true,
    animationId: animation,
    assetResolver(file) {
      try {
        return fs.readFileSync(local(file, path.dirname(src)))
      } catch (e) {
        assetFailure = e
        return null
      }
    }
  })
  try {
    if (!player.isLoaded)
      await new Promise((resolve, reject) => {
        const timer = setTimeout(() => reject(Error('Lottie load timeout')), 12000)
        player.addEventListener('load', () => {
          clearTimeout(timer)
          resolve()
        })
        player.addEventListener('loadError', (event) => {
          clearTimeout(timer)
          reject(event.error ?? Error('Invalid Lottie asset'))
        })
      })
    if (assetFailure) throw assetFailure
    const frames = player.totalFrames
    const duration = player.duration
    if (!(frames > 0 && duration > 0)) throw Error('No playable frames in Lottie asset')
    return {
      width,
      height,
      stop() {
        player.destroy()
      },
      read(time, seek) {
        if (seek?.frame != null) time = (seek.frame * duration) / frames
        else if (seek?.time != null) time = seek.time
        const at = loop ? time % duration : Math.min(time, duration)
        player.setFrame(Math.max(0, Math.min(frames, (frames * at) / duration)))
        const buffer = player.buffer
        if (buffer?.length !== 4 * width * height) throw Error('Invalid Lottie frame')
        return buffer
      }
    }
  } catch (error) {
    player.destroy()
    throw error
  }
}

function lightLeak({ width, height, src, loop, props }) {
  const config = { ...JSON.parse(fs.readFileSync(src, 'utf8')), ...props }
  const { duration = 1, hue = 26, intensity = 1, seed = 1 } = config
  if (
    !(duration > 0 && intensity >= 0 && intensity <= 16) ||
    ![duration, hue, intensity, seed].every(Number.isFinite)
  )
    throw Error('Invalid light-leak settings')
  let state = seed >>> 0
  const random = () => (state = (Math.imul(state, 1664525) + 1013904223) >>> 0) / 4294967296
  const blobs = Array.from({ length: 6 }, (_, i) => ({
    x: random() - 0.5,
    y: random(),
    radius: 0.33 + 0.55 * random(),
    angle: random() * 2 * Math.PI,
    center: hue + random() * 36 - 18,
    opacity: (0.22 + random() * 0.42) / (1 + i * 0.28)
  }))
  const ctx = createCanvas(width, height).getContext('2d')
  return {
    width,
    height,
    stop() {},
    read(time) {
      const p = Math.max(0, loop ? (time / duration) % 1 : Math.min(1, time / duration))
      ctx.clearRect(0, 0, width, height)
      ctx.globalCompositeOperation = 'lighter'
      for (const b of blobs) {
        const x = width * (b.x + 1.4 * p - 0.12)
        const y = height * (b.y + 0.17 * Math.sin(2 * Math.PI * p + b.angle))
        const paint = ctx.createRadialGradient(x, y, 0, x, y, Math.max(width, height) * b.radius)
        ctx.globalAlpha = Math.min(1, Math.max(0, b.opacity * intensity * Math.sin(Math.PI * p)))
        paint.addColorStop(0, 'hsl(' + b.center + ',100%,84%)')
        paint.addColorStop(0.4, 'hsla(' + b.center + ',100%,62%,0.66)')
        paint.addColorStop(1, 'hsla(' + b.center + ',100%,42%,0)')
        ctx.fillStyle = paint
        ctx.fillRect(0, 0, width, height)
      }
      return ctx.getImageData(0, 0, width, height).data
    }
  }
}
export async function openVector(layer, local, fps) {
  const { width, height, kind } = layer
  if (![width, height].every((n) => Number.isSafeInteger(n) && n > 0 && n <= 8192))
    throw Error('Invalid vector dimensions')
  if (kind === 'lottie') return lottieLayer(layer, local)
  if (kind === 'rive') return riveLayer(layer, fps)
  if (kind === 'light-leak') return lightLeak(layer)
  throw Error('Unsupported vector layer ' + kind)
}

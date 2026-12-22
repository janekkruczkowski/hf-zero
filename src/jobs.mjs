import { gpuEnv, selectEngine, engineCommand } from './engine.mjs'
import { fileURLToPath } from 'node:url'
import { createCanvas, ImageData } from '@napi-rs/canvas'
import fs from 'node:fs'
import { createHash, randomUUID } from 'node:crypto'
import os from 'node:os'
import path from 'node:path'
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { pipeline } from 'node:stream/promises'
import { registry } from './registry.mjs'
import { compile } from './compile.mjs'
import { mixedPCM, exportAudio } from './audio.mjs'
import { encoderArgs, codecFor } from './media.mjs'

export async function wait(child) {
  const [code, signal] = await once(child, 'close')
  if (code !== 0) throw Error(child.spawnfile + ' failed (' + (signal || code) + ')')
}
export async function* replay(scene, engine, opts = {}) {
  opts.signal?.throwIfAborted()
  const child = spawn(...engineCommand(engine), {
    signal: opts.signal,
    env: gpuEnv({ ...opts, fps: scene.fps }),
    stdio: ['pipe', 'pipe', 'inherit']
  })
  const complete = Promise.all([wait(child), pipeline(scene.stream(), child.stdin)])
  let streamFailure
  complete.catch((error) => {
    streamFailure = error
    child.stdout.destroy()
  })
  let bytes = 0
  try {
    for await (const chunk of child.stdout) {
      bytes += chunk.length
      yield chunk
    }
    await complete
    if (bytes !== 4 * scene.width * scene.height * scene.count)
      throw Error('Incomplete frame stream (' + bytes + ' bytes)')
  } catch (error) {
    throw streamFailure ?? error
  } finally {
    child.kill()
    await complete.catch(() => {})
  }
}

async function hashFile(file) {
  const hash = createHash('sha256')
  for await (const b of fs.createReadStream(file)) hash.update(b)
  return hash.digest('hex')
}
export function partitions(count, size) {
  if (!Number.isSafeInteger(size) || size < 1 || !Number.isSafeInteger(count) || count < 1)
    throw Error('Invalid chunk size')
  const out = []
  for (let i = 0; i < count; i += size) out.push({ first: i, count: Math.min(size, count - i) })
  return out
}

// Cache keys incorporate the actual binary instructions, including decoded textures,
// so changed fonts, footage and user variables invalidate precisely the affected chunks.
export async function* chunks(input, scene, engine, opts) {
  const { width, height, count, fps } = scene
  const parallel = opts.concurrency ?? 1
  const root = opts.resume ? path.resolve(opts.resume) : fs.mkdtempSync(path.join(os.tmpdir(), 'hfz-'))
  fs.mkdirSync(root, { recursive: true })
  const version = [
    await hashFile(engine),
    opts.shader ? await hashFile(opts.shader) : '',
    opts.backend || ''
  ].join(':')
  const plan = partitions(
    count,
    opts.chunkSize ?? Math.max(1, Math.min(30, Math.ceil(count / parallel)))
  )
  const pending = []
  const tmp = new Set()
  let hits = 0
  function scratch() {
    const name = path.join(root, randomUUID() + '.partial')
    tmp.add(name)
    return name
  }
  async function chunk({ first, count: n }) {
    opts.signal?.throwIfAborted()
    const start = (opts.start ?? 0) + first / fps
    const options = {
      ...opts,
      start,
      end: Math.min(opts.end ?? Infinity, start + n / fps),
      frameCount: n
    }
    const program = scratch()
    if (parallel > 1) {
      const worker = spawn(process.execPath, [fileURLToPath(new URL('./worker.mjs', import.meta.url))], {
        signal: opts.signal,
        stdio: ['pipe', 'ignore', 'inherit']
      })
      await Promise.all([
        wait(worker),
        pipeline(
          [
            Buffer.from(
              JSON.stringify({
                input,
                fps,
                options: { ...options, signal: undefined, registry: undefined },
                program
              })
            )
          ],
          worker.stdin
        )
      ])
    } else {
      const part = await compile(input, fps, null, options)
      await pipeline(part.stream(), fs.createWriteStream(program, { flags: 'wx' }))
    }
    const id = createHash('sha256')
      .update(version)
      .update(opts.shader ? String(start) + ':' + fps : '')
      .update(await hashFile(program))
      .digest('hex')
    const file = opts.resume ? path.join(root, id + '.rgba') : scratch()
    const manifest = file + '.sha256'
    if (
      fs.existsSync(manifest) &&
      fs.existsSync(file) &&
      fs.statSync(file).size === 4 * width * height * n &&
      (await hashFile(file)) === fs.readFileSync(manifest, 'utf8')
    ) {
      hits++
    } else {
      const raw = scratch()
      // Completed chunk files can be inherited directly. This avoids a race
      // between the renderer closing its input and Node finishing a pipe.
      const reader = fs.openSync(program, 'r')
      try {
        const writer = fs.openSync(raw, 'wx')
        try {
          await wait(
            spawn(...engineCommand(engine), {
              signal: opts.signal,
              env: gpuEnv({ ...opts, start, time: start, fps }),
              stdio: [reader, writer, 'inherit']
            })
          )
        } finally {
          fs.closeSync(writer)
        }
      } finally {
        fs.closeSync(reader)
      }
      const checksum = await hashFile(raw)
      if (fs.statSync(raw).size !== 4 * width * height * n) throw Error('Unexpected chunk length')
      fs.renameSync(raw, file)
      const signature = scratch()
      fs.writeFileSync(signature, checksum, { flag: 'wx' })
      fs.renameSync(signature, manifest)
    }
    fs.unlinkSync(program)
    return file
  }
  function fill() {
    while (pending.length < parallel && plan.length) {
      const job = chunk(plan.shift())
      job.catch(() => {})
      pending.push(job)
    }
  }
  try {
    fill()
    while (pending.length) {
      const file = await pending.shift()
      yield* fs.createReadStream(file)
      if (!opts.resume) {
        fs.unlinkSync(file)
        fs.unlinkSync(file + '.sha256')
      }
      fill()
    }
    opts.cacheHits = hits
  } finally {
    await Promise.allSettled(pending)
    if (!opts.resume) fs.rmSync(root, { recursive: true, force: true })
    else for (const name of tmp) fs.rmSync(name, { force: true })
  }
}
async function* trackProgress(iter, scene, options) {
  let bytes = 0,
    frames = 0
  const stride = scene.width * scene.height * 4
  for await (const part of iter) {
    options.signal?.throwIfAborted()
    bytes += part.length
    yield part
    const next = Math.floor(bytes / stride)
    while (frames < next) {
      frames++
      if (frames < scene.count)
        await options.onProgress?.({
          renderedFrames: frames,
          encodedFrames: 0,
          totalFrames: scene.count,
          progress: frames / scene.count
        })
      options.signal?.throwIfAborted()
    }
  }
}
// Share the encoder's input descriptor with the compositor. The Node host
// still feeds the draw list and PCM, but never copies the raw RGBA frames.
// Only use this for ordinary sequential MP4 exports. Verify the encoder's
// final frame count before the temporary file can become a published result.
async function encodeDirect(scene, engine, out, options, sound) {
  const { signal } = options
  const ff = spawn(
    'ffmpeg',
    ['-xerror', '-progress', 'pipe:1', '-nostats', ...encoderArgs(scene, 'render', out, options)],
    {
      signal,
      stdio: ['pipe', 'pipe', 'inherit', sound ? 'pipe' : 'ignore']
    }
  )
  const tasks = [wait(ff)]
  let renderer
  let report = ''
  ff.stdout.setEncoding('utf8')
  ff.stdout.on('data', (text) => {
    report = (report + text).slice(-4096)
  })
  try {
    renderer = spawn(...engineCommand(engine), {
      signal,
      env: gpuEnv({ ...options, fps: scene.fps, time: options.start }),
      stdio: ['pipe', ff.stdin, 'inherit']
    })
    ff.stdin.destroy()
    tasks.push(wait(renderer), pipeline(scene.stream(), renderer.stdin))
    if (sound) tasks.push(pipeline(mixedPCM(scene, { ...options, engine }), ff.stdio[3]))
    await Promise.all(tasks)
    const last = [...report.matchAll(/^frame=\s*(\d+)/gm)].at(-1)?.[1]
    if (Number(last) !== scene.count || !report.includes('progress=end'))
      throw Error('Incomplete frame stream (' + (last || 0) + ' of ' + scene.count + ' frames)')
  } catch (error) {
    renderer?.kill()
    ff.kill()
    await Promise.allSettled(tasks)
    throw error
  }
}
// Publish a finished file exclusively. A cancelled render never leaves a
// partial destination, and a competing writer cannot be overwritten.
export async function render(input, mode, out, options = {}, engine = selectEngine(options)) {
  const signal = options.signal ?? options.cancelSignal
  let route = options.browser ? 'browser' : (options.compat ?? 'native')
  if (!['auto', 'browser', 'hyperframes', 'native'].includes(route))
    throw Error('Use --compat native, auto, browser or hyperframes')
  if (route === 'auto') {
    const report = (await import('./compat.mjs')).compatibility(input, options)
    route = report.route
    if (route === 'error')
      throw Object.assign(Error('Compatibility check failed'), {
        code: 'HFZ_COMPAT',
        details: report.findings
      })
  }
  if (route === 'hyperframes')
    return (await import('./compat.mjs')).renderOfficial(input, mode, out, options)
  if (route === 'browser') options = { ...options, browser: true }
  signal?.throwIfAborted()
  const controller = new AbortController()
  options = {
    ...options,
    signal: signal ? AbortSignal.any([signal, controller.signal]) : controller.signal
  }
  let temp, stage
  try {
    if (out && ['render', 'still', 'raw', 'compile', 'audio'].includes(mode)) {
      const dest = path.resolve(out)
      if (fs.existsSync(dest)) throw Error('Output already exists: ' + dest)
      fs.mkdirSync(path.dirname(dest), { recursive: true })
      stage = fs.mkdtempSync(path.join(path.dirname(dest), '.hfz-'))
      temp = path.join(stage, options.hls ? 'index.m3u8' : path.basename(dest))
    }
    const result = await renderJob(input, mode, temp ?? out, options, engine)
    signal?.throwIfAborted()
    if (options.hls && temp) {
      if (fs.existsSync(out)) throw Error('Destination present')
      fs.renameSync(stage, out)
      stage = null
    } else if (temp) {
      try {
        fs.linkSync(temp, out)
      } catch (e) {
        if (!['ENOTSUP', 'EPERM', 'EXDEV'].includes(e.code)) throw e
        fs.copyFileSync(temp, out, fs.constants.COPYFILE_EXCL)
      }
    }
    return result
  } catch (error) {
    controller.abort()
    signal?.throwIfAborted()
    throw error
  } finally {
    if (stage) fs.rmSync(stage, { recursive: true, force: true })
  }
}
async function renderJob(input, mode, out, options, engine) {
  if (mode === 'compositions') {
    const index = registry(input)
    const list = []
    for (const spec of index.entries) {
      list.push(await render(input, 'inspect', null, { ...options, registry: index, comp: spec.id }))
    }
    return list
  }
  if (
    !Number.isInteger(options.concurrency ?? 1) ||
    (options.concurrency ?? 1) < 1 ||
    (options.concurrency ?? 1) > 32
  )
    throw Error('Invalid concurrency')
  if (
    options.scale != null &&
    (!Number.isFinite(options.scale) || options.scale <= 0 || options.scale > 16)
  )
    throw Error('Invalid scale')
  if (options.format && !['png', 'jpeg', 'jpg', 'webp'].includes(options.format))
    throw Error('Invalid frame format')
  if (options.prefix && !/^[a-zA-Z0-9._-]+$/.test(options.prefix))
    throw Error('Invalid frame name prefix')
  const start = performance.now()
  const scene = await compile(input, options.fps, mode === 'still' ? (options.time ?? 0) : null, options)
  try {
    const { count, width, height, duration, tracks, vars, id, fps, type, folder, defaultProps, schema } =
      scene
    const meta = {
      id,
      width,
      height,
      count,
      duration,
      fps,
      backend: options.browser
        ? 'browser'
        : String(engine).endsWith('.wasm')
          ? 'wasm'
          : options.backend || (options.gpu || options.shader ? 'gpu' : 'native')
    }
    if (options.scale && options.scale !== 1 && ['frames', 'render', 'still'].includes(mode)) {
      meta.width = Math.round(width * options.scale)
      meta.height = Math.round(height * options.scale)
    }
    if (mode === 'compositions' || mode === 'inspect')
      return { ...meta, tracks, vars, type, folder, defaultProps, schema, durationInFrames: count }
    options.signal?.throwIfAborted()
    await options.onProgress?.({ renderedFrames: 0, encodedFrames: 0, progress: 0, totalFrames: count })
    if (mode === 'audio') {
      await exportAudio(scene, out, { ...options, engine })
    } else if (mode === 'check') {
      for await (const _ of scene.stream()) {
      }
    } else if (mode === 'compile') {
      await pipeline(scene.stream(), fs.createWriteStream(out, { flags: 'wx' }))
    } else {
      if (!fs.existsSync(engine)) throw Error('Renderer missing. Build HF Zero first or set HFZ_ENGINE.')
      const sourceStream =
        mode !== 'still' && (options.resume || options.concurrency > 1)
          ? chunks(input, scene, engine, options)
          : replay(scene, engine, { ...options, time: mode === 'still' ? options.time : options.start })
      const raw = trackProgress(sourceStream, scene, options)
      if (mode === 'bench') {
        for await (const _ of raw) {
        }
      } else if (mode === 'raw') {
        await pipeline(raw, fs.createWriteStream(out, { flags: 'wx' }))
      } else if (
        (mode === 'still' && /\.(webp|jpe?g)$/i.test(out)) ||
        (mode === 'frames' &&
          (options.prefix || options.onFrame || ['webp', 'jpeg', 'jpg'].includes(options.format)))
      ) {
        const format = (mode === 'still' ? path.extname(out).slice(1) : (options.format ?? 'png'))
          .toLowerCase()
          .replace(/^jpg$/, 'jpeg')
        if (mode === 'frames') fs.mkdirSync(out, { recursive: true })
        const source = createCanvas(width, height)
        const scale = options.scale ?? 1
        const target = createCanvas(Math.round(width * scale), Math.round(height * scale))
        const pixels = Buffer.allocUnsafe(width * height * 4)
        let pos = 0,
          frame = options.first ?? 0
        for await (const packet of raw) {
          let at = 0
          while (at < packet.length) {
            const n = packet.copy(pixels, pos, at)
            at += n
            pos += n
            if (pos === pixels.length) {
              source
                .getContext('2d')
                .putImageData(new ImageData(new Uint8ClampedArray(pixels), width, height), 0, 0)
              const c = target.getContext('2d')
              c.clearRect(0, 0, target.width, target.height)
              c.drawImage(source, 0, 0, target.width, target.height)
              const file =
                mode === 'still'
                  ? out
                  : path.join(
                      out,
                      (options.prefix || '') +
                        String(frame).padStart(options.digits ?? 6, '0') +
                        '.' +
                        (options.format || 'png')
                    )
              fs.writeFileSync(file, await target.encode(format, options.quality ?? 98), { flag: 'wx' })
              if (mode === 'frames')
                await options.onFrame?.({
                  frame,
                  index: frame - (options.first ?? 0),
                  output: path.resolve(file)
                })
              frame++
              pos = 0
            }
          }
        }
      } else {
        if (mode === 'frames') {
          fs.mkdirSync(out, { recursive: true })
          out = path.join(out, '%06d.' + (options.format || 'png'))
        }
        const sound =
          mode === 'render' &&
          scene.audio.length > 0 &&
          codecFor(out, options) !== 'gif' &&
          !options.mute
        const direct =
          process.env.HFZ_DIRECT_PIPE !== '0' &&
          ['darwin', 'linux'].includes(process.platform) &&
          !process.versions.bun &&
          !String(engine).endsWith('.wasm') &&
          mode === 'render' &&
          /\.mp4$/i.test(out) &&
          codecFor(out, options) === 'h264' &&
          !options.hls &&
          !options.onProgress &&
          !options.resume &&
          !(options.concurrency > 1)
        if (direct) {
          await encodeDirect(scene, engine, out, options, sound)
          meta.transfer = 'direct'
        } else {
          if (mode === 'render') meta.transfer = 'buffered'
          // Windows FFmpeg cannot rely on inheriting a fourth POSIX descriptor.
          // Stage raw PCM beside the temporary movie and remove it before HLS publication.
          const pcm =
            sound && process.platform === 'win32'
              ? path.join(path.dirname(out), randomUUID() + '.pcm')
              : null
          const args = encoderArgs(scene, mode, out, options)
          if (pcm) {
            args[args.indexOf('pipe:3')] = pcm
            await pipeline(
              mixedPCM(scene, { ...options, engine }),
              fs.createWriteStream(pcm, { flags: 'wx' }),
              { signal: options.signal }
            )
          }
          const child = spawn('ffmpeg', args, {
            signal: options.signal,
            stdio: ['pipe', 'ignore', 'inherit', sound && !pcm ? 'pipe' : 'ignore']
          })
          try {
            await Promise.all([
              wait(child),
              pipeline(raw, child.stdin),
              sound && !pcm ? pipeline(mixedPCM(scene, { ...options, engine }), child.stdio[3]) : null
            ])
          } catch (e) {
            child.kill()
            throw e
          } finally {
            if (pcm) fs.rmSync(pcm, { force: true })
          }
        }
      }
    }
    options.signal?.throwIfAborted()
    await options.onProgress?.({
      renderedFrames: count,
      encodedFrames: count,
      progress: 1,
      totalFrames: count
    })
    const seconds = (performance.now() - start) / 1000
    return { ...meta, mode, seconds, throughput: count / seconds, cacheHits: options.cacheHits }
  } finally {
    await scene.close()
  }
}

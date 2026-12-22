// Explicit compatibility mode for DOM features requiring a browser engine.
// Files are served from a virtual origin and requests outside the project fail.
// Like the native evaluator, this mode expects trusted project scripts.
import { createRequire } from 'node:module'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { createCanvas, loadImage } from '@napi-rs/canvas'
import { editedHTML } from './edit.mjs'
import { clipClock, bindVariables } from './timing.mjs'
const require = createRequire(import.meta.url)
export function chromePath() {
  const cache = path.join(os.homedir(), '.cache/hyperframes/chrome/chrome-headless-shell')
  const candidates = [process.env.CHROME, process.env.PUPPETEER_EXECUTABLE_PATH]
  if (fs.existsSync(cache)) {
    for (const dir of fs
      .readdirSync(cache)
      .sort((a, b) => b.localeCompare(a, 'en', { numeric: true }))) {
      const root = path.join(cache, dir)
      if (!fs.statSync(root).isDirectory()) continue
      for (const folder of fs.readdirSync(root))
        for (const name of ['chrome-headless-shell', 'chrome-headless-shell.exe'])
          candidates.push(path.join(root, folder, name))
    }
  }
  candidates.push(
    '/usr/bin/chromium',
    '/usr/bin/google-chrome',
    '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'
  )
  const file = candidates.find((p) => p && fs.existsSync(p))
  if (!file) throw Error('Provide --chrome path to a local Chrome or chrome-headless-shell executable')
  return file
}
const mime = {
  html: 'text/html; charset=utf-8',
  js: 'application/javascript',
  mjs: 'application/javascript',
  css: 'text/css',
  json: 'application/json',
  png: 'image/png',
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  gif: 'image/gif',
  svg: 'image/svg+xml',
  webp: 'image/webp',
  woff2: 'font/woff2',
  ttf: 'font/ttf',
  woff: 'font/woff',
  mp4: 'video/mp4',
  webm: 'video/webm',
  wav: 'audio/wav',
  mp3: 'audio/mpeg',
  wasm: 'application/wasm'
}
export async function browserProject(file, local, opts, present) {
  const { default: puppeteer } = await import('puppeteer-core')
  const browser = await puppeteer.launch({
    headless: true,
    executablePath: opts.chrome ?? chromePath(),
    args: [
      '--disable-background-networking',
      '--disable-extensions',
      '--disable-sync',
      '--disable-component-update',
      '--no-first-run'
    ]
  })
  let closing
  function close() {
    return (closing ??= browser.close())
  }
  if (opts.signal?.aborted) {
    await close()
    opts.signal.throwIfAborted()
  }
  opts.signal?.addEventListener('abort', close, { once: true })
  try {
    const tab = await browser.newPage()
    const base = opts.root
    const origin = 'https://hfz.invalid'
    const dir = path.dirname(file)
    const timeout = opts.timeout ?? 30000
    const problems = []
    tab.setDefaultTimeout(timeout)
    await tab.setRequestInterception(true)
    tab.on('pageerror', (err) => problems.push(err))
    tab.on('request', async (request) => {
      try {
        const u = new URL(request.url())
        if (['data:', 'blob:', 'about:'].includes(u.protocol)) return await request.continue()
        const gsapFile = /(^|\/)gsap(\.min)?\.js$/.test(u.pathname)
        const mapped = opts.resources?.get(u.href)
        if (u.origin !== origin && !gsapFile && !mapped)
          throw Error('External network request blocked: ' + u.origin)
        const name = decodeURIComponent(u.pathname.slice(1))
        if (name === 'favicon.ico') return await request.respond({ status: 204 })
        if (name.split('/').some((s) => s.startsWith('.') || s === 'keys.env'))
          throw Error('Private path')
        const source = gsapFile ? require.resolve('gsap/dist/gsap.min.js') : local(mapped ?? name, base)
        const type = mime[path.extname(source).slice(1).toLowerCase()] ?? 'application/octet-stream'
        const size = fs.statSync(source).size
        const range = request.headers().range?.match(/^bytes=(\d+)-(\d*)$/)
        if (range) {
          const start = +range[1],
            end = Math.min(size - 1, range[2] ? +range[2] : start + 2097151)
          if (end < start || start >= size) return await request.respond({ status: 416 })
          const body = Buffer.alloc(end - start + 1)
          const fd = fs.openSync(source, 'r')
          try {
            fs.readSync(fd, body, 0, body.length, start)
          } finally {
            fs.closeSync(fd)
          }
          return await request.respond({
            status: 206,
            contentType: type,
            headers: {
              'Content-Range': 'bytes ' + start + '-' + end + '/' + size,
              'Accept-Ranges': 'bytes',
              'Content-Length': String(body.length)
            },
            body
          })
        }
        const body =
          source === file
            ? editedHTML(fs.readFileSync(file, 'utf8'), opts.edits)
            : fs.readFileSync(source)
        await request.respond({
          status: 200,
          contentType: type,
          body,
          headers: { 'Access-Control-Allow-Origin': origin }
        })
      } catch (error) {
        problems.push(error)
        if (!request.isInterceptResolutionHandled()) await request.abort().catch(() => {})
      }
    })
    await tab.evaluateOnNewDocument(
      (args) => {
        const pending = new Map()
        let serial = 0,
          failure
        window.__timelines = {}
        window.__hyperframes = { getVariables: () => ({ ...args.props }) }
        window.hf = { fps: args.fps, time: 0, frame: 0 }
        window.delayRender = (label) => {
          pending.set(++serial, label)
          return serial
        }
        window.continueRender = (id) => pending.delete(id)
        window.cancelRender = (e) => {
          failure = String(e)
        }
        window.hfzReady = async () => {
          const until = performance.now() + args.timeout
          while (pending.size && !failure) {
            if (performance.now() > until)
              throw Error('Render timeout: ' + Array.from(pending.values()).join(', '))
            await new Promise((resolve) => setTimeout(resolve, 5))
          }
          if (failure) throw Error(failure)
        }
      },
      { props: opts.props, fps: opts.fps, timeout }
    )
    const encoded = path.relative(base, file).split(path.sep).map(encodeURIComponent).join('/')
    await tab.goto(origin + '/' + encoded, { waitUntil: 'load', timeout })
    const sceneRoot = await tab.evaluateHandle((id) => {
      const root = Array.from(document.querySelectorAll('[data-composition-id]')).find(
        (el) => el.dataset.compositionId === id
      )
      if (!root) throw Error('Unknown browser composition ' + id)
      return root
    }, opts.sourceId)
    await tab.evaluate(bindVariables, sceneRoot, opts.props)
    await tab.evaluate(async (root) => {
      await window.hfzReady()
      await Promise.all(
        [...root.querySelectorAll('audio,video')].map(async (el) => {
          if (el.readyState >= 1 || el.dataset.duration || el.dataset.end) return
          if (el.error) throw Error('Cannot read the media duration for ' + el.id)
          await new Promise((resolve, reject) => {
            const timer = setTimeout(
              () => reject(Error('Timed out reading the media duration for ' + el.id)),
              15000
            )
            el.addEventListener(
              'loadedmetadata',
              () => {
                clearTimeout(timer)
                resolve()
              },
              { once: true }
            )
            el.addEventListener(
              'error',
              () => {
                clearTimeout(timer)
                reject(Error('Cannot load media ' + el.id))
              },
              { once: true }
            )
            el.preload = 'metadata'
          })
        })
      )
    }, sceneRoot)
    const timing = await tab.evaluateHandle(clipClock, sceneRoot)
    const meta = await tab.evaluate(
      async (root, clock, { id, defaults }) => {
        for (const r of document.querySelectorAll('[data-composition-id]'))
          if (r !== root && !root.contains(r) && !r.contains(root)) r.hidden = true
        document.body.style.margin = 0
        document.body.style.overflow = 'hidden'
        window.hfzRoot = root
        const width = +(defaults.width ?? root.dataset.width ?? root.clientWidth)
        const height = +(defaults.height ?? root.dataset.height ?? root.clientHeight)
        root.style.width = width + 'px'
        root.style.height = height + 'px'
        const media = []
        const length = +(
          defaults.duration ??
          root.dataset.duration ??
          root.dataset.end ??
          clock.infer(window.__timelines[id])
        )
        const tracks = [root, ...root.querySelectorAll('*')].map((el) => {
          const a = el.dataset
          const windowOf = clock.windowOf(el)
          const { start, duration = length } = windowOf
          el.hfzTiming = windowOf
          const hidden = !!el.closest('[data-hidden]:not([data-hidden=false]),[hidden]')
          if (hidden) el.style.setProperty('display', 'none', 'important')
          if (el.matches('audio,video[data-has-audio="true"]') && !el.muted && !hidden)
            media.push({
              id: el.id,
              src: el.getAttribute('src') || el.querySelector('source')?.getAttribute('src'),
              duration,
              start,
              offset: +(a.playbackStart ?? a.mediaStart ?? 0),
              volume: +(a.volume ?? 1),
              rate: +(a.playbackRate ?? 1),
              loop: el.loop,
              fadeIn: +(a.fadeIn || 0),
              fadeOut: +(a.fadeOut || 0)
            })
          return {
            id: el.id,
            tag: el.localName,
            start,
            end: start + duration,
            track: +(a.trackIndex || 0),
            src: el.getAttribute('src')
          }
        })
        await window.hfzReady()
        await document.fonts.ready
        await Promise.all([...document.images].map((img) => img.decode()))
        return {
          id,
          width,
          height,
          duration: length,
          audio: media,
          tracks
        }
      },
      sceneRoot,
      timing,
      { id: opts.sourceId, defaults: opts.meta }
    )
    await timing.dispose()
    await sceneRoot.dispose()
    if (problems.length) throw problems[0]
    if (![meta.width, meta.height].every((n) => Number.isSafeInteger(n) && n >= 1 && n <= 8192))
      throw Error('Invalid browser viewport')
    await tab.setViewport({ width: meta.width, height: meta.height, deviceScaleFactor: 1 })
    for (const track of meta.audio) track.src = local(track.src, dir)
    const ctx = createCanvas(meta.width, meta.height).getContext('2d')
    return {
      ...meta,
      vars: opts.props,
      sources: [],
      init: async () => {},
      close() {
        opts.signal?.removeEventListener('abort', close)
        return close()
      },
      async frame(t) {
        await tab.evaluate(
          async ({ time, fps, id, timeout }) => {
            let timer
            const seek = async () => {
              const root = window.hfzRoot
              hf.time = time
              hf.frame = time * fps
              const clock = window.__timelines[id]
              if (clock) {
                if (time < clock.totalTime()) clock.totalTime(0, true)
                if (!window.hfzSampled && time === 0 && typeof clock.render === 'function')
                  clock.render(0, false, true)
                else clock.totalTime(time, false)
                window.hfzSampled = true
              }
              for (const animation of document.getAnimations()) {
                animation.pause()
                animation.currentTime = time * 1000
              }
              for (const el of root.querySelectorAll('[data-start],[data-duration],[data-end],video')) {
                const start = el.hfzTiming?.start ?? 0,
                  duration = el.hfzTiming?.duration ?? Infinity
                if (el.hfzVisibility === undefined) el.hfzVisibility = el.style.visibility
                el.style.visibility =
                  time < start || time >= start + duration ? 'hidden' : el.hfzVisibility
              }
              await window.onFrame?.(hf)
              await Promise.all(
                [...root.querySelectorAll('video')].map(async (el) => {
                  el.pause()
                  if (!Number.isFinite(el.duration))
                    await new Promise((ok, bad) => {
                      el.addEventListener('loadedmetadata', ok, { once: true })
                      el.addEventListener('error', bad, { once: true })
                    })
                  const speed = +(el.dataset.playbackRate ?? 1),
                    position =
                      +(
                        el.dataset.playbackStart ??
                        el.dataset.mediaStart ??
                        (speed < 0 ? el.duration : 0)
                      ) +
                      (time - (el.hfzTiming?.start ?? 0)) * speed
                  const at = el.loop
                    ? ((position % el.duration) + el.duration) % el.duration
                    : Math.min(Math.max(0, position), el.duration)
                  if (Math.abs(el.currentTime - at) > 1e-5)
                    await new Promise((ok) => {
                      el.addEventListener('seeked', ok, { once: true })
                      el.currentTime = at
                    })
                })
              )
              await window.hfzReady()
              await document.fonts.ready
            }
            try {
              await Promise.race([
                seek(),
                new Promise((_, bad) => {
                  timer = setTimeout(() => bad(Error('Browser frame timed out')), timeout)
                })
              ])
            } finally {
              clearTimeout(timer)
            }
          },
          { time: t, fps: opts.fps, id: meta.id, timeout }
        )
        if (problems.length) throw problems[0]
        if (!opts.collectOnly) {
          const png = await tab.screenshot({ type: 'png', omitBackground: true })
          const image = await loadImage(Buffer.from(png))
          ctx.clearRect(0, 0, meta.width, meta.height)
          ctx.drawImage(image, 0, 0)
          present(
            meta.width,
            meta.height,
            Buffer.from(ctx.getImageData(0, 0, meta.width, meta.height).data.buffer)
          )
        }
      }
    }
  } catch (error) {
    await close()
    throw error
  }
}

import http from 'node:http'
import fs from 'node:fs'
import path from 'node:path'
import os from 'node:os'
import { randomUUID, createHash } from 'node:crypto'
import { WebSocketServer } from 'ws'
import { pipeline } from 'node:stream/promises'
import { render } from './jobs.mjs'
import { JobQueue } from './queue.mjs'
import { compile } from './compile.mjs'
import { editedHTML } from './edit.mjs'
import { registry, resolveEntry } from './registry.mjs'
import { selectEngine } from './engine.mjs'
import { analyzeAudio } from './analysis.mjs'
import { auditProject, repairProject } from './director.mjs'
import { diagnostic } from './module.mjs'
import { compatibility } from './compat.mjs'

const stamp = (file) => {
  try {
    const s = fs.statSync(file)
    return s.mtimeMs + ':' + s.size
  } catch {
    return 'missing'
  }
}
const fail = (status, message) => {
  throw Object.assign(Error(message), { status })
}
const content = async (req) => {
  let text = ''
  req.setEncoding('utf8')
  for await (const part of req) {
    text += part
    if (Buffer.byteLength(text) > 524288) fail(413, 'Request exceeds 512 KiB')
  }
  const parsed = JSON.parse(text || '{}')
  if (!parsed || Array.isArray(parsed) || typeof parsed !== 'object') fail(400, 'Expected JSON object')
  return parsed
}
const stampKey = (value) => createHash('sha256').update(JSON.stringify(value)).digest('hex')
const initial = () => ({ edits: {}, props: {} })
function lru(max) {
  const entries = new Map()
  let size = 0
  return {
    add(k, bytes) {
      if (bytes.length > max) return
      if (entries.has(k)) size -= entries.get(k).length
      entries.set(k, bytes)
      size += bytes.length
      while (size > max) {
        const first = entries.keys().next().value
        size -= entries.get(first).length
        entries.delete(first)
      }
    },
    get(k) {
      const v = entries.get(k)
      if (v) {
        entries.delete(k)
        entries.set(k, v)
      }
      return v
    },
    reset() {
      entries.clear()
      size = 0
    }
  }
}
export function studio(file, engine, port = 4173, defaults = {}) {
  const input = fs.realpathSync(file)
  let index = registry(input)
  const token = randomUUID(),
    temp = fs.mkdtempSync(path.join(os.tmpdir(), 'hfz-studio-'))
  const template = fs
    .readFileSync(new URL('./studio.html', import.meta.url), 'utf8')
    .replaceAll('__TOKEN__', token)
  const cache = lru(48 << 20),
    sockets = new WebSocketServer({ noServer: true, maxPayload: 4096 })
  const watchers = new Set(),
    states = new Map(),
    files = new Map(),
    work = new Set()
  let version = randomUUID(),
    previewing = 0,
    stopped = false
  const send = (type, data = {}) => {
    const packet = JSON.stringify({ type, ...data })
    for (const ws of sockets.clients)
      if (ws.readyState === 1 && ws.bufferedAmount < 1 << 20) ws.send(packet)
    for (const res of watchers) res.write('event: ' + type + '\ndata: ' + packet + '\n\n')
  }
  function state(comp) {
    if (!index.entries.some((c) => c.id === comp)) fail(404, 'Unknown composition')
    if (!states.has(comp))
      states.set(comp, { value: initial(), undo: [], redo: [], revision: 0, version: null })
    return states.get(comp)
  }
  function config(comp, data = {}, signal) {
    const value = state(comp).value
    const backend = data.backend ?? defaults.backend ?? 'cpu'
    if (!['cpu', 'auto', 'vulkan', 'metal', 'opencl', 'dx12'].includes(backend))
      fail(400, 'Unknown preview backend')
    const fps = data.fps == null ? defaults.fps : Number(data.fps)
    const scale = Number(data.scale ?? 1)
    if (![0.25, 0.5, 0.75, 1, 1.5, 2].includes(scale)) fail(400, 'Unsupported preview scale')
    return {
      comp,
      editable: true,
      props: data.props ?? value.props,
      edits: data.edits ?? value.edits,
      fps,
      backend,
      scale,
      hardware: backend !== 'cpu',
      signal,
      timeout: 30000
    }
  }
  const renderer = (opts) => (opts.backend === 'cpu' ? engine : selectEngine(opts))
  function track(source) {
    files.set(source, stamp(source))
  }
  track(index.file)
  for (const item of index.entries) track(item.src)
  const monitor = setInterval(() => {
    if (stopped) return
    let dirty = false
    for (const [name, old] of files)
      if (stamp(name) !== old) {
        track(name)
        dirty = true
      }
    if (!dirty) return
    version = randomUUID()
    cache.reset()
    try {
      index = registry(input)
      for (const value of states.values()) {
        value.version = null
        value.revision++
      }
      send('reload', { version })
    } catch (error) {
      send('problem', { message: error.message })
    }
  }, 450)
  monitor.unref()
  async function describe(comp, override) {
    const st = state(comp)
    if (!override && st.version === version) return st.meta
    const chosen = override ?? st.value
    const opts = config(comp, chosen)
    const scene = await compile(input, opts.fps, null, opts)
    try {
      for (const dep of scene.dependencies) track(dep)
      const { id, width, height, count, fps, duration, tracks, vars, defaultProps } = scene
      const schema = resolveEntry(input, opts).schema
      const list = index.entries.map(({ id, type, folder }) => ({ id, type, folder }))
      const safeTracks = tracks.map((t) => ({
        ...t,
        src: t.src && path.isAbsolute(t.src) ? path.basename(t.src) : t.src
      }))
      const meta = {
        id,
        width,
        height,
        count,
        fps,
        duration,
        tracks: safeTracks,
        vars,
        defaultProps,
        schema,
        compositions: list,
        version,
        revision: st.revision,
        edits: chosen.edits,
        props: chosen.props,
        canUndo: !!st.undo.length,
        canRedo: !!st.redo.length,
        sound: !!scene.audio.length,
        gpu: fs.existsSync(selectEngine({ gpu: true })),
        hasAudio: !!scene.audio.length
      }
      if (!override) {
        st.meta = meta
        st.version = version
      }
      return meta
    } finally {
      await scene.close()
    }
  }
  async function update(comp, body) {
    const st = state(comp)
    if (st.busy || body.revision !== st.revision)
      fail(409, 'Another editor updated this composition. Reload and retry.')
    st.busy = true
    const oldVersion = version
    try {
      const history = body.action
      const value =
        history === 'undo'
          ? st.undo.at(-1)
          : history === 'redo'
            ? st.redo.at(-1)
            : history === 'reset'
              ? initial()
              : { edits: body.edits ?? st.value.edits, props: body.props ?? st.value.props }
      if (!value) fail(409, 'History is empty')
      const meta = await describe(comp, value)
      if (oldVersion !== version) fail(409, 'Source changed while updating')
      if (history === 'undo') {
        st.redo.push(st.value)
        st.undo.pop()
      } else {
        st.undo.push(st.value)
        if (st.undo.length > 100) st.undo.shift()
        if (history === 'redo') st.redo.pop()
        else st.redo.length = 0
      }
      st.value = value
      st.revision++
      st.version = version
      st.meta = { ...meta, revision: st.revision, canUndo: !!st.undo.length, canRedo: !!st.redo.length }
      send('revision', { comp, revision: st.revision, client: body.client })
      return st.meta
    } finally {
      st.busy = false
    }
  }
  const queue = new JobQueue(
    async (data, { id, signal, progress }) => {
      const opts = { ...data.opts, signal, onProgress: progress, crf: data.crf, mute: data.mute }
      const dest = path.join(temp, id + '.' + data.ext)
      const result = await render(input, 'render', dest, opts, renderer(opts))
      return { ...result, bytes: fs.statSync(dest).size, ext: data.ext }
    },
    {
      capacity: 8,
      retention: 24,
      dispose: (id, data) => fs.rmSync(path.join(temp, id + '.' + data.ext), { force: true })
    }
  )
  queue.on('change', (job) => send('job', { job }))
  queue.on('remove', (id) => send('removed', { id }))
  const localHost = (req) =>
    req.headers.host === '127.0.0.1:' + server.address().port &&
    (!req.headers.origin || req.headers.origin === 'http://' + req.headers.host)
  const server = http.createServer(async (req, res) => {
    const reply = (status, body, type = 'application/json') => {
      if (res.destroyed || res.headersSent) return
      res.writeHead(status, { 'Content-Type': type })
      res.end(type === 'application/json' ? JSON.stringify(body) : body)
    }
    const json = (data) => reply(200, data)
    res.setHeader('Cache-Control', 'no-store')
    res.setHeader('Cross-Origin-Resource-Policy', 'same-origin')
    res.setHeader('X-Frame-Options', 'DENY')
    res.setHeader('X-Content-Type-Options', 'nosniff')
    res.setHeader('Referrer-Policy', 'no-referrer')
    if (!localHost(req)) return reply(403, { error: 'Invalid host or origin' })
    const url = new URL(req.url, 'http://' + req.headers.host)
    const route = url.pathname,
      method = req.method
    if (route === '/' && method === 'GET') return reply(200, template, 'text/html; charset=utf-8')
    if (route === '/favicon.ico') return reply(204, '', 'text/plain')
    if (
      /^\/studio\/(?:app|inspector|timeline|jobs|icons|preview)\.mjs$/.test(route) ||
      route === '/studio/theme.css'
    ) {
      return reply(
        200,
        fs.readFileSync(new URL('.' + route, import.meta.url)),
        route.endsWith('css') ? 'text/css' : 'text/javascript'
      )
    }
    if (
      req.headers['x-hfz'] !== token &&
      !(route === '/events' && url.searchParams.get('auth') === token)
    )
      return reply(403, { error: 'Token required' })
    const controller = new AbortController()
    work.add(controller)
    res.on('close', () => {
      if (!res.writableEnded) controller.abort()
    })
    const sendFile = async (dest, type, attachment) => {
      if (attachment) res.setHeader('Content-Disposition', 'attachment; filename="' + attachment + '"')
      res.writeHead(200, { 'Content-Type': type, 'Content-Length': fs.statSync(dest).size })
      await pipeline(fs.createReadStream(dest), res)
    }
    try {
      if (route === '/health')
        return json({ version: '0.1.0', ready: true, online: sockets.clients.size })
      if (route === '/events') {
        res.writeHead(200, { 'Content-Type': 'text/event-stream', Connection: 'keep-alive' })
        res.write('event: ready\ndata: {}\n\n')
        watchers.add(res)
        res.on('close', () => watchers.delete(res))
        return
      }
      const data = method === 'POST' ? await content(req) : {}
      const comp = data.comp ?? url.searchParams.get('comp') ?? defaults.comp ?? index.defaultId
      if (route === '/meta' && method === 'GET') return json(await describe(comp))
      if (route === '/jobs' && method === 'GET') return json(queue.list())
      const action = route.match(/^\/jobs\/([\da-f-]+)(?:\/(cancel|retry|download))?$/)
      if (action) {
        const [, id, methodName] = action
        if (method === 'POST' && methodName === 'cancel') return json(queue.cancel(id))
        if (method === 'POST' && methodName === 'retry') return json(queue.retry(id))
        if (method === 'DELETE' && !methodName) {
          queue.remove(id)
          return json({ removed: true })
        }
        if (method === 'GET' && !methodName) return json(queue.get(id))
        if (method === 'GET' && methodName === 'download') {
          const job = queue.get(id)
          if (job.status !== 'completed') fail(409, 'Job incomplete')
          const ext = job.result.ext
          return await sendFile(
            path.join(temp, id + '.' + ext),
            {
              mp4: 'video/mp4',
              mov: 'video/quicktime',
              webm: 'video/webm',
              gif: 'image/gif',
              mkv: 'video/x-matroska'
            }[ext],
            'hfzero-' + id.slice(0, 8) + '.' + ext
          )
        }
      }
      if (method !== 'POST') fail(404, 'Unknown operation')
      if (route === '/edit') return json(await update(comp, data))
      const opts = config(comp, data, controller.signal)
      if (route === '/compat') return json(compatibility(input, opts))
      if (route === '/jobs') {
        const ext = data.format ?? 'mp4'
        if (!['mp4', 'mov', 'webm', 'gif', 'mkv'].includes(ext)) fail(400, 'Unknown export format')
        const crf = +(data.crf ?? 17)
        if (!Number.isInteger(crf) || crf < 0 || crf > 51) fail(400, 'CRF outside 0–51')
        const result = queue.add(
          { opts: { ...opts, signal: undefined }, ext, crf, mute: !!data.mute },
          comp + ' · ' + ext.toUpperCase(),
          req.headers['idempotency-key']
        )
        return reply(202, result)
      }
      if (route === '/source') {
        const source = resolveEntry(input, opts).spec.src
        const html = editedHTML(
          fs.readFileSync(source, 'utf8'),
          opts.edits,
          false,
          Object.keys(opts.props).length ? opts.props : null
        )
        res.setHeader('Content-Disposition', 'attachment; filename="edited.html"')
        return reply(200, html, 'application/octet-stream')
      }
      if (!['/audit', '/heal', '/frame', '/video', '/audio', '/analysis'].includes(route))
        fail(404, 'Unknown preview type')
      if (previewing >= 4) fail(429, 'Too many active previews')
      previewing++
      try {
        const chosen = renderer(opts)
        if (route === '/audit') return json(await auditProject(input, opts, chosen))
        if (route === '/heal') return json(await repairProject(input, null, opts, chosen))
        const type = route === '/video' ? 'mp4' : route === '/frame' ? 'png' : 'wav'
        const time = Number(data.time ?? 0)
        const key = stampKey([version, route, time, opts])
        if (type === 'png') {
          const bytes = cache.get(key)
          if (bytes) {
            res.setHeader('X-HFZ-Cache', 'hit')
            return reply(200, bytes, 'image/png')
          }
        }
        const dest = path.join(temp, randomUUID() + '.' + type)
        try {
          const mode = type === 'mp4' ? 'render' : type === 'wav' ? 'audio' : 'still'
          await render(
            input,
            mode,
            dest,
            { ...opts, time, alpha: type === 'png', audioEngine: engine },
            chosen
          )
          if (route === '/analysis') return json(await analyzeAudio(dest, { signal: opts.signal }))
          if (type === 'png') {
            const bytes = fs.readFileSync(dest)
            cache.add(key, bytes)
            res.setHeader('X-HFZ-Cache', 'miss')
            return reply(200, bytes, 'image/png')
          }
          return await sendFile(dest, type === 'mp4' ? 'video/mp4' : 'audio/wav')
        } finally {
          fs.rmSync(dest, { force: true })
        }
      } finally {
        previewing--
      }
    } catch (e) {
      if (!res.headersSent && !res.destroyed)
        reply(e.status || 400, { error: e.message, diagnostic: diagnostic(e) })
    } finally {
      work.delete(controller)
    }
  })
  server.on('upgrade', (req, socket, head) => {
    if (
      !localHost(req) ||
      req.url !== '/live' ||
      req.headers['sec-websocket-protocol'] !== 'hfz.' + token
    ) {
      socket.destroy()
      return
    }
    sockets.handleUpgrade(req, socket, head, (ws) => {
      ws.on('error', () => ws.terminate())
      ws.on('close', () => send('presence', { count: sockets.clients.size }))
      send('presence', { count: sockets.clients.size })
    })
  })
  const close = server.close.bind(server)
  server.close = (fn) => {
    stopped = true
    clearInterval(monitor)
    for (const ws of sockets.clients) ws.terminate()
    sockets.close()
    for (const res of watchers) res.end()
    for (const c of work) c.abort()
    return close(fn)
  }
  server.on('close', () => {
    queue.close().finally(() => fs.rmSync(temp, { recursive: true, force: true }))
  })
  server.listen(port, '127.0.0.1', () => console.log('http://127.0.0.1:' + server.address().port))
  return server
}

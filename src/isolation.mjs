import fs from 'node:fs'
import path from 'node:path'
import { spawn, execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { once } from 'node:events'
import { randomUUID } from 'node:crypto'
import { pipeline } from 'node:stream/promises'
import { Transform } from 'node:stream'
import { inside } from './registry.mjs'

const run = promisify(execFile)
const extensions =
  /\.(?:html?|css|json|txt|js|mjs|ts|svg|jpe?g|png|bmp|webp|gif|avif|wav|aif{1,2}|aac|flac|mp3|m4a|oga|opus|ogg|mp4|mov|webm|mkv|vtt|srt|ttf|otf|woff2?|gltf|glb|bin|lottie|riv|qoi|rscene|skia)$/i
const privatePart = (s) =>
  !s ||
  s.startsWith('.') ||
  ['node_modules', 'vendor', 'dist', 'build', 'renders', 'keys.env'].includes(s)
export function publicPath(name) {
  if (
    typeof name !== 'string' ||
    name.length > 512 ||
    !extensions.test(name) ||
    /[\\:\x00-\x1f]/.test(name) ||
    name.split('/').some(privatePart)
  )
    throw Error('Invalid project path')
  return name
}
const maxBytes = 96 << 20
export function validatePackage(pack) {
  if (
    !pack ||
    pack.schema !== 'hfz-project/1' ||
    !Array.isArray(pack.files) ||
    !pack.files.length ||
    pack.files.length > 2048
  )
    throw Error('Invalid project package')
  const seen = new Set()
  let bytes = 0
  for (const f of pack.files) {
    const name = publicPath(f.path)
    if (
      seen.has(name) ||
      typeof f.data !== 'string' ||
      f.data.length % 4 ||
      !/^[A-Za-z0-9+/]*={0,2}$/.test(f.data)
    )
      throw Error('Invalid file or duplicate path')
    bytes += Buffer.byteLength(f.data, 'base64')
    if (bytes > maxBytes) throw Error('Project exceeds 96 MiB upload limit')
    seen.add(name)
  }
  if (!seen.has(pack.entry) || !/(?:\.html?|\.json)$/i.test(pack.entry))
    throw Error('Missing HTML or registry entry')
  return bytes
}
// Packaging walks files only. It never evaluates scripts or reads symlinks.
export function packageDirectory(input) {
  const entry = fs.realpathSync(input)
  const directory = fs.statSync(entry).isDirectory()
  const base = directory ? entry : path.dirname(entry)
  const pack = {
    schema: 'hfz-project/1',
    entry: directory
      ? fs.existsSync(path.join(base, 'hfz.json'))
        ? 'hfz.json'
        : 'index.html'
      : path.basename(entry),
    files: []
  }
  let bytes = 0
  function visit(folder, level) {
    if (level > 24) throw Error('Project directory nesting limit')
    for (const dirent of fs.readdirSync(folder, { withFileTypes: true })) {
      if (privatePart(dirent.name) || dirent.isSymbolicLink()) continue
      const file = path.join(folder, dirent.name)
      if (dirent.isDirectory()) {
        visit(file, level + 1)
        continue
      }
      if (!dirent.isFile() || !extensions.test(file)) continue
      if (!inside(base, fs.realpathSync(file))) throw Error('Outside project')
      const name = publicPath(path.relative(base, file).split(path.sep).join('/'))
      bytes += fs.statSync(file).size
      if (bytes > maxBytes || pack.files.length >= 2048) throw Error('Create a smaller project package')
      pack.files.push({ path: name, data: fs.readFileSync(file).toString('base64') })
    }
  }
  visit(base, 0)
  validatePackage(pack)
  return pack
}
const accepted = [
  'comp',
  'props',
  'fps',
  'scale',
  'codec',
  'time',
  'start',
  'end',
  'mute',
  'limiter',
  'crf',
  'alpha',
  'format',
  'rf64',
  'antialias',
  'samples',
  'angle',
  'filter',
  'sampleRate'
]
export function sanitizeRender(input) {
  const mode = input.mode || 'render'
  const allowed = {
    render: ['mp4', 'mkv', 'mov', 'webm', 'gif'],
    still: ['png', 'jpg', 'webp'],
    audio: ['wav', 'rf64', 'flac', 'm4a', 'mp3', 'opus'],
    compile: ['hfz'],
    check: ['json'],
    inspect: ['json']
  }
  if (!Object.hasOwn(allowed, mode)) throw Error('Invalid job mode')
  const ext = input.ext ?? allowed[mode][0]
  if (!allowed[mode].includes(ext)) throw Error('Invalid output format')
  const opts = Object.fromEntries(
    accepted.filter((key) => input.options?.[key] != null).map((k) => [k, input.options[k]])
  )
  if (opts.codec && !['h264', 'h265', 'vp9', 'prores', 'gif', 'av1', 'ffv1'].includes(opts.codec))
    throw Error('Invalid codec')
  for (const k of ['fps', 'time', 'end', 'start', 'crf', 'scale', 'angle', 'samples']) {
    if (k in opts && !Number.isFinite(opts[k])) throw Error('Invalid job ' + k)
  }
  if (opts.samples > 32 || opts.scale > 2 || opts.fps > 120 || opts.end > 3600)
    throw Error('Render configuration exceeds sandbox limits')
  return { mode, ext, options: opts }
}
export function containerArgs(name, image = 'hfzero:local') {
  if (!/^[a-z0-9][a-z0-9./:_@-]+$/i.test(image)) throw Error('Invalid worker image')
  return [
    'run',
    '--rm',
    '--pull=never',
    '--name',
    name,
    '-i',
    '--init',
    '--network=none',
    '--read-only',
    '--cap-drop=ALL',
    '--security-opt=no-new-privileges:true',
    '--user=65532:65532',
    '--ipc=private',
    '--pids-limit=192',
    '--cpus=3',
    '--memory=3072m',
    '--memory-swap=3072m',
    '--ulimit=nofile=256:256',
    '--ulimit=core=0:0',
    '--ulimit=fsize=536870912:536870912',
    '--tmpfs=/tmp:rw,nosuid,nodev,noexec,size=1024m,mode=1777',
    '--env=HOME=/tmp',
    '--env=RAYON_NUM_THREADS=2',
    '--entrypoint=node',
    image,
    'src/isolate-worker.mjs'
  ]
}
export async function isolated(pack, request, dest, { signal, timeout = 180000, image, progress } = {}) {
  validatePackage(pack)
  const data = sanitizeRender(request)
  signal?.throwIfAborted()
  const name = 'hfz-' + randomUUID()
  const child = spawn('docker', containerArgs(name, image), { stdio: ['pipe', 'pipe', 'pipe'] })
  const done = once(child, 'close')
  const stop = async () => {
    child.kill()
    await run('docker', ['rm', '--force', name], { timeout: 10000 }).catch(() => {})
  }
  let timedOut = false,
    log = '',
    bytes = 0
  const timer = setTimeout(() => {
    timedOut = true
    void stop()
  }, timeout)
  const onCancel = () => void stop()
  signal?.addEventListener('abort', onCancel, { once: true })
  const cap = new Transform({
    transform(chunk, _, cb) {
      bytes += chunk.length
      if (bytes > 536870912) return cb(Error('Sandbox output exceeds limit'))
      cb(null, chunk)
    }
  })
  child.stderr.setEncoding('utf8')
  child.stderr.on('data', (part) => {
    log = (log + part).slice(-4096)
    for (const m of part.matchAll(/HFZ_PROGRESS ([0-9.]+)/g)) progress?.(Math.min(1, Number(m[1])))
  })
  fs.mkdirSync(path.dirname(dest), { recursive: true })
  const temp = fs.mkdtempSync(path.join(path.dirname(dest), '.hfz-isolate-'))
  const staged = path.join(temp, 'artifact')
  try {
    const [[code]] = await Promise.all([
      done,
      pipeline([Buffer.from(JSON.stringify({ ...data, pack }))], child.stdin),
      pipeline(child.stdout, cap, fs.createWriteStream(staged, { flags: 'wx', mode: 0o600 }))
    ])
    if (code || !bytes) throw Error('Sandbox failed with status ' + code)
    signal?.throwIfAborted()
    if (timedOut) throw Error('Deadline exceeded')
    fs.copyFileSync(staged, dest, fs.constants.COPYFILE_EXCL)
    const values = Array.from(log.matchAll(/^HFZ_RESULT (\d+) (\d+) (\d+)$/gm)).at(-1)
    const [count, width, height] = (values?.slice(1) ?? []).map(Number)
    const stats =
      count > 0 && count <= 1e7 && width <= 8192 && height <= 8192 ? { count, width, height } : {}
    return { mode: data.mode, bytes, ext: data.ext, ...stats }
  } catch (e) {
    await stop()
    signal?.throwIfAborted()
    if (timedOut) throw Error('Sandbox deadline exceeded')
    throw Object.assign(Error(e.message), { code: 'HFZ_SANDBOX', workerLog: log })
  } finally {
    clearTimeout(timer)
    signal?.removeEventListener('abort', onCancel)
    fs.rmSync(temp, { recursive: true, force: true })
  }
}

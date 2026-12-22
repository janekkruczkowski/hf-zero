import fs from 'node:fs'
import path from 'node:path'
import { createHash } from 'node:crypto'
import { createRequire } from 'node:module'
import { compile } from './compile.mjs'
import { registry, inside, localFile } from './registry.mjs'

const require = createRequire(import.meta.url)
const slash = (value) => value.split(path.sep).join('/')
const manifest = 'hfz-bundle.json'
async function digest(file) {
  const hash = createHash('sha256')
  for await (const part of fs.createReadStream(file)) hash.update(part)
  return hash.digest('hex')
}
function allowed(name) {
  if (
    name === manifest ||
    name
      .split('/')
      .some(
        (s) =>
          ['.git', '.ssh', '.aws', '.secrets', '.npmrc', 'keys.env'].includes(s) ||
          /^\.env(?:$|\.)/.test(s) ||
          /\.(?:p12|pfx|key|pem)$/i.test(s)
      )
  )
    throw Error('Private or reserved bundle path ' + name)
}
export async function verifyBundle(dir) {
  const base = fs.realpathSync(dir)
  const data = JSON.parse(fs.readFileSync(localFile(base, manifest), 'utf8'))
  if (data.schema !== 'hfz-bundle/1' || !Array.isArray(data.files))
    throw Error('Invalid HF Zero bundle manifest')
  const seen = new Set()
  for (const entry of data.files) {
    allowed(entry.path)
    const file = localFile(base, entry.path)
    if (
      seen.has(file) ||
      slash(path.relative(base, file)) !== entry.path ||
      fs.statSync(file).size !== entry.bytes ||
      (await digest(file)) !== entry.sha256
    )
      throw Error('Invalid bundle entry ' + entry.path)
    seen.add(file)
  }
  if (!seen.has(localFile(base, data.entry))) throw Error('Missing bundle entry')
  return { entry: data.entry, files: seen.size, bytes: data.files.reduce((n, f) => n + f.bytes, 0) }
}
export async function bundle(input, out, options = {}) {
  const index = registry(input),
    base = index.root
  const dest = path.resolve(out)
  if (fs.existsSync(dest)) throw Error('Output already exists')
  const deps = new Set([index.file])
  const entries = []
  for (const spec of index.entries) {
    const current = options.comp ? options.comp === spec.id : spec.id === index.defaultId
    const props = options.compositionProps?.[spec.id] ?? (current ? options.props : undefined)
    const scene = await compile(input, options.fps, null, {
      ...options,
      registry: index,
      comp: spec.id,
      props,
      collectOnly: true,
      alpha: false
    })
    try {
      // Evaluate dynamic DOM changes at the actual render times. No video
      // decoding, extension subprocesses, or intermediate frames are needed.
      if (options.scan !== false)
        for await (const _ of scene.stream()) {
        }
      for (const src of scene.dependencies) deps.add(src)
      entries.push({
        id: spec.id,
        src: slash(path.relative(base, spec.src)),
        count: scene.count,
        fps: scene.fps
      })
    } finally {
      await scene.close()
    }
  }
  for (const name of options.assets ?? []) deps.add(localFile(base, name))
  fs.mkdirSync(path.dirname(dest), { recursive: true })
  const staging = fs.mkdtempSync(dest + '.partial-')
  try {
    const files = []
    for (const src of [...deps].sort()) {
      if (!inside(base, src)) throw Error('Outside project')
      const name = slash(path.relative(base, src))
      allowed(name)
      const target = path.join(staging, name)
      fs.mkdirSync(path.dirname(target), { recursive: true })
      fs.copyFileSync(src, target, fs.constants.COPYFILE_EXCL)
      files.push({ path: name, bytes: fs.statSync(target).size, sha256: await digest(target) })
    }
    const data = {
      schema: 'hfz-bundle/1',
      entry: slash(path.relative(base, index.file)),
      compositions: entries,
      files
    }
    fs.writeFileSync(path.join(staging, manifest), JSON.stringify(data, null, 2) + '\n', { flag: 'wx' })
    const summary = await verifyBundle(staging)
    fs.renameSync(staging, dest)
    return summary
  } finally {
    fs.rmSync(staging, { recursive: true, force: true })
  }
}

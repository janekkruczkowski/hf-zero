// Sites are immutable, versioned source packages. Only a trusted coordinator
// with the caller's pinned digest may load and evaluate the HTML.
import { randomUUID, createHash } from 'node:crypto'
import fs from 'node:fs/promises'
import path from 'node:path'
import { objectStore, keyFor } from './storage.mjs'
import { packageDirectory, validatePackage } from '../src/isolation.mjs'
const digest = (bytes) => createHash('sha256').update(bytes).digest('hex')
export async function deploySite(options) {
  const store = await objectStore(options)
  const siteId = randomUUID(),
    source = options.input ?? options.entryPoint
  const pack = options.pack ?? packageDirectory(source)
  const bytes = validatePackage(pack)
  const encoded = Buffer.from(JSON.stringify(pack))
  const name = options.name ?? path.basename(pack.entry)
  if (typeof name !== 'string' || name.trim().length < 1 || name.length > 160)
    throw Error('Invalid site name')
  const meta = {
    siteId,
    name,
    bytes,
    files: pack.files.length,
    siteSha256: digest(encoded),
    createdAt: Date.now()
  }
  const project = keyFor(siteId, 'project.json')
  await store.put(project, encoded, 'application/json')
  try {
    await store.put(keyFor(siteId, 'site.json'), Buffer.from(JSON.stringify(meta)), 'application/json')
  } catch (e) {
    await store.delete(project)
    throw e
  }
  return meta
}
export async function getSites(options) {
  const store = await objectStore(options)
  const keys = await store.list('site.json')
  const result = []
  for (const key of keys) {
    const site = JSON.parse((await store.get(key)).toString('utf8'))
    if (key !== keyFor(site.siteId, 'site.json')) throw Error('Invalid site manifest')
    result.push(site)
  }
  return result.sort((a, b) => b.createdAt - a.createdAt)
}
export async function deleteSite(options) {
  const store = await objectStore(options)
  const id = options.siteId
  const meta = keyFor(id, 'site.json')
  if (!(await store.has(meta))) throw Error('Unknown site')
  await store.delete(keyFor(id, 'project.json'))
  await store.delete(meta)
  return { deleted: true, siteId: id }
}
export async function unpackSite(store, id, expected, work) {
  if (!/^[0-9a-f]{64}$/.test(expected)) throw Error('Expected siteSha256 from a trusted deployment')
  const data = await store.get(keyFor(id, 'project.json'))
  if (data.length > 135 * 1024 * 1024 || digest(data) !== expected)
    throw Error('Invalid site payload or checksum')
  const pack = JSON.parse(data.toString('utf8'))
  validatePackage(pack)
  const root = path.join(work, 'source')
  await fs.mkdir(root, { mode: 0o700 })
  for (const part of pack.files) {
    const file = path.join(root, part.path)
    await fs.mkdir(path.dirname(file), { recursive: true, mode: 0o700 })
    await fs.writeFile(file, Buffer.from(part.data, 'base64'), { flag: 'wx', mode: 0o600 })
  }
  return path.join(root, pack.entry)
}

import path from 'node:path'
import fs from 'node:fs'
import Ajv from 'ajv'
import { parse } from 'parse5'

const plain = (x) => x && typeof x === 'object' && !Array.isArray(x)
export function inside(root, target) {
  const relative = path.relative(root, target)
  return relative !== '..' && !relative.startsWith('..' + path.sep) && !path.isAbsolute(relative)
}
export function localFile(base, reference, from = base) {
  if (
    typeof reference !== 'string' ||
    !reference ||
    reference.includes('\0') ||
    /^[\\/]{2}/.test(reference) ||
    (/^[a-z]+:/i.test(reference) &&
      !(process.platform === 'win32' && /^[a-z]:[\\/](?![\\/])/i.test(reference)))
  )
    throw Error('Expected a local asset: ' + reference)
  const target = fs.realpathSync(path.resolve(from, reference))
  if (!inside(base, target) || !fs.statSync(target).isFile())
    throw Error('Asset outside project or not a file: ' + reference)
  return target
}
// In a nested Hyperframes composition bare assets/ and compositions/ refer
// to the project. Preserve explicit ./ and ../ imports and older local trees.
export function projectFile(base, reference, from = base) {
  if (
    from !== base &&
    typeof reference === 'string' &&
    /^(assets|compositions)\//.test(reference) &&
    !reference.split('/').includes('..') &&
    fs.existsSync(path.resolve(base, reference))
  ) {
    return localFile(base, reference)
  }
  return localFile(base, reference, from)
}
export function parseRate(rate) {
  if (!/^\d+(?:\.\d+)?(?:\/\d+)?$/.test(String(rate))) throw Error('Invalid fps')
  const [n, d = 1] = String(rate).split('/').map(Number)
  const fps = n / d
  if (!(fps > 0 && fps <= 240)) throw Error('Invalid fps')
  return fps
}
function htmlEntries(file) {
  const entries = []
  function visit(n) {
    const attrs = Object.fromEntries((n.attrs || []).map((x) => [x.name, x.value]))
    if (attrs['data-composition-id'] && !attrs['data-composition-src']) {
      const entry = {
        id: attrs['data-composition-id'],
        fps: attrs['data-fps'],
        type: 'data-still' in attrs ? 'still' : 'video',
        defaultProps: {},
        folder: attrs['data-folder'] || ''
      }
      for (const field of JSON.parse(attrs['data-composition-variables'] || '[]'))
        entry.defaultProps[field.id] = field.default
      if (attrs['data-props-schema']) entry.schema = JSON.parse(attrs['data-props-schema'])
      entries.push(entry)
    }
    for (const child of (n.content ?? n).childNodes || []) visit(child)
  }
  visit(parse(fs.readFileSync(file, 'utf8')))
  return entries
}
export function registry(input) {
  let file = fs.realpathSync(input)
  if (fs.statSync(file).isDirectory())
    file = localFile(file, fs.existsSync(path.join(file, 'hfz.json')) ? 'hfz.json' : 'index.html')
  const root = path.dirname(file)
  const entries = []
  let defaultId
  function add(spec, folder = '') {
    if (typeof spec === 'string') spec = { src: spec }
    if (!plain(spec)) throw Error('Invalid registry entry')
    const src = localFile(root, spec.src)
    const scenes = htmlEntries(src)
    if (!scenes.length) throw Error('Missing data-composition-id in ' + spec.src)
    const selected = spec.composition ?? (scenes.length > 1 ? spec.id : undefined)
    if (selected && !scenes.some((x) => x.id === selected))
      throw Error('Unknown source composition ' + selected)
    for (const scene of scenes.filter((s) => !selected || s.id === selected)) {
      const id = spec.id ?? scene.id
      if (typeof id !== 'string' || !id.trim() || entries.some((e) => e.id === id))
        throw Error('Invalid or duplicate composition id ' + id)
      const defaultProps = { ...scene.defaultProps, ...spec.defaultProps }
      const type = spec.type ?? scene.type
      if (!['still', 'video'].includes(type)) throw Error('Invalid composition type ' + type)
      entries.push({
        ...scene,
        ...spec,
        id,
        type,
        composition: scene.id,
        folder: spec.folder ?? (folder || scene.folder),
        defaultProps,
        src
      })
    }
  }
  if (file.endsWith('.json')) {
    const manifest = JSON.parse(fs.readFileSync(file, 'utf8'))
    defaultId = manifest.default
    function walk(node, folder = '') {
      for (const item of node.compositions ?? []) add(item, folder)
      for (const group of node.folders ?? []) {
        if (!group.name || /[\\/]/.test(group.name)) throw Error('Invalid folder name')
        walk(group, [folder, group.name].filter(Boolean).join('/'))
      }
    }
    walk(manifest)
  } else add({ src: file })
  if (!entries.length || (defaultId && !entries.some((x) => x.id === defaultId)))
    throw Error('Invalid default or empty composition registry')
  return { file, root, entries, defaultId: defaultId ?? entries[0].id }
}
export function resolveEntry(input, options = {}) {
  const index = options.registry ?? registry(input)
  const id = options.comp ?? options.compositionId ?? index.defaultId
  const spec = index.entries.find((x) => x.id === id)
  if (!spec)
    throw Error(
      'Unknown composition ' + id + ' (available: ' + index.entries.map((e) => e.id).join(', ') + ')'
    )
  if (options.props != null && !plain(options.props)) throw Error('Expected an object for props')
  const props = structuredClone({ ...spec.defaultProps, ...options.props })
  const dependencies = new Set([index.file, spec.src])
  // A project can pin URLs to local files without any network access.
  const resources = new Map()
  if (fs.existsSync(path.join(index.root, 'hfz.assets.json'))) {
    const source = localFile(index.root, 'hfz.assets.json')
    const mapping = JSON.parse(fs.readFileSync(source, 'utf8'))
    if (!plain(mapping)) throw Error('Expected an object in hfz.assets.json')
    dependencies.add(source)
    for (const [url, name] of Object.entries(mapping)) {
      if (!/^https?:\/\//i.test(url) || typeof name !== 'string' || path.isAbsolute(name))
        throw Error('Expected a remote URL mapped to a project-relative file')
      const file = localFile(index.root, name)
      resources.set(url, file)
      dependencies.add(file)
    }
  }
  let schema = spec.schema
  if (typeof schema === 'string') {
    const file = localFile(index.root, schema)
    dependencies.add(file)
    schema = JSON.parse(fs.readFileSync(file, 'utf8'))
  }
  if (schema != null) {
    const ajv = new Ajv({
      allErrors: true,
      useDefaults: true,
      ownProperties: true,
      strictSchema: false,
      logger: false
    })
    ajv.addFormat('color', /^(?:#[a-f\d]{3,8}|[a-z]+|(?:rgb|hsl)a?\([^)]+\))$/i)
    const validate = ajv.compile(schema)
    if (!validate(props))
      throw Object.assign(
        Error(
          'Invalid props for ' +
            id +
            ': ' +
            validate.errors.map((e) => (e.instancePath || '/') + ' ' + e.message).join(', ')
        ),
        { code: 'HFZ_PROPS', file: spec.src, details: validate.errors }
      )
  }
  for (const name of spec.assets ?? []) dependencies.add(localFile(index.root, name))
  const fps = parseRate(options.fps ?? spec.fps ?? 30)
  const meta = {}
  for (const name of ['width', 'height', 'duration', 'durationInFrames']) {
    if (spec[name] == null) continue
    const value = plain(spec[name]) ? props[spec[name].prop] : spec[name]
    if (!Number.isFinite(value) || value <= 0 || (name !== 'duration' && !Number.isSafeInteger(value)))
      throw Error('Invalid composition ' + name)
    meta[name] = value
  }
  if (meta.durationInFrames) meta.duration = meta.durationInFrames / fps
  if (spec.type === 'still') meta.duration = 1 / fps
  return { index, spec, props, fps, meta, dependencies, schema, resources }
}

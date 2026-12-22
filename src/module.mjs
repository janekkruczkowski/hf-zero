import path from 'node:path'
import fs from 'node:fs'
import { createRequire, SourceMap } from 'node:module'
const require = createRequire(import.meta.url)
// esbuild runs only for module scripts. Plain HTML/GSAP stays dependency-free
// at evaluation time. Resolve the graph once and record each local import.
export function moduleScript(file, source, local, line = 0) {
  const dir = path.dirname(file)
  let result
  try {
    result = require('esbuild').buildSync({
      absWorkingDir: dir,
      stdin: {
        contents: '\n'.repeat(line) + source,
        sourcefile: path.basename(file),
        resolveDir: dir,
        loader: /\.tsx?$/.test(file) ? 'tsx' : 'js'
      },
      write: false,
      bundle: true,
      format: 'iife',
      platform: 'browser',
      target: 'es2022',
      metafile: true,
      sourcemap: 'external',
      outfile: 'hfz-bundled.js',
      logLevel: 'silent',
      legalComments: 'none'
    })
  } catch (error) {
    const detail = error.errors?.[0],
      pos = detail?.location
    throw Object.assign(Error(detail?.text ?? error.message), {
      code: 'HFZ_MODULE',
      file: pos?.file ? path.resolve(dir, pos.file) : file,
      line: pos?.line,
      column: pos?.column + 1
    })
  }
  for (const name of Object.keys(result.metafile.inputs)) {
    if (name.startsWith('<')) continue
    local(name, dir)
  }
  const map = result.outputFiles.find((f) => f.path.endsWith('.js.map'))
  const code = result.outputFiles.find((f) => f.path.endsWith('.js')).text
  return {
    code,
    map: map && typeof SourceMap === 'function' ? new SourceMap(JSON.parse(map.text)) : undefined
  }
}
export function diagnostic(error, input) {
  const result = {
    code: error.code || 'HFZ_ERROR',
    message: error.reason || error.message || String(error)
  }
  let file = error.file
  let line = error.line,
    column = error.column
  const frames = String(error.stack || '').split('\n')
  for (const frame of frames) {
    const found = frame.match(/(\/[^()\n]+?\.(?:html?|m?js|tsx?|css)):(\d+):(\d+)\)?$/i)
    if (!found || (file && found[1] !== file) || (!file && !/\.(?:html?|css)$/.test(found[1]))) continue
    file = found[1]
    line ??= +found[2]
    column ??= +found[3]
    break
  }
  if (file || input) result.file = file || input
  if (line != null && line > 0) result.line = line
  if (column != null && column > 0) result.column = column
  if (error.time != null) result.time = error.time
  if (error.frame != null) result.frame = error.frame
  if (error.details) result.details = error.details
  if (error.selector) result.selector = error.selector
  if (file && line > 0 && /\.(?:html?|css|m?js|ts|json)$/i.test(file)) {
    try {
      if (fs.statSync(file).size < 8 * 1024 * 1024)
        result.excerpt = fs.readFileSync(file, 'utf8').split(/\r?\n/)[line - 1]?.slice(0, 200)
    } catch {}
  }
  return result
}

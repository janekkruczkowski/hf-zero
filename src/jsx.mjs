import fs from 'node:fs'
import path from 'node:path'
import vm from 'node:vm'
import { createRequire } from 'node:module'
import React from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { parse } from 'parse5'
import { build } from 'esbuild'
import { inside } from './registry.mjs'
import * as html from '../sdk/html.mjs'

const require = createRequire(import.meta.url)
// Only trusted templates. Run once when authoring, never once per output frame.
export async function compileHTML(input, { output, props = {}, timeout = 30000 } = {}) {
  const file = fs.realpathSync(input)
  const root = path.dirname(file)
  if (!/\.[jt]sx$/i.test(file)) throw Error('Expected a .jsx or .tsx template')
  if (output && !/\.html?$/i.test(output)) throw Error('Choose an HTML output')
  const modules = new Map([
    ['react', React],
    ['react/jsx-runtime', require('react/jsx-runtime')],
    ['hf-zero/html', html]
  ])
  const result = await build({
    absWorkingDir: root,
    entryPoints: [file],
    bundle: true,
    platform: 'neutral',
    format: 'cjs',
    jsx: 'automatic',
    write: false,
    metafile: true,
    logLevel: 'silent',
    external: [...modules.keys()],
    plugins: [
      {
        name: 'local-template',
        setup(ctx) {
          ctx.onResolve({ filter: /^[^./]/ }, (args) => {
            if (args.kind === 'entry-point' || modules.has(args.path)) return
            return {
              errors: [{ text: 'Use a local component, react or hf-zero/html. Found ' + args.path }]
            }
          })
          ctx.onLoad({ filter: /.*/ }, (args) => {
            if (!inside(root, fs.realpathSync(args.path)))
              return { errors: [{ text: 'Template import outside project' }] }
          })
        }
      }
    ]
  })
  const context = vm.createContext({
    module: { exports: {} },
    require: (name) => {
      if (!modules.has(name)) throw Error('Unknown JSX runtime ' + name)
      return modules.get(name)
    },
    render: renderToStaticMarkup,
    create: React.createElement,
    props: structuredClone(props),
    console: { log: console.error, error: console.error, warn: console.error }
  })
  const body = new vm.Script(
    result.outputFiles[0].text + '\n; render(create(module.exports.default,props))',
    { filename: file }
  ).runInContext(context, { timeout })
  const ids = []
  function inspect(n) {
    const a = Object.fromEntries((n.attrs || []).map((v) => [v.name, v.value]))
    if (a['data-composition-id'] && !a['data-composition-src']) ids.push(a['data-composition-id'])
    for (const child of n.childNodes || []) inspect(child)
  }
  inspect(parse(body))
  if (!ids.length) throw Error('Template must return a Hyperframes composition')
  const bootstrap =
    '<meta charset="utf-8"><style>html,body{width:100%;height:100%;margin:0}</style><script src="https://cdn.jsdelivr.net/npm/gsap@3.13.0/dist/gsap.min.js"></script>'
  const source =
    '<!doctype html>\n' +
    (/<html(?:\s|>)/i.test(body)
      ? body.replace(/<head(?:\s[^>]*)?>/i, (m) => m + bootstrap)
      : '<html><head>' + bootstrap + '</head><body>' + body + '</body></html>') +
    '\n'
  if (output) {
    fs.mkdirSync(path.dirname(path.resolve(output)), { recursive: true })
    fs.writeFileSync(output, source, { flag: 'wx' })
  }
  return {
    ids,
    dependencies: Object.keys(result.metafile.inputs),
    ...(output ? { output } : { html: source })
  }
}

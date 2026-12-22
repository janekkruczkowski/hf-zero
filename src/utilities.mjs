// Compile Tailwind 4 in-process. Assets referenced from the emitted CSS still
// pass through the composition's local file resolver. No plugins or network.
import fs from 'node:fs'
import path from 'node:path'
import { parse } from 'parse5'
import postcss from 'postcss'
import { compile } from 'tailwindcss'

const theme = fs.readFileSync(new URL(import.meta.resolve('tailwindcss/theme.css')), 'utf8')
export async function loadUtilities(input, local, enabled) {
  const compilers = new Map(),
    seen = new Set()
  async function prepare(file) {
    if (seen.has(file)) return
    seen.add(file)
    if (seen.size > 1024) throw Error('Too many Tailwind composition files')
    const html = fs.readFileSync(file, 'utf8')
    const scripts = [],
      styles = [],
      children = []
    function visit(node) {
      if (node.tagName) {
        const a = Object.fromEntries(node.attrs.map(({ name, value }) => [name, value]))
        if (node.tagName === 'style' && a.type === 'text/tailwindcss')
          styles.push(node.childNodes.map((n) => n.value || '').join(''))
        if (node.tagName === 'script' && a.src?.includes('@tailwindcss/browser')) scripts.push(a.src)
        if (a['data-composition-src']) children.push(a['data-composition-src'])
      }
      for (const child of (node.content ?? node).childNodes ?? []) visit(child)
    }
    visit(parse(html))
    if (enabled || scripts.length || styles.length) {
      const source = styles.join('\n').replace(/@import\s+['"]tailwindcss['"]\s*;/g, '')
      if (/@(plugin|config|source|import|reference)\b/.test(source))
        throw Error('Use precompiled CSS for Tailwind plugins, imports or external sources')
      const compiler = await compile(theme + '\n' + source + '\n@tailwind utilities;')
      compilers.set(file, compiler)
    }
    for (const name of children) await prepare(local(name, path.dirname(file)))
  }
  await prepare(input)
  return (doc, file) => {
    const compiler = compilers.get(file)
    if (!compiler) return []
    const classes = new Set()
    for (const el of doc.querySelectorAll('[class]')) for (const name of el.classList) classes.add(name)
    if (classes.size > 65536) throw Error('Too many Tailwind classes')
    const generated = postcss.parse(compiler.build([...classes]), { from: file })
    const defaults = postcss.rule({ selector: ':root' })
    generated.walkAtRules('property', (r) => {
      const initial = r.nodes?.find((n) => n.prop === 'initial-value')?.value
      if (initial != null) defaults.append({ prop: r.params, value: initial })
      r.remove()
    })
    generated.walkAtRules('layer', (n) => {
      if (n.params === 'properties') n.remove()
    })
    generated.walkRules((rule) => {
      if (rule.selector === ':root, :host') rule.selector = ':root'
      // A responsive variant wraps declarations inside a nested @media.
      for (const child of [...rule.nodes]) {
        if (child.name !== 'media') continue
        const inner = child.clone({ nodes: [rule.clone({ nodes: child.nodes.map((n) => n.clone()) })] })
        rule.after(inner)
        child.remove()
      }
    })
    return [defaults, ...generated.nodes]
  }
}

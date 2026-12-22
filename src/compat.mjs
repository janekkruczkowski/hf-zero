import fs from 'node:fs'
import path from 'node:path'
import os from 'node:os'
import { fileURLToPath } from 'node:url'
import { createRequire } from 'node:module'
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { parse } from 'parse5'
import { parse as parseJS } from 'acorn'
import postcss from 'postcss'
import { cssUrls } from './styles.mjs'
import { resolveEntry, projectFile, inside } from './registry.mjs'
const require = createRequire(import.meta.url)
const root = fileURLToPath(new URL('../', import.meta.url))
export function official(options = {}) {
  if (options.hyperframes || process.env.HYPERFRAMES)
    return options.hyperframes || process.env.HYPERFRAMES
  const local = path.join(
    root,
    'node_modules/.bin/hyperframes' + (process.platform === 'win32' ? '.cmd' : '')
  )
  return fs.existsSync(local) ? local : 'hyperframes'
}
export function compatibility(input, options = {}) {
  const { index, spec, resources } = resolveEntry(input, options)
  const seen = new Set(),
    findings = [],
    features = new Set()
  let custom = false,
    hasNested = false
  const add = (file, line, code, route, reason) => {
    const rel = path.relative(index.root, file)
    if (!findings.some((x) => x.file === rel && x.line === line && x.code === code))
      findings.push({ file: rel, line, code, route, reason })
  }
  function scripts(text, file, offset) {
    if (!text.trim()) return
    // Preflight never evaluates the project. Follow static local imports
    // and ignore API names mentioned only in comments.
    const comments = []
    let tree
    try {
      tree = parseJS(text, {
        ecmaVersion: 'latest',
        sourceType: 'module',
        allowReturnOutsideFunction: true,
        locations: true,
        onComment: comments
      })
    } catch {}
    if (tree) {
      const stack = [tree]
      while (stack.length) {
        const n = stack.pop()
        if (
          n.type === 'ImportDeclaration' ||
          n.type === 'ExportNamedDeclaration' ||
          n.type === 'ExportAllDeclaration' ||
          n.type === 'ImportExpression'
        ) {
          const url = n.source?.value
          if (url) {
            const line = offset + n.loc.start.line - 1
            if (/^(?:https?:|\/\/|\.\.?\/)/i.test(url)) asset(url, file, line, 'script')
            else add(file, line, 'MODULE_PACKAGE', 'hyperframes', 'External module ' + url)
          } else if (n.type === 'ImportExpression')
            add(
              file,
              offset + n.loc.start.line - 1,
              'DYNAMIC_MODULE',
              'hyperframes',
              'Dynamic import target'
            )
        }
        for (const value of Object.values(n)) {
          if (value?.type) stack.push(value)
          else if (Array.isArray(value)) for (const item of value) if (item?.type) stack.push(item)
        }
      }
      for (const c of comments.reverse())
        text =
          text.slice(0, c.start) + text.slice(c.start, c.end).replace(/[^\n]/g, ' ') + text.slice(c.end)
    }
    for (const [code, regex, reason] of [
      [
        'WEBGL',
        /\bTHREE\b|\bWebGL(?:2)?RenderingContext\b|getContext\s*\(\s*['"](?:webgl2?|webgpu)/,
        'Browser-managed graphics context'
      ],
      [
        'LIBRARY_CLOCK',
        /\b(?:anime|rive|gsap\.registerPlugin|ScrollTrigger|SplitText|MorphSVGPlugin|DrawSVGPlugin)\b/,
        'Library-specific animation adapter'
      ],
      [
        'FRAME_RUNTIME',
        /\b(?:__hfPlayer|__hfRuntime|__hfAdapter|__hfAdapters|__renderFrame|__hyperframes\.(?!getVariables)|registerFrameAdapter)\b/,
        'Hyperframes runtime hook'
      ],
      [
        'BROWSER_API',
        /\b(?:ResizeObserver|IntersectionObserver|OffscreenCanvas|CSSStyleSheet|requestAnimationFrame|DOMMatrix|HTMLVideoElement|matchMedia)\b/,
        'Browser DOM or animation clock'
      ]
    ]) {
      const m = text.match(regex)
      if (m)
        add(
          file,
          offset + text.slice(0, m.index).split('\n').length - 1,
          code,
          code === 'BROWSER_API' ? 'browser' : 'hyperframes',
          reason
        )
    }
    if (/\.animate\s*\(/.test(text)) features.add('WAAPI')
    if (/\bgsap\b/.test(text)) features.add('GSAP')
    if (/\b(?:lottie|bodymovin)\.loadAnimation\s*\(|\bnew DotLottie\s*\(/.test(text)) {
      features.add('lottie')
      for (const m of text.matchAll(
        /(?:\b(?:lottie|bodymovin)\.loadAnimation|\bnew DotLottie)\s*\(\s*\{([^}]+)\}/g
      )) {
        const url = m[1].match(/\b(?:path|src)\s*:\s*['"]([^'"]+)['"]/)?.[1]
        if (url) asset(url, file, offset + text.slice(0, m.index).split('\n').length - 1)
      }
    }
  }
  function css(text, file, offset) {
    const sheet = postcss.parse(text, { from: file })
    sheet.walkAtRules((rule) => {
      if (rule.name === 'keyframes') features.add('CSS keyframes')
      if (rule.name === 'import') {
        const target = rule.params.match(/^(?:url\(\s*)?["']?([^"')\s]+)/)?.[1]
        if (target) asset(target, file, offset + rule.source.start.line - 1, 'css')
      }
      if (
        !['keyframes', '-webkit-keyframes', 'media', 'layer', 'import', 'font-face', 'charset'].includes(
          rule.name
        )
      )
        add(file, offset + rule.source.start.line - 1, 'AT_RULE', 'browser', 'CSS @' + rule.name)
    })
    sheet.walkRules((rule) => {
      if (/::(?:before|after|first|marker)|:(?:hover|focus)/.test(rule.selector))
        add(file, offset + rule.source.start.line - 1, 'PSEUDO', 'browser', rule.selector)
    })
    sheet.walkDecls((d) => {
      if (
        /^(?:perspective|transform-style|backface-visibility|writing-mode|background-blend-mode|border-image|font-feature-settings|shape-outside|float|columns|container-type)/i.test(
          d.prop
        ) ||
        (/^(?:-webkit-)?clip-path$/i.test(d.prop) &&
          !/^(?:none$|(?:circle|ellipse|inset|polygon|path)\()/.test(d.value)) ||
        (/^(?:-webkit-)?mask/i.test(d.prop) &&
          (!/^(?:-webkit-)?mask(?:-image)?$/.test(d.prop) ||
            !/^(?:none$|(?:linear|radial|conic)-gradient\()/.test(d.value))) ||
        (d.prop === 'display' && /table|flow-root/.test(d.value)) ||
        /\b(?:repeating-.+-gradient|matrix3d|rotate[XY]|perspective|color-mix|paint)\(/i.test(d.value) ||
        (d.prop === 'filter' && /drop-shadow|url\(/.test(d.value))
      )
        add(
          file,
          offset + d.source.start.line - 1,
          'CSS_' + d.prop.toUpperCase().replaceAll('-', '_'),
          'browser',
          d.prop + ' requires a browser layout or paint operation'
        )
      if (d.prop === 'display' && ['grid', 'flex'].includes(d.value)) features.add(d.value)
      for (const url of cssUrls(d.value)) {
        if (/^(?:https?:|\/\/)/.test(url) && !resources.has(url))
          add(
            file,
            offset + d.source.start.line - 1,
            'REMOTE_CSS',
            'hyperframes',
            'Remote stylesheet resource'
          )
        else if (!url.startsWith('data:font/')) asset(url, file, offset + d.source.start.line - 1)
      }
    })
  }
  function asset(url, parent, line, kind) {
    if (!url || url.startsWith('#')) return
    if (/^data:image\/(?:png|webp|gif|jpe?g|avif|svg\+xml)(?:;|,)/i.test(url)) {
      features.add('inline image')
      return
    }
    if (resources.has(url)) {
      features.add('local asset map')
      url = resources.get(url)
    }
    if (/(^|\/)gsap(\.min)?\.js(\?.*)?$/.test(url)) {
      features.add('GSAP')
      return
    }
    if (
      kind === 'script' &&
      /(^|\/)(?:lottie(?:_light)?|bodymovin)(?:\.min)?\.js(?:\?.*)?$|\/@lottiefiles\/dotlottie-web(?:@|\/|$)/i.test(
        url
      )
    ) {
      features.add('lottie')
      return
    }
    if (kind === 'script' && url.includes('@tailwindcss/browser')) {
      features.add('Tailwind')
      return
    }
    if (/^(?:https?:|\/\/|data:|blob:)/.test(url)) {
      add(parent, line, 'REMOTE_RESOURCE', 'hyperframes', 'Resource needs the Hyperframes asset loader')
      return
    }
    let file
    try {
      file = projectFile(index.root, decodeURIComponent(url.split(/[?#]/)[0]), path.dirname(parent))
    } catch {
      add(parent, line, 'MISSING_ASSET', 'error', 'Missing or out-of-project resource ' + url)
      return
    }
    if (!kind || seen.has(file)) return
    seen.add(file)
    const source = fs.readFileSync(file, 'utf8')
    if (kind === 'css') css(source, file, 1)
    if (kind === 'script') scripts(source, file, 1)
    if (kind === 'html') scan(file, source)
  }
  function scan(file, source) {
    const doc = parse(source, { sourceCodeLocationInfo: true })
    const ids = new Set(),
      references = []
    function visit(n) {
      const tag = n.tagName,
        a = Object.fromEntries((n.attrs || []).map((v) => [v.name, v.value]))
      const line = n.sourceCodeLocation?.startLine ?? 1
      if (a.id) ids.add(a.id)
      if (a['data-composition-id']) ids.add(a['data-composition-id'])
      const children = (n.content ?? n).childNodes || []
      const text = children
        .filter((c) => c.nodeName === '#text')
        .map((c) => c.value)
        .join('')
      if (['canvas', 'video', 'audio', 'svg'].includes(tag)) features.add(tag)
      if (tag === 'hf-layer' || tag === 'hf-trail' || tag === 'hf-captions') {
        custom = true
        features.add(a['data-kind'] || tag)
      }
      if (
        tag === 'script' &&
        (!a.type || ['text/javascript', 'application/javascript', 'module'].includes(a.type))
      )
        scripts(text, file, line)
      if (tag === 'style' && a.type === 'text/tailwindcss') features.add('Tailwind')
      else if (tag === 'style') css(text, file, line)
      if (a['data-lottie-src']) {
        features.add('lottie')
        asset(a['data-lottie-src'], file, line)
      }
      if (a.style) css('x{' + a.style + '}', file, line)
      if (a.href && tag === 'link' && a.rel === 'stylesheet') asset(a.href, file, line, 'css')
      if (a.src) asset(a.src, file, line, tag === 'script' ? 'script' : null)
      if (a['data-composition-src']) {
        hasNested = true
        features.add('sub-composition')
        asset(a['data-composition-src'], file, line, 'html')
      }
      if (['iframe', 'object', 'embed', 'picture', 'table', 'form', 'input', 'dialog'].includes(tag))
        add(file, line, 'DOM_' + tag.toUpperCase(), 'browser', 'Browser element ' + tag)
      if (tag === 'svg' && /<(?:filter|animate|foreignObject|fe[A-Z])/.test(source))
        add(file, line, 'SVG_FILTER', 'browser', 'Dynamic or filtered SVG')
      if (a['data-start'] && !Number.isFinite(+a['data-start'])) {
        const raw = a['data-start'].trim()
        const id = /^[\w.:-]+$/.test(raw) ? raw : /^([\w.:-]+)\s*[+-]\s*\d*\.?\d+$/.exec(raw)?.[1]
        if (id) {
          features.add('relative timing')
          references.push({ id, line })
        } else add(file, line, 'BAD_START', 'error', 'Invalid data-start expression ' + raw)
      }
      for (const key of [
        'data-automation',
        'data-vfx-chain',
        'data-vfx-for',
        'data-fx-chain',
        'data-color-grading',
        'data-color-group',
        'data-motion-blur',
        'data-requires-webgpu',
        'data-hyper-shader-loading'
      ]) {
        if (key in a)
          add(
            file,
            line,
            'HF_' + key.substring(5).replaceAll('-', '_').toUpperCase(),
            'hyperframes',
            key + ' requires the official runtime'
          )
      }
      for (const child of children) visit(child)
    }
    visit(doc)
    for (const { id, line } of references)
      if (!ids.has(id)) {
        add(
          file,
          line,
          'UNRESOLVED_START',
          'hyperframes',
          'Clip target ' + id + ' is outside this file or missing'
        )
      }
  }
  seen.add(spec.src)
  scan(spec.src, fs.readFileSync(spec.src, 'utf8'))
  let route =
    ['error', 'hyperframes', 'browser'].find((kind) => findings.some((x) => x.route === kind)) ||
    'native'
  if (route === 'browser' && hasNested) {
    add(
      spec.src,
      1,
      'NESTED_BROWSER',
      'hyperframes',
      'Browser-only features in a project with sub-compositions need the Hyperframes timeline and asset loader'
    )
    route = 'hyperframes'
  }
  if (custom && route !== 'native' && route !== 'error') {
    add(
      spec.src,
      1,
      'MIXED_RUNTIME',
      'error',
      'Isolate HF Zero custom layers from browser-specific scenes before rendering'
    )
    route = 'error'
  }
  return {
    id: spec.id,
    route,
    features: [...features],
    findings,
    inspected: seen.size,
    method: 'static',
    target: 'hyperframes@0.10.57',
    testedVersions: ['0.9.21', '0.10.57']
  }
}
function stageProject(entry, base, dest, resources) {
  const ignored = new Set([
    '.git',
    '.hg',
    '.svn',
    'node_modules',
    'renders',
    '.hyperframes',
    'dist',
    'build',
    '.secrets',
    '.ssh',
    '.aws',
    'keys.env'
  ])
  fs.cpSync(base, dest, {
    recursive: true,
    mode: fs.constants.COPYFILE_FICLONE,
    filter: (src) => {
      if (src === base) return true
      const name = path.basename(src)
      if (ignored.has(name) || name.startsWith('.') || /\.(?:pem|pfx|key)$/.test(name)) return false
      const stat = fs.lstatSync(src)
      return stat.isDirectory() || stat.isFile()
    }
  })
  if (path.basename(entry) !== 'index.html') fs.copyFileSync(entry, path.join(dest, 'index.html'))
  const gsap = path.join(dest, 'hfz-' + path.basename(path.dirname(dest)) + '-gsap.min.js')
  for (const relative of fs.readdirSync(dest, { recursive: true })) {
    if (!/\.(html?|css)$/i.test(relative)) continue
    const file = path.join(dest, relative)
    if (!fs.statSync(file).isFile()) continue
    const local = (f) => path.relative(path.dirname(file), f).split(path.sep).join('/')
    const text = fs.readFileSync(file, 'utf8')
    let result = text.replace(
      /(src\s*=\s*['"])https?:\/\/[^'"]+\/gsap(?:\.min)?\.js(?:\?[^'"]*)?(['"])/gi,
      (_, open, close) => {
        if (!fs.existsSync(gsap))
          fs.copyFileSync(require.resolve('gsap/dist/gsap.min.js'), gsap, fs.constants.COPYFILE_EXCL)
        return open + local(gsap) + close
      }
    )
    for (const [url, src] of resources) {
      if (!result.includes(url)) continue
      const staged = path.join(dest, path.relative(base, src))
      if (!inside(dest, staged) || !fs.existsSync(staged))
        throw Error('Mapped file is outside the staged project')
      result = result.split(url).join(local(staged))
    }
    if (text !== result) fs.writeFileSync(file, result)
  }
}
async function call(exe, args, options, cwd) {
  const child = spawn(exe, args, {
    cwd,
    signal: options.signal,
    env: { ...process.env, HYPERFRAMES_TELEMETRY_DISABLED: '1', DO_NOT_TRACK: '1' },
    stdio: ['ignore', 'pipe', 'pipe']
  })
  let log = ''
  const read = (buf) => {
    log = (log + buf.toString()).slice(-65536)
  }
  child.stdout.on('data', read)
  child.stderr.on('data', read)
  const [code] = await once(child, 'close')
  if (code)
    throw Object.assign(Error('Hyperframes ' + args[0] + ' failed: ' + log.slice(-1800)), {
      code: 'HFZ_STOCK'
    })
  return log
}
// Use the official CLI only on explicit request or after opting into automatic
// compatibility routing. Never install a runtime or change the source project.
export async function renderOfficial(input, mode, out, options = {}) {
  const { spec, props, fps, meta, resources } = resolveEntry(input, options)
  const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'hfz-stock-'))
  const work = path.join(temp, 'project')
  const base = path.dirname(spec.src)
  const cli = official(options)
  const t = performance.now()
  try {
    if (inside(base, temp))
      throw Error('Use a project subdirectory instead of the temporary-directory root')
    stageProject(spec.src, base, work, resources)
    const entry = path.join(work, 'index.html')
    const doc = parse(fs.readFileSync(entry, 'utf8'))
    const find = (n) =>
      n.attrs?.some((a) => a.name === 'data-composition-id' && a.value === spec.composition)
        ? n
        : (n.childNodes || []).map(find).find(Boolean)
    const node = find(doc)
    if (!node) throw Error('Expected a standalone Hyperframes project')
    const attrs = Object.fromEntries(node.attrs.map((a) => [a.name, a.value]))
    const width = +(meta.width ?? attrs['data-width'] ?? 1920),
      height = +(meta.height ?? attrs['data-height'] ?? 1080)
    const duration = (options.end ?? meta.duration ?? +attrs['data-duration']) - (options.start ?? 0)
    const count = mode === 'still' ? 1 : Math.ceil(duration * fps - 1e-9)
    const format =
      mode === 'frames'
        ? 'png-sequence'
        : options.hls
          ? 'hls'
          : path
              .extname(out || '')
              .slice(1)
              .toLowerCase()
    const common = ['--no-browser-gpu']
    if (mode === 'stock-lint')
      return { backend: 'hyperframes', log: await call(cli, ['lint', work, '--json'], options, temp) }
    if (!['still', 'render', 'frames'].includes(mode))
      throw Error('Official compatibility supports render, still and frames')
    if (!out || fs.existsSync(out)) throw Error('Expected a new output path')
    if (options.edits && Object.keys(options.edits).length)
      throw Error('Export the edited HTML before calling the external runtime')
    if (options.mute || (options.scale && options.scale !== 1) || options.shader || options.angle)
      throw Error('Unsupported option for official compatibility mode')
    fs.mkdirSync(path.dirname(out), { recursive: true })
    const directory = mode === 'frames' || format === 'hls'
    const dest = directory ? path.join(temp, 'frames') : path.join(temp, 'out.' + format)
    await options.onProgress?.({ renderedFrames: 0, encodedFrames: 0, progress: 0, totalFrames: count })
    if (mode === 'still') {
      if (format !== 'png') throw Error('Official still compatibility exports PNG')
      if (Object.keys(options.props ?? {}).length)
        throw Error('The official snapshot command does not accept variable overrides')
      const shots = path.join(temp, 'shots')
      await call(
        cli,
        ['snapshot', work, '--at', String(options.time ?? 0), '--no-end', '--output', shots, ...common],
        options,
        temp
      )
      const png = fs.readdirSync(shots).find((name) => name.endsWith('.png'))
      if (!png) throw Error('No snapshot from Hyperframes')
      fs.copyFileSync(path.join(shots, png), dest)
    } else {
      const args = [
        'render',
        work,
        '--fps',
        String(options.rateText ?? fps),
        '--workers',
        String(options.concurrency ?? 'auto'),
        '--format',
        format,
        '--output',
        dest,
        '--quiet',
        ...common
      ]
      if (options.crf != null) args.push('--crf', String(options.crf))
      for (const [opt, key] of Object.entries({
        gifLoop: 'gif-loop',
        vp9CpuUsed: 'vp9-cpu-used',
        hls: 'hls-segment-seconds',
        keyframeInterval: 'keyframe-interval',
        videoBitrate: 'video-bitrate',
        maxBitrate: 'max-bitrate',
        bufferSize: 'buffer-size'
      })) {
        if (options[opt] != null) args.push('--' + key, String(options[opt]))
      }
      if (options.proresProfile != null)
        args.push('--prores-profile', ['proxy', 'lt', '422', 'hq', '4444'][options.proresProfile])
      if (options.start != null) args.push('--start', String(options.start))
      if (options.end != null) args.push('--end', String(options.end))
      if (Object.keys(props).length) args.push('--variables', JSON.stringify(props))
      await call(cli, args, options, temp)
    }
    if (directory) fs.cpSync(dest, out, { recursive: true, force: false, errorOnExist: true })
    else fs.copyFileSync(dest, out, fs.constants.COPYFILE_EXCL)
    const seconds = (performance.now() - t) / 1000
    await options.onProgress?.({
      renderedFrames: count,
      encodedFrames: count,
      progress: 1,
      totalFrames: count
    })
    return {
      backend: 'hyperframes',
      mode,
      count,
      width,
      height,
      duration,
      fps,
      id: spec.id,
      seconds,
      throughput: count / seconds
    }
  } finally {
    fs.rmSync(temp, { recursive: true, force: true })
  }
}

#!/usr/bin/env node
import { diagnostic } from './module.mjs'
import {
  invocation,
  encodeOptions,
  batch,
  snapshots,
  checkVariables,
  resolutionScale
} from './commands.mjs'
import { trace } from './telemetry.mjs'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { parseArgs } from 'node:util'
import { execFileSync } from 'node:child_process'
import { render } from './jobs.mjs'
import { captions, createTikTokStyleCaptions, transcribe, probe, codecFor } from './media.mjs'
import { gpuEnv, selectEngine } from './engine.mjs'

const root = fileURLToPath(new URL('../', import.meta.url))
const bool =
  'upstream no-end quiet no-browser-gpu docker sdr batch-fail-fast strict-variables version progress ndjson isolate alpha mute limiter json tailwind help browser gpu hardware nearest flatten editable-text'.split(
    ' '
  )
const str =
  'variants columns cell-width reference target-lufs peak time batch batch-concurrency workers composition output variables variables-file resolution gif-loop keyframe-interval video-bitrate max-bitrate buffer-size prores-profile vp9-cpu-used hls-segment-seconds at range frames provider region bucket root project-id frames-per-chunk function-name service-url sample-rate otlp compat hyperframes diagnostics frame-range quality prefix digits audio-location chrome asset-root width height language threads combine max-words audio-engine audio-decoder audio-codec rf64 decoder video-decoder comp timeout backend shader trace codec crf start end fps scale props engine samples shutter-angle filter concurrency resume chunk-size format frame model port first'.split(
    ' '
  )
const schema = Object.fromEntries(
  [...bool, ...str].map((k) => [k, { type: bool.includes(k) ? 'boolean' : 'string' }])
)
for (const [key, short] of Object.entries({
  output: 'o',
  composition: 'c',
  workers: 'w',
  fps: 'f',
  quality: 'q',
  help: 'h'
}))
  schema[key].short = short
function runTool(name, args) {
  execFileSync('python3', [path.join(root, 'integrations', name + '.py'), ...args], { stdio: 'inherit' })
}
let diagnosticMode = process.argv.includes('--ndjson') ? 'ndjson' : 'json'
const controller = new AbortController()
const onSignal = () => controller.abort(new DOMException('Render interrupted', 'AbortError'))
const event = (type, data) => console.log(JSON.stringify({ type, ...data }))
async function main() {
  const { values: v, positionals: raw } = parseArgs({ options: schema, allowPositionals: true })
  const positionals = invocation(raw, v)
  diagnosticMode = v.diagnostics ?? (v.ndjson || v.progress ? 'ndjson' : 'json')
  if (!['json', 'text', 'ndjson'].includes(diagnosticMode)) throw Error('Invalid diagnostic format')
  if (v.version)
    return { version: JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8')).version }
  const [input, command, out, arg] = positionals
  const mode =
    {
      benchmark: 'bench',
      info: 'inspect',
      snapshot: 'still',
      preview: 'studio',
      lint: 'check',
      play: 'studio',
      validate: 'check',
      layout: 'audit',
      measure: 'audit'
    }[command] || command
  if (!input || v.help) {
    console.log(
      'hfz render [project] -o movie.mp4 [-f 30] [-w auto] [--compat auto]\n' +
        'hfz snapshot [project] --at 0,1.5,3 -o stills\n' +
        'hfz html template.tsx -o project/index.html\n' +
        'hfz doctor | init <directory> | gpu-info | serve | mcp <root> | ir registry|validate|fix\n' +
        'hfz <input> compare|grade-compare|keyframes|normalize-audio|measure|compat|stock-lint|check|inspect|timeline|compositions|bench|compile|still|frames|render|audio|stitch|raw|studio|export-otio|import-otio|export-rscene|plan|bundle|verify-bundle|audit|diff|heal|probe|analyze|waveform|beats|captions|transcribe|cloud-render|cloud-still|verify|test [output] [fps or still seconds]\nOptions: ' +
        Object.keys(schema)
          .map((k) => '--' + k)
          .join(' ')
    )
    return
  }
  if (v.isolate) {
    if (
      !['render', 'still', 'audio', 'inspect', 'check', 'compile'].includes(mode) ||
      ['studio', 'serve', 'mcp', 'init'].includes(input)
    )
      throw Error('Isolated jobs support render, still, audio, info, check and compile')
    if (
      v.browser ||
      (v.compat && v.compat !== 'native') ||
      v.gpu ||
      v.shader ||
      (v.backend && v.backend !== 'cpu') ||
      v.engine ||
      v.batch ||
      v.hls ||
      v['frame-range'] ||
      v['asset-root']
    )
      throw Error(
        'Use the built-in native CPU worker with local assets and --start / --end for isolated jobs'
      )
  }
  const engine = selectEngine(v)
  if (input === 'doctor') return (await import('./doctor.mjs')).doctor(v)
  if (input === 'init') return (await import('./doctor.mjs')).scaffold(command)
  if (input === 'html') {
    if (!command || !out) throw Error('Use hfz html template.tsx -o project/index.html')
    return (await import('./jsx.mjs')).compileHTML(command, {
      output: out,
      props: JSON.parse(v.props ?? '{}')
    })
  }
  if (input === 'ir') {
    const { sceneDirectives, validateIR } = await import('./scene-codec.mjs')
    if (command === 'registry') return sceneDirectives()
    if (command === 'validate' && out) return validateIR(out)
    if (command === 'fix' && out && arg) return validateIR(out, arg)
    throw Error('Use hfz ir registry, hfz ir validate <file>, or hfz ir fix <file> <corrected.json>')
  }
  if (input === 'docs') {
    const page = {
      parity: 'docs/PARITY.md',
      hyperframes: 'docs/HYPERFRAMES.md',
      license: 'docs/LICENSING.md',
      architecture: 'docs/ARCHITECTURE.md',
      benchmarks: 'docs/BENCHMARKS.md',
      sdk: 'docs/SDK.md',
      cloud: 'docs/CLOUD.md',
      readme: 'README.md'
    }[command ?? 'readme']
    if (typeof page !== 'string')
      throw Error('Choose readme, hyperframes, parity, architecture, sdk, cloud, benchmarks or license')
    console.log(fs.readFileSync(path.join(root, page), 'utf8'))
    return
  }
  if (input === 'serve') {
    const service = await (
      await import('./service.mjs')
    ).serve({ port: Number(v.port ?? 4174), otlp: v.otlp ? { url: v.otlp } : undefined })
    console.log('http://127.0.0.1:' + service.address().port)
    const stop = () => service.close()
    process.once('SIGTERM', stop)
    process.once('SIGINT', stop)
    return
  }
  if (input === 'gpu-info') {
    return JSON.parse(
      execFileSync(selectEngine({ ...v, gpu: true }), ['--info'], { env: gpuEnv(v), encoding: 'utf8' })
    )
  }
  if (input === 'mcp') {
    await (await import('./server.mjs')).mcp(command || '.', engine)
    return
  }
  if (mode === 'studio')
    return (await import('./server.mjs')).studio(
      input,
      v.engine || selectEngine(),
      Number(v.port ?? 4173),
      {
        comp: v.comp,
        backend: v.backend ?? (v.gpu ? 'auto' : 'cpu'),
        fps: v.fps ? (await import('./registry.mjs')).parseRate(v.fps) : undefined
      }
    )
  if (mode === 'test' || mode === 'verify') {
    if (mode === 'verify')
      execFileSync('bazel', ['build', '//engine:hfz'], { cwd: root, stdio: 'inherit' })
    execFileSync('python3', ['tests/check.py'], {
      cwd: root,
      env: { ...process.env, HFZ_ENGINE: engine },
      stdio: 'inherit'
    })
    return
  }
  if (mode === 'verify-bundle') return (await import('./bundle.mjs')).verifyBundle(input)
  if (mode === 'probe') return probe(input)
  if (mode === 'normalize-audio')
    return (await import('./review.mjs')).normalizeAudio(input, out, {
      reference: v.reference,
      targetLufs: v['target-lufs'] == null ? undefined : +v['target-lufs'],
      peak: v.peak == null ? undefined : +v.peak,
      signal: controller.signal
    })
  if (mode === 'beats') {
    const { beats, bpm, hop, integratedLufs, engine } = await (
      await import('./analysis.mjs')
    ).analyzeAudio(input, { upstream: v.upstream })
    const result = { beats, bpm, hop, integratedLufs, engine }
    if (out) fs.writeFileSync(out, JSON.stringify(result, null, 2) + '\n', { flag: 'wx' })
    return result
  }
  const projectAudit =
    ['audit', 'heal'].includes(mode) &&
    (/\.(?:html?|json)$/i.test(input) || fs.statSync(input).isDirectory())
  if (!v.upstream && mode === 'audit' && !projectAudit)
    return (await import('./quality.mjs')).auditVideo(input, { signal: controller.signal })
  if (!v.upstream && mode === 'diff')
    return (await import('./quality.mjs')).diffFrames(input, out, {
      heatmap: arg,
      signal: controller.signal
    })
  if (!projectAudit && (mode === 'audit' || mode === 'diff' || mode === 'heal'))
    return runTool('audit', [mode, input, ...positionals.slice(2)])
  if (mode === 'transcribe') {
    const cues = await transcribe(input, out, {
      model: v.model,
      language: v.language,
      gpu: v.gpu,
      threads: v.threads ? Number(v.threads) : undefined
    })
    return out
      ? { file: out, cues: cues.length, words: cues.reduce((n, c) => n + c.words.length, 0) }
      : cues
  }
  if (mode === 'captions') {
    const pages = createTikTokStyleCaptions({
      captions: captions(input),
      combineTokensWithinMilliseconds: Number(v.combine ?? 1000),
      maxWords: Number(v['max-words'] ?? 8)
    })
    if (out) fs.writeFileSync(out, JSON.stringify(pages, null, 2), { flag: 'wx' })
    return pages
  }
  if (mode === 'stitch')
    return (await import('../sdk/index.mjs')).stitchFramesToVideo({
      framesDir: input,
      outputLocation: out,
      codec: v.codec,
      fps: v.fps ?? arg,
      crf: v.crf,
      audioLocation: v['audio-location']
    })
  const rate =
    v.fps ?? (mode === 'bench' ? out : ['still', 'cloud-still'].includes(mode) ? undefined : arg)
  const fps = rate == null ? undefined : (await import('./registry.mjs')).parseRate(rate)
  if (v.frame != null && v.time != null) throw Error('Choose a frame or a time')
  const options = {
    ...encodeOptions(v),
    compat: v.compat,
    hyperframes: v.hyperframes,
    rateText: rate,
    signal: controller.signal,
    prefix: v.prefix,
    digits: v.digits == null ? undefined : +v.digits,
    quality: v.quality == null ? undefined : +v.quality,
    onProgress: v.progress ? (data) => event('progress', data) : undefined,
    onFrame: v.progress && mode === 'frames' ? (data) => event('frame', data) : undefined,
    browser: v.browser,
    chrome: v.chrome,
    width: v.width ? +v.width : undefined,
    height: v.height ? +v.height : undefined,
    assetRoot: v['asset-root'],
    flatten: v.flatten,
    editableText: v['editable-text'],
    sampleRate: v['sample-rate'] ? +v['sample-rate'] : undefined,
    audioEngine: v['audio-engine'],
    audioDecoder: v['audio-decoder'],
    audioCodec: v['audio-codec'],
    rf64: v.rf64,
    decoder: v.decoder,
    videoDecoder: v['video-decoder'],
    comp: v.comp,
    timeout: v.timeout == null ? undefined : Number(v.timeout),
    gpu: v.gpu,
    backend: v.backend,
    hardware: v.hardware,
    shader: v.shader,
    antialias: !v.nearest,
    fps,
    alpha:
      v.alpha ||
      ['still', 'frames'].includes(mode) ||
      ['prores', 'ffv1', 'vp9'].includes(codecFor(out, v)),
    mute: v.mute,
    limiter: v.limiter,
    tailwind: v.tailwind,
    codec: v.codec,
    filter: v.filter,
    format: v.format,
    resume: v.resume,
    props: JSON.parse(v.props || '{}'),
    time:
      v.frame == null
        ? Number(v.time ?? arg ?? 0)
        : Number(v.frame) /
          (fps ??
            (await import('./registry.mjs')).resolveEntry(input, {
              comp: v.comp,
              props: JSON.parse(v.props || '{}')
            }).fps)
  }
  for (const key of [
    'crf',
    'start',
    'end',
    'scale',
    'samples',
    'shutter-angle',
    'concurrency',
    'chunk-size',
    'first'
  ]) {
    if (v[key] == null) continue
    if (!Number.isFinite(Number(v[key]))) throw Error('Invalid ' + key)
    options[{ 'shutter-angle': 'angle', 'chunk-size': 'chunkSize' }[key] || key] = Number(v[key])
  }
  if (['compare', 'grade-compare', 'keyframes'].includes(mode)) {
    if (v.isolate) throw Error('Use isolated stills for untrusted inputs')
    const { contactSheet, keyframes } = await import('./review.mjs')
    const sheet = {
      ...options,
      columns: v.columns == null ? undefined : +v.columns,
      cellWidth: v['cell-width'] == null ? undefined : +v['cell-width']
    }
    if (mode === 'keyframes')
      return keyframes(
        input,
        out,
        {
          ...sheet,
          times: v.at?.split(',').map(Number),
          frames: v.frames == null ? undefined : +v.frames
        },
        engine
      )
    if (!v.variants) throw Error('Provide --variants path/to/variants.json')
    const list = JSON.parse(fs.readFileSync(v.variants, 'utf8'))
    return contactSheet(
      input,
      out,
      { ...sheet, variants: Array.isArray(list) ? list : list.variants },
      engine
    )
  }
  if (v.resolution) {
    if (v.scale || v.isolate) throw Error('Use --resolution without --scale or --isolate')
    const meta = await render(input, 'inspect', null, { ...options, compat: 'native' })
    options.scale = resolutionScale(v.resolution, meta)
  }
  if (v['strict-variables'] && !v.batch) checkVariables(input, options)
  if (v.batch || mode === 'snapshots') {
    process.once('SIGINT', onSignal)
    process.once('SIGTERM', onSignal)
    if (v.batch) {
      if (mode !== 'render') throw Error('Batch expects the render command')
      const result = await batch(input, out, options, v, engine)
      if (result.failed) process.exitCode = 1
      return result
    }
    return snapshots(input, out, options, v, engine)
  }
  if (v.isolate) {
    if (!out) throw Error('Isolated jobs require a destination')
    const { isolated, packageDirectory } = await import('./isolation.mjs')
    const request = { mode, ext: path.extname(out).slice(1), options }
    process.once('SIGINT', onSignal)
    process.once('SIGTERM', onSignal)
    return isolated(packageDirectory(input), request, out, {
      signal: controller.signal,
      timeout: options.timeout,
      progress: v.progress ? (progress) => event('progress', { progress }) : null
    })
  }
  if (projectAudit) {
    const { auditProject, repairProject } = await import('./director.mjs')
    if (mode === 'heal' && !out) throw Error('Choose a new HTML output')
    return mode === 'heal'
      ? repairProject(input, out, options, engine)
      : auditProject(input, options, engine)
  }
  if (mode === 'compat') return (await import('./compat.mjs')).compatibility(input, options)
  if (mode === 'stock-lint')
    return (await import('./compat.mjs')).renderOfficial(input, mode, null, options)
  if (mode === 'timeline')
    return (await render(input, 'inspect', null, { ...options, editable: true }, engine)).tracks
  if (v['frame-range']) {
    const { normalizeFrameRange } = await import('../sdk/index.mjs')
    const meta = await render(input, 'inspect', null, { ...options, start: 0, end: undefined })
    const [a, b] = normalizeFrameRange(v['frame-range'], meta.count)
    options.start = a / meta.fps
    options.end = Math.min(meta.duration, b / meta.fps)
    options.first ??= a
  }
  if (['cloud-render', 'cloud-still'].includes(mode)) {
    const still = mode === 'cloud-still'
    if (!out || path.extname(out).toLowerCase() !== (still ? '.png' : '.mp4') || fs.existsSync(out))
      throw Error('Choose a new ' + (still ? 'PNG' : 'MP4') + ' output')
    const provider = v.provider ?? 'local'
    if (!['local', 'cloudrun', 'lambda'].includes(provider)) throw Error('Invalid provider')
    if (
      v.gpu ||
      v.shader ||
      (v.backend && v.backend !== 'cpu') ||
      v.browser ||
      (v.compat && v.compat !== 'native') ||
      v.scale ||
      v.codec
    )
      throw Error('Cloud jobs use the native HFZ1 CPU worker and fixed output codec')
    process.once('SIGINT', onSignal)
    process.once('SIGTERM', onSignal)
    const { renderCloud } = await import('../cloud/index.mjs')
    return renderCloud({
      ...options,
      input,
      output: out,
      engine,
      mode: still ? 'still' : 'render',
      provider,
      root: v.root ?? (provider === 'local' ? path.resolve('build/cloud') : undefined),
      bucket: v.bucket,
      region: v.region,
      serviceUrl: v['service-url'],
      functionName: v['function-name'],
      projectId: v['project-id'],
      framesPerChunk: v['frames-per-chunk'] == null ? options.chunkSize : +v['frames-per-chunk'],
      otlp: v.otlp ? { url: v.otlp, file: v.trace } : v.trace
    })
  }
  if (mode === 'export-rscene')
    return (await import('./bridge.mjs')).exportScene(input, out, options, engine)
  if (mode === 'waveform')
    return (await import('./analysis.mjs')).analyzeAudio(input, { upstream: v.upstream })
  if (mode === 'analyze') {
    if (v.upstream) return runTool('audit', ['analyze', input, String(fps ?? 30)])
    const { frameAnalysis } = await import('./dsp.mjs')
    return frameAnalysis(await (await import('./analysis.mjs')).analyzeAudio(input), fps ?? 30)
  }
  if (mode === 'export-otio' || mode === 'import-otio' || mode === 'bundle' || mode === 'plan')
    return (await import('./exchange.mjs')).exchange(input, mode, out, options)
  if (
    ![
      'bench',
      'render',
      'still',
      'check',
      'compile',
      'inspect',
      'compositions',
      'frames',
      'audio',
      'raw'
    ].includes(mode)
  )
    throw Error('Unknown command. Use --help')
  if (!['bench', 'check', 'inspect', 'compositions'].includes(mode) && (!out || fs.existsSync(out)))
    throw Error('Output path missing or exists')
  process.once('SIGINT', onSignal)
  process.once('SIGTERM', onSignal)
  const data = await trace(
    mode,
    v.otlp
      ? {
          url: v.otlp,
          file: v.trace,
          onError: (e) => console.error(JSON.stringify({ code: 'HFZ_TRACE', message: e.message }))
        }
      : v.trace,
    () => render(input, mode, out, options, engine)
  )
  if (v.quiet && !v.json && diagnosticMode !== 'ndjson') return
  if (diagnosticMode !== 'ndjson' && !v.json && data.seconds)
    console.log(
      data.width +
        'x' +
        data.height +
        ' | ' +
        data.count +
        ' frames | ' +
        (data.backend ? data.backend + ' | ' : '') +
        mode +
        ' ' +
        data.seconds.toFixed(3) +
        ' s | ' +
        data.throughput.toFixed(1) +
        ' fps'
    )
  else return data
}
try {
  const result = await main()
  if (result !== undefined) {
    if (diagnosticMode === 'ndjson') event('result', { result })
    else console.log(JSON.stringify(result))
  }
} catch (e) {
  const detail = diagnostic(e, process.argv[2])
  if (diagnosticMode === 'text') {
    console.error(
      [detail.file, detail.line, detail.column].filter(Boolean).join(':') +
        ' [' +
        detail.code +
        '] ' +
        detail.message
    )
    if (detail.excerpt) console.error(detail.excerpt)
  } else
    console.error(JSON.stringify(diagnosticMode === 'ndjson' ? { type: 'error', ...detail } : detail))
  process.exitCode = e.name === 'AbortError' ? 130 : 1
}

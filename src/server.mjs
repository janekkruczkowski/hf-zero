import fs from 'node:fs'
import path from 'node:path'
import { createInterface } from 'node:readline'
import { render } from './jobs.mjs'
import { probe, captions } from './media.mjs'
import { exchange } from './exchange.mjs'
import { inside, parseRate } from './registry.mjs'
import { compatibility } from './compat.mjs'
import { analyzeAudio } from './analysis.mjs'
import { auditVideo, diffFrames } from './quality.mjs'
import { auditProject, repairProject } from './director.mjs'
import { exportScene } from './bridge.mjs'
import { bundle, verifyBundle } from './bundle.mjs'
import { transcribe } from './captions.mjs'

const methods = [
  'inspect',
  'check',
  'compositions',
  'bench',
  'render',
  'still',
  'frames',
  'compile',
  'probe',
  'captions',
  'export-otio',
  'plan',
  'compat',
  'timeline',
  'audio',
  'audit',
  'heal',
  'diff',
  'waveform',
  'export-rscene',
  'bundle',
  'verify-bundle',
  'import-otio',
  'transcribe'
]
const writes = new Set([
  'render',
  'still',
  'frames',
  'compile',
  'export-otio',
  'plan',
  'audio',
  'heal',
  'export-rscene',
  'bundle',
  'import-otio',
  'transcribe'
])
export async function mcp(directory, engine) {
  const base = fs.realpathSync(directory)
  function locate(name, write = false) {
    if (typeof name !== 'string' || !name) throw Error('Expected project-relative path')
    const resolved = path.resolve(base, name)
    const actual = write
      ? path.join(fs.realpathSync(path.dirname(resolved)), path.basename(resolved))
      : fs.realpathSync(resolved)
    if (path.isAbsolute(name) || !inside(base, actual) || (write && fs.existsSync(actual)))
      throw Error('Invalid path or output exists')
    return actual
  }
  const tools = methods.map((name) => ({
    name: 'hfz_' + name.replaceAll('-', '_'),
    description: 'HF Zero ' + name + ' for a trusted local project',
    inputSchema: {
      type: 'object',
      required: [
        'input',
        ...(writes.has(name) ? ['output'] : []),
        ...(name === 'diff' ? ['candidate'] : [])
      ],
      additionalProperties: false,
      properties: {
        input: { type: 'string' },
        ...(writes.has(name) || name === 'diff' ? { output: { type: 'string' } } : {}),
        ...(name === 'diff' ? { candidate: { type: 'string' } } : {}),
        comp: { type: 'string' },
        time: { type: 'number' },
        fps: { type: ['number', 'string'] },
        props: { type: 'object' }
      }
    }
  }))
  for await (const line of createInterface({ input: process.stdin })) {
    let id = null
    try {
      const req = JSON.parse(line)
      if (req.id === undefined) continue
      id = req.id
      let result = {}
      if (req.method === 'initialize')
        result = {
          protocolVersion: '2024-11-05',
          capabilities: { tools: {} },
          serverInfo: { name: 'hf-zero', version: '0.3.1' }
        }
      else if (req.method === 'tools/list') result = { tools }
      else if (req.method === 'tools/call') {
        const mode = methods[tools.findIndex((t) => t.name === req.params.name)]
        if (!mode) throw Error('Unknown tool')
        const { input, output, fps, comp, time = 0, props = {}, candidate } = req.params.arguments
        const source = locate(input)
        const target = writes.has(mode) || (mode === 'diff' && output) ? locate(output, true) : null
        const opts = {
          fps: fps == null ? undefined : parseRate(fps),
          comp,
          time,
          props,
          alpha: mode === 'still' || mode === 'frames' || /\.(mov|webm|mkv)$/i.test(target || '')
        }
        let data
        switch (mode) {
          case 'probe':
            data = probe(source)
            break
          case 'captions':
            data = captions(source)
            break
          case 'transcribe':
            data = await transcribe(source, target)
            break
          case 'compat':
            data = compatibility(source, opts)
            break
          case 'waveform':
            data = await analyzeAudio(source)
            break
          case 'timeline':
            data = (await render(source, 'inspect', null, { ...opts, editable: true }, engine)).tracks
            break
          case 'audit':
            data =
              fs.statSync(source).isDirectory() || /\.(?:html?|json)$/i.test(source)
                ? await auditProject(source, opts, engine)
                : await auditVideo(source)
            break
          case 'heal':
            data = await repairProject(source, target, opts, engine)
            break
          case 'diff':
            data = await diffFrames(source, locate(candidate), { heatmap: target })
            break
          case 'export-rscene':
            data = await exportScene(source, target, opts, engine)
            break
          case 'bundle':
            data = await bundle(source, target, opts)
            break
          case 'verify-bundle':
            data = await verifyBundle(source)
            break
          case 'import-otio':
          case 'export-otio':
          case 'plan':
            data = await exchange(source, mode, target, opts)
            break
          default:
            data = await render(source, mode, target, opts, engine)
        }
        result = { content: [{ type: 'text', text: JSON.stringify({ data, output }) }] }
      } else if (req.method !== 'ping') throw Error('Unknown method')
      console.log(JSON.stringify({ jsonrpc: '2.0', id, result }))
    } catch (e) {
      console.log(JSON.stringify({ jsonrpc: '2.0', id, error: { code: -32602, message: e.message } }))
    }
  }
}

export { studio } from './studio-server.mjs'

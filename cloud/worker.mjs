// Workers accept only compiled HFZ1 commands. HTML, evaluation of project
// scripts and asset path resolution take place on the trusted coordinator.
import { createHash } from 'node:crypto'
import fs from 'node:fs/promises'
import path from 'node:path'
import os from 'node:os'
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { pipeline } from 'node:stream/promises'
import { keyFor } from './storage.mjs'
import { indexScene } from '../sdk/player/decode.mjs'
import { enginePath, engineCommand } from '../src/engine.mjs'
import { probe } from '../src/media.mjs'
import { trace } from '../src/telemetry.mjs'

export const hash = (bytes) => createHash('sha256').update(bytes).digest('hex')
const number = (n) => Number.isSafeInteger(n) && n > 0
const verify = (ok, message) => {
  if (!ok) throw Error(message)
}
export function validate(event) {
  verify(event?.schema === 'hfzero-worker/1', 'Invalid worker request')
  const { id, op, width, height, fps, count, index } = event
  keyFor(id, 'probe')
  verify(['chunk', 'still', 'finalize'].includes(op), 'Unsupported worker operation')
  verify(
    number(width) && number(height) && width <= 8192 && height <= 8192 && width * height <= 33554432,
    'Invalid worker geometry'
  )
  verify(
    number(count) && count <= 10000000 && Number.isFinite(fps) && fps > 0 && fps <= 240,
    'Invalid frame count or rate'
  )
  if (op === 'finalize') {
    verify(
      Array.isArray(event.parts) &&
        event.parts.length > 0 &&
        event.parts.length <= 10000 &&
        event.parts.every((p) => number(p.count) && /^[0-9a-f]{64}$/.test(p.sha256)),
      'Invalid part list'
    )
    verify(event.parts.reduce((n, p) => n + p.count, 0) === count, 'Chunk count mismatch')
    verify(Number.isSafeInteger(event.crf) && event.crf >= 0 && event.crf <= 51, 'Invalid CRF')
  } else {
    verify(
      index >= 0 && Number.isSafeInteger(index) && index < 10000 && /^[0-9a-f]{64}$/.test(event.sha256),
      'Invalid chunk'
    )
    if (op === 'still') verify(count === 1, 'Expected one frame')
  }
  return event
}
async function completion(proc) {
  let log = ''
  proc.stderr.on('data', (b) => {
    log = (log + b.toString()).slice(-1200)
  })
  const [code, signal] = await once(proc, 'close')
  if (code !== 0) throw Error('Worker process failed (' + (code ?? signal) + '): ' + log)
}
async function decode(input, binary, event, file, signal) {
  const { width, height, count, fps, op } = event
  const params = [
    '-v',
    'error',
    '-nostdin',
    '-f',
    'rawvideo',
    '-pix_fmt',
    'rgba',
    '-s',
    width + 'x' + height,
    '-r',
    String(fps),
    '-i',
    'pipe:0',
    '-an',
    '-threads',
    '2'
  ]
  if (op === 'still') params.push('-frames:v', '1', '-update', '1')
  else params.push('-c:v', 'ffv1', '-g', '1', '-pix_fmt', 'bgra')
  const renderer = spawn(...engineCommand(binary), { signal, stdio: ['pipe', 'pipe', 'pipe'] })
  const encoder = spawn('ffmpeg', [...params, file], { signal, stdio: ['pipe', 'ignore', 'pipe'] })
  let size = 0
  async function* samples(data) {
    for await (const chunk of data) {
      size += chunk.length
      yield chunk
    }
  }
  try {
    await Promise.all([
      completion(renderer),
      completion(encoder),
      pipeline([input], renderer.stdin),
      pipeline(renderer.stdout, samples, encoder.stdin)
    ])
    verify(size === width * height * count * 4, 'Incomplete RGBA stream')
  } finally {
    renderer.kill()
    encoder.kill()
  }
}
async function finalize(event, store, dir, output, signal) {
  const { id, parts, fps, audioHash, count, crf } = event
  const manifest = []
  for (const [index, part] of parts.entries()) {
    signal?.throwIfAborted()
    const name = 'chunk-' + index + '.mkv'
    const data = await store.get(keyFor(id, name))
    verify(hash(data) === part.sha256, 'Segment checksum mismatch')
    await fs.writeFile(path.join(dir, name), data)
    manifest.push("file '" + name + "'", 'duration ' + (part.count / fps).toFixed(9))
  }
  await fs.writeFile(path.join(dir, 'parts.txt'), manifest.join('\n') + '\n')
  const args = [
    '-nostdin',
    '-v',
    'error',
    '-protocol_whitelist',
    'file',
    '-f',
    'concat',
    '-safe',
    '1',
    '-i',
    'parts.txt'
  ]
  if (audioHash) {
    const audio = await store.get(keyFor(id, 'audio.wav'))
    verify(hash(audio) === audioHash, 'Audio checksum mismatch')
    await fs.writeFile(path.join(dir, 'audio.wav'), audio)
    args.push(
      '-protocol_whitelist',
      'file',
      '-i',
      'audio.wav',
      '-map',
      '0:v:0',
      '-map',
      '1:a:0',
      '-c:a',
      'aac'
    )
  }
  args.push(
    '-vf',
    'setpts=N/(' + fps + '*TB)',
    '-r',
    String(fps),
    '-c:v',
    'libx264',
    '-crf',
    String(crf),
    '-preset',
    'veryfast',
    '-pix_fmt',
    'yuv420p',
    '-threads',
    '3',
    '-movflags',
    '+faststart',
    output
  )
  await completion(spawn('ffmpeg', args, { cwd: dir, signal, stdio: ['ignore', 'ignore', 'pipe'] }))
  const media = probe(output)
  const stream = media.streams.find((t) => t.codec_type === 'video')
  verify(
    +stream?.nb_frames === count && stream.width === event.width && stream.height === event.height,
    'Final media failed verification'
  )
  if (audioHash)
    verify(
      media.streams.some((t) => t.codec_type === 'audio'),
      'Missing soundtrack'
    )
}
export async function worker(event, { store, engine = enginePath(), signal, otlp }) {
  validate(event)
  const { op, id, index, width, height, count } = event
  const cancelled = async () => {
    signal?.throwIfAborted()
    if (await store.has(keyFor(id, 'cancelled'))) throw Error('Render cancelled')
  }
  return trace('cloud.' + op, otlp, async () => {
    await cancelled()
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'hfz-worker-'))
    try {
      const name =
        op === 'finalize' ? 'result.mp4' : op === 'still' ? 'result.png' : 'chunk-' + index + '.mkv'
      const dest = path.join(dir, name)
      if (op === 'finalize') await finalize(event, store, dir, dest, signal)
      else {
        const bytes = await store.get(keyFor(id, 'program-' + index + '.hfz'))
        verify(
          bytes.length <= 268435456 && hash(bytes) === event.sha256,
          'Invalid worker program checksum or size'
        )
        const info = indexScene(bytes)
        verify(
          info.width === width && info.height === height && info.count === count,
          'Program metadata mismatch'
        )
        await decode(bytes, engine, event, dest, signal)
      }
      await cancelled()
      const data = await fs.readFile(dest)
      const key = keyFor(id, name)
      await store.put(
        key,
        data,
        op === 'finalize' ? 'video/mp4' : op === 'still' ? 'image/png' : 'video/x-matroska'
      )
      return { key, sha256: hash(data), bytes: data.length, count, index, width, height }
    } finally {
      await fs.rm(dir, { recursive: true, force: true })
    }
  })
}

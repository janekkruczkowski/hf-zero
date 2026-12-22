import { execFileSync } from 'node:child_process'
import { loadImage } from '@napi-rs/canvas'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { engineCommand, imagePath } from './engine.mjs'

const folder = fileURLToPath(new URL('../build/reference/build/p1/', import.meta.url))
export function imageBytes(uri) {
  const comma = uri.indexOf(',')
  if (comma < 0 || uri.length > 32 * 1024 * 1024) throw Error('Invalid or oversized data image')
  const data = uri.slice(comma + 1)
  return /;base64$/i.test(uri.slice(0, comma))
    ? Buffer.from(data, 'base64')
    : Buffer.from(decodeURIComponent(data))
}
const formats = {
  png: ['imgcodec_harness', 'PNGO', 16],
  jpeg: ['img2_harness', 'JPG0', 20],
  gif: ['imgcodec_harness', 'GIF0', 16]
}
function kind(bytes) {
  if (bytes.subarray(0, 8).toString('hex') === '89504e470d0a1a0a') return 'png'
  if (bytes.subarray(0, 2).toString('hex') === 'ffd8') return 'jpeg'
  if (['GIF87a', 'GIF89a'].includes(bytes.subarray(0, 6).toString())) return 'gif'
}
// Both the built-in reader and the explicit upstream adapter deliver
// straight RGBA and centisecond frame delays over a pipe.
export function readDecodedImage(type, raw) {
  const [, magic, header] = formats[type]
  if (raw.length < header || raw.toString('ascii', 0, 4) !== magic)
    throw Error('Rattle rejected ' + type + ' image')
  const width = raw.readUInt32LE(4),
    height = raw.readUInt32LE(8),
    stride = width * height * 4
  if (width < 1 || width > 8192 || height < 1 || height > 8192) throw Error('Invalid image dimensions')
  if (type === 'jpeg' && raw.readUInt32LE(16)) throw Error('Invalid JPEG status')
  const count = type === 'gif' ? raw.readUInt32LE(12) : 1
  if (!count || count > 65536 || raw.length !== header + (stride + (type === 'gif' ? 8 : 0)) * count)
    throw Error('Invalid raster payload')
  let pos = header,
    duration = 0
  const frames = []
  for (let i = 0; i < count; i++) {
    if (type === 'gif') {
      duration += Math.max(0.01, raw.readUInt32LE(pos) / 100)
      pos += 8
    }
    frames.push({ end: duration, rgba: raw.subarray(pos, pos + stride) })
    pos += stride
  }
  return {
    width,
    height,
    count,
    duration,
    decoder: 'rattle',
    pixels(t) {
      if (count === 1) return frames[0].rgba
      const time = t - Math.floor((t + 1e-10) / duration) * duration
      let a = 0,
        b = count - 1
      while (a < b) {
        const m = (a + b) >> 1
        if (frames[m].end > time + 1e-10) b = m
        else a = m + 1
      }
      return frames[a].rgba
    }
  }
}
export async function decodeImage(bytes, decoder = 'auto') {
  if (!['rattle', 'skia', 'auto', 'upstream'].includes(decoder))
    throw Error('Unknown image decoder ' + decoder)
  const type = kind(bytes)
  const bin = type ? path.join(process.env.HFZ_IMAGE_BIN_DIR || folder, formats[type][0]) : null
  if (
    type &&
    (decoder === 'rattle' || (decoder === 'auto' && type === 'gif' && fs.existsSync(imagePath())))
  ) {
    if (bytes.length > 134217728) throw Error('Compressed image exceeds 128 MiB')
    const size = Buffer.alloc(4)
    size.writeUInt32LE(bytes.length)
    const [command, args] = engineCommand(imagePath())
    const raw = execFileSync(command, args, {
      input: Buffer.concat([size, bytes]),
      maxBuffer: 268435488,
      timeout: 60000
    })
    return readDecodedImage(type, raw)
  }
  if (type && decoder === 'upstream') {
    if (!fs.existsSync(bin))
      throw Error(
        'Rattle ' + type + ' decoder unavailable. Run pnpm extensions:modules on Linux x86-64.'
      )
    const raw = execFileSync(bin, [type], { input: bytes, maxBuffer: 268435456, timeout: 60000 })
    return { ...readDecodedImage(type, raw), decoder: 'upstream' }
  }
  if ((decoder === 'rattle' || decoder === 'upstream') && !type)
    throw Error('Rattle supports PNG, JPEG and GIF images')
  return loadImage(bytes)
}

export async function encodeCanvasFrames(frames, config, onChunk, fps = 30) {
  const { supported } = await VideoEncoder.isConfigSupported(config)
  if (!supported) throw Error('Unsupported codec configuration')
  let failure,
    i = 0
  const encoder = new VideoEncoder({
    output: onChunk,
    error: (e) => {
      failure = e
    }
  })
  try {
    encoder.configure(config)
    for await (const source of frames) {
      if (failure) throw failure
      if (encoder.encodeQueueSize > 8) await encoder.flush()
      const frame = new VideoFrame(source, {
        timestamp: Math.round((i * 1e6) / fps),
        duration: Math.round(((i + 1) * 1e6) / fps) - Math.round((i * 1e6) / fps)
      })
      try {
        encoder.encode(frame, { keyFrame: i % Math.max(1, Math.round(fps * 2)) === 0 })
      } finally {
        frame.close()
      }
      i++
    }
    await encoder.flush()
    if (failure) throw failure
    return i
  } finally {
    if (encoder.state !== 'closed') encoder.close()
  }
}

import { mediaInput } from './media-parser.mjs'
export { parseMedia, demuxMp4Samples, bindCoreMath, unbindCoreMath } from './media-parser.mjs'
export function canUseWebCodecs() {
  return ['VideoDecoder', 'VideoEncoder', 'VideoFrame', 'EncodedVideoChunk'].every(
    (k) => typeof globalThis[k] === 'function'
  )
}
function required() {
  if (!canUseWebCodecs()) throw Error('WebCodecs unavailable. Use a secure browser context.')
}
export async function extractFrames({
  src,
  timestampsMs,
  signal,
  hardwareAcceleration = 'no-preference'
}) {
  required()
  if (
    !Array.isArray(timestampsMs) ||
    !timestampsMs.length ||
    timestampsMs.some((t) => !Number.isFinite(t) || t < 0)
  )
    throw Error('Expected non-negative timestamps in milliseconds')
  const { EncodedPacketSink } = await import('mediabunny')
  const input = await mediaInput(src)
  const requests = timestampsMs.map((time, i) => ({ time, i })).sort((a, b) => a.time - b.time)
  const frames = []
  let decoder,
    prior,
    error,
    decoded = 0,
    index = 0,
    sampleCount = 0
  try {
    const track = await input.getPrimaryVideoTrack()
    if (!track) throw Error('No video track')
    const config = await track.getDecoderConfig()
    if (!config) throw Error('Missing video codec configuration')
    const width = await track.getDisplayWidth(),
      height = await track.getDisplayHeight()
    const canvas =
      typeof OffscreenCanvas !== 'undefined'
        ? new OffscreenCanvas(width, height)
        : document.createElement('canvas')
    canvas.width = width
    canvas.height = height
    const ctx = canvas.getContext('2d', { willReadFrequently: true })
    const rotation = await track.getRotation()
    const first = await track.getFirstTimestamp()
    const timeOf = (frame) => frame.timestamp / 1000 - first * 1000
    function present(until) {
      let bytes
      while (index < requests.length && requests[index].time <= until) {
        const { i, time } = requests[index++]
        if (!bytes) {
          ctx.save()
          ctx.clearRect(0, 0, width, height)
          ctx.translate(width / 2, height / 2)
          ctx.rotate((rotation * Math.PI) / 180)
          const [w, h] = rotation % 180 ? [height, width] : [width, height]
          ctx.drawImage(prior, -w / 2, -h / 2, w, h)
          ctx.restore()
          bytes = new Uint8Array(ctx.getImageData(0, 0, width, height).data.buffer)
        }
        frames[i] = {
          timestampMs: time,
          actualTimestampMs: timeOf(prior),
          width,
          height,
          data: bytes.slice()
        }
      }
    }
    let configUsed
    for (const pref of [...new Set([hardwareAcceleration, 'no-preference', 'prefer-software'])]) {
      const candidate = { ...config, hardwareAcceleration: pref }
      const check = await VideoDecoder.isConfigSupported(candidate).catch(() => null)
      if (check?.supported) {
        configUsed = candidate
        break
      }
    }
    if (!configUsed) throw Error('Unsupported codec ' + config.codec)
    decoder = new VideoDecoder({
      output: (frame) => {
        try {
          decoded++
          if (prior) present((timeOf(prior) + timeOf(frame)) / 2)
        } catch (e) {
          error = e
        } finally {
          prior?.close()
          prior = frame
        }
      },
      error: (e) => {
        error = e
      }
    })
    decoder.configure(configUsed)
    const packets = new EncodedPacketSink(track)
    for await (const packet of packets.packets()) {
      signal?.throwIfAborted()
      if (error) throw error
      if (decoder.decodeQueueSize > 16)
        await new Promise((resolve) => decoder.addEventListener('dequeue', resolve, { once: true }))
      decoder.decode(packet.toEncodedVideoChunk())
      sampleCount++
    }
    await decoder.flush()
    if (error) throw error
    if (!prior) throw Error('Decoder returned no frames')
    present(Infinity)
    return {
      frames,
      codec: config.codec,
      width,
      height,
      sampleCount,
      decodedFrameCount: decoded,
      configUsed,
      requestedTimestampsMs: timestampsMs
    }
  } finally {
    prior?.close()
    if (decoder && decoder.state !== 'closed') decoder.close()
    input.dispose()
  }
}

// Compact WebM writer for an ordered elementary video stream. The timecode
// scale is 1 ms. Each cluster starts at a keyframe or before the int16 limit.
function join(...arrays) {
  const out = new Uint8Array(arrays.reduce((n, a) => n + a.length, 0))
  let p = 0
  for (const a of arrays) {
    out.set(a, p)
    p += a.length
  }
  return out
}
function integer(value, size = 1) {
  if (!(Number.isSafeInteger(value) && value >= 0)) throw Error('Invalid EBML integer')
  while (value >= 256 ** size) size++
  const out = new Uint8Array(size)
  for (let i = size - 1; i >= 0; i--) {
    out[i] = value % 256
    value = Math.floor(value / 256)
  }
  return out
}
function element(id, data) {
  if (typeof data === 'number') data = integer(data)
  if (typeof data === 'string') data = new TextEncoder().encode(data)
  let n = 1
  while (data.length >= 2 ** (7 * n) - 1) n++
  const size = integer(data.length, n)
  size[0] |= 0x80 >> (n - 1)
  return join(integer(id), size, data)
}
const group = (id, ...parts) => element(id, join(...parts))
function binary(chunk) {
  if (chunk.data instanceof Uint8Array) return chunk.data
  if (chunk.data instanceof ArrayBuffer) return new Uint8Array(chunk.data)
  const data = new Uint8Array(chunk.byteLength)
  chunk.copyTo(data)
  return data
}
export function muxWebM({ width, height, fps = 30, codecId = 'V_VP9', chunks, durationMs }) {
  if (
    !Number.isSafeInteger(width) ||
    !Number.isSafeInteger(height) ||
    width < 1 ||
    height < 1 ||
    !chunks?.length ||
    !(fps > 0 && Number.isFinite(fps))
  )
    throw Error('Invalid WebM parameters')
  if (!['V_VP9', 'V_VP8', 'V_AV1'].includes(codecId)) throw Error('Unsupported WebM codec ' + codecId)
  const header = group(
    0x1a45dfa3,
    element(0x4286, 1),
    element(0x42f7, 1),
    element(0x42f2, 4),
    element(0x42f3, 8),
    element(0x4282, 'webm'),
    element(0x4287, 4),
    element(0x4285, 2)
  )
  const duration = new Uint8Array(8)
  new DataView(duration.buffer).setFloat64(0, durationMs ?? (chunks.length * 1000) / fps)
  const info = group(
    0x1549a966,
    element(0x2ad7b1, 1000000),
    element(0x4d80, 'HF Zero'),
    element(0x5741, 'HF Zero'),
    element(0x4489, duration)
  )
  const tracks = group(
    0x1654ae6b,
    group(
      0xae,
      element(0xd7, 1),
      element(0x73c5, 1),
      element(0x83, 1),
      element(0x9c, 0),
      element(0x86, codecId),
      element(0x23e383, Math.round(1e9 / fps)),
      group(0xe0, element(0xb0, width), element(0xba, height))
    )
  )
  const clusters = []
  let blocks = [],
    base = 0
  function finish() {
    if (blocks.length) clusters.push(group(0x1f43b675, element(0xe7, base), ...blocks))
    blocks = []
  }
  for (const [i, chunk] of chunks.entries()) {
    const time = Math.round(
      chunk.timestampMs ?? (chunk.timestamp != null ? chunk.timestamp / 1000 : (i * 1000) / fps)
    )
    const key = chunk.type === 'key' || chunk.isKey || chunk.keyFrame || i === 0
    if (!i || key || Math.abs(time - base) > 30000 || blocks.length > 8192) {
      finish()
      base = time
    }
    const prefix = new Uint8Array([0x81, 0, 0, key ? 0x80 : 0])
    new DataView(prefix.buffer).setInt16(1, time - base)
    blocks.push(element(0xa3, join(prefix, binary(chunk))))
  }
  finish()
  return join(header, group(0x18538067, info, tracks, join(...clusters)))
}
export async function convertMedia({
  frames,
  width,
  height,
  fps = 30,
  videoCodec,
  bitrate = 3000000,
  keyframeInterval,
  signal,
  container = 'webm'
}) {
  required()
  if (
    !Number.isSafeInteger(width) ||
    !Number.isSafeInteger(height) ||
    !(width > 0 && height > 0 && fps > 0 && fps <= 240)
  )
    throw Error('Invalid encoder settings')
  const aliases = { vp9: 'vp09.00.10.08', av1: 'av01.0.04M.08', h264: 'avc1.42001f', avc: 'avc1.42001f' }
  const candidates = videoCodec
    ? [aliases[videoCodec] ?? videoCodec]
    : container === 'mp4'
      ? [aliases.avc]
      : [aliases.vp9, 'vp8', aliases.av1]
  const probed = [],
    chunks = [],
    metadata = []
  let config,
    failure,
    count = 0
  for (const codec of candidates) {
    const c = {
      codec,
      width,
      height,
      bitrate,
      framerate: fps,
      latencyMode: 'realtime',
      ...(codec.startsWith('avc1') ? { avc: { format: 'avc' } } : {})
    }
    const result = await VideoEncoder.isConfigSupported(c).catch(() => null)
    probed.push({ codec, supported: !!result?.supported })
    if (result?.supported) {
      config = c
      break
    }
  }
  if (!config) throw Error('No supported WebCodecs video encoder')
  const encoder = new VideoEncoder({
    output: (chunk, meta) => {
      chunks.push(chunk)
      metadata.push(meta)
    },
    error: (error) => {
      failure = error
    }
  })
  try {
    encoder.configure(config)
    const keyEvery = keyframeInterval ?? Math.max(1, Math.round(fps * 2))
    for await (const frame of frames) {
      signal?.throwIfAborted()
      if (failure) throw failure
      const time = (i) => Math.round((i * 1e6) / fps)
      const init = { timestamp: time(count), duration: time(count + 1) - time(count) }
      const data = frame.data ?? frame
      const vf =
        ArrayBuffer.isView(data) || data instanceof ArrayBuffer
          ? new VideoFrame(data, { ...init, format: 'RGBA', codedWidth: width, codedHeight: height })
          : new VideoFrame(data, init)
      try {
        encoder.encode(vf, { keyFrame: count % keyEvery === 0 })
      } finally {
        vf.close()
      }
      count++
      if (encoder.encodeQueueSize > 8) await encoder.flush()
    }
    await encoder.flush()
    if (failure) throw failure
  } finally {
    if (encoder.state !== 'closed') encoder.close()
  }
  const codec = config.codec
  const codecId = codec.startsWith('vp09')
    ? 'V_VP9'
    : codec.startsWith('av01')
      ? 'V_AV1'
      : codec === 'vp8'
        ? 'V_VP8'
        : 'V_MPEG4/ISO/AVC'
  let bytes
  if (container === 'webm' && !codec.startsWith('avc')) {
    bytes = muxWebM({ width, height, fps, codecId, chunks, durationMs: (1000 * count) / fps })
  } else if (container === 'mp4' || codec.startsWith('avc')) {
    container = 'mp4'
    const { Output, Mp4OutputFormat, BufferTarget, EncodedVideoPacketSource, EncodedPacket } =
      await import('mediabunny')
    const target = new BufferTarget()
    const output = new Output({ format: new Mp4OutputFormat(), target })
    const source = new EncodedVideoPacketSource(
      codec.startsWith('avc') ? 'avc' : codec.startsWith('av01') ? 'av1' : 'vp9'
    )
    output.addVideoTrack(source, { frameRate: fps })
    await output.start()
    for (const [i, c] of chunks.entries())
      await source.add(EncodedPacket.fromEncodedChunk(c), metadata[i])
    await output.finalize()
    bytes = new Uint8Array(target.buffer)
  } else throw Error('Unsupported media container')
  return { codec, codecId, container, bytes, chunks, width, height, fps, frameCount: count, probed }
}

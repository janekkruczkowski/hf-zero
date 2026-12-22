let math
export function bindCoreMath(exports, memory = exports.memory) {
  if (typeof exports?.rational_fps_q16 !== 'function' || !memory)
    throw Error('Missing HF Zero math exports')
  math = exports
}
export function unbindCoreMath() {
  math = undefined
}
function frameRate(n, d) {
  return math ? math.rational_fps_q16(n, d) / 65536 : n / d
}
function ratio(x) {
  if (!x) return [0, 1]
  for (const d of [1, 1001, 1000, 10000, 1000000]) {
    const n = Math.round(d * x)
    if (Math.abs(x - n / d) < 1e-6 || d === 1000000) {
      let a = n,
        b = d
      while (b) [a, b] = [b, a % b]
      return [n / a, d / a]
    }
  }
}
function bytes(src) {
  return src instanceof Uint8Array ? src : new Uint8Array(src)
}
// Index nonfragmented ISO BMFF samples without decoding or copying the payload.
// Chunk offsets and decode/composition timestamps are kept in native track units.
export function demuxMp4Samples(buffer, trackId) {
  const u8 = bytes(buffer)
  const data = new DataView(u8.buffer, u8.byteOffset, u8.byteLength)
  const u32 = (offset) => data.getUint32(offset)
  const u64 = (offset) => {
    const n = Number(data.getBigUint64(offset))
    if (!Number.isSafeInteger(n)) throw Error('Offset outside JS integer range')
    return n
  }
  const tag = (offset) => String.fromCharCode(...u8.subarray(offset, offset + 4))
  function* boxes(parent, skip = 0) {
    let pos = parent.start + skip
    while (pos + 8 <= parent.end) {
      const size = u32(pos),
        kind = tag(pos + 4)
      const start = pos + (size === 1 ? 16 : 8)
      const end = size === 0 ? parent.end : pos + (size === 1 ? u64(pos + 8) : size)
      if (start > end || end > parent.end) throw Error('Invalid MP4 box ' + kind)
      yield { kind, start, end }
      pos = end
    }
  }
  function box(parent, t, required = true) {
    for (const entry of boxes(parent)) if (entry.kind === t) return entry
    if (required) throw Error('Missing MP4 box ' + t)
  }
  function table(b, stride) {
    if (!b) return []
    const n = u32(b.start + 4)
    if (b.start + 8 + n * stride > b.end || n > 10000000) throw Error('Invalid MP4 table ' + b.kind)
    return Array.from({ length: n }, (_, i) => b.start + 8 + i * stride)
  }
  const moov = box({ start: 0, end: u8.length }, 'moov')
  for (const trak of boxes(moov)) {
    if (trak.kind !== 'trak') continue
    const tkhd = box(trak, 'tkhd'),
      mdia = box(trak, 'mdia')
    const id = u32(tkhd.start + (u8[tkhd.start] ? 20 : 12))
    const type = tag(box(mdia, 'hdlr').start + 8)
    if (trackId != null ? id !== trackId : type !== 'vide') continue
    const mdhd = box(mdia, 'mdhd')
    const timescale = u32(mdhd.start + (u8[mdhd.start] ? 20 : 12))
    if (!timescale) throw Error('Zero MP4 track timescale')
    const stbl = box(box(mdia, 'minf'), 'stbl')
    const sample = boxes(box(stbl, 'stsd'), 8).next().value
    if (!sample) throw Error('Missing sample entry')
    const codec = sample.kind,
      video = type === 'vide'
    const width = video ? data.getUint16(sample.start + 24) : 0,
      height = video ? data.getUint16(sample.start + 26) : 0
    const config = [...boxes(sample, video ? 78 : 28)].find((x) =>
      ['avcC', 'hvcC', 'av1C', 'vpcC', 'esds'].includes(x.kind)
    )
    const description = config ? u8.subarray(config.start, config.end) : undefined
    let codecString = codec
    if (config?.kind === 'avcC')
      codecString +=
        '.' + [...description.subarray(1, 4)].map((b) => b.toString(16).padStart(2, '0')).join('')
    if (config?.kind === 'av1C')
      codecString =
        'av01.' +
        (description[1] >>> 5) +
        '.' +
        String(description[1] & 31).padStart(2, '0') +
        'M.' +
        (description[2] & 64 ? '10' : '08')
    if (config?.kind === 'vpcC')
      codecString =
        'vp09.' +
        [description[4], description[5], description[6] >>> 4]
          .map((v) => String(v).padStart(2, '0'))
          .join('.')
    const stsz = box(stbl, 'stsz'),
      fixed = u32(stsz.start + 4),
      sampleCount = u32(stsz.start + 8)
    if (sampleCount > 10000000 || (!fixed && stsz.start + 12 + 4 * sampleCount > stsz.end))
      throw Error('Bad MP4 sample sizes')
    const co = box(stbl, 'stco', false) ?? box(stbl, 'co64'),
      big = co.kind === 'co64'
    const chunkOffsets = table(co, big ? 8 : 4).map(big ? u64 : u32)
    const ranges = table(box(stbl, 'stsc'), 12).map((at) => ({ first: u32(at), perChunk: u32(at + 4) }))
    const sync = box(stbl, 'stss', false),
      key = new Set(table(sync, 4).map(u32))
    const composition = box(stbl, 'ctts', false)
    function runs(b, signed = false) {
      const list = table(b, 8)
      let count = 0,
        current = 0,
        pos = 0
      return () => {
        if (!count) {
          if (pos >= list.length) throw Error('Truncated timestamp table')
          const off = list[pos++]
          count = u32(off)
          current = signed ? data.getInt32(off + 4) : u32(off + 4)
          if (!count) throw Error('Empty timestamp run')
        }
        count--
        return current
      }
    }
    const durationOf = runs(box(stbl, 'stts')),
      offsetOf = composition ? runs(composition, u8[composition.start] === 1) : () => 0
    const samples = []
    let range = 0,
      dts = 0
    for (const [k, base] of chunkOffsets.entries()) {
      while (range + 1 < ranges.length && ranges[range + 1].first <= k + 1) range++
      if (!ranges[range]) throw Error('Missing sample-to-chunk entry')
      let offset = base
      for (let j = 0; j < ranges[range].perChunk && samples.length < sampleCount; j++) {
        const index = samples.length,
          size = fixed || u32(stsz.start + 12 + 4 * index),
          duration = durationOf()
        if (offset + size > u8.length) throw Error('MP4 packet outside data')
        samples.push({
          index,
          offset,
          size,
          dts,
          pts: dts + offsetOf(),
          duration,
          isKey: !sync || key.has(index + 1),
          data: u8.subarray(offset, offset + size)
        })
        dts += duration
        offset += size
      }
    }
    if (samples.length !== sampleCount || !sampleCount)
      throw Error('Expected a complete non-fragmented MP4 track')
    const info = {
      id,
      codec,
      width,
      height,
      type,
      fps: (sampleCount * timescale) / dts,
      durationInSeconds: dts / timescale,
      numberOfFrames: sampleCount
    }
    return {
      trackId: id,
      type,
      codec,
      codecString,
      description,
      timescale,
      width,
      height,
      sampleCount,
      samples,
      info
    }
  }
  throw Error('MP4 track not found')
}
export async function mediaInput(src) {
  const mb = await import('mediabunny')
  if (src instanceof Blob)
    return new mb.Input({ formats: mb.ALL_FORMATS, source: new mb.BlobSource(src) })
  if (typeof src === 'string' || src instanceof URL) {
    const r = await fetch(src)
    if (!r.ok) throw Error('Could not load media (' + r.status + ')')
    src = await r.arrayBuffer()
  }
  return new mb.Input({ formats: mb.ALL_FORMATS, source: new mb.BufferSource(bytes(src)) })
}
export async function parseMedia(input) {
  const src = input?.src ?? input
  const media = await mediaInput(src)
  try {
    const tracks = []
    for (const stream of await media.getTracks()) {
      const video = stream.type === 'video',
        audio = stream.type === 'audio'
      const stats = await stream.computePacketStats()
      const base = {
        id: stream.id,
        type: stream.type,
        codec: await stream.getCodec(),
        durationInSeconds: await stream.computeDuration(),
        sampleCount: stats.packetCount
      }
      if (video) {
        const [n, d] = ratio(stats.averagePacketRate)
        Object.assign(base, {
          width: await stream.getDisplayWidth(),
          height: await stream.getDisplayHeight(),
          rotation: await stream.getRotation(),
          fps: frameRate(n, d),
          fpsNumerator: n,
          fpsDenominator: d,
          numberOfFrames: stats.packetCount,
          codecString: await stream.getCodecParameterString()
        })
      }
      if (audio)
        Object.assign(base, {
          sampleRate: await stream.getSampleRate(),
          channels: await stream.getNumberOfChannels()
        })
      tracks.push(base)
    }
    const v = tracks.find((t) => t.type === 'video'),
      a = tracks.find((t) => t.type === 'audio')
    return {
      container: (await media.getFormat()).name.toLowerCase(),
      videoCodec: v?.codec ?? null,
      audioCodec: a?.codec ?? null,
      width: v?.width ?? 0,
      height: v?.height ?? 0,
      fps: v?.fps ?? 0,
      fpsNumerator: v?.fpsNumerator ?? 0,
      fpsDenominator: v?.fpsDenominator ?? 1,
      durationInSeconds: await media.computeDuration(),
      numberOfFrames: v?.numberOfFrames ?? 0,
      rotation: v?.rotation ?? 0,
      tracks,
      videoTrackId: v?.id ?? null,
      audioTrackId: a?.id ?? null,
      byteLength: src.byteLength ?? src.size ?? (await media.source.getSize()),
      mathBackend: math ? 'wasm' : 'js'
    }
  } finally {
    media.dispose()
  }
}

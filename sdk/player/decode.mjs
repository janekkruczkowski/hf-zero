function bytes(buffer) {
  return buffer instanceof Uint8Array ? buffer : new Uint8Array(buffer)
}
export function header(buffer) {
  const u8 = bytes(buffer)
  if (u8.length < 16) throw Error('Missing HFZ1 header')
  const view = new DataView(u8.buffer, u8.byteOffset, u8.byteLength)
  if (view.getUint32(0, true) !== 0x315a4648) throw Error('Not HFZ1')
  const width = view.getUint32(4, true),
    height = view.getUint32(8, true),
    count = view.getUint32(12, true)
  if (!width || !height || width > 8192 || height > 8192 || !count || count > 10000000)
    throw Error('Invalid HFZ1 dimensions')
  return { width, height, count }
}
// A frame depends only on the latest revision of each texture before it.
// Keep byte offsets into the original immutable stream, never pixel copies.
export function indexScene(buffer) {
  const src = bytes(buffer),
    meta = header(src)
  const view = new DataView(src.buffer, src.byteOffset, src.byteLength)
  let pos = 16,
    used = 0,
    depth = 0,
    total = 0
  const offsets = [16],
    textures = []
  function word() {
    if (pos + 4 > src.length) throw Error('Truncated HFZ1 command')
    const value = view.getUint32(pos, true)
    pos += 4
    return value
  }
  while (pos < src.length) {
    const op = word()
    if (op === 1) {
      const w = word(),
        h = word(),
        n = w * h * 4
      used += n
      if (!w || !h || w > 8192 || h > 8192 || used > 268435456 || textures.length >= 65536)
        throw Error('Invalid texture budget')
      textures.push({ header: pos - 12, size: n, versions: [pos] })
      pos += n
    } else if (op === 6) {
      const tex = textures[word() - 1]
      if (!tex) throw Error('Invalid texture update')
      tex.versions.push(pos)
      pos += tex.size
    } else if (op === 2 || op === 13) pos += 64
    else if (op === 3 || op === 5) {
      if (depth !== 0 || total !== 0) throw Error('Unclosed HFZ1 surface')
      offsets.push(pos)
    } else if (op === 4) pos += 4
    else if (op === 7 || op === 12) {
      if (++depth > 32) throw Error('Too many groups')
    } else if (op === 8 || op === 14) {
      if (--depth < 0) throw Error('Unbalanced groups')
      pos += op === 8 ? 8 : 20
    } else if (op === 9) {
      const r = word()
      if (r > 128) throw Error('Invalid blur radius')
      pos += 4 * (1 + 2 * r)
    } else if (op === 10) pos += 80
    else if (op === 11) {
      total += word()
      if (total > 65536) throw Error('Invalid shutter weights')
      if (word()) total = 0
    } else throw Error('Unsupported HFZ1 opcode ' + op)
    if (pos > src.length || offsets.length > meta.count + 1) throw Error('Invalid command size')
  }
  if (offsets.length !== meta.count + 1 || offsets.at(-1) !== src.length)
    throw Error('Incomplete HFZ1 frame index')
  function range(start = 0, end = meta.count) {
    if (
      !Number.isInteger(start) ||
      !Number.isInteger(end) ||
      start < 0 ||
      end > meta.count ||
      start >= end
    )
      throw RangeError('Bad seek range')
    const first = offsets[start]
    const head = new Uint8Array(src.subarray(0, 16))
    new DataView(head.buffer).setUint32(12, end - start, true)
    const spans = [head]
    for (const tex of textures) {
      if (tex.header >= first) break
      const versions = tex.versions
      let lo = 0,
        hi = versions.length
      while (lo + 1 < hi) {
        const m = (lo + hi) >> 1
        if (versions[m] < first) lo = m
        else hi = m
      }
      const at = versions[lo]
      spans.push(src.subarray(tex.header, tex.header + 12), src.subarray(at, at + tex.size))
    }
    spans.push(src.subarray(first, offsets[end]))
    return spans
  }
  return { ...meta, range }
}
export async function createDecoder(wasm, buffer) {
  const index = indexScene(buffer)
  let spans,
    segment,
    offset,
    frame,
    present,
    busy = false
  const imports = {
    hfz: {
      read(ptr, n) {
        const dst = new Uint8Array(instance.exports.memory.buffer, ptr, n)
        let written = 0
        while (written < n) {
          if (segment === spans.length) throw Error('Truncated HFZ1 data')
          const src = spans[segment]
          const size = Math.min(n - written, src.length - offset)
          dst.set(src.subarray(offset, offset + size), written)
          written += size
          offset += size
          if (offset === src.length) {
            segment++
            offset = 0
          }
        }
      },
      present(ptr, n) {
        if (n !== index.width * index.height * 4) throw Error('Invalid frame size')
        present(new Uint8ClampedArray(instance.exports.memory.buffer, ptr, n), frame++)
      }
    }
  }
  const built = await WebAssembly.instantiate(wasm, imports)
  const instance = built.instance ?? built
  function render(start, end, onFrame) {
    if (busy) throw Error('Recursive replay')
    spans = index.range(start, end)
    frame = start
    present = onFrame
    segment = offset = 0
    busy = true
    try {
      instance.exports.render()
      if (frame !== end || segment !== spans.length) throw Error('Incorrect stream length')
    } finally {
      busy = false
      spans = present = null
    }
  }
  return {
    width: index.width,
    height: index.height,
    count: index.count,
    render,
    frame(i) {
      let result
      render(i, i + 1, (pixels) => {
        result = pixels.slice()
      })
      return result
    }
  }
}
export async function replay(wasm, buffer, onFrame) {
  const decoder = await createDecoder(wasm, buffer)
  decoder.render(0, decoder.count, onFrame)
  return header(buffer)
}

// Separate process for synchronous WASM callbacks. Bounded buffered reads
// let the renderer start before the producer has compiled the last frame.
import fs from 'node:fs'
const bytes = fs.readFileSync(process.argv[2])
const scratch = Buffer.allocUnsafe(128 * 1024)
const gate = new Int32Array(new SharedArrayBuffer(4))
let cursor = 0,
  limit = 0
function transfer(io, fd, buffer, start, size) {
  for (;;) {
    try {
      const n = io(fd, buffer, start, size, null)
      if (!n) throw Error('Incomplete HF Zero stream')
      return n
    } catch (e) {
      if (e.code === 'EINTR') continue
      if (e.code !== 'EAGAIN' && e.code !== 'EWOULDBLOCK') throw e
      // POSIX socket pairs may be nonblocking. Yield this worker, not the UI.
      Atomics.wait(gate, 0, 0, 1)
    }
  }
}
const imports = {
  hfz: {
    read(ptr, size) {
      const output = new Uint8Array(instance.exports.memory.buffer, ptr, size)
      let at = 0
      while (at < size) {
        if (cursor === limit) {
          if (size - at >= scratch.length) {
            at += transfer(fs.readSync, 0, output, at, size - at)
            continue
          }
          cursor = 0
          limit = transfer(fs.readSync, 0, scratch, 0, scratch.length)
        }
        const n = Math.min(size - at, limit - cursor)
        output.set(scratch.subarray(cursor, cursor + n), at)
        at += n
        cursor += n
      }
    },
    present(ptr, size) {
      const frame = new Uint8Array(instance.exports.memory.buffer, ptr, size)
      let at = 0
      while (at < size) at += transfer(fs.writeSync, 1, frame, at, size - at)
    }
  }
}
const { instance } = await WebAssembly.instantiate(bytes, imports)
instance.exports.render()

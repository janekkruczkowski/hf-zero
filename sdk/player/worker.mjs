import { createDecoder } from './decode.mjs'
let decoder
const read = async (url) => {
  const response = await fetch(url)
  if (!response.ok) throw Error('Failed to fetch ' + url)
  return response.arrayBuffer()
}
self.onmessage = async ({ data: request }) => {
  try {
    if (request.type === 'open') {
      decoder = await createDecoder(...(await Promise.all([read(request.wasm), read(request.src)])))
      const { width, height, count } = decoder
      self.postMessage({ type: 'ready', width, height, count })
      return
    }
    const { start, limit, serial } = request
    decoder.render(start, limit, (bytes, frame) => {
      const data = bytes.slice()
      self.postMessage({ type: 'frame', serial, frame, data }, [data.buffer])
    })
    self.postMessage({ type: 'complete', serial })
  } catch (e) {
    self.postMessage({ type: 'error', error: e.message })
  }
}

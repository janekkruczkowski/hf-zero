// This entry point receives no user-controlled command-line arguments and
// runs in a disposable, unprivileged container with an empty environment.
import fs from 'node:fs'
import path from 'node:path'
import { pipeline } from 'node:stream/promises'
import { validatePackage, sanitizeRender } from './isolation.mjs'
import { render } from './jobs.mjs'
const parts = []
let size = 0
for await (const data of process.stdin) {
  size += data.length
  if (size > 135 * 1024 * 1024) throw Error('Request too large')
  parts.push(data)
}
const request = JSON.parse(Buffer.concat(parts).toString('utf8'))
const { mode, ext, options } = sanitizeRender(request)
const { pack } = request
validatePackage(pack)
const base = fs.mkdtempSync('/tmp/source-')
for (const part of pack.files) {
  const dest = path.join(base, part.path)
  fs.mkdirSync(path.dirname(dest), { recursive: true })
  fs.writeFileSync(dest, Buffer.from(part.data, 'base64'), { flag: 'wx' })
}
const input = path.join(base, pack.entry)
const dest = '/tmp/result.' + ext
let step = -1
options.onProgress = ({ progress }) => {
  const n = Math.floor(progress * 100)
  if (n !== step) {
    step = n
    console.error('HFZ_PROGRESS ' + progress)
  }
}
const result = await render(input, mode, dest, { ...options, timeout: 15000 })
console.error('HFZ_RESULT ' + [result.count, result.width, result.height].join(' '))
if (ext === 'json') process.stdout.write(JSON.stringify(result))
else await pipeline(fs.createReadStream(dest), process.stdout)

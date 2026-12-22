import fs from 'node:fs'
import { pipeline } from 'node:stream/promises'
import { compile } from './compile.mjs'

// Spawned by the chunk coordinator. Keep paths and composition parameters off argv.
process.stdin.setEncoding('utf8')
let request = ''
for await (const part of process.stdin) request += part.toString('utf8')
const { input, fps, options, program } = JSON.parse(request)
const scene = await compile(input, fps, null, options)
await pipeline(scene.stream(), fs.createWriteStream(program, { flags: 'wx' }))

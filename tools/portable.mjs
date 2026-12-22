import { fileURLToPath } from 'node:url'
process.env.HFZ_ENGINE = fileURLToPath(
  new URL('../build/hfz-portable' + (process.platform === 'win32' ? '.exe' : ''), import.meta.url)
)
await import('../src/cli.mjs')

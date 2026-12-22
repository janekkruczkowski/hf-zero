// Explicitly opt in to the independently licensed upstream toolchain.
import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import path from 'node:path'
import fs from 'node:fs'
const base = fileURLToPath(new URL('../build/reference/', import.meta.url))
const [group, ...args] = process.argv.slice(2)
const commands = {
  cli: 'packages/cli/bin/remotion-rattle',
  studio: 'studio/server.py',
  mcp: 'tools/mcp/mcp_server.py',
  tsx: 'tools/tsx_compiler/cli.mjs',
  ir: 'tools/scene_ir/cli.py',
  otio: 'tools/export_otio.py',
  gpu: 'tools/skia_gpu/gpu_rscene_runner.py',
  audit: 'tools/director/perceptual_audit.py',
  heal: 'tools/director/self_heal.py',
  captions: 'tools/srt2rscene.py',
  cloud: 'cloud/tests/run_cloud_tests.mjs'
}
if (!Object.hasOwn(commands, group) || !fs.existsSync(path.join(base, 'LICENSE'))) {
  console.error('Run pnpm extensions first. Options: ' + Object.keys(commands).join(', '))
  process.exit(2)
}
const target = path.join(base, commands[group])
const result = spawnSync(target.endsWith('.mjs') ? process.execPath : 'python3', [target, ...args], {
  stdio: 'inherit',
  env: { ...process.env, REMOTION_RATTLE_ROOT: base }
})
if (result.error) throw result.error
process.exitCode = result.status ?? 1

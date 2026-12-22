import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { execFileSync } from 'node:child_process'
import { homedir } from 'node:os'

// The portable target changes the I/O shim and the eight-lane vector type.
// All algorithm sources come from the same Rattle Rust-dialect modules.
const sources = {
  'engine/src': ['audio', 'raster'],
  'engine/mesh/src': ['mesh'],
  'engine/media/src': ['image', 'png', 'jpeg', 'gif'],
  'engine/analysis/src': ['dsp']
}
mkdirSync('build', { recursive: true })
for (const [dir, names] of Object.entries(sources)) {
  for (const stem of names) {
    const text = readFileSync(dir + '/' + stem + '.rt', 'utf8')
    if (!text.startsWith('#![dialect(Rust)]')) throw Error('Expected the Rattle Rust dialect in ' + stem)
    writeFileSync('build/' + stem + '.rs', text.replace(/^#!\[dialect\(Rust\)\]/, ''))
  }
}
const flags = [
  '--edition=2021',
  '-O',
  '-C',
  'overflow-checks=yes',
  '-C',
  'panic=abort',
  '--remap-path-prefix=' + homedir() + '=/builder',
  '--remap-path-prefix=' + process.cwd() + '=.'
]
function build(args, options = { stdio: 'inherit' }) {
  try {
    return execFileSync('rustc', args, options)
  } catch (e) {
    if (e.code !== 'ENOENT') throw e
    return execFileSync('rustup', ['run', 'stable', 'rustc', ...args], options)
  }
}
if (process.platform === 'darwin') {
  // rust-objcopy depends on the toolchain's own shared LLVM on macOS.
  const root = build(['--print', 'sysroot'], { encoding: 'utf8' }).trim()
  const fallback = process.env.DYLD_FALLBACK_LIBRARY_PATH || '/usr/local/lib:/usr/lib'
  process.env.DYLD_FALLBACK_LIBRARY_PATH = root + '/lib:' + fallback
}
for (const name of ['', 'mesh', 'image', 'dsp']) {
  const target = name ? ['--cfg', 'hfz_' + name] : []
  const prefix = 'build/hfz' + (name ? '-' + name : '')
  build([
    'tools/portable.rs',
    ...flags,
    '-C',
    'strip=symbols',
    ...target,
    '-o',
    prefix + '-portable' + (process.platform === 'win32' ? '.exe' : '')
  ])
  if (process.argv.includes('--wasm')) {
    build([
      'tools/wasm.rs',
      ...flags,
      ...target,
      '--crate-type=cdylib',
      '--target',
      'wasm32-unknown-unknown',
      '-C',
      'strip=symbols',
      '-o',
      prefix + '.wasm'
    ])
  }
}

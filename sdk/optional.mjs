// These packages remain separate and retain their upstream license.
const modules = {
  audio: 'tools/av_sync/av_sync.mjs',
  barrier: 'tools/render_barrier/render_barrier.mjs',
  cloudRun: 'cloud/cloudrun/src/index.js',
  lambda: 'cloud/lambda/src/index.js',
  mediaParser: 'packages/media-parser/src/index.mjs',
  webcodecs: 'packages/webcodecs/src/index.mjs',
  player: 'packages/player/src/index.mjs',
  tailwind: 'tools/tsx_compiler/src/tailwind.mjs',
  tsx: 'tools/tsx_compiler/src/compiler.mjs',
  renderer: 'packages/renderer/index.js',
  progress: 'cloud/shared/progress.js',
  cost: 'cloud/shared/cost.js',
  webhooks: 'cloud/shared/webhook.js'
}
export async function optional(name) {
  if (!Object.hasOwn(modules, name)) throw Error('Unknown extension')
  return import(new URL('../build/reference/' + modules[name], import.meta.url))
}

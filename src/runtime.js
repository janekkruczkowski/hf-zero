// Bootstrap this realm before loading GSAP. The clock runs only on seek.
globalThis.console = { warn: print, log: print, error: print, info: print, debug: print }
const NativeDate = Date
globalThis.Date = class extends NativeDate {
  constructor(...args) {
    super(...(args.length ? args : [Date.now()]))
  }
  static now() {
    return Math.round(1000 * (hf.time || 0))
  }
}
globalThis.performance = { now: () => 1000 * (hf.time || 0) }
let rng = 1
function resetSeed(value) {
  rng = 2166136261
  for (const c of String(value)) {
    rng = Math.imul(rng ^ c.charCodeAt(0), 16777619) >>> 0
  }
}
resetSeed(seed)
Math.random = () => {
  rng = (Math.imul(1664525, rng) + 1013904223) >>> 0
  return rng / 4294967296
}
function installDOM(doc, select, vars) {
  globalThis.gsap = window.gsap
  gsap.ticker.sleep()
  globalThis.window = globalThis
  globalThis.self = globalThis
  globalThis.document = doc
  globalThis.__timelines = {}
  globalThis.__hyperframes = { getVariables: () => ({ ...vars }) }
  globalThis.getInputProps = () => ({ ...vars })
  globalThis.useCurrentFrame = () => Math.round(hf.time * hf.fps)
  const timeline = gsap.timeline
  function adapt(tl) {
    for (const key of ['to', 'from', 'fromTo', 'set', 'quickSetter', 'getProperty']) {
      const method = tl[key]
      if (!method) continue
      tl[key] = function (target, ...rest) {
        return method.call(this, select(target), ...rest)
      }
    }
    return tl
  }
  gsap.timeline = (...args) => adapt(timeline(...args))
  adapt(gsap)
  gsap.utils.toArray = (target, scope) =>
    typeof target === 'string'
      ? Array.from((scope || document).querySelectorAll(target))
      : Array.isArray(target)
        ? target
        : [target]
}

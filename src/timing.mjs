// Shared by the native DOM adapter and Puppeteer. Keep this function
// self-contained so it can run in either realm without changing the HTML.
export function clipClock(root, intrinsic) {
  if (typeof root === 'string') {
    const id = root
    root = Array.from(document.querySelectorAll('[data-composition-id]')).find(
      (el) => el.dataset.compositionId === id
    )
    if (!root) throw Error('Unknown composition ' + id)
  }
  const cache = new WeakMap(),
    visiting = new Set()
  let targets
  function find(id) {
    if (!targets) {
      targets = new Map()
      const names = new Map()
      for (const el of [root, ...root.querySelectorAll('[id],[data-composition-id]')]) {
        if (el.id && !targets.has(el.id)) targets.set(el.id, el)
        const name = el.getAttribute('data-composition-id')
        if (name && !names.has(name)) names.set(name, el)
      }
      for (const [name, el] of names) if (!targets.has(name)) targets.set(name, el)
    }
    return targets.get(id)
  }
  function origin(el) {
    const raw = el.getAttribute('data-start')?.trim()
    if (!raw) {
      const parent = el === root ? null : el.parentElement?.closest('[data-start]')
      return parent && root.contains(parent) ? windowOf(parent).start : 0
    }
    if (Number.isFinite(+raw)) return Math.max(0, +raw)
    // Dashes and dots are legal in an id. Test the entire name first.
    const expression = /^[\w.:-]+$/.test(raw)
      ? [raw, raw]
      : /^([\w.:-]+)\s*([+-])\s*(\d*\.?\d+)$/.exec(raw)
    const target = expression && find(expression[1])
    if (!target) return 0
    const relative = windowOf(target)
    const offset = expression[2] ? +(expression[2] + expression[3]) : 0
    return Math.max(0, relative.start + (relative.duration ?? 0) + offset)
  }
  function windowOf(el) {
    if (cache.has(el)) return cache.get(el)
    if (visiting.has(el)) return { start: 0 }
    if (visiting.size > 512) throw Error('Clip timing reference chain is too long')
    visiting.add(el)
    try {
      const start = origin(el)
      const explicit = el.getAttribute('data-duration')
      const end = el.getAttribute('data-end')
      let duration
      if (explicit != null) duration = Number(explicit)
      else if (end != null) duration = Number(end) - start
      else if (el.localName === 'img' && el.hasAttribute('data-start')) duration = 3
      else if (el.localName === 'audio' || el.localName === 'video') {
        if (!el.hasAttribute('loop') && el.getAttribute('data-freeze') !== 'true') {
          const length = intrinsic ? intrinsic(el) : el.duration
          const trim = +(
            el.getAttribute('data-playback-start') ??
            el.getAttribute('data-media-start') ??
            0
          )
          const rate = +(el.getAttribute('data-playback-rate') ?? 1)
          if (Number.isFinite(length) && length > 0 && rate)
            duration = (rate < 0 ? trim || length : length - trim) / Math.abs(rate)
        }
      } else if (el.hasAttribute('data-composition-src') && intrinsic) duration = intrinsic(el)
      if (duration != null && (!Number.isFinite(duration) || duration < 0))
        throw Error('Invalid clip duration on ' + (el.id || el.localName))
      const value = { start, duration, end: start + (duration ?? Infinity) }
      cache.set(el, value)
      return value
    } finally {
      visiting.delete(el)
    }
  }
  function infer(timeline) {
    let seconds = Number(timeline?.totalDuration?.() ?? 0)
    if (seconds >= 1e9 || !Number.isFinite(seconds))
      throw Error('An infinite timeline needs data-duration')
    for (const el of root.querySelectorAll(
      '[data-start],[data-duration],[data-end],audio,video,[data-composition-src]'
    )) {
      const slot = windowOf(el)
      if (Number.isFinite(slot.end)) seconds = Math.max(seconds, slot.end)
    }
    if (!(seconds > 0)) throw Error('Cannot infer composition length. Set data-duration on the root')
    return seconds
  }
  return { windowOf, infer }
}

// Hyperframes updates the direct text of a binding while preserving any
// nested elements, ids, listeners and animation targets.
export function bindVariables(root, vars) {
  for (const el of [root, ...root.querySelectorAll('[data-var-text],[data-var-src]')]) {
    const key = el.getAttribute('data-var-text')
    const src = el.getAttribute('data-var-src')
    if (key && Object.hasOwn(vars, key) && vars[key] != null) {
      const text = String(vars[key])
      const nodes = Array.from(el.childNodes).filter((n) => n.nodeType === 3)
      if (nodes.length) {
        nodes[0].nodeValue = text
        for (const n of nodes.slice(1)) n.remove()
      } else el.insertBefore(el.ownerDocument.createTextNode(text), el.firstChild)
    }
    if (src && Object.hasOwn(vars, src) && vars[src] != null) el.setAttribute('src', String(vars[src]))
  }
}

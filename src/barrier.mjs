// A barrier belongs to one compilation. Settle all render handles before
// capturing a frame. The deadline of a handle never slides on a new request.
export function barrier(timeout = 30000, signal) {
  if (!Number.isFinite(timeout) || timeout <= 0 || timeout > 2147483647) throw Error('Invalid timeout')
  const handles = new Map(),
    timers = new Set(),
    listeners = new Set()
  let serial = 0,
    failure,
    closed = false
  function wake() {
    for (const fn of [...listeners]) fn()
  }
  function abort() {
    api.cancelRender(signal.reason ?? new Error('Aborted'))
  }
  const api = {
    delayRender(label = 'render', opts = {}) {
      if (closed) throw Error('Render ended')
      const delay = opts.timeoutInMilliseconds ?? timeout
      if (!Number.isFinite(delay) || delay <= 0 || delay > 2147483647)
        throw Error('Invalid delayRender timeout')
      const id = ++serial
      handles.set(id, { label: String(label), deadline: Date.now() + delay })
      wake()
      return id
    },
    continueRender(id) {
      const ok = handles.delete(id)
      wake()
      return ok
    },
    cancelRender(reason) {
      if (!failure)
        failure = reason instanceof Error ? reason : Error(String(reason || 'Render cancelled'))
      wake()
    },
    setTimeout(fn, delay, ...args) {
      if (closed) throw Error('Render ended')
      const timer = setTimeout(() => {
        timers.delete(timer)
        try {
          Promise.resolve(fn(...args)).catch(api.cancelRender)
        } catch (e) {
          api.cancelRender(e)
        }
      }, delay)
      timers.add(timer)
      timer.unref?.()
      return timer
    },
    clearTimeout(t) {
      timers.delete(t)
      clearTimeout(t)
    }
  }
  if (signal?.aborted) abort()
  else signal?.addEventListener('abort', abort, { once: true })
  async function ready(work, label = 'frame') {
    if (work && typeof work.then === 'function') {
      const id = api.delayRender(label)
      Promise.resolve(work).then(() => api.continueRender(id), api.cancelRender)
    }
    while (handles.size && !failure) {
      const first = [...handles.values()].reduce((a, b) => (a.deadline < b.deadline ? a : b))
      const rest = first.deadline - Date.now()
      if (rest <= 0) {
        api.cancelRender(Object.assign(Error('Render timeout: ' + first.label), { code: 'HFZ_TIMEOUT' }))
        break
      }
      await new Promise((resolve) => {
        function done() {
          clearTimeout(timer)
          listeners.delete(done)
          resolve()
        }
        const timer = setTimeout(done, rest)
        listeners.add(done)
      })
    }
    if (failure) throw failure
  }
  function close() {
    closed = true
    signal?.removeEventListener('abort', abort)
    for (const timer of timers) clearTimeout(timer)
    timers.clear()
    handles.clear()
    wake()
  }
  return { api, ready, close }
}

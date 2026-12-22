import { randomUUID } from 'node:crypto'
import { EventEmitter } from 'node:events'
export const ended = (status) => ['completed', 'failed', 'cancelled'].includes(status)
export class JobQueue extends EventEmitter {
  constructor(worker, { concurrency = 1, capacity = 12, retention = 50, dispose = () => {} } = {}) {
    super()
    if (
      !Number.isInteger(concurrency) ||
      concurrency < 1 ||
      !Number.isInteger(capacity) ||
      capacity < concurrency
    )
      throw Error('Invalid queue capacity')
    this.worker = worker
    this.concurrency = concurrency
    this.capacity = capacity
    this.retention = retention
    this.dispose = dispose
    this.jobs = new Map()
    this.keys = new Map()
    this.active = new Set()
    this.closed = false
  }
  describe(job) {
    const { id, status, label, created, started, finished, progress, error, result, attempt } = job
    return { id, status, label, created, started, finished, progress, error, result, attempt }
  }
  list() {
    return Array.from(this.jobs.values(), (j) => this.describe(j)).reverse()
  }
  update(job, patch) {
    Object.assign(job, patch)
    this.emit('change', this.describe(job))
  }
  add(data, label = 'Render', key, attempt = 1) {
    if (this.closed) throw Error('Queue closed')
    if (key && this.keys.has(key)) return this.get(this.keys.get(key))
    const pending = Array.from(this.jobs.values()).filter((j) => !ended(j.status))
    if (pending.length >= this.capacity)
      throw Object.assign(Error('Render queue is full'), { status: 429, code: 'HFZ_BUSY' })
    const job = {
      id: randomUUID(),
      data,
      key,
      label,
      attempt,
      status: 'queued',
      created: Date.now(),
      progress: 0,
      cancel: new AbortController()
    }
    if (key) this.keys.set(key, job.id)
    this.jobs.set(job.id, job)
    this.update(job, {})
    queueMicrotask(() => this.drain())
    return this.describe(job)
  }
  drain() {
    if (this.closed) return
    for (const job of this.jobs.values()) {
      if (this.active.size >= this.concurrency) break
      if (job.status !== 'queued') continue
      this.active.add(job.id)
      this.update(job, { status: 'running', started: Date.now() })
      const signal = job.cancel.signal
      const progress = (e) => {
        const value = typeof e === 'number' ? e : e.progress
        if (Number.isFinite(value) && value >= job.progress && value <= 1 && job.status === 'running')
          this.update(job, { progress: value })
      }
      const done = async () => {
        try {
          signal.throwIfAborted()
          const result = await this.worker(job.data, { id: job.id, signal, progress })
          signal.throwIfAborted()
          this.update(job, { status: 'completed', progress: 1, finished: Date.now(), result })
        } catch (e) {
          this.update(job, {
            status: signal.aborted ? 'cancelled' : 'failed',
            finished: Date.now(),
            error: signal.aborted ? undefined : e.message
          })
        } finally {
          this.active.delete(job.id)
          this.emit('settled', job.id)
          const finished = [...this.jobs.values()].filter((j) => ended(j.status))
          while (finished.length > this.retention) this.remove(finished.shift().id)
          this.drain()
        }
      }
      job.task = done()
    }
  }
  entry(id) {
    const job = this.jobs.get(id)
    if (!job) throw Object.assign(Error('Unknown job'), { status: 404 })
    return job
  }
  get(id) {
    return this.describe(this.entry(id))
  }
  wait(id) {
    const job = this.entry(id)
    if (ended(job.status)) return Promise.resolve(this.get(id))
    return new Promise((resolve) => {
      const callback = (key) => {
        if (key === id) {
          this.off('settled', callback)
          resolve(this.describe(job))
        }
      }
      this.on('settled', callback)
    })
  }
  cancel(id) {
    const job = this.entry(id)
    if (ended(job.status)) return this.describe(job)
    job.cancel.abort()
    if (job.status === 'queued') {
      this.update(job, { status: 'cancelled', finished: Date.now() })
      this.emit('settled', id)
    } else this.update(job, { status: 'cancelling' })
    return this.describe(job)
  }
  retry(id) {
    const job = this.entry(id)
    if (!ended(job.status)) throw Object.assign(Error('Job still active'), { status: 409 })
    return this.add(job.data, job.label, null, job.attempt + 1)
  }
  remove(id) {
    const job = this.entry(id)
    if (!ended(job.status))
      throw Object.assign(Error('Cancel the active job before removal'), { status: 409 })
    if (job.key) this.keys.delete(job.key)
    this.dispose(id, job.data)
    this.jobs.delete(id)
    this.emit('remove', id)
  }
  async close() {
    this.closed = true
    for (const job of this.jobs.values()) if (!ended(job.status)) this.cancel(job.id)
    await Promise.allSettled([...this.jobs.values()].map((j) => j.task))
  }
}

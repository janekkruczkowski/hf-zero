export { header, replay, indexScene, createDecoder } from './decode.mjs'
export class HyperFramePlayer extends (globalThis.HTMLElement || class {}) {
  static observedAttributes = [
    'src',
    'wasm',
    'frame',
    'fps',
    'autoplay',
    'loop',
    'muted',
    'volume',
    'playback-rate',
    'audio'
  ]
  constructor() {
    super()
    this.canvas = document.createElement('canvas')
    this.canvas.style.cssText = 'display:block;width:100%;height:auto'
    this.attachShadow({ mode: 'open' }).append(this.canvas)
    this.frames = new Map()
    this.currentFrame = 0
    this.count = 0
    this.serial = 0
    this.capacity = 1
    this.fps = 30
    this.playing = false
    this.audio = new Audio()
    this.audio.preload = 'metadata'
  }
  attributeChangedCallback(name, old, current) {
    if (!this.isConnected || old === current) return
    if (name === 'src' || name === 'wasm') this.open()
    else if (name === 'frame') this.seek(+current || 0)
    else if (name === 'autoplay' && this.count) this.hasAttribute(name) ? this.play() : this.pause()
    else this.configure()
  }
  connectedCallback() {
    this.open()
  }
  configure() {
    this.fps = Number(this.getAttribute('fps') || 30)
    this.speed = Number(this.getAttribute('playback-rate') || 1)
    if (!Number.isFinite(this.fps) || this.fps <= 0 || !Number.isFinite(this.speed) || this.speed <= 0)
      throw Error('Invalid playback clock')
    const audio = this.getAttribute('audio')
    if (audio && this.audio.getAttribute('src') !== audio) this.audio.src = audio
    if (!audio && this.audio.hasAttribute('src')) {
      this.audio.pause()
      this.audio.removeAttribute('src')
    }
    this.audio.muted = this.hasAttribute('muted')
    this.audio.volume = Math.max(0, Math.min(1, Number(this.getAttribute('volume') ?? 1)))
    this.audio.playbackRate = this.speed
  }
  open() {
    this.disconnect()
    if (!this.getAttribute('src')) return
    try {
      this.configure()
      const current = (this.worker = new Worker(
        this.getAttribute('worker') || new URL('./worker.mjs', import.meta.url),
        { type: 'module' }
      ))
      current.onerror = (e) => this.fail(e.message)
      current.onmessage = ({ data }) => {
        if (this.worker !== current) return
        if (data.type === 'error') return this.fail(data.error)
        if (data.type === 'ready') {
          this.count = data.count
          this.canvas.width = data.width
          this.canvas.height = data.height
          const bytes = data.width * data.height * 4
          this.capacity = Math.max(1, Math.min(120, Math.floor(67108864 / bytes)))
          this.emit('ready', {
            width: data.width,
            height: data.height,
            count: data.count,
            fps: this.fps
          })
          this.seek(this.initialFrame ?? Number(this.getAttribute('frame') || 0))
          this.initialFrame = undefined
          if (this.hasAttribute('autoplay') || this.pendingPlay) this.play()
        } else if (data.serial === this.serial) {
          if (data.type === 'complete') {
            this.busy = false
            if (!this.frames.has(this.currentFrame)) this.requestFrames(this.currentFrame)
          } else if (data.type === 'frame') {
            if (this.frames.size >= this.capacity) this.frames.delete(this.frames.keys().next().value)
            this.frames.set(data.frame, new ImageData(data.data, this.canvas.width, this.canvas.height))
            if (data.frame === this.currentFrame) this.paint()
          }
        }
      }
      current.postMessage({
        type: 'open',
        src: new URL(this.getAttribute('src'), document.baseURI).href,
        wasm: new URL(this.getAttribute('wasm') || '/build/hfz.wasm', document.baseURI).href
      })
    } catch (error) {
      this.fail(error.message)
    }
  }
  disconnect() {
    this.pause()
    this.worker?.terminate()
    this.worker = null
    this.frames.clear()
    this.busy = false
    this.count = 0
  }
  disconnectedCallback() {
    this.disconnect()
    this.audio.removeAttribute('src')
  }
  emit(name, detail) {
    this.dispatchEvent(new CustomEvent(name, { detail }))
  }
  fail(message) {
    this.pause()
    this.emit('error', message)
  }
  requestFrames(start) {
    if (this.busy || !this.worker) return
    this.busy = true
    this.worker.postMessage({
      type: 'decode',
      serial: ++this.serial,
      start,
      limit: Math.min(this.count, start + Math.min(12, this.capacity))
    })
  }
  paint() {
    this.canvas.getContext('2d').putImageData(this.frames.get(this.currentFrame), 0, 0)
    this.emit('frame', this.currentFrame)
    this.emit('frameupdate', { frame: this.currentFrame })
  }
  seek(frame, sync = true) {
    if (!Number.isFinite(frame)) throw Error('Invalid seek')
    if (!this.count) {
      this.initialFrame = frame
      return
    }
    this.currentFrame = Math.min(this.count - 1, Math.max(0, Math.floor(frame)))
    if (sync) {
      this.baseFrame = this.currentFrame
      this.epoch = performance.now()
      if (this.hasAttribute('audio')) this.audio.currentTime = this.currentFrame / this.fps
    }
    if (this.frames.has(this.currentFrame)) this.paint()
    else this.requestFrames(this.currentFrame)
  }
  seekTo(frame) {
    this.seek(frame)
  }
  getCurrentFrame() {
    return this.currentFrame
  }
  isPlaying() {
    return this.playing
  }
  play() {
    if (!this.count) {
      this.pendingPlay = true
      return
    }
    if (this.playing) return
    if (this.currentFrame >= this.count - 1) this.seek(0)
    this.playing = true
    this.pendingPlay = false
    this.baseFrame = this.currentFrame
    this.epoch = performance.now()
    this.emit('play')
    if (this.hasAttribute('audio')) this.audio.play().catch((e) => this.emit('audioerror', e.message))
    const tick = (now) => {
      if (!this.playing) return
      const next =
        this.baseFrame + Math.max(0, Math.floor(((now - this.epoch) * this.fps * this.speed) / 1000))
      if (next >= this.count) {
        if (this.hasAttribute('loop')) this.seek(next % this.count)
        else {
          this.seek(this.count - 1, false)
          this.pause()
          this.emit('ended')
          return
        }
      } else if (next !== this.currentFrame) this.seek(next, false)
      if (this.playing) this.timer = requestAnimationFrame(tick)
    }
    this.timer = requestAnimationFrame(tick)
  }
  pause() {
    cancelAnimationFrame(this.timer)
    this.audio.pause()
    this.pendingPlay = false
    if (this.playing) this.emit('pause')
    this.playing = false
  }
  toggle() {
    this.playing ? this.pause() : this.play()
  }
  mute() {
    this.setAttribute('muted', '')
  }
  unmute() {
    this.removeAttribute('muted')
  }
  setVolume(v) {
    this.setAttribute('volume', String(v))
  }
  getVolume() {
    return this.audio.volume
  }
  isMuted() {
    return this.hasAttribute('muted')
  }
}
if (globalThis.customElements && !customElements.get('hfz-player'))
  customElements.define('hfz-player', HyperFramePlayer)

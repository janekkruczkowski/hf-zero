import { setIcon } from './icons.mjs'
export function preview(ctx) {
  const { $, s, listen } = ctx,
    video = $('video')
  let stillURL,
    videoURL,
    videoKey,
    request,
    sequence = 0,
    timer,
    raf
  const clock = (frame, fps) => {
    const t = Math.floor(frame / fps)
    return [
      Math.floor(t / 3600),
      Math.floor(t / 60) % 60,
      t % 60,
      Math.max(0, Math.floor(frame - t * fps))
    ]
      .map((x) => String(x).padStart(2, '0'))
      .join(':')
  }
  function resize() {
    if (!s.meta) return
    const { width, height } = s.meta,
      node = $('viewport')
    const scale = Math.max(
      0.01,
      Math.min((node.clientWidth - 46) / width, (node.clientHeight - 40) / height)
    )
    $('picture').style.width = width * scale + 'px'
    $('picture').style.height = height * scale + 'px'
    for (const [id, factor] of [
      ['actionSafe', 0.9],
      ['titleSafe', 0.8]
    ]) {
      $(id).style.setProperty('--safeH', height * scale * factor + 'px')
      $(id).style.setProperty('--safeW', width * scale * factor + 'px')
    }
  }
  function opts() {
    return { scale: +$('resolution').value, backend: $('backend').value }
  }
  function update() {
    if (!s.meta) return
    $('timer').textContent = clock(s.frame, s.meta.fps)
    $('durationTotal').textContent = '/ ' + clock(s.meta.count, s.meta.fps)
    $('scrub').value = s.frame
    ctx.time.movePlayhead()
  }
  function busy(text) {
    $('loading').hidden = !text
    $('loading').textContent = text || ''
  }
  function pause() {
    cancelAnimationFrame(raf)
    s.playing = false
    video.pause()
    setIcon($('play'), 'play')
    $('play').title = 'Play (Space)'
    $('play').setAttribute('aria-label', 'Play (Space)')
  }
  async function show() {
    if (!s.meta) return
    clearTimeout(timer)
    pause()
    const serial = ++sequence
    request?.abort()
    request = new AbortController()
    const start = performance.now()
    const wait = setTimeout(() => busy('Rendering preview…'), 240)
    try {
      const reply = await ctx.binary('/frame', { time: s.frame / s.meta.fps, ...opts() }, request.signal)
      if (serial !== sequence) return
      const url = URL.createObjectURL(await reply.blob())
      if (serial !== sequence) {
        URL.revokeObjectURL(url)
        return
      }
      const prior = stillURL
      stillURL = url
      $('still').src = url
      if (prior) URL.revokeObjectURL(prior)
      $('picture').hidden = false
      $('still').hidden = false
      video.hidden = true
      $('backendInfo').textContent =
        $('backend').selectedOptions[0].text +
        ' · ' +
        $('resolution').selectedOptions[0].text.toLowerCase() +
        ' resolution'
      $('cache').textContent =
        reply.headers.get('X-HFZ-Cache') === 'hit'
          ? 'Cached'
          : Math.round(performance.now() - start) + ' ms'
      busy('')
      resize()
    } catch (e) {
      if (e.name !== 'AbortError' && serial === sequence) {
        ctx.error(e)
        busy(e.message)
      }
    } finally {
      clearTimeout(wait)
    }
  }
  function seek(value) {
    if (!s.meta) return
    pause()
    s.frame = Math.min(s.meta.count - 1, Math.max(0, Math.round(value)))
    update()
    if (!video.hidden && video.src && videoKey === key()) {
      video.currentTime = s.frame / s.meta.fps
    } else {
      clearTimeout(timer)
      timer = setTimeout(show, 45)
    }
  }
  const key = () => JSON.stringify([s.meta.version, s.meta.revision, s.meta.id, opts()])
  async function play() {
    if (!s.meta) return
    if (s.playing) {
      pause()
      return
    }
    clearTimeout(timer)
    request?.abort()
    const serial = ++sequence
    if (videoKey !== key() || !videoURL) {
      $('play').disabled = true
      busy('Preparing playback…')
      try {
        request = new AbortController()
        const response = await ctx.binary('/video', opts(), request.signal)
        const media = await response.blob()
        if (serial !== sequence) return
        if (videoURL) URL.revokeObjectURL(videoURL)
        videoURL = URL.createObjectURL(media)
        videoKey = key()
        video.src = videoURL
      } finally {
        $('play').disabled = false
        busy('')
      }
    }
    if (s.frame >= s.meta.count - 1) s.frame = 0
    video.hidden = false
    $('still').hidden = true
    video.currentTime = s.frame / s.meta.fps
    await video.play()
    s.playing = true
    setIcon($('play'), 'pause')
    $('play').title = 'Pause (Space)'
    $('play').setAttribute('aria-label', 'Pause (Space)')
    function tick() {
      if (!s.playing) return
      s.frame = Math.min(s.meta.count - 1, Math.floor(video.currentTime * s.meta.fps))
      update()
      raf = requestAnimationFrame(tick)
    }
    tick()
  }
  video.onended = () => {
    pause()
    s.frame = s.meta.count - 1
    update()
  }
  $('scrub').oninput = (e) => seek(+e.target.value)
  listen('play', play)
  listen('next', () => seek(s.frame + 1))
  listen('prev', () => seek(s.frame - 1))
  listen('loop', () => {
    video.loop = ctx.toggle('loop')
  })
  listen('speaker', () => {
    video.muted = ctx.toggle('speaker')
    setIcon($('speaker'), video.muted ? 'mute' : 'volume')
  })
  listen('guides', () => {
    const show = ctx.toggle('guides')
    $('actionSafe').hidden = $('titleSafe').hidden = !show
  })
  listen('expand', () =>
    document.fullscreenElement ? document.exitFullscreen() : $('canvasArea').requestFullscreen()
  )
  for (const id of ['backend', 'resolution']) $(id).onchange = () => show()
  new ResizeObserver(resize).observe($('viewport'))
  return { show, seek, pause, play, update, resize }
}

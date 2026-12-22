import { icon } from './icons.mjs'

export function timeline(ctx) {
  const { $, make, s, listen, kind } = ctx
  let laneWidth = 0,
    span = 0
  const snap = () => $('snap').getAttribute('aria-pressed') === 'true'
  const limit = (v, lo, hi) => Math.max(lo, Math.min(hi, v))
  const quantize = (t) => Math.round(t * s.meta.fps) / s.meta.fps
  function tracks() {
    const list = ctx.layers()
    const relevant = list.filter(
      (l) =>
        l.clip ||
        !l.parent ||
        l.tag === 'audio' ||
        l.tag === 'video' ||
        l.tag === 'hf-captions' ||
        l.id === s.selected
    )
    return relevant.sort((a, b) => a.track - b.track)
  }
  function beatMarkers(node) {
    for (const t of s.analysis?.beats || []) {
      const line = make('span', 'beat')
      line.style.left = (100 * t) / s.meta.duration + '%'
      node.append(line)
    }
  }
  function waveform(parent, data, at, end) {
    const canvas = make('canvas')
    canvas.width = 900
    canvas.height = 34
    parent.append(canvas)
    const c = canvas.getContext('2d')
    c.fillStyle = '#8fe6b4'
    for (let x = 0; x < 900; x += 3) {
      const idx = Math.floor((at + ((end - at) * x) / 900) / s.analysis.hop)
      const peak = Math.min(1, (data[idx] || 0) * 2)
      const height = Math.max(1, peak * 34)
      c.fillRect(x, 17 - height / 2, 2, height)
    }
  }
  function movePlayhead() {
    if (!s.meta) return
    const x = laneWidth + (span * s.frame) / (s.meta.fps * s.meta.duration)
    $('playhead').style.left = x + 'px'
    const box = $('tracks'),
      screen = x - box.scrollLeft
    $('playhead').style.visibility = screen < laneWidth ? 'hidden' : 'visible'
    if (s.playing && (screen > box.clientWidth - 8 || screen < laneWidth))
      box.scrollLeft = Math.max(0, x - laneWidth - 12)
  }
  function setClip(el, start, end) {
    el.style.left = (start / s.meta.duration) * 100 + '%'
    el.style.width = ((end - start) / s.meta.duration) * 100 + '%'
    el.querySelector('.len').textContent = (end - start).toFixed(2) + 's'
  }
  function attach(el, layer, list) {
    const { id } = layer
    el.onpointerdown = (e) => {
      if (e.button !== 0 || layer.locked) return
      e.stopPropagation()
      ctx.pause()
      ctx.select(id, false)
      const { fps, duration } = s.meta
      const begin = layer.start,
        finish = Math.min(duration, layer.end ?? duration)
      const distance = finish - begin
      const handle = e.target.dataset.handle
      const points = [
        0,
        duration,
        s.frame / fps,
        ...list
          .filter((l) => l.id !== id)
          .flatMap((l) => [l.start, Math.min(duration, l.end ?? duration)]),
        ...(s.analysis?.beats || [])
      ]
      const align = (value) => {
        if (snap() && !e.altKey) {
          const near = points.reduce(
            (p, n) => (Math.abs(n - value) < Math.abs(p - value) ? n : p),
            Infinity
          )
          if ((Math.abs(near - value) * span) / duration < 7) return quantize(near)
        }
        return quantize(value)
      }
      let start = begin,
        end = finish,
        lane = layer.track,
        moved = false
      el.setPointerCapture(e.pointerId)
      el.onpointermove = (event) => {
        const dx = event.clientX - e.clientX,
          dy = event.clientY - e.clientY
        if (!moved && Math.abs(dx) < 3 && Math.abs(dy) < 6) return
        moved = true
        const dt = (dx / span) * duration
        if (handle === 'left') start = limit(align(begin + dt), 0, end - 1 / fps)
        else if (handle === 'right') end = limit(align(finish + dt), start + 1 / fps, duration)
        else {
          start = limit(align(begin + dt), 0, Math.max(0, duration - distance))
          end = start + distance
          lane = limit(layer.track + Math.round(dy / 37), 0, 1024)
          el.style.transform = 'translateY(' + (lane - layer.track) * 37 + 'px)'
          el.style.zIndex = 2
        }
        setClip(el, start, end)
        ctx.status(
          layer.label + ' · ' + start.toFixed(3) + ' – ' + end.toFixed(3) + ' s · Track ' + (lane + 1)
        )
      }
      const stop = () => {
        el.onpointermove = el.onpointerup = el.onpointercancel = null
        el.style.transform = ''
        el.style.zIndex = ''
      }
      el.onpointercancel = () => {
        stop()
        draw()
      }
      el.onpointerup = async () => {
        stop()
        if (!moved) return
        const patch = { start, duration: end - start, 'track-index': lane }
        if (handle === 'left' && ['audio', 'video'].includes(layer.tag))
          patch['media-start'] = Math.max(0, (layer.offset || 0) + (start - begin) * (layer.rate ?? 1))
        await ctx.patch(id, patch)
      }
    }
    el.onkeydown = (e) => {
      if (!['ArrowLeft', 'ArrowRight'].includes(e.key) || layer.locked) return
      e.preventDefault()
      e.stopPropagation()
      const dt = ((e.key === 'ArrowRight' ? 1 : -1) * (e.shiftKey ? 10 : 1)) / s.meta.fps
      const len = Math.min(s.meta.duration, layer.end ?? s.meta.duration) - layer.start
      ctx.patch(id, { start: limit(layer.start + dt, 0, s.meta.duration - len), duration: len })
    }
    el.onclick = () => ctx.select(id, false)
  }
  function draw() {
    if (!s.meta) return
    const list = tracks()
    const laneLabel = make('div', 'laneName fine', 'Track')
    const tickArea = make('div', 'rulerBody')
    $('ruler').replaceChildren(laneLabel, tickArea)
    laneWidth = laneLabel.offsetWidth
    span = Math.max(1, ($('tracks').clientWidth - laneWidth - 3) * Number($('zoom').value))
    $('rail').style.width = laneWidth + span + 'px'
    const seconds = s.meta.duration
    const unit =
      [0.01, 0.025, 0.05, 0.1, 0.25, 0.5, 1, 2, 5, 10, 15, 30, 60, 120, 300, 600, 900, 1800, 3600].find(
        (x) => (span * x) / seconds >= 75
      ) ?? Math.ceil(seconds / 5)
    $('rail').style.setProperty('--grid', (span * unit) / seconds + 'px')
    for (let i = 0; i < (seconds / unit) * 5; i++) {
      const tick = make('div', 'tick')
      const x = (span * (i / 5) * unit) / seconds
      tick.style.left = x + 'px'
      tickArea.append(tick)
      if (i % 5 || x > span - 22) continue
      const label = make('span', 'rulerText', Number(((i / 5) * unit).toFixed(3)) + 's')
      label.style.left = Math.max(12, x) + 'px'
      tickArea.append(label)
    }
    beatMarkers(tickArea)
    const seek = (e) =>
      ctx.seek(
        Math.round(((e.clientX - tickArea.getBoundingClientRect().left) / span) * seconds * s.meta.fps)
      )
    tickArea.onpointerdown = (e) => {
      tickArea.setPointerCapture(e.pointerId)
      seek(e)
      tickArea.onpointermove = seek
      tickArea.onpointerup = tickArea.onpointercancel = () => {
        tickArea.onpointermove = null
      }
    }
    const rows = $('lanes')
    rows.replaceChildren()
    for (const l of list) {
      const row = make('div', 'lane' + (s.selected === l.id ? ' selected' : ''))
      row.dataset.id = l.id
      const label = make('div', 'laneName')
      label.append(
        icon(kind(l)),
        make('span', 'name', l.label ?? l.id),
        make('small', '', String(l.track + 1))
      )
      const rail = make('div', 'laneTrack')
      rail.onpointerdown = seek
      beatMarkers(rail)
      const clip = make('button', 'clip ' + kind(l) + (l.hidden || l.muted ? ' muted' : ''))
      clip.setAttribute('aria-label', 'Edit ' + (l.label || l.id))
      clip.setAttribute('aria-selected', String(l.id === s.selected))
      clip.title = (l.label ?? l.id) + (l.locked ? ' · locked' : ' · drag to move or trim')
      if (l.locked) clip.append(icon('lock'))
      if (l.tag === 'audio' && s.analysis) waveform(clip, s.analysis.waveform, l.start, l.end ?? seconds)
      clip.append(make('span', 'name', l.label ?? l.id), make('small', 'len'))
      for (const edge of ['left', 'right']) {
        const grip = make('span', 'handle ' + edge)
        grip.dataset.handle = edge
        clip.append(grip)
      }
      setClip(clip, l.start, Math.min(seconds, l.end ?? seconds))
      attach(clip, l, list)
      rail.append(clip)
      row.append(label, rail)
      rows.append(row)
    }
    if (!list.length) rows.append(make('p', 'blank', 'This composition contains only its root.'))
    movePlayhead()
  }
  const zoom = (delta) => {
    $('zoom').value = Number($('zoom').value) + delta
    draw()
  }
  listen('plus', () => zoom(0.5))
  listen('minus', () => zoom(-0.5))
  listen('fit', () => {
    $('zoom').value = 1
    $('tracks').scrollLeft = 0
    draw()
  })
  $('zoom').oninput = draw
  $('tracks').onscroll = movePlayhead
  listen('snap', () => ctx.toggle('snap'))
  listen('beats', async () => {
    if (s.analysis) {
      s.analysis = null
      ctx.toggle('beats', false)
      draw()
      return
    }
    ctx.status('Measuring beats and loudness…')
    $('beats').disabled = true
    try {
      s.analysis = await ctx.post('/analysis', {})
      ctx.status(
        [
          s.analysis.bpm ? Math.round(s.analysis.bpm) + ' BPM' : null,
          s.analysis.integratedLufs + ' LUFS',
          s.analysis.engine
        ]
          .filter(Boolean)
          .join(' · ')
      )
      ctx.toggle('beats', true)
      draw()
    } finally {
      $('beats').disabled = false
    }
  })
  new ResizeObserver(draw).observe($('tracks'))
  return { draw, movePlayhead }
}

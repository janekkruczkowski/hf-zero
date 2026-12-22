import { icon } from './icons.mjs'
export function jobs(ctx) {
  const { $, s, make, listen, post, request, modal } = ctx
  const jobs = new Map()
  const button = (name, action, style = '') => {
    const el = make('button', style, name)
    el.onclick = () => Promise.resolve().then(action).catch(ctx.error)
    return el
  }
  function update() {
    const pending = [...jobs.values()].filter((j) =>
      ['queued', 'running', 'cancelling'].includes(j.status)
    ).length
    $('pending').textContent = pending
    $('pending').hidden = !pending
    if ($('dialog').open && $('dialogTitle').textContent === 'Render queue') draw()
  }
  function draw() {
    const panel = modal('Render queue')
    if (!jobs.size) panel.append(make('p', 'muted', 'Your exports will appear here.'))
    for (const job of [...jobs.values()].sort((a, b) => b.created - a.created)) {
      const card = make('div', 'card')
      const head = make('div', 'row')
      head.append(make('h3', '', job.label), make('small', '', job.status))
      const progress = make('progress')
      progress.setAttribute('aria-label', job.label + ' progress')
      progress.value = job.progress
      progress.max = 1
      card.append(
        head,
        progress,
        make(
          'small',
          '',
          job.error ??
            (job.result
              ? (job.result.bytes / 1048576).toFixed(2) +
                ' MB · ' +
                job.result.seconds.toFixed(2) +
                ' s · ' +
                job.result.count +
                ' frames'
              : Math.floor(job.progress * 100) + '%')
        )
      )
      const buttons = make('div', 'tools')
      const endpoint = '/jobs/' + job.id
      if (job.status === 'running' || job.status === 'queued')
        buttons.append(button('Cancel', () => post(endpoint + '/cancel', {})))
      if (['failed', 'completed', 'cancelled'].includes(job.status)) {
        buttons.append(
          button('Remove', async () => {
            await request(endpoint, { method: 'DELETE' })
            jobs.delete(job.id)
            update()
          })
        )
        buttons.append(button('Run again', () => post(endpoint + '/retry', {}), 'solid'))
      }
      if (job.result)
        buttons.append(
          button(
            'Download',
            () => ctx.download(endpoint + '/download', job.label.split(' · ')[0] + '.' + job.result.ext),
            'primary'
          )
        )
      card.append(buttons)
      panel.append(card)
    }
    panel.append(button('New export', showExport, 'solid'))
  }
  function showExport() {
    const panel = modal('Export video')
    const note = make(
      'p',
      'muted',
      s.meta.id + ' · ' + s.meta.width + ' × ' + s.meta.height + ' · ' + s.meta.count + ' frames'
    )
    panel.append(note)
    function select(id, title, items) {
      const row = make('label', 'formRow', title),
        el = make('select')
      for (const [name, value] of items) el.add(new Option(name, value))
      el.id = id
      row.append(el)
      panel.append(row)
      return el
    }
    const format = select('format', 'Format', [
      ['MP4 · H.264', 'mp4'],
      ['WebM · VP9 alpha', 'webm'],
      ['MOV · ProRes 4444', 'mov'],
      ['GIF', 'gif'],
      ['MKV · FFV1 lossless', 'mkv']
    ])
    const quality = select('quality', 'Quality', [
      ['High · CRF 17', 17],
      ['Draft · CRF 28', 28],
      ['Master · CRF 12', 12]
    ])
    const audio = select('sound', 'Audio', [
      ['Include soundtrack', 'yes'],
      ['Mute', 'no']
    ])
    format.onchange = () => {
      quality.disabled = !['mp4', 'webm'].includes(format.value)
      audio.disabled = format.value === 'gif'
    }
    const actions = make('div', 'tools')
    actions.append(button('Cancel', () => $('dialog').close()))
    const submit = button(
      'Start export',
      async () => {
        submit.disabled = true
        try {
          const job = await post('/jobs', {
            format: format.value,
            crf: +quality.value,
            mute: audio.value === 'no',
            backend: $('backend').value
          })
          if (!jobs.has(job.id)) jobs.set(job.id, job)
          draw()
          update()
        } finally {
          submit.disabled = false
        }
      },
      'primary'
    )
    submit.id = 'startExport'
    submit.prepend(icon('export'))
    actions.append(submit)
    panel.append(actions)
  }
  async function refresh() {
    const list = await request('/jobs')
    jobs.clear()
    for (const job of list) jobs.set(job.id, job)
    update()
  }
  async function inspect(heal = false) {
    const title = heal ? 'Review repairs' : 'Check scene'
    const panel = modal(title)
    panel.append(
      make('p', 'muted', heal ? 'Rendering candidate changes…' : 'Sampling geometry and text contrast…')
    )
    const revision = s.meta.revision
    const value = await post(heal ? '/heal' : '/audit', {})
    if (!$('dialog').open || $('dialogTitle').textContent !== title) return
    const report = heal ? value.after : value
    panel.replaceChildren()
    panel.append(
      make('b', '', report.issues.length + ' findings · ' + report.frames.length + ' sampled frames')
    )
    if (heal)
      panel.append(make('p', 'muted', 'Issue score ' + value.before.score + ' → ' + report.score))
    for (const issue of report.issues) {
      const card = make('div', 'card')
      card.append(make('h3', '', issue.id || issue.kind), make('p', '', issue.message))
      card.append(
        button('Go to ' + issue.time.toFixed(2) + ' s', () => {
          $('dialog').close()
          if (issue.id) ctx.select(issue.id)
          ctx.seek(Math.round(issue.time * s.meta.fps))
        })
      )
      panel.append(card)
    }
    if (heal && value.changed) {
      panel.append(
        button(
          'Apply verified changes',
          async () => {
            if (s.meta.revision !== revision) throw Error('The project changed. Run the check again.')
            await ctx.commit({ edits: value.edits })
            $('dialog').close()
          },
          'primary'
        )
      )
    } else if (!heal && report.issues.some((f) => f.patch))
      panel.append(button('Test suggested fixes', () => inspect(true), 'primary'))
    else if (!report.issues.length)
      panel.append(make('p', 'muted', 'No layout or contrast issues detected at the sampled times.'))
    else panel.append(make('p', 'muted', 'Review the remaining findings manually.'))
  }
  listen('check', () => inspect())
  listen('routes', async () => {
    const r = await post('/compat', {})
    const p = modal('Runtime compatibility')
    p.append(
      make('h3', '', r.route + ' · ' + r.target),
      make('p', '', r.features.join(', ') || 'HTML project')
    )
    for (const item of r.findings)
      p.append(make('div', 'card', item.file + ' · ' + item.line + ' — ' + item.reason))
    p.append(make('small', 'muted', 'Static check only. Scripts can introduce additional requirements.'))
  })
  listen('queue', async () => {
    await refresh()
    draw()
  })
  listen('export', showExport)
  return {
    refresh,
    event(data) {
      if (data.type === 'job') jobs.set(data.job.id, data.job)
      if (data.type === 'removed') jobs.delete(data.id)
      update()
    }
  }
}

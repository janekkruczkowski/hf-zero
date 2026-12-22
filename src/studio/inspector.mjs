import { icon } from './icons.mjs'
export function inspector(ctx) {
  const { $, s, make, kind, listen } = ctx
  let variables = false,
    fields = []
  function layers() {
    const list = ctx.layers()
    $('layerCount').textContent = list.length
    const root = $('layers')
    root.replaceChildren()
    const filter = $('search').value.toLowerCase()
    for (const l of list) {
      if (filter && ![l.label, l.id, l.tag].join(' ').toLowerCase().includes(filter)) continue
      const hidden = l.hidden || l.muted
      const row = make(
        'div',
        'layer' +
          (s.selected === l.id ? ' selected' : '') +
          (l.parent ? ' sub' : '') +
          (hidden ? ' disabled' : '')
      )
      row.dataset.id = l.id
      const name = make('button', 'name', l.label || l.id)
      name.title = l.label || l.id
      name.onclick = () => ctx.select(l.id)
      const visible = make('button', 'visibility')
      const sound = l.tag === 'audio'
      visible.append(
        icon(l.locked ? 'lock' : sound ? (hidden ? 'mute' : 'volume') : hidden ? 'hidden' : 'eye')
      )
      visible.title = (hidden ? 'Show ' : 'Hide ') + (l.label || l.id)
      visible.setAttribute('aria-label', visible.title)
      visible.setAttribute('aria-pressed', String(!!hidden))
      visible.disabled = !!l.locked
      visible.onclick = () => ctx.patch(l.id, { [sound ? 'muted' : 'hidden']: !hidden })
      row.append(icon(kind(l)), name, visible)
      root.append(row)
    }
    if (!root.children.length)
      root.append(make('p', 'blank', list.length ? 'No matching layers.' : 'No editable layers.'))
  }
  function section(label) {
    const el = make('section'),
      wrap = make('div', 'fields')
    el.append(make('h3', '', label), wrap)
    $('parameters').append(el)
    return wrap
  }
  function field(parent, key, label, value, type = 'number', attrs = {}, wide = false) {
    const wrapper = make('label', wide ? 'wide' : '', label)
    const input = make(
      type === 'textarea' || type === 'json' ? 'textarea' : type === 'select' ? 'select' : 'input'
    )
    if (input.tagName === 'INPUT') input.type = type
    if (input.tagName === 'SELECT')
      for (const v of attrs.choices) input.add(new Option(String(v), String(v)))
    if (type === 'json') input.className = 'code'
    if (type === 'number') input.step = 'any'
    for (const [k, v] of Object.entries(attrs)) if (k !== 'choices') input[k] = v
    if (type === 'checkbox') input.checked = !!value
    else input.value = type === 'json' ? JSON.stringify(value, null, 2) : (value ?? '')
    input.id = 'field-' + key
    if (!variables && ['start', 'duration', 'left', 'top', 'text'].includes(key)) input.id = key
    wrapper.append(input)
    parent.append(wrapper)
    const read = () =>
      type === 'checkbox'
        ? input.checked
        : type === 'number'
          ? input.valueAsNumber
          : type === 'json'
            ? JSON.parse(input.value)
            : type === 'select'
              ? attrs.choices.find((v) => String(v) === input.value)
              : input.value
    fields.push({ key, read, initial: JSON.stringify(read()) })
    return input
  }
  function draw() {
    fields = []
    const panel = $('parameters')
    panel.replaceChildren()
    $('inspectTab').setAttribute('aria-pressed', String(!variables))
    $('propsTab').setAttribute('aria-pressed', String(variables))
    $('update').disabled = false
    if (variables) {
      const vars = { ...s.meta.vars, ...s.meta.props }
      const items = Object.entries(vars)
      const group = section('Composition variables')
      for (const [key, value] of items) {
        const def = s.meta.schema?.properties?.[key] || {}
        const type = def.enum
          ? 'select'
          : typeof value === 'boolean'
            ? 'checkbox'
            : typeof value === 'number'
              ? 'number'
              : typeof value === 'object'
                ? 'json'
                : /^#[\da-f]{6}$/i.test(value)
                  ? 'color'
                  : def['x-zod-type'] === 'zTextarea'
                    ? 'textarea'
                    : 'text'
        const attrs = type === 'select' ? { choices: def.enum } : {}
        if (def.minimum != null) attrs.min = def.minimum
        if (def.maximum != null) attrs.max = def.maximum
        field(group, key, def.title || key, value, type, attrs, true)
      }
      if (!items.length) {
        group.replaceChildren()
        field(group, '$props', 'Input properties', s.meta.props, 'json', {}, true)
      }
      return
    }
    const layer = ctx.layers().find((l) => l.id === s.selected)
    if (!layer) {
      panel.append(make('p', 'blank', 'Select a layer to edit.'))
      $('update').disabled = true
      return
    }
    const head = make('div', 'nameRow')
    head.append(
      icon(kind(layer)),
      make('b', '', layer.label || layer.id),
      make('small', 'muted', layer.tag)
    )
    panel.append(head)
    if (layer.locked) {
      panel.append(make('p', 'blank', 'This layer is locked in the source.'))
      $('update').disabled = true
      return
    }
    const time = section('Timing')
    const fmt = (v) => Math.round(v * 1000) / 1000
    field(time, 'start', 'Start (s)', fmt(layer.start), 'number', { min: 0 })
    field(
      time,
      'duration',
      'Duration (s)',
      fmt((layer.end ?? s.meta.duration) - layer.start),
      'number',
      { min: 0.001 }
    )
    field(time, 'track-index', 'Track', layer.track, 'number', { min: 0, step: 1, max: 1024 })
    if (layer.tag !== 'audio')
      field(time, 'opacity', 'Opacity', fmt(layer.opacity ?? 1), 'number', { min: 0, max: 1 })
    if (layer.tag !== 'audio') {
      const box = section('Transform')
      for (const [key, title] of [
        ['left', 'X position'],
        ['top', 'Y position'],
        ['width', 'Width'],
        ['height', 'Height']
      ]) {
        field(box, key, title, fmt(layer[key] ?? 0))
      }
    }
    if (['video', 'audio'].includes(layer.tag)) {
      const media = section('Playback')
      field(media, 'media-start', 'In point (s)', layer.offset ?? 0, 'number', { min: 0 })
      field(media, 'playback-rate', 'Speed', layer.rate ?? 1, 'number', { min: -100, max: 100 })
      field(media, 'volume', 'Gain', layer.volume ?? 1, 'number', { min: 0 })
      field(media, 'muted', 'Mute', layer.muted, 'checkbox')
      field(media, 'loop', 'Loop', layer.loop, 'checkbox')
    } else if (layer.leaf && layer.text) {
      const txt = section('Text')
      field(txt, 'text', 'Content', layer.text, 'textarea', {}, true)
      field(txt, 'font-size', 'Size', layer.fontSize, 'number', { min: 1 })
      field(txt, 'color', 'Color', layer.color, /^#[a-f\d]{6}$/i.test(layer.color) ? 'color' : 'text')
    } else if (layer.background && layer.background !== 'transparent') {
      const color = section('Appearance')
      field(
        color,
        'background-color',
        'Fill',
        layer.background,
        /^#[a-f\d]{6}$/i.test(layer.background) ? 'color' : 'text',
        {},
        true
      )
    }
  }
  $('inspector').onsubmit = async (e) => {
    e.preventDefault()
    try {
      const delta = Object.fromEntries(
        fields.filter((x) => JSON.stringify(x.read()) !== x.initial).map((x) => [x.key, x.read()])
      )
      if (!Object.keys(delta).length) return
      if (variables) await ctx.commit({ props: delta.$props ?? { ...s.meta.props, ...delta } })
      else await ctx.patch(s.selected, delta)
    } catch (error) {
      ctx.error(error)
    }
  }
  listen('revert', async () => {
    if (variables) return ctx.commit({ props: {} })
    const edits = { ...s.meta.edits }
    delete edits[s.selected]
    return ctx.commit({ edits })
  })
  listen('inspectTab', () => {
    variables = false
    draw()
  })
  listen('propsTab', () => {
    variables = true
    draw()
  })
  $('search').oninput = layers
  return {
    layers,
    draw,
    selected() {
      variables = false
      layers()
      draw()
    }
  }
}

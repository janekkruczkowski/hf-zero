import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { spawn } from 'node:child_process'
import { once } from 'node:events'

const ms = (t) => Math.round(t * 1000)
function timestamp(seconds, comma = false) {
  const n = ms(seconds)
  const pad = (v, len = 2) => String(v).padStart(len, '0')
  return (
    pad(Math.floor(n / 3600000)) +
    ':' +
    pad(Math.floor(n / 60000) % 60) +
    ':' +
    pad(Math.floor(n / 1000) % 60) +
    (comma ? ',' : '.') +
    pad(n % 1000, 3)
  )
}
function seconds(s) {
  if (!/^(?:\d+:)?\d{1,2}:\d{2}[.,]\d{1,3}$/.test(s)) throw Error('Invalid timestamp ' + s)
  return s
    .replace(',', '.')
    .split(':')
    .reduce((n, v) => n * 60 + Number(v), 0)
}
function words(text, start, end) {
  const list = text.trim().split(/\s+/u).filter(Boolean)
  const at = (i) => ms(start + ((end - start) * i) / list.length) / 1000
  return list.map((text, i) => ({ text, time: at(i), end: at(i + 1) }))
}
export function normalizeCues(items) {
  if (!Array.isArray(items)) throw Error('Expected an array of captions')
  const output = []
  for (const item of items) {
    let start = item.start ?? item.startMs / 1000,
      end = item.end ?? item.endMs / 1000
    const text = String(item.text ?? '').trim()
    if (!text) continue
    if (!Number.isFinite(start) || !Number.isFinite(end) || start < 0 || end <= start)
      throw Error('Invalid caption interval')
    const raw = item.words ?? item.tokens
    const timed = raw?.length
      ? raw
          .map((w, i) => {
            const next = raw[i + 1]
            const time = w.time ?? w.start ?? w.fromMs / 1000
            const finish = w.end ?? (w.toMs != null ? w.toMs / 1000 : (next?.time ?? next?.start ?? end))
            if (
              !Number.isFinite(time) ||
              !Number.isFinite(finish) ||
              time < start - 1e-6 ||
              finish < time ||
              finish > end + 1e-6
            )
              throw Error('Word outside cue')
            return { text: String(w.text).trim(), time, end: finish, confidence: w.confidence }
          })
          .filter((w) => w.text)
      : words(text, start, end)
    output.push({ start, end, text, words: timed })
  }
  return output.sort((a, b) => a.start - b.start)
}
export function fromWhisper(raw) {
  const chunks = raw.transcription ?? raw.segments ?? raw.words
  if (!Array.isArray(chunks)) throw Error('Unknown Whisper transcript format')
  const items = []
  for (const entry of chunks) {
    const text = String(entry.text ?? entry.word ?? '').trim()
    if (!text || /^\[_\w+_\]$/.test(text)) continue
    const start = entry.offsets ? entry.offsets.from / 1000 : Number(entry.start)
    let end = entry.offsets ? entry.offsets.to / 1000 : Number(entry.end)
    if (!Number.isFinite(start) || start < 0) throw Error('Missing Whisper timestamps')
    if (end <= start) end = start + 0.01
    const list = entry.words?.length
      ? entry.words.map((w) => ({
          time: w.start,
          end: w.end,
          text: w.text ?? w.word,
          confidence: w.probability
        }))
      : words(text, start, end)
    if (list.length === 1 && entry.tokens?.length)
      list[0].confidence = entry.tokens.find((t) => !t.text.startsWith('[_'))?.p
    items.push({ text, start, end, words: list })
  }
  return normalizeCues(items)
}
export function captions(file) {
  const text = fs
    .readFileSync(file, 'utf8')
    .replace(/^\uFEFF/, '')
    .replaceAll('\r', '')
  if (/^[\[{]/.test(text.trim())) {
    const raw = JSON.parse(text)
    if (Array.isArray(raw)) return normalizeCues(raw)
    if (raw.cues || raw.captions) return normalizeCues(raw.cues ?? raw.captions)
    return fromWhisper(raw)
  }
  const cues = []
  for (const block of text.split(/\n[ \t]*\n/)) {
    const m = block.match(/^([\d:.,]+)\s+-->\s+([\d:.,]+)[^\n]*\n([\s\S]*)/m)
    if (!m) continue
    const start = seconds(m[1]),
      end = seconds(m[2]),
      tokens = []
    let cursor = start,
      content = ''
    function append(until) {
      const str = content.trim()
      if (str) tokens.push(...words(str, cursor, until))
      cursor = until
      content = ''
    }
    for (const piece of m[3].split(/(<[\d:.,]+>)/)) {
      if (/^<[\d:.,]+>$/.test(piece)) append(seconds(piece.slice(1, -1)))
      else
        content += piece
          .replace(/<[^>]*>/g, '')
          .replaceAll('&amp;', '&')
          .replaceAll('&lt;', '<')
          .replaceAll('&gt;', '>')
    }
    append(end)
    cues.push({ start, end, words: tokens, text: tokens.map((t) => t.text).join(' ') })
  }
  if (!cues.length) throw Error('No captions')
  return normalizeCues(cues)
}
export function srt(cues) {
  return cues
    .map(
      ({ start, end, text }, i) =>
        i + 1 + '\n' + timestamp(start, true) + ' --> ' + timestamp(end, true) + '\n' + text + '\n'
    )
    .join('\n')
}
export function vtt(cues) {
  const escape = (s) => s.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;')
  return (
    'WEBVTT\n\n' +
    cues
      .map((c) => {
        const body = c.words?.length
          ? c.words.map((t, i) => (i ? ' <' + timestamp(t.time) + '>' : '') + escape(t.text)).join('')
          : escape(c.text)
        return timestamp(c.start) + ' --> ' + timestamp(c.end) + '\n' + body + '\n'
      })
      .join('\n')
  )
}
export function createTikTokStyleCaptions({
  captions: list,
  combineTokensWithinMilliseconds = 1000,
  maxWords = 8
}) {
  if (
    !Number.isInteger(maxWords) ||
    maxWords < 1 ||
    maxWords > 256 ||
    !Number.isFinite(combineTokensWithinMilliseconds) ||
    combineTokensWithinMilliseconds < 0
  )
    throw Error('Invalid caption pagination')
  const tokens = normalizeCues(list)
    .flatMap((c) =>
      c.words.map((w) => ({
        text: w.text,
        fromMs: ms(w.time),
        toMs: ms(w.end),
        confidence: w.confidence
      }))
    )
    .sort((a, b) => a.fromMs - b.fromMs)
  const pages = []
  for (const t of tokens) {
    let page = pages.at(-1)
    if (
      !page ||
      page.tokens.length >= maxWords ||
      t.fromMs - page.endMs > combineTokensWithinMilliseconds ||
      t.toMs - page.startMs > combineTokensWithinMilliseconds
    ) {
      page = { startMs: t.fromMs, endMs: t.toMs, tokens: [], text: '', durationMs: 0 }
      pages.push(page)
    }
    page.tokens.push(t)
    page.endMs = Math.max(page.endMs, t.toMs)
    page.durationMs = page.endMs - page.startMs
    page.text += (page.text ? ' ' : '') + t.text
  }
  return { pages }
}
export function activeCaption(pages, timeMs) {
  const page = pages.find((p) => p.startMs <= timeMs && timeMs < p.endMs)
  if (!page) return null
  return { page, token: page.tokens.findLast((t) => t.fromMs <= timeMs && timeMs < t.toMs) ?? null }
}
function autoModel(language) {
  const dir = path.join(os.homedir(), '.cache/hyperframes/whisper/models')
  const names = ['small', 'base', 'medium', 'tiny', 'large-v3-turbo', 'large-v3']
  return names
    .flatMap((n) =>
      language === 'en' ? ['ggml-' + n + '.en.bin', 'ggml-' + n + '.bin'] : ['ggml-' + n + '.bin']
    )
    .map((n) => path.join(dir, n))
    .find((p) => fs.existsSync(p))
}
async function run(binary, args, options) {
  options.signal?.throwIfAborted()
  const child = spawn(binary, args, {
    stdio: ['ignore', 'ignore', 'pipe'],
    signal: options.signal,
    timeout: options.timeout ?? 1800000
  })
  let log = ''
  child.stderr.setEncoding('utf8')
  child.stderr.on('data', (x) => {
    log = (log + x).slice(-2000)
  })
  const [code, reason] = await once(child, 'close')
  if (code !== 0) throw Error(binary + ' failed (' + (reason ?? code) + '): ' + log)
}
// Normalization and transcription stay local. Model files are user-supplied.
export async function transcribe(input, output, options = {}) {
  if (output && fs.existsSync(output)) throw Error('Transcript output already exists')
  let cues
  if (/\.(srt|vtt|json)$/i.test(input)) cues = captions(input)
  else {
    const language = options.language || 'auto'
    const model = options.model || process.env.HFZ_WHISPER_MODEL || autoModel(language)
    if (!model || !fs.existsSync(model)) throw Error('Provide --model /path/to/ggml-model.bin')
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hfz-transcribe-'))
    try {
      const wav = path.join(dir, 'source.wav'),
        prefix = path.join(dir, 'spoken')
      await run(
        'ffmpeg',
        [
          '-nostdin',
          '-v',
          'error',
          '-protocol_whitelist',
          'file',
          '-i',
          path.resolve(input),
          '-map',
          '0:a:0',
          '-vn',
          '-ar',
          '16000',
          '-ac',
          '1',
          '-c:a',
          'pcm_s16le',
          wav
        ],
        options
      )
      await run(
        options.whisper || process.env.HFZ_WHISPER || 'whisper-cli',
        [
          '-m',
          path.resolve(model),
          '-f',
          wav,
          '-l',
          language,
          '-t',
          String(options.threads ?? 4),
          '-ojf',
          '-ml',
          '1',
          '-sow',
          '-of',
          prefix,
          ...(options.gpu ? [] : ['-ng'])
        ],
        options
      )
      cues = fromWhisper(JSON.parse(fs.readFileSync(prefix + '.json', 'utf8')))
    } finally {
      fs.rmSync(dir, { recursive: true, force: true })
    }
  }
  if (!cues.length) throw Error('Transcript is empty')
  if (output) {
    const ext = path.extname(output).toLowerCase()
    const result =
      ext === '.srt'
        ? srt(cues)
        : ext === '.vtt'
          ? vtt(cues)
          : ext === '.json'
            ? JSON.stringify(cues, null, 2)
            : null
    if (result == null) throw Error('Expected .srt, .vtt or .json transcript')
    fs.writeFileSync(output, result, { flag: 'wx' })
  }
  return cues
}

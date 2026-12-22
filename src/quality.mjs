import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { createInterface } from 'node:readline'
import fs from 'node:fs'
import path from 'node:path'
import { probe } from './media.mjs'
const file = (src) => ['-protocol_whitelist', 'file', '-i', path.resolve(src)]
const finite = (n) => (Number.isFinite(n) ? n : null)
async function analyze(args, onLine, signal) {
  const child = spawn(
    'ffmpeg',
    ['-hide_banner', '-nostdin', '-nostats', '-loglevel', 'info', '-n', ...args],
    { signal, stdio: ['ignore', 'pipe', 'pipe'] }
  )
  let summary = ''
  child.stderr.setEncoding('utf8')
  child.stderr.on('data', (s) => {
    summary = (summary + s).slice(-16384)
  })
  const exit = once(child, 'close')
  exit.catch(() => {})
  try {
    for await (const line of createInterface({ input: child.stdout, crlfDelay: Infinity })) onLine(line)
    const [status] = await exit
    if (status !== 0) throw Error('Media check failed ' + summary.slice(-600))
    return summary
  } finally {
    child.kill()
  }
}
function video(meta) {
  const stream = meta.streams.find((s) => s.codec_type === 'video' && !s.disposition?.attached_pic)
  if (!stream) throw Error('Missing video stream')
  const [num, den = 1] = stream.avg_frame_rate.split('/').map(Number)
  return {
    width: stream.width,
    height: stream.height,
    codec: stream.codec_name,
    frames: finite(Number(stream.nb_frames)),
    fps: finite(num / den),
    duration: finite(Number(stream.duration || meta.format.duration))
  }
}
export async function diffFrames(reference, test, { heatmap, signal } = {}) {
  const a = video(probe(reference)),
    b = video(probe(test))
  if (a.width !== b.width || a.height !== b.height) throw Error('Frame dimensions differ')
  if (a.frames != null && b.frames != null && a.frames !== b.frames) throw Error('Frame counts differ')
  if (a.fps && b.fps && Math.abs(a.fps - b.fps) > 0.0001) throw Error('Frame rates differ')
  let count = 0,
    total = 0,
    worst = null
  const controls =
    '[0:v:0]setpts=PTS-STARTPTS,format=yuv444p,split=2[a][aa];[1:v:0]setpts=PTS-STARTPTS,format=yuv444p,split=2[b][bb];'
  const summary = await analyze(
    [
      ...file(reference),
      ...file(test),
      '-filter_complex',
      controls + '[a][b]ssim=stats_file=-:shortest=1;[aa][bb]psnr=shortest=1',
      '-an',
      '-f',
      'null',
      '-'
    ],
    (line) => {
      const record = line.match(/n:(\d+).*All:([-0-9.]+)/)
      if (!record) return
      const frame = Number(record[1]) - 1,
        ssim = Number(record[2])
      if (worst === null || ssim < worst.ssim) worst = { frame, ssim }
      count++
      total += ssim
    },
    signal
  )
  if (!count || (a.frames != null && a.frames !== count)) throw Error('Incomplete comparison ' + count)
  const psnr = summary.match(/average:([.0-9]+|inf)/)?.[1]
  if (heatmap) {
    if (!/\.png$/i.test(heatmap) || fs.existsSync(heatmap))
      throw Error('Expected a new PNG heatmap destination')
    const selected = 'select=eq(n\\,' + worst.frame + '),setpts=PTS-STARTPTS,format=gbrp'
    await analyze(
      [
        ...file(reference),
        ...file(test),
        '-filter_complex',
        '[0:v:0]' +
          selected +
          '[a];[1:v:0]' +
          selected +
          '[b];[a][b]blend=all_mode=difference,lutrgb=r=val*4:g=val*4:b=val*4',
        '-an',
        '-frames:v',
        '1',
        '-update',
        '1',
        path.resolve(heatmap)
      ],
      () => {},
      signal
    )
    if (!fs.existsSync(heatmap)) throw Error('No comparison frame produced')
  }
  return {
    reference: a,
    candidate: b,
    frames: count,
    ssim: total / count,
    psnr: psnr === 'inf' ? 'exact' : finite(+psnr),
    worst,
    heatmap
  }
}
export async function auditVideo(input, { signal } = {}) {
  const meta = probe(input)
  const stream = video(meta)
  const sound = meta.streams.find((s) => s.codec_type === 'audio')
  const options = [...file(input), '-map', '0:v:0', '-vf', 'signalstats,metadata=print:file=-']
  if (sound) options.push('-map', '0:a:0', '-af', 'ebur128=framelog=verbose:peak=true')
  options.push('-f', 'null', '-')
  const flashes = []
  let count = 0,
    lo = 255,
    hi = 0,
    average = 0,
    last = NaN,
    black = 0,
    frozen = 0,
    still = 0,
    time = 0
  const summary = await analyze(
    options,
    (line) => {
      const stamp = line.match(/pts_time:([\d.-]+)/)
      if (stamp) time = +stamp[1]
      const parts = line.match(/^lavfi\.signalstats\.(YAVG|YDIF)=([\d.-]+)/)
      if (!parts) return
      const y = +parts[2]
      if (parts[1] === 'YDIF') {
        still = y < 0.2 ? still + 1 : 0
        frozen = Math.max(frozen, still)
        return
      }
      if (Math.abs(y - last) > 90 && flashes.length < 128)
        flashes.push({ frame: count, time, delta: Math.round(y - last) })
      if (y <= 18) black++
      lo = Math.min(lo, y)
      hi = Math.max(hi, y)
      average += y
      last = y
      count++
    },
    signal
  )
  if (!count) throw Error('No decoded frames')
  const loudness = summary.match(/Integrated loudness:[\s\S]*?I:\s*(-?[0-9.]+) LUFS/)
  const peak = summary.match(/True peak:[\s\S]*?Peak:\s*(-?[0-9.]+) dBFS/)
  return {
    video: stream,
    decoded: count,
    luma: { min: lo, max: hi, mean: average / count, blackFrames: black },
    longestStaticFrames: frozen,
    largeLumaSteps: flashes,
    audio: sound
      ? {
          channels: sound.channels,
          sampleRate: Number(sound.sample_rate),
          codec: sound.codec_name,
          integratedLufs: finite(Number(loudness?.[1])),
          peakDb: finite(Number(peak?.[1]))
        }
      : null
  }
}

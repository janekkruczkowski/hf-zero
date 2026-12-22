import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { execFileSync } from 'node:child_process'
import { render } from '../src/jobs.mjs'
import { probe } from '../src/media.mjs'
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hfz-matrix-'))
const file = (n) => path.join(dir, n)
const ff = (...args) =>
  execFileSync('ffmpeg', ['-v', 'error', '-nostdin', ...args], { maxBuffer: 16 << 20 })
const input = file('scene.html')
const videos = [
  ['h264', 'mp4'],
  ['h264-10bit', 'mp4', 'h264'],
  ['h265', 'mp4', 'hevc'],
  ['h265-10bit', 'mp4', 'hevc'],
  ['prores', 'mov'],
  ['prores-422', 'mov', 'prores'],
  ['vp8', 'webm'],
  ['vp9', 'webm'],
  ['av1', 'mp4'],
  ['ffv1', 'mkv'],
  ['gif', 'gif'],
  ['qtrle', 'mov'],
  ['rawvideo', 'nut'],
  ['huffyuv', 'avi'],
  ['ffvhuff', 'avi'],
  ['mjpeg', 'avi'],
  ['png', 'mov']
]
const sound = {
  wav: 'pcm_s16le',
  rf64: 'pcm_s16le',
  flac: 'flac',
  aac: 'aac',
  m4a: 'aac',
  mp3: 'mp3',
  ogg: 'vorbis',
  opus: 'opus',
  aif: 'pcm_s16be',
  aiff: 'pcm_s16be',
  pcm: 'pcm_s16le'
}
const records = [],
  failures = []
async function check(format, run) {
  try {
    const status = await run()
    records.push({ format, ...status })
    console.log('OK', format, JSON.stringify(status))
  } catch (e) {
    failures.push(format)
    console.error('FAIL', format, e.message.slice(-300))
  }
}
try {
  fs.writeFileSync(
    input,
    '<main data-no-timeline data-fps="12" data-composition-id="test" data-duration=".5" data-width="160" data-height="96" style="background:#193422"><div id="block" style="width:80px;height:80px;top:8px;background:#ef3321"></div><audio id="sound" src="tone.wav"></audio></main><script>window.onFrame=({frame})=>document.querySelector("#block").x=frame*7</script>'
  )
  ff('-f', 'lavfi', '-i', 'sine=frequency=500:duration=1:sample_rate=48000', file('tone.wav'))
  for (const [codec, ext, expected = codec] of videos)
    await check(codec, async () => {
      const out = file(codec + '.' + ext)
      const withAudio = ['h264', 'h265', 'vp8', 'vp9', 'av1', 'prores', 'prores-422', 'ffv1'].includes(
        codec
      )
      const job = await render(input, 'render', out, { codec, mute: !withAudio })
      const tracks = probe(out).streams
      const image = tracks.find((s) => s.codec_type === 'video')
      assert.equal(image.codec_name, expected)
      if (codec.endsWith('-10bit')) assert.match(image.pix_fmt, /10/)
      assert.equal(
        tracks.some((s) => s.codec_type === 'audio'),
        withAudio
      )
      const rgba = ff(
        '-i',
        out,
        '-an',
        '-fps_mode',
        'passthrough',
        '-f',
        'rawvideo',
        '-pix_fmt',
        'rgba',
        '-'
      )
      const stride = 4 * job.width * job.height
      assert.equal(rgba.length, stride * 6)
      const red = (f) => rgba[f * stride + 4 * (44 * 160 + 16)]
      assert.ok(red(0) > 145 && red(5) < 110, 'incorrect motion in ' + codec)
      return { pixels: image.pix_fmt, frames: 6, audio: withAudio }
    })
  for (const [ext, expected] of Object.entries(sound))
    await check('audio-' + ext, async () => {
      const out = file('audio.' + ext)
      await render(input, 'audio', out)
      if (ext === 'pcm') {
        assert.equal(fs.statSync(out).size, 24000 * 4)
        return { codec: expected, samples: 24000 }
      }
      const track = probe(out).streams[0]
      assert.equal(track.codec_name, expected)
      const pcm = ff('-i', out, '-ar', '48000', '-ac', '1', '-f', 's16le', '-')
      assert.ok(Math.abs(pcm.length / 2 - 24000) < 3000)
      let max = 0
      for (let i = 0; i < pcm.length; i += 2) max = Math.max(max, Math.abs(pcm.readInt16LE(i)))
      assert.ok(max > 800)
      return { codec: expected, samples: pcm.length / 2 }
    })
  for (const ext of ['png', 'jpg', 'webp'])
    await check('still-' + ext, async () => {
      const dest = file('poster.' + ext)
      await render(input, 'still', dest, { time: 0.1 })
      const frame = ff('-i', dest, '-f', 'rawvideo', '-pix_fmt', 'rgba', '-')
      assert.equal(frame.length, 160 * 96 * 4)
      return { bytes: fs.statSync(dest).size }
    })
  fs.mkdirSync('build', { recursive: true })
  fs.writeFileSync(
    'build/codec-report.json',
    JSON.stringify({ ffmpeg: ff('-version').toString().split('\n')[0], records, failures }, null, 2) +
      '\n'
  )
  assert.deepEqual(failures, [])
  console.log('OK', records.length, 'exports encode and decode')
} finally {
  fs.rmSync(dir, { recursive: true, force: true })
}

import path from 'node:path'
import { execFileSync } from 'node:child_process'
export { captions, srt, vtt, createTikTokStyleCaptions, transcribe } from './captions.mjs'

let available
export function supportsEncoder(name) {
  available ??= new Set(
    execFileSync('ffmpeg', ['-hide_banner', '-encoders'], { encoding: 'utf8' }).split(/\s+/)
  )
  return available.has(name)
}

export function probe(file) {
  return JSON.parse(
    execFileSync(
      'ffprobe',
      [
        '-v',
        'error',
        '-protocol_whitelist',
        'file',
        '-of',
        'json',
        '-show_format',
        '-show_streams',
        path.resolve(file)
      ],
      { encoding: 'utf8' }
    )
  )
}
export function codecFor(out, options) {
  return (
    options.codec ||
    { '.webm': 'vp9', '.mov': 'prores', '.gif': 'gif', '.mkv': 'ffv1' }[
      path.extname(out || '').toLowerCase()
    ] ||
    'h264'
  )
}
const codecs = {
  h264: ['libx264', 'yuv420p', '-preset', 'veryfast', '-movflags', '+faststart'],
  'h264-10bit': ['libx264', 'yuv420p10le', '-preset', 'veryfast', '-movflags', '+faststart'],
  'h265-10bit': ['libx265', 'yuv420p10le', '-tag:v', 'hvc1'],
  'h264-nvenc': ['h264_nvenc', 'yuv420p', '-preset', 'p4'],
  'hevc-nvenc': ['hevc_nvenc', 'yuv420p', '-preset', 'p4', '-tag:v', 'hvc1'],
  'h264-videotoolbox': ['h264_videotoolbox', 'yuv420p'],
  'hevc-videotoolbox': ['hevc_videotoolbox', 'yuv420p', '-tag:v', 'hvc1'],
  'prores-422': ['prores_ks', 'yuv422p10le', '-profile:v', '3'],
  vp8: ['libvpx', 'yuv420p', '-b:v', '0'],
  png: ['png', 'rgba'],
  qtrle: ['qtrle', 'argb'],
  rawvideo: ['rawvideo', 'rgba'],
  huffyuv: ['huffyuv', 'bgra'],
  ffvhuff: ['ffvhuff', 'bgra'],
  mjpeg: ['mjpeg', 'yuvj444p'],
  h265: ['libx265', 'yuv420p', '-tag:v', 'hvc1'],
  vp9: ['libvpx-vp9', 'yuva420p', '-auto-alt-ref', '0', '-b:v', '0'],
  prores: ['prores_ks', 'yuva444p10le', '-profile:v', '4', '-alpha_bits', '16'],
  av1: ['libaom-av1', 'yuv420p', '-cpu-used', '6'],
  ffv1: ['ffv1', 'bgra'],
  gif: ['gif', 'rgb8']
}
export function encoderArgs({ width, height, count, audio, fps }, mode, out, options = {}) {
  const args = [
    '-nostdin',
    '-v',
    'error',
    '-n',
    '-f',
    'rawvideo',
    '-pix_fmt',
    'rgba',
    '-s',
    width + 'x' + height,
    '-r',
    String(fps),
    '-i',
    'pipe:0'
  ]
  if (mode === 'still' || mode === 'frames') {
    if (mode === 'still' && /\.rgba?$/i.test(out)) {
      args.push('-frames:v', '1', '-pix_fmt', /\.rgba$/i.test(out) ? 'rgba' : 'rgb24', '-f', 'rawvideo')
    } else if (mode === 'still') args.push('-frames:v', '1', '-update', '1')
    else args.push('-start_number', String(options.first ?? 0))
    if (/\.webp$/i.test(out)) args.push('-lossless', '1')
    if (/\.jpe?g$/i.test(out)) args.push('-q:v', '2')
  } else {
    const codec = codecFor(out, options)
    if (!Object.hasOwn(codecs, codec)) throw Error('Unsupported codec ' + codec)
    let [encoder, pix, ...extra] = codecs[codec]
    if (codec === 'av1' && !supportsEncoder(encoder)) {
      if (!supportsEncoder('libsvtav1')) throw Error('AV1 needs libaom-av1 or libsvtav1 in FFmpeg')
      encoder = 'libsvtav1'
      extra = ['-preset', '10', '-svtav1-params', 'lp=2']
    }
    if (
      pix.includes('420') &&
      (Math.round(width * (options.scale ?? 1)) % 2 || Math.round(height * (options.scale ?? 1)) % 2)
    )
      throw Error('Chroma 420 requires even dimensions')
    if (audio.length && codec !== 'gif' && !options.mute) {
      const channels = new Map()
      for (const track of audio) {
        if (!channels.has(track.src))
          channels.set(
            track.src,
            probe(track.src).streams.find((s) => s.codec_type === 'audio')?.channels
          )
        track.mono = channels.get(track.src) === 1
      }
      const audioCodec =
        options.audioCodec ??
        ({
          vp8: 'libopus',
          vp9: 'libopus',
          prores: 'pcm_s24le',
          'prores-422': 'pcm_s24le',
          ffv1: 'flac'
        }[codec] ||
          'aac')
      // FFmpeg 9.1 treats thread_queue_size as a muxer option. Use the
      // demuxer's default buffering for the raw PCM input across versions.
      args.push(
        '-f',
        's16le',
        '-ar',
        '48000',
        '-ac',
        '2',
        '-probesize',
        '32',
        '-analyzeduration',
        '0',
        '-i',
        'pipe:3',
        '-map',
        '0:v',
        '-map',
        '1:a',
        '-c:a',
        audioCodec,
        '-ac',
        String(audio.every((t) => t.mono) ? 1 : 2)
      )
    }
    if (options.videoBitrate) args.push('-b:v', options.videoBitrate)
    else if (['h264', 'h265', 'h264-10bit', 'h265-10bit', 'vp8', 'vp9', 'av1'].includes(codec))
      args.push('-crf', String(options.crf ?? (codec === 'vp9' ? 27 : 17)))
    if (options.videoBitrate && extra.includes('-b:v')) extra.splice(extra.indexOf('-b:v'), 2)
    if (options.maxBitrate)
      args.push(
        '-maxrate',
        String(options.maxBitrate),
        '-bufsize',
        String(
          options.bufferSize ?? String(options.maxBitrate).replace(/^[\d.]+/, (s) => String(+s * 2))
        )
      )
    if (options.keyframeInterval || options.hls)
      args.push('-g', String(Math.max(1, Math.round(fps * (options.hls ?? options.keyframeInterval)))))
    if (options.hls) {
      args.push(
        '-sc_threshold',
        '0',
        '-f',
        'hls',
        '-hls_playlist_type',
        'vod',
        '-hls_flags',
        'independent_segments',
        '-hls_time',
        String(options.hls),
        '-hls_segment_filename',
        path.resolve(path.dirname(out), 'part-%05d.ts')
      )
    }
    if (codec === 'gif' && options.gifLoop != null) args.push('-loop', String(options.gifLoop))
    if (codec === 'vp9' && options.vp9CpuUsed != null) args.push('-cpu-used', String(options.vp9CpuUsed))
    if (codec === 'prores-422' && options.proresProfile != null)
      extra[extra.indexOf('-profile:v') + 1] = String(options.proresProfile)
    if (codec.endsWith('-nvenc')) args.push('-cq', String(options.crf ?? 17))
    args.push('-c:v', encoder, '-pix_fmt', pix, ...extra)
  }
  const scaled = options.scale && options.scale !== 1
  const w = Math.round(width * (options.scale ?? 1))
  const h = Math.round(height * (options.scale ?? 1))
  // Match the HD SDR delivery matrix explicitly. Merely tagging a BT.601
  // conversion as BT.709 would change the appearance of saturated colors.
  const hd = mode === 'render' && codecFor(out, options) === 'h264' && Math.min(w, h) >= 720
  if (scaled || hd) {
    const filter =
      'scale=' +
      w +
      ':' +
      h +
      (scaled ? ':flags=lanczos' : '') +
      (hd
        ? ':out_color_matrix=bt709:out_range=tv,format=yuv420p,setparams=range=limited:color_primaries=bt709:color_trc=bt709:colorspace=bt709'
        : '')
    args.push('-vf', filter)
  }
  if (hd)
    args.push(
      '-color_range',
      'tv',
      '-colorspace',
      'bt709',
      '-color_primaries',
      'bt709',
      '-color_trc',
      'bt709'
    )
  return [...args, path.resolve(out)]
}

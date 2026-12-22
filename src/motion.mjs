import { fontString } from './fonts.mjs'
import { interpolateColors } from './color.mjs'
import { measureText, fontMetrics } from './typography.mjs'
import { spring, measureSpring, random, interpolate, Easing } from './tween.mjs'
import * as paths from './paths.mjs'
import * as shapes from './shapes.mjs'
import * as noise from './noise.mjs'
import FFT from 'fft.js'
import { execFileSync } from 'node:child_process'
import { createCanvas } from '@napi-rs/canvas'

export function motion(fps, local) {
  const audio = new Map()
  const context = createCanvas(1, 1).getContext('2d')
  function spectrum(src, time, bins = 64) {
    if (!Number.isInteger(bins) || bins < 2 || bins > 8192 || bins & (bins - 1))
      throw Error('Expected power-of-two FFT bins')
    if (!audio.has(src)) {
      const bytes = execFileSync(
        'ffmpeg',
        [
          '-v',
          'error',
          '-protocol_whitelist',
          'file',
          '-i',
          local(src),
          '-vn',
          '-ac',
          '1',
          '-ar',
          '24000',
          '-f',
          'f32le',
          '-'
        ],
        { maxBuffer: 128 << 20 }
      )
      audio.set(src, new Float32Array(bytes.buffer, bytes.byteOffset, bytes.length / 4))
    }
    const fft = new FFT(bins * 2),
      out = fft.createComplexArray(),
      data = audio.get(src)
    const wave = Array.from(
      { length: bins * 2 },
      (_, i) =>
        (data[Math.round(time * 24000) + i - bins] || 0) * (0.5 - 0.5 * Math.cos((i * Math.PI) / bins))
    )
    fft.realTransform(out, wave)
    return Array.from({ length: bins }, (_, i) => Math.hypot(out[2 * i], out[2 * i + 1]) / bins)
  }
  function fitText(text, width, font = 'Helvetica', max = 512) {
    let a = 0,
      b = max + 1
    while (a + 1 < b) {
      const m = (a + b) >> 1
      context.font = fontString({ fontSize: m, fontFamily: font })
      if (context.measureText(text).width <= width) a = m
      else b = m
    }
    return a
  }
  return {
    fps,
    paths,
    shapes,
    noise,
    random,
    interpolate,
    interpolateColors,
    Easing,
    fitText,
    measureText,
    fontMetrics: (src, text, size) => fontMetrics(local(src), text, size),
    spectrum,
    spring: (opts) => spring({ fps, ...opts }),
    measureSpring: (opts) => measureSpring({ fps, ...opts })
  }
}

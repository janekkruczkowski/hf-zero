import fs from 'node:fs'
import path from 'node:path'
export function readSceneAudio(layer, local) {
  if (!['rscene', 'scene-ir'].includes(layer.kind)) return []
  const text = fs.readFileSync(layer.src, 'utf8')
  let fps, media
  if (layer.kind === 'rscene') {
    fps = Number(text.match(/^CONFIG\s+\d+\s+\d+\s+(\d+)/m)?.[1])
    media = Array.from(
      text.matchAll(/^(AUDIO_FILE|IMG|IMG_MASK|SPRITE|VIDEO|FONT)\s+([^"\n]*)"([^"]+)"/gm),
      (m) => ({ directive: m[1], params: m[2].trim().split(/\s+/).map(Number), quoted: m[3] })
    )
  } else {
    const ir = JSON.parse(text)
    fps = ir.fps
    media = (ir.layers || []).filter((l) =>
      ['AUDIO_FILE', 'IMG', 'IMG_MASK', 'SPRITE', 'VIDEO', 'FONT'].includes(l.directive)
    )
  }
  const tracks = []
  for (const row of media) {
    const src = local(row.quoted, path.dirname(layer.src))
    if (row.directive !== 'AUDIO_FILE') continue
    const [frame, count, trim, volume, pan] = row.params
    if (!(fps > 0 && count > 0 && frame >= 0 && trim >= 0 && volume >= 0))
      throw Error('Invalid RSCENE audio clip')
    tracks.push({
      src,
      start: frame / fps,
      duration: count / fps,
      offset: trim / fps,
      volume: volume / 100,
      pan,
      rate: 1,
      track: tracks.length
    })
  }
  return tracks
}

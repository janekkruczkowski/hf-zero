import { strict as assert } from 'node:assert'
import {
  captions,
  srt,
  vtt,
  createTikTokStyleCaptions,
  activeCaption,
  transcribe
} from '../src/captions.mjs'
import { compile } from '../src/compile.mjs'
import { mkdtempSync, writeFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { execFileSync } from 'node:child_process'
const temp = mkdtempSync(path.join(tmpdir(), 'hfz-caption-'))
const file = (x) => path.join(temp, x)
try {
  writeFileSync(
    file('words.vtt'),
    'WEBVTT\n\n00:00:00.000 --> 00:00:01.000\nHej <00:00:00.400>świecie!\n\n00:00:01.200 --> 00:00:01.900\nOne two\n'
  )
  const cues = captions(file('words.vtt'))
  assert.equal(cues[0].words[1].time, 0.4)
  assert.equal(cues[1].words[1].time, 1.55)
  const { pages } = createTikTokStyleCaptions({ captions: cues, combineTokensWithinMilliseconds: 1000 })
  assert.equal(pages.length, 2)
  assert.equal(activeCaption(pages, 400).token.text, 'świecie!')
  assert.equal(activeCaption(pages, 1000), null)
  assert.equal(activeCaption(pages, 1200).token.text, 'One')
  const tokens = Array.from({ length: 18 }, (_, i) => ({
    text: 'a' + i,
    startMs: i * 40,
    endMs: i * 40 + 60
  }))
  const dense = createTikTokStyleCaptions({ captions: tokens }).pages
  assert.deepEqual(
    dense.map((p) => p.tokens.length),
    [8, 8, 2]
  )
  assert.equal(activeCaption(dense, 55).token.text, 'a1')
  writeFileSync(file('copy.vtt'), vtt(cues))
  assert.deepEqual(captions(file('copy.vtt')), cues)
  assert.ok(srt([{ text: 'ok', start: 90000, end: 90001 }]).includes('25:00:00,000'))
  await transcribe(file('words.vtt'), file('copy.json'))
  assert.deepEqual(captions(file('copy.json')), cues)
  writeFileSync(
    file('cc.html'),
    '<main data-composition-id="cc" data-no-timeline data-width="320" data-height="100" data-duration="2" style="background:#000"><hf-captions src="words.vtt" data-mode="tiktok" data-active-color="red" style="color:white;font-size:26px"></hf-captions></main>'
  )
  const scene = await compile(file('cc.html'), 10)
  const raw = []
  for await (const b of scene.stream()) raw.push(b)
  const rgb = execFileSync(process.env.HFZ_ENGINE || 'build/hfz-portable', {
    input: Buffer.concat(raw),
    maxBuffer: 4 << 20
  })
  const redCentroid = (frame) => {
    let total = 0,
      sum = 0
    for (let i = 0; i < 32000; i++) {
      const n = (frame * 32000 + i) * 4
      if (rgb[n] > 200 && rgb[n + 1] < 30) {
        sum += i % 320
        total++
      }
    }
    return total ? sum / total : -1
  }
  assert.ok(redCentroid(0) > 0 && redCentroid(0) < redCentroid(5))
  assert.equal(redCentroid(11), -1)
  console.log('OK timed VTT/JSON, overlapping tokens, 8-word pages, visual highlighting and silence')
  if (process.env.HFZ_WHISPER_SAMPLE) {
    const transcript = await transcribe(process.env.HFZ_WHISPER_SAMPLE, file('whisper.json'), {
      language: 'en'
    })
    assert.ok(transcript.length >= 10 && transcript.every((c) => c.start >= 0 && c.end > c.start))
    assert.ok(captions(file('whisper.json')).some((c) => /country/i.test(c.text)))
    console.log('OK local whisper.cpp, ' + transcript.length + ' word timings')
  }
} finally {
  rmSync(temp, { recursive: true, force: true })
}

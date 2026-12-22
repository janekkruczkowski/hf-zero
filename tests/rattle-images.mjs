import assert from 'node:assert/strict'
import { mkdtempSync, writeFileSync, rmSync, readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { execFileSync } from 'node:child_process'
import path from 'node:path'
import { compile } from '../src/compile.mjs'
import { decodeImage } from '../src/images.mjs'
import { enginePath } from '../src/engine.mjs'
const temp = mkdtempSync(path.join(tmpdir(), 'hfz-codecs-'))
const file = (name) => path.join(temp, name)
const engine = enginePath()
const solid = (v) => Buffer.from(Array.from({ length: 32 * 32 }, () => v).flat())
const red = solid([255, 0, 0, 255]),
  blue = solid([0, 0, 255, 255])
try {
  for (const type of ['png', 'jpeg', 'gif']) {
    const image = file('image.' + type)
    const gif = type === 'gif'
    execFileSync(
      'ffmpeg',
      [
        '-v',
        'error',
        '-f',
        'rawvideo',
        '-pix_fmt',
        'rgba',
        '-s',
        '32x32',
        '-r',
        '2',
        '-i',
        'pipe:0',
        ...(gif
          ? ['-vf', 'split[x][y];[x]palettegen[p];[y][p]paletteuse']
          : ['-frames:v', '1', '-update', '1']),
        image
      ],
      { input: gif ? Buffer.concat([red, blue]) : red }
    )
    const decoded = await decodeImage(readFileSync(image), 'rattle')
    if (process.env.HFZ_COMPARE_IMAGE_ADAPTER === '1') {
      const reference = await decodeImage(readFileSync(image), 'upstream')
      assert.equal(reference.count, decoded.count)
      assert.ok(Math.abs(reference.pixels(0)[0] - decoded.pixels(0)[0]) < 5)
    }
    assert.equal(decoded.decoder, 'rattle')
    assert.equal(decoded.count, gif ? 2 : 1)
    assert.equal(decoded.pixels(0).length, 32 * 32 * 4)
    const input = file('index.html')
    writeFileSync(
      input,
      '<main data-composition-id="still" data-width="32" data-height="32" data-duration="2" data-no-timeline><img src="image.' +
        type +
        '" data-decoder="rattle"></main>'
    )
    const scene = await compile(input, 2, null)
    const chunks = []
    for await (const packet of scene.stream()) chunks.push(packet)
    const output = execFileSync(engine, { input: Buffer.concat(chunks) })
    for (let i = 0; i < output.length; i += 4) {
      const target = gif && Math.floor(i / red.length) % 2 ? blue : red
      for (let c = 0; c < 4; c++)
        assert.ok(
          Math.abs(output[i + c] - target[c]) <= (type === 'jpeg' ? 4 : 0),
          type + ' at ' + i + ': ' + output[i + c] + ' vs ' + target[c]
        )
    }
    console.log(
      'OK native ' + type + ' -> HTML -> HFZ1 -> Rattle + RGBA, ' + decoded.count + ' texture frames'
    )
  }
} finally {
  rmSync(temp, { recursive: true, force: true })
}

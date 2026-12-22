import { compileHTML } from '../src/jsx.mjs'
import { compatibility } from '../src/compat.mjs'
import { render } from '../src/jobs.mjs'
import fs from 'node:fs'
import path from 'node:path'
import os from 'node:os'
import { execFileSync } from 'node:child_process'
import assert from 'node:assert/strict'
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hfz-jsx-'))
const file = (n) => path.join(dir, n)
try {
  fs.writeFileSync(
    file('Label.jsx'),
    'export default ({title}) => <div style={{position:"absolute",top:48,color:"white"}}>{title}</div>'
  )
  fs.writeFileSync(
    file('Title.tsx'),
    "import {Composition, Clip, Timeline} from 'hf-zero/html'; import Label from './Label.jsx'; export default function Page({title}:{title:string}){return <Composition id='Demo' width={160} height={90} duration={1} style={{background:'black'}}><Label title={title}/><Clip id='square' start={0} duration={1} style={{background:'red',width:24,height:24,position:'absolute'}}/><Timeline id='Demo'>{'tl.to(\"#square\",{x:80,ease:\"none\",duration:1},0)'}</Timeline></Composition>}"
  )
  const entry = file('Title.tsx')
  const info = await compileHTML(entry, { props: { title: 'A & B' } })
  assert.deepEqual([...info.ids], ['Demo'])
  assert.match(info.html, /A &amp; B/)
  assert.equal(info.dependencies.length, 2)
  const response = execFileSync(process.execPath, [
    'src/cli.mjs',
    'html',
    entry,
    '-o',
    file('index.html'),
    '--variables',
    '{"title":"A & B"}'
  ])
  assert.ok(JSON.parse(response).output)
  assert.equal(fs.readFileSync(file('index.html'), 'utf8'), info.html)
  assert.equal(compatibility(dir).route, 'native')
  await render(dir, 'raw', file('rgba'), { fps: 2 })
  const pixel = (frame, x) => {
    const start = 4 * ((frame * 90 + 10) * 160 + x)
    return fs
      .readFileSync(file('rgba'))
      .subarray(start, start + 3)
      .toString('hex')
  }
  assert.equal(pixel(0, 5), 'ff0000')
  assert.equal(pixel(1, 5), '000000')
  assert.equal(pixel(1, 45), 'ff0000')
  await assert.rejects(compileHTML(entry, { output: file('index.html') }), /EEXIST/)
  console.log('OK JSX + TSX components, ordinary Hyperframes HTML, GSAP motion and variable escaping')
  if (process.env.HFZ_STOCK === '1') {
    const r = await render(dir, 'still', file('still.png'), { compat: 'hyperframes', time: 0.5 })
    const rgb = execFileSync('ffmpeg', [
      '-v',
      'error',
      '-i',
      file('still.png'),
      '-f',
      'rawvideo',
      '-pix_fmt',
      'rgb24',
      '-'
    ])
    const i = 3 * (160 * 10 + 45)
    assert.equal(r.backend, 'hyperframes')
    assert.ok(rgb[i] > 240 && rgb[i + 1] < 15 && rgb[i + 2] < 15)
    console.log('OK the official Hyperframes CLI accepted the generated HTML')
  }
} finally {
  fs.rmSync(dir, { recursive: true, force: true })
}

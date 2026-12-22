import puppeteer from 'puppeteer-core'
import { chromePath } from '../src/browser.mjs'
import assert from 'node:assert/strict'
import fs from 'node:fs'
const browser = await puppeteer.launch({
  executablePath: chromePath(),
  headless: true,
  args: ['--disable-background-networking', '--disable-extensions']
})
const errors = []
fs.mkdirSync('build', { recursive: true })
try {
  const page = await browser.newPage()
  page.on('pageerror', (e) => errors.push(e.message))
  page.on('request', (r) => {
    if (/^https?:/.test(r.url())) errors.push('External request ' + r.url())
  })
  await page.setViewport({ width: 1440, height: 1000 })
  await page.goto(new URL('../docs/porownanie.html', import.meta.url).href)
  const content = (selector) => page.$eval(selector, (n) => n.textContent)
  async function layout(name) {
    const info = await page.evaluate(async () => {
      await document.fonts.ready
      await Promise.all([...document.images].map((img) => img.decode()))
      const dims = (id) => document.getElementById(id).getBoundingClientRect()
      const box = dims('canvas')
      const ratio = box.width / box.height
      const ids = [...document.querySelectorAll('[id]')].map((n) => n.id)
      return {
        w: innerWidth,
        doc: document.documentElement.scrollWidth,
        ratio,
        ids: ids.length === new Set(ids).size,
        heat: document.querySelector('#heat').naturalWidth,
        links: [...document.querySelectorAll('[href^="#"]')].every((a) => document.querySelector(a.hash))
      }
    })
    assert.equal(info.w, info.doc, JSON.stringify(info))
    assert.ok(info.links && info.ids && info.heat > 0, JSON.stringify(info))
    assert.ok(
      Math.min(Math.abs(info.ratio - 16 / 9), Math.abs(info.ratio - 9 / 16)) < 0.012,
      JSON.stringify(info)
    )
    if (name) await page.screenshot({ path: 'build/' + name + '.png' })
    console.log('OK viewport', name, info.w, info.ratio.toFixed(3))
  }
  assert.deepEqual(errors, [])
  assert.equal(await content('#best'), '2,72 s')
  assert.equal(await content('#frameCount'), '120')
  assert.equal(await content('#count'), '1–12 z 57')
  await layout('report')
  await page.focus('#split')
  await page.keyboard.press('ArrowRight')
  assert.equal(await page.$eval('#canvas', (n) => n.style.getPropertyValue('--x')), '51%')
  await page.click('#showHeat')
  assert.equal(await page.$eval('#canvas', (n) => n.classList.contains('diff')), true)
  await layout('report-heat')
  await page.click('[data-case="portrait"]')
  assert.equal(await content('#best'), '21,58 s')
  assert.equal(await content('#ratio'), '1,26×')
  await layout('report-portrait')
  await page.select('#version', '0.9.21')
  assert.equal(await content('#best'), '22,07 s')
  await page.click('[data-case="demo"]')
  assert.equal(await content('#best'), '2,61 s')
  await page.select('#version', '0.10.57')
  await page.select('#legacy', 'old')
  assert.equal(await content('#count'), '1–12 z 49')
  await page.select('#legacy', 'new')
  assert.equal(await content('#count'), '1–8 z 8')
  await page.select('#legacy', 'all')
  await page.select('#filter', 'Własne')
  assert.equal(await content('#count'), '1–11 z 11')
  await page.click('[data-tab="zc"]')
  await page.select('#filter', 'Partial')
  assert.equal(await content('#count'), '1–12 z 26')
  await page.click('#next')
  assert.equal(await content('#count'), '13–24 z 26')
  await page.click('[data-tab="symbols"]')
  assert.match(await content('#count'), /1.?697$/)
  await page.type('#search', 'createcloudrunservice')
  assert.match(await content('#rows'), /createCloudRunService/)
  assert.match(await content('#rows'), /cloudrun\.mjs/)
  await page.type('#search', '---no-results')
  assert.equal(await content('#count'), '0 wyników')
  await page.click('[data-tab="hf"]')
  assert.equal(await page.$$eval('#stills tr', (rows) => rows.length), 6)
  await page.evaluate(() => {
    document.documentElement.style.scrollBehavior = 'auto'
    window.scrollTo(0, 0)
  })
  for (const [width, height, name] of [
    [1024, 768, 'report-laptop'],
    [768, 1024, 'report-tablet'],
    [390, 844, 'report-phone'],
    [320, 640, 'report-small']
  ]) {
    await page.setViewport({ width, height })
    await page.evaluate(() => window.scrollTo(0, 0))
    await layout(name)
  }
  await page.click('[data-tab="symbols"]')
  await layout('report-index')
  await page.click('[data-tab="zc"]')
  await layout('report-zc')
  await page.click('[data-tab="hf"]')
  await layout('report-hf')
  await page.setViewport({ width: 1440, height: 1000 })
  await page.evaluate(() => document.getElementById('features').scrollIntoView())
  await layout('report-features')
  assert.deepEqual(errors, [])
  console.log(
    'OK offline report, mode, heatmap, keyboard, two references, 57 commands, 76 rows, 1697 symbols'
  )
} finally {
  await browser.close()
}

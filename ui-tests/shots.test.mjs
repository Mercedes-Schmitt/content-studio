// UI test for the shot list on the idea page, in Chrome against the local mock studio: long shots wrap and show all
// their text (on a laptop and a phone), Return adds a shot without a line break, and pasted line breaks become spaces.
import test, { after, before } from 'node:test'
import assert from 'node:assert/strict'
import { existsSync } from 'node:fs'
import puppeteer from 'puppeteer-core'
import { exampleCards, startMockStudio } from './mockStudio.mjs'
import { cleanCards } from '../server/planner.mjs'

const CHROME = [process.env.CHROME_PATH, '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome', '/usr/bin/google-chrome', '/usr/bin/google-chrome-stable', '/usr/bin/chromium-browser', '/usr/bin/chromium']
  .find((path) => path && existsSync(path))
const LONG = 'Slow push-in on the lanterns at the night market entrance, then rack focus to the steam rising off the grill while the vendor flips skewers, holding for a beat before the crowd passes through frame'
const SHOTS = { id: 'shots', kind: 'content', title: 'Night market shots', platforms: ['tiktok'], phase: 'production', rank: 100, shots: [{ id: 's1', text: LONG, done: false }, { id: 's2', text: 'Short one', done: true }] }

let studio
let browser
before(async () => {
  assert.ok(CHROME, 'Google Chrome not found. Install it or set CHROME_PATH.')
  studio = await startMockStudio({ cards: cleanCards([...exampleCards(), SHOTS]) })
  browser = await puppeteer.launch({ executablePath: CHROME, headless: true, args: ['--no-sandbox'] })
})
after(async () => { await browser?.close(); await studio?.close() })

// The Production section (where the shot list lives) starts closed: open it, as you would.
const openProduction = (page) => page.evaluate(() => { const section = [...document.querySelectorAll('details.idea-section')].find((d) => d.querySelector('h2')?.textContent === 'Production'); if (!section.open) section.querySelector('summary').click() })
// For each shot box: is all its text visible (no hidden overflow), and how many lines tall is it?
const boxes = (page) => page.$$eval('.shot-list li textarea', (nodes) => nodes.map((node) => ({ text: node.value, fits: node.scrollHeight <= node.clientHeight + 1, lines: Math.round((node.clientHeight - parseFloat(getComputedStyle(node).paddingTop) - parseFloat(getComputedStyle(node).paddingBottom)) / parseFloat(getComputedStyle(node).lineHeight)) })))

for (const [name, viewport] of [['laptop', { width: 1280, height: 900 }], ['phone', { width: 390, height: 844, isMobile: true, hasTouch: true }]]) {
  test(`shot list on a ${name}: long shots show all their text`, async () => {
    const page = await browser.newPage()
    const errors = []
    page.on('pageerror', (error) => errors.push(error.message))
    await page.setViewport(viewport)
    await page.goto(`${studio.url}/#planner/idea/shots`, { waitUntil: 'networkidle0' })
    await page.waitForSelector('.shot-list li textarea')
    await openProduction(page)
    await page.waitForFunction(() => document.querySelector('.shot-list li textarea').closest('details').open)
    const [long, short] = await boxes(page)
    assert.equal(long.text, LONG)
    assert.ok(long.fits, 'the whole long shot is visible')
    assert.ok(long.lines >= 2, `the long shot wraps (${long.lines} lines)`)
    assert.ok(short.fits && short.lines <= 1, 'a short shot stays one line')
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth))
    assert.deepEqual(errors, [])
    await page.close()
  })
}

test('adding and editing shots: Return adds one, pasted line breaks become spaces', async () => {
  const page = await browser.newPage()
  await page.setViewport({ width: 1280, height: 900 })
  await page.goto(`${studio.url}/#planner/idea/shots`, { waitUntil: 'networkidle0' })
  await page.waitForSelector('textarea[aria-label="New shot"]')
  await openProduction(page)
  await page.type('textarea[aria-label="New shot"]', 'Close-up of the skewers')
  await page.keyboard.press('Enter')
  assert.deepEqual((await boxes(page)).map((b) => b.text), [LONG, 'Short one', 'Close-up of the skewers'])
  assert.equal(await page.$eval('textarea[aria-label="New shot"]', (node) => node.value), '')
  // Return inside an existing shot doesn't add a line.
  await page.click('textarea[aria-label="Shot 2"]')
  await page.keyboard.press('End')
  await page.keyboard.press('Enter')
  assert.equal(await page.$eval('textarea[aria-label="Shot 2"]', (node) => node.value), 'Short one')
  // Pasted text with line breaks becomes one line.
  await page.evaluate(() => {
    const box = document.querySelector('textarea[aria-label="Shot 3"]')
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value').set.call(box, 'Line one\nLine two')
    box.dispatchEvent(new Event('input', { bubbles: true }))
  })
  assert.equal(await page.$eval('textarea[aria-label="Shot 3"]', (node) => node.value), 'Line one Line two')
  await page.close()
})

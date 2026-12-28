// UI test for the per-post analytics additions, in Chrome against the local mock studio: publication time and Reel
// distribution, production time, the Instagram scope on snapshots, the new metrics and rates, hour-level post ages,
// and the trend not comparing snapshots with different scopes. Never a real database.
import test, { after, before } from 'node:test'
import assert from 'node:assert/strict'
import { existsSync } from 'node:fs'
import puppeteer from 'puppeteer-core'
import { TIMEZONE, exampleCards, startMockStudio } from './mockStudio.mjs'
import { cleanCards } from '../server/planner.mjs'
import { addDays, localToday } from '../shared/dates.mjs'

const CHROME = [process.env.CHROME_PATH, '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome', '/usr/bin/google-chrome', '/usr/bin/google-chrome-stable', '/usr/bin/chromium-browser', '/usr/bin/chromium']
  .find((path) => path && existsSync(path))
const yesterday = addDays(localToday(TIMEZONE), -1)
const REEL = { id: 'reel', kind: 'content', title: 'Lantern festival reel', platforms: ['ig-reel'], phase: 'posted', rank: 50, publications: { 'ig-reel': { status: 'posted', date: yesterday, url: '', verified: true } } }

let studio
let browser
before(async () => {
  assert.ok(CHROME, 'Google Chrome not found. Install it or set CHROME_PATH.')
  studio = await startMockStudio({ cards: cleanCards([...exampleCards(), REEL]) })
  browser = await puppeteer.launch({ executablePath: CHROME, headless: true, args: ['--no-sandbox'] })
})
after(async () => { await browser?.close(); await studio?.close() })

const set = (page, selector, value) => page.evaluate((sel, val) => {
  const node = document.querySelector(sel)
  Object.getOwnPropertyDescriptor(node.constructor.prototype, 'value').set.call(node, val)
  node.dispatchEvent(new Event(node.tagName === 'SELECT' ? 'change' : 'input', { bubbles: true }))
}, selector, value)
const fill = (page, values) => page.evaluate((entries) => {
  for (const [label, value] of entries) {
    const field = [...document.querySelectorAll('.perf-form label')].find((item) => item.firstChild.textContent.trim().startsWith(label))
    const input = field.querySelector('input, textarea, select')
    Object.getOwnPropertyDescriptor(input.constructor.prototype, 'value').set.call(input, value)
    input.dispatchEvent(new Event(input.tagName === 'SELECT' ? 'change' : 'input', { bubbles: true }))
  }
}, Object.entries(values))
const click = (page, label, scope = 'body') => page.evaluate((text, within) => {
  const button = [...document.querySelector(within).querySelectorAll('button')].find((item) => item.textContent.trim() === text)
  if (!button) throw new Error(`No button "${text}"`)
  button.click()
}, label, scope)
const stored = async () => (await studio.fake.sql("select data from studio_cards where data->>'id' = 'reel'")).rows[0].data
const until = async (check) => { for (let i = 0; i < 50; i += 1) { if (await check()) return; await new Promise((r) => setTimeout(r, 100)) } throw new Error('timed out') }

test('publishing time, Reel distribution and production time are saved with the idea', async () => {
  const page = await browser.newPage()
  const errors = []
  page.on('pageerror', (error) => errors.push(error.message))
  await page.setViewport({ width: 1280, height: 900 })
  await page.goto(`${studio.url}/#planner/idea/reel`, { waitUntil: 'networkidle0' })
  await page.waitForSelector('input[aria-label="Instagram Reel published time"]')
  await set(page, 'input[aria-label="Instagram Reel published time"]', '08:00')
  await set(page, 'select[aria-label="Instagram Reel distribution"]', 'trial-shared')
  await page.evaluate(() => { const s = [...document.querySelectorAll('details.idea-section')].find((d) => d.querySelector('h2')?.textContent === 'Production'); if (!s.open) s.querySelector('summary').click() })
  await set(page, '.hours-field input', '2.5')
  await page.click('.idea-page button[type="submit"]')
  await until(async () => (await stored()).productionHours === 2.5)
  const card = await stored()
  assert.deepEqual([card.publications['ig-reel'].time, card.publications['ig-reel'].distribution, card.productionHours], ['08:00', 'trial-shared', 2.5])
  assert.deepEqual(errors, [])
  await page.close()
})

test('Instagram snapshots: scope, new metrics and rates, hour-level age, and no change shown across scopes', async () => {
  const page = await browser.newPage()
  const errors = []
  page.on('pageerror', (error) => errors.push(error.message))
  await page.setViewport({ width: 1280, height: 900 })
  await page.goto(`${studio.url}/#planner/idea/reel`, { waitUntil: 'networkidle0' })
  await page.waitForSelector('.perf')
  await click(page, 'Add analytics')
  await page.waitForSelector('.perf-form')
  assert.equal(await page.evaluate(() => [...document.querySelectorAll('.perf-form label')].find((l) => l.firstChild.textContent.trim() === 'Numbers from').querySelector('select').value), 'instagram')
  const labels = await page.$$eval('.perf-form label', (nodes) => nodes.map((n) => n.firstChild.textContent.trim()))
  for (const name of ['First 3-second retention', 'Completion rate', 'Link clicks']) assert.ok(labels.some((l) => l.startsWith(name)), name)
  await fill(page, { 'Captured at': `${yesterday}T20:00`, Views: '20000', 'Unique viewers': '12000', Likes: '900', Comments: '60', Shares: '140', Saves: '400', 'First 3-second retention': '61.5', 'Link clicks': '37' })
  await click(page, 'Save snapshot', '.perf-form')
  await page.waitForFunction(() => !document.querySelector('.perf-form'))
  const when = await page.$eval('.perf-when', (n) => n.textContent)
  assert.match(when, /12 hours after posting/)
  assert.match(when, /Instagram only/)
  const rates = await page.$$eval('.perf-rates li', (nodes) => nodes.map((n) => n.textContent))
  assert.ok(rates.some((r) => /Engagement rate by reach.*12\.5%/.test(r)), rates.join(' | '))
  assert.ok(rates.some((r) => /Utility actions per 1,000 views\s*27\s*\(saves/.test(r)), rates.join(' | '))
  assert.ok((await page.$$eval('.perf-metric dt', (n) => n.map((x) => x.textContent))).includes('3-sec retention'))

  // A later snapshot with combined Facebook + Instagram numbers: no change is shown against the Instagram-only one.
  await click(page, 'Add analytics')
  await page.waitForSelector('.perf-form')
  await fill(page, { 'Captured at': `${yesterday}T22:00`, 'Numbers from': 'facebook-instagram', Views: '30000' })
  await click(page, 'Save snapshot', '.perf-form')
  await page.waitForFunction(() => !document.querySelector('.perf-form'))
  assert.equal(await page.$$eval('.perf-trend tbody tr', (rows) => rows.length), 2)
  assert.equal(await page.$$eval('.perf-change', (n) => n.length), 0)
  assert.ok((await page.$$eval('.perf-trend .perf-age', (n) => n.map((x) => x.textContent))).includes('Facebook + Instagram combined'))
  const card = await stored()
  assert.deepEqual(card.analytics['ig-reel'].map((s) => s.scope), ['instagram', 'facebook-instagram'])
  assert.deepEqual(errors, [])
  await page.close()
})

test('on a phone, the publishing row with its new fields fits', async () => {
  const page = await browser.newPage()
  await page.setViewport({ width: 390, height: 844, isMobile: true, hasTouch: true })
  await page.goto(`${studio.url}/#planner/idea/reel`, { waitUntil: 'networkidle0' })
  await page.waitForSelector('.pub-row')
  assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth))
  const right = await page.$eval('.pub-row', (n) => n.getBoundingClientRect().right)
  const widest = await page.$$eval('.pub-row label', (nodes) => Math.max(...nodes.map((n) => n.getBoundingClientRect().right)))
  assert.ok(widest <= right + 1)
  await page.close()
})

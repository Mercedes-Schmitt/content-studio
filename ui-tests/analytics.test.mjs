// UI tests for Performance analytics on the idea page, in Chrome against the local mock studio (never a real
// database): which platforms can have analytics and why not, adding (once, even on a double submit), history, the
// trend, duplicates, editing, deleting, publishing changes refused while analytics exist, and phone layout.
import test, { after, before } from 'node:test'
import assert from 'node:assert/strict'
import { existsSync } from 'node:fs'
import puppeteer from 'puppeteer-core'
import { TIMEZONE, exampleCards, startMockStudio } from './mockStudio.mjs'
import { cleanCards } from '../server/planner.mjs'
import { addDays, localToday } from '../shared/dates.mjs'

const CHROME = [process.env.CHROME_PATH, '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome', '/usr/bin/google-chrome', '/usr/bin/google-chrome-stable', '/usr/bin/chromium-browser', '/usr/bin/chromium']
  .find((path) => path && existsSync(path))
const PHONE = { width: 390, height: 844, isMobile: true, hasTouch: true, deviceScaleFactor: 2 }
const LAPTOP = { width: 1280, height: 900 }
const d = (n) => addDays(localToday(TIMEZONE), n)
// Posted on TikTok ten days ago; Instagram Reel not posted yet (a partially posted idea).
const PERF = {
  id: 'perf', kind: 'content', title: 'Night market in 30 seconds', platforms: ['tiktok', 'ig-reel'], phase: 'production', caption: 'Keep this caption', rank: 500, ideaDate: '2026-12-01', priority: 'high', postDate: d(-10),
  publications: { tiktok: { status: 'posted', date: d(-10) } },
}

let studio
let browser
before(async () => {
  assert.ok(CHROME, 'Google Chrome not found. Install it or set CHROME_PATH.')
  studio = await startMockStudio({ cards: cleanCards([...exampleCards(), PERF]) })
  browser = await puppeteer.launch({ executablePath: CHROME, headless: true, args: ['--no-sandbox'] })
})
after(async () => { await browser?.close(); await studio?.close() })

async function open(viewport, hash) {
  const page = await browser.newPage()
  const errors = []
  page.on('pageerror', (error) => errors.push(error.message))
  page.on('console', (message) => { if (message.type() === 'error') errors.push(message.text()) })
  await page.setViewport(viewport)
  await page.goto(`${studio.url}/${hash}`, { waitUntil: 'networkidle0' })
  await page.evaluate(() => localStorage.clear())
  await page.waitForSelector('.perf')
  return { page, errors }
}
const texts = (page, selector) => page.$$eval(selector, (nodes) => nodes.map((node) => node.textContent.trim()))
const clickButton = (page, label, within = 'body') => page.evaluate((text, scope) => {
  const button = [...document.querySelector(scope).querySelectorAll('button')].find((item) => item.textContent.trim() === text)
  if (!button) throw new Error(`No button "${text}"`)
  button.click()
}, label, within)
// Fills the analytics form: { 'Captured at': '...', Views: '4.2K', ... } by label text, the way React sees typing.
const fill = (page, values) => page.evaluate((entries) => {
  for (const [label, value] of entries) {
    const field = [...document.querySelectorAll('.perf-form label')].find((item) => item.firstChild.textContent.trim().startsWith(label))
    const input = field.querySelector('input, textarea')
    Object.getOwnPropertyDescriptor(input.constructor.prototype, 'value').set.call(input, value)
    input.dispatchEvent(new Event('input', { bubbles: true }))
  }
}, Object.entries(values))
const snapshotOptions = (page) => page.$$eval('.perf-pick select option', (nodes) => nodes.map((node) => node.textContent))
const noSidewaysScroll = (page) => page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)

test('performance on the idea page: eligibility, adding once, history and trend, duplicates, editing, deleting, and integrity', async () => {
  const { page, errors } = await open(LAPTOP, '#planner/idea/perf')

  // Instagram Reel isn't posted: it says why, and nothing can be added.
  await clickButton(page, 'Instagram Reel', '.perf-switch')
  assert.match(await page.$eval('.perf-note', (node) => node.textContent), /marked Posted/)
  assert.equal(await page.$eval('.perf-actions .button.primary', (node) => node.disabled), true)

  // TikTok is posted: add a snapshot from a screenshot, with some numbers missing. A double submit adds it once.
  await clickButton(page, 'TikTok', '.perf-switch')
  assert.match(await page.$eval('.perf .hint', (node) => node.textContent), /No analytics for TikTok yet/)
  await clickButton(page, 'Add analytics')
  await page.waitForSelector('.perf-form')
  await fill(page, { 'Captured at': `${d(-9)}T20:15`, Views: '4.2K', Likes: '310', Saves: '95' })
  await page.select('.perf-form select', 'screenshot')
  await page.evaluate(() => { const form = document.querySelector('.perf-form'); form.requestSubmit(); if (form.isConnected) form.requestSubmit() })
  await page.waitForFunction(() => !document.querySelector('.perf-form'))
  assert.equal((await snapshotOptions(page)).length, 1)
  assert.equal(await page.$eval('.idea-status', (node) => node.textContent), 'Snapshot added')
  assert.match(await page.$eval('.perf-when', (node) => node.textContent), /1 day after posting · from a screenshot/)
  assert.deepEqual(await texts(page, '.perf-metric dd'), ['4,200', '310', '95'])
  assert.match(await page.$eval('.perf-missing', (node) => node.textContent), /comments/) // missing, not zero
  const engagement = await page.$eval('.perf-rates li', (node) => node.textContent)
  assert.match(engagement, /—/)
  assert.match(engagement, /Needs comments, shares/)

  // A later snapshot: both kept, the latest shown first, and the trend shows the change.
  await clickButton(page, 'Add analytics')
  await page.waitForSelector('.perf-form')
  await fill(page, { 'Captured at': `${d(-3)}T09:00`, Views: '18,250', Likes: '1204', Comments: '61', Shares: '233', Saves: '512', 'Average watch time': '9.4', 'Video duration': '0:31' })
  await clickButton(page, 'Save snapshot', '.perf-form')
  await page.waitForFunction(() => !document.querySelector('.perf-form'))
  const options = await snapshotOptions(page)
  assert.equal(options.length, 2)
  assert.match(options[0], /7 days after posting \(latest\)/)
  assert.match(await page.$eval('.perf-rates li', (node) => node.textContent), /11\.01%.*÷ views/)
  assert.equal((await texts(page, '.perf-trend tbody tr')).length, 2)
  assert.ok((await texts(page, '.perf-change.up')).includes('+14,050'))

  // The same capture time again is refused with the reason.
  await clickButton(page, 'Add analytics')
  await page.waitForSelector('.perf-form')
  await fill(page, { 'Captured at': `${d(-3)}T09:00`, Views: '19000', Likes: 'many' })
  await clickButton(page, 'Save snapshot', '.perf-form')
  assert.match(await page.$eval('.perf-form label.has-error .field-error', (node) => node.textContent), /Likes: type a number/)
  await fill(page, { Likes: '1300' })
  await clickButton(page, 'Save snapshot', '.perf-form')
  assert.match(await page.$eval('.perf-form [role="alert"]', (node) => node.textContent), /already a snapshot captured/)
  await clickButton(page, 'Cancel', '.perf-form')
  assert.equal((await snapshotOptions(page)).length, 2)

  // Pick the older one from the history, correct it, then delete it.
  const older = await page.$$eval('.perf-pick select option', (nodes) => nodes[1].value)
  await page.select('.perf-pick select', older)
  assert.match(await page.$eval('.perf-when', (node) => node.textContent), /1 day after posting/)
  await clickButton(page, 'Edit', '.perf-actions')
  await page.waitForSelector('.perf-form')
  assert.equal(await page.$eval('.perf-form input[inputmode="numeric"]', (node) => node.value), '4200') // as stored
  await fill(page, { Views: '4300' })
  await clickButton(page, 'Save changes', '.perf-form')
  await page.waitForFunction(() => !document.querySelector('.perf-form'))
  assert.equal((await texts(page, '.perf-metric dd'))[0], '4,300')
  assert.equal((await snapshotOptions(page)).length, 2) // corrected, not added
  await clickButton(page, 'Delete', '.perf-actions')
  await clickButton(page, 'Delete snapshot', '[role="alertdialog"]')
  assert.equal((await snapshotOptions(page)).length, 1)
  assert.equal((await texts(page, '.perf-metric dd'))[0], '18,250')

  // With analytics, TikTok can't be unposted or removed here: the reason is shown and nothing changes.
  await page.select('select[aria-label="TikTok status"]', 'not-posted')
  assert.match(await page.$eval('.idea-problem', (node) => node.textContent), /TikTok has 1 analytics snapshot, so it has to stay Posted/)
  assert.equal(await page.$eval('select[aria-label="TikTok status"]', (node) => node.value), 'posted')
  await page.evaluate(() => document.querySelector('input[name="platforms"][value="tiktok"]').click())
  assert.equal(await page.$eval('input[name="platforms"][value="tiktok"]', (node) => node.checked), true)
  assert.notEqual(await page.$eval('.idea-status', (node) => node.textContent), 'Unsaved changes')

  // Everything was saved, on its own; the Idea Bank tiles don't show analytics.
  await page.waitForFunction(() => document.body.textContent.includes('Saved'))
  await page.goto(`${studio.url}/#planner/idea/perf`, { waitUntil: 'networkidle0' })
  await page.waitForSelector('.perf-pick select')
  assert.equal((await snapshotOptions(page)).length, 1)
  assert.equal((await texts(page, '.perf-metric dd'))[0], '18,250')
  await page.goto(`${studio.url}/#planner/ideas`, { waitUntil: 'networkidle0' })
  await page.waitForSelector('.backlog .idea-card')
  const tile = await page.$$eval('.backlog .idea-card', (cards) => cards.find((card) => card.textContent.includes('Night market')).textContent)
  assert.doesNotMatch(tile, /18,250|Views|Engagement/)
  assert.deepEqual(errors, [])
})

test('performance on a phone: everything fits, and the form can be filled in', async () => {
  const { page, errors } = await open(PHONE, '#planner/idea/perf')
  // The idea page's layout: Priority and Target post date under Concept; Phase before Platforms under Publishing;
  // when the idea was created is shown at the bottom, not edited.
  const sections = await page.$$eval('.idea-section', (nodes) => nodes.map((node) => [node.querySelector('h2').textContent, [...node.querySelectorAll('.section-body > * > label, .section-body > label, .section-body > fieldset > legend')].map((item) => item.firstChild.textContent.trim())]))
  const concept = sections.find(([name]) => name === 'Concept')[1]
  assert.ok(concept.includes('Priority') && concept.includes('Target post date'), concept.join(', '))
  const publishing = sections.find(([name]) => name === 'Publishing')[1]
  assert.ok(publishing.indexOf('Phase') < publishing.indexOf('Platforms (pick any, or none yet)'), publishing.join(', '))
  assert.equal(publishing.includes('Priority') || publishing.includes('Idea created'), false)
  assert.equal(await page.$eval('.idea-created', (node) => node.textContent), 'Idea created Dec 1, 2026')
  assert.equal(await page.$$eval('.idea-page input[type="date"]', (inputs) => inputs.length), 2) // target post date + TikTok published date
  await page.waitForSelector('.perf-snapshot')
  assert.ok(await noSidewaysScroll(page))
  const right = await page.$eval('.idea-page', (node) => node.getBoundingClientRect().right)
  for (const selector of ['.perf-snapshot', '.perf-actions', '.perf-pick select', '.perf-trend-scroll, .perf-rates']) {
    assert.ok(await page.$eval(selector, (node) => node.getBoundingClientRect().right) <= right + 1, `${selector} fits`)
  }
  await clickButton(page, 'Add analytics')
  await page.waitForSelector('.perf-form')
  assert.ok(await noSidewaysScroll(page))
  const font = await page.$eval('.perf-form input[inputmode="numeric"]', (node) => parseFloat(getComputedStyle(node).fontSize))
  assert.ok(font >= 16, 'inputs are 16px on phones, so they don’t zoom')
  await clickButton(page, 'Cancel', '.perf-form')
  assert.deepEqual(errors, [])
})

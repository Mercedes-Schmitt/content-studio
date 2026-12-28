// UI smoke tests: the real app in Chrome (headless), on a phone, a narrow phone and a laptop, against the local mock
// studio (ui-tests/mockStudio.mjs). Checks the dashboard renders and its controls work, and that the Idea Bank,
// Calendar still does. Needs Google Chrome: set CHROME_PATH if it isn't in a usual place.
import test, { after, before } from 'node:test'
import assert from 'node:assert/strict'
import { existsSync } from 'node:fs'
import puppeteer from 'puppeteer-core'
import { startMockStudio } from './mockStudio.mjs'

const CHROME = [process.env.CHROME_PATH, '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome', '/usr/bin/google-chrome', '/usr/bin/google-chrome-stable', '/usr/bin/chromium-browser', '/usr/bin/chromium']
  .find((path) => path && existsSync(path))
const PHONE = { width: 390, height: 844, isMobile: true, hasTouch: true, deviceScaleFactor: 2 }
const NARROW = { width: 320, height: 640, isMobile: true, hasTouch: true, deviceScaleFactor: 2 }
const LAPTOP = { width: 1280, height: 900 }
const TABLET = { width: 820, height: 1180, isMobile: true, hasTouch: true }

let studio
let browser
before(async () => {
  assert.ok(CHROME, 'Google Chrome not found. Install it or set CHROME_PATH.')
  studio = await startMockStudio()
  browser = await puppeteer.launch({ executablePath: CHROME, headless: true, args: ['--no-sandbox'] })
})
after(async () => { await browser?.close(); await studio?.close() })

async function open(viewport, hash = '') {
  const page = await browser.newPage()
  const errors = []
  page.on('pageerror', (error) => errors.push(error.message))
  page.on('console', (message) => { if (message.type() === 'error') errors.push(message.text()) })
  await page.setViewport(viewport)
  await page.goto(`${studio.url}/${hash}`, { waitUntil: 'networkidle0' })
  await page.evaluate(() => localStorage.clear())
  return { page, errors }
}
const noSidewaysScroll = (page) => page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)
const texts = (page, selector) => page.$$eval(selector, (nodes) => nodes.map((node) => node.textContent.trim()))
const waitForDashboard = (page) => page.waitForSelector('.dash-metrics')

test('dashboard on a laptop: summary, two columns, every panel, and no errors', async () => {
  const { page, errors } = await open(LAPTOP)
  await waitForDashboard(page)
  assert.deepEqual(await texts(page, '.dash-metric-label'), ['Published', 'Open ideas', 'Due within 7 days', 'Footage captured'])
  assert.deepEqual(await texts(page, '.dash-metric-value'), ['2 ideas', '4', '2', '1']) // 2 published, 4 open, 2 due this week, 1 filmed
  assert.match(await page.$eval('.dash-metric-note', (node) => node.textContent), /^2 platform posts/)
  assert.deepEqual(await texts(page, '.dash-panel h2'), ['What to work on next', 'Top of the backlog', 'Series', 'Posting rhythm', 'Production pipeline', 'Content balance'])
  // Posting rhythm: blog articles sit with the Instagram goals, as a single goal of 2 (no range).
  assert.deepEqual(await texts(page, '.dash-goal-label'), ['Instagram Reels', 'Instagram photos / carousels', 'Blog articles'])
  assert.equal((await texts(page, '.dash-goal-count'))[2], '0 of 2')
  assert.equal((await texts(page, '.dash-goal-status'))[2], '2 more to reach 2')
  const columns = await page.$$eval('.dash-column', (nodes) => nodes.map((node) => Math.round(node.getBoundingClientRect().left)))
  assert.equal(columns.length, 2)
  assert.ok(columns[1] > columns[0] + 300, 'two columns side by side')
  assert.ok(await page.$eval('.dash-rows li.overdue .dash-overdue', (node) => node.textContent === 'Overdue'))
  assert.ok(await noSidewaysScroll(page))
  assert.deepEqual(errors, [])
  await page.close()
})

test('dashboard on a phone: two-by-two summary, lists before charts, nothing wider than the screen (390 and 320 px)', async () => {
  for (const viewport of [PHONE, NARROW]) {
    const { page, errors } = await open(viewport)
    await waitForDashboard(page)
    const boxes = await page.$$eval('.dash-metric', (nodes) => nodes.map((node) => { const box = node.getBoundingClientRect(); return [Math.round(box.top), Math.round(box.left)] }))
    assert.equal(boxes[0][0], boxes[1][0], `${viewport.width}px: first two summary cards share a row`)
    assert.ok(boxes[2][0] > boxes[0][0], `${viewport.width}px: the other two are below`)
    const order = await texts(page, '.dash-panel h2')
    assert.ok(order.indexOf('What to work on next') < order.indexOf('Posting rhythm'), 'actions come before charts')
    assert.ok(await noSidewaysScroll(page), `${viewport.width}px: no sideways scrolling`)
    const clipped = await page.$$eval('.dash-switch, .dash-switch button, .dash-panel', (nodes) => nodes.filter((node) => node.scrollWidth > node.clientWidth + 1).map((node) => node.className))
    assert.deepEqual(clipped, [], `${viewport.width}px: nothing cut off inside a panel`)
    const smallest = await page.$$eval('.dash a, .dash button', (nodes) => Math.min(...nodes.filter((node) => node.offsetParent).map((node) => parseFloat(getComputedStyle(node).fontSize))))
    assert.ok(smallest >= 12, `${viewport.width}px: text at least 12px (smallest ${smallest})`)
    assert.deepEqual(errors, [])
    await page.close()
  }
})

test('dashboard on a tablet: one column, no sideways scrolling', async () => {
  const { page } = await open(TABLET)
  await waitForDashboard(page)
  const lefts = await page.$$eval('.dash-column', (nodes) => nodes.map((node) => Math.round(node.getBoundingClientRect().left)))
  assert.equal(lefts[0], lefts[1])
  assert.ok(await noSidewaysScroll(page))
  await page.close()
})

test('content balance: the three views switch with the mouse and the keyboard, and a pillar lists its ideas', async () => {
  const { page } = await open(LAPTOP)
  await waitForDashboard(page)
  const total = () => page.$eval('.dash-balance-total', (node) => node.textContent)
  assert.match(await total(), /^1 published idea/) // last 30 days: only the recent reel (its date carried over)
  await page.click('.dash-switch button:nth-child(2)')
  assert.match(await total(), /^2 published ideas/)
  await page.focus('.dash-switch button:nth-child(3)')
  await page.keyboard.press('Enter')
  assert.match(await total(), /^4 ideas not published yet/)
  assert.equal(await page.$eval('.dash-switch button:nth-child(3)', (node) => node.getAttribute('aria-pressed')), 'true')
  const bars = await texts(page, '.dash-bar-label')
  assert.deepEqual(bars, ['Educational', 'Inspirational', 'Storytelling', 'Humor', 'Practical travel', 'Lifestyle', 'Unclassified'])
  const unclassified = (await page.$$('.dash-bar'))[6]
  await unclassified.focus()
  await page.keyboard.press('Space')
  assert.deepEqual(await texts(page, '.dash-bar-ideas a'), ['Japan rail pass: is it worth it?'])
  await page.close()
})

test('links: an idea opens its page and Back returns to the dashboard; pipeline and series open the filtered Idea Bank', async () => {
  const { page, errors } = await open(PHONE)
  await waitForDashboard(page)
  await page.click('.dash-rows .dash-title')
  await page.waitForSelector('.idea-page')
  assert.match(page.url(), /#planner\/idea\/overdue$/)
  await page.click('.idea-topbar .back-button')
  await waitForDashboard(page)
  assert.match(page.url(), /\/(#home)?$|\/#$/)

  await page.click('.dash-phases li:nth-child(1) a')
  await page.waitForSelector('#bank-filters')
  const phase = await page.$$eval('#bank-filters select', (selects) => selects.find((select) => [...select.options].some((option) => option.value === 'concept')).value)
  assert.equal(phase, 'concept')
  assert.deepEqual(await texts(page, '.backlog .idea-card strong'), ['Japan rail pass: is it worth it?'])

  await page.goto(`${studio.url}/#home`, { waitUntil: 'networkidle0' })
  await waitForDashboard(page)
  await page.click('.dash-series li:nth-child(2) a') // Japan by train (Empty series is first)
  await page.waitForSelector('#bank-filters')
  assert.deepEqual((await texts(page, '.backlog .idea-card strong')).sort(), ['Kyoto at 4am: Fushimi Inari with nobody there', 'Nikko in 3 nights'])
  assert.deepEqual(errors, [])
  await page.close()
})

test('the dashboard shows changes made elsewhere when you come back to it', async () => {
  const { page } = await open(LAPTOP)
  await waitForDashboard(page)
  assert.equal(await page.$eval('.dash-metric:nth-child(2) .dash-metric-value', (node) => node.textContent), '4')
  // Another tab adds an idea; this one reloads when it's shown again.
  const other = await browser.newPage()
  await other.goto(`${studio.url}/#planner/new`, { waitUntil: 'networkidle0' })
  await other.type('#idea-title, .idea-page input[name="title"], .idea-page input', 'Added in another tab')
  await other.evaluate(() => [...document.querySelectorAll('button')].find((button) => button.textContent.trim() === 'Save').click())
  await other.waitForFunction(() => location.hash.startsWith('#planner/idea/'))
  await new Promise((resolve) => setTimeout(resolve, 500))
  await other.close()
  await page.evaluate(() => { Date.now = ((real) => () => real() + 60000)(Date.now); window.dispatchEvent(new Event('focus')) })
  await page.waitForFunction(() => document.querySelector('.dash-metric:nth-child(2) .dash-metric-value')?.textContent === '5', { timeout: 5000 })
  await page.close()
})

test('Idea Bank and Calendar still work, and there is no Board view', async () => {
  const { page, errors } = await open(LAPTOP, '#planner')
  await page.waitForSelector('.backlog .idea-card')
  // Every content idea (posted too), once each; an earlier test may have added one.
  const titles = await texts(page, '.backlog .idea-card strong')
  assert.ok(titles.length >= 6 && titles.includes('Capsule hotel tour') && new Set(titles).size === titles.length)
  await page.evaluate(() => [...document.querySelectorAll('.view-switch button')].find((button) => button.textContent === 'Calendar').click())
  await page.waitForSelector('.calendar-grid')
  assert.deepEqual(await texts(page, '.view-switch button'), ['Idea bank', 'Calendar'])
  // Someone who last used the Board lands on the Idea bank.
  await page.evaluate(() => localStorage.setItem('studio-planner-view', 'board'))
  await page.reload({ waitUntil: 'networkidle0' })
  await page.waitForSelector('.backlog .idea-card')
  await page.goto(`${studio.url}/#planner/calendar`, { waitUntil: 'networkidle0' })
  await page.waitForSelector('.calendar-grid')
  assert.deepEqual(errors, [])
  await page.close()
})

test('publishing per platform on the idea page: posted today by default, partly posted, then posted; the tiles and dashboard follow', async () => {
  const { page, errors } = await open(PHONE, '#planner/idea/overdue') // TikTok + Instagram Reel, not posted yet
  await page.waitForSelector('.pub-list')
  const legend = () => page.$eval('.pub-list legend .pub-status', (node) => node.textContent)
  assert.equal(await legend(), 'Not posted')
  assert.deepEqual(await texts(page, '.pub-row .pub-name'), ['TikTok', 'Instagram Reel'])

  await page.select('select[aria-label="TikTok status"]', 'posted')
  const today = await page.evaluate(() => new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Singapore', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date()))
  assert.equal(await page.$eval('input[aria-label="TikTok published date"]', (node) => node.value), today)
  assert.equal(await legend(), 'Partially posted')
  assert.equal(await page.$eval('input[name="phase"]:checked', (node) => node.value), 'production') // creative phase untouched

  // An older post on Instagram: change its date before saving.
  await page.select('select[aria-label="Instagram Reel status"]', 'posted')
  await page.$eval('input[aria-label="Instagram Reel published date"]', (node) => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(node, '2026-12-01')
    node.dispatchEvent(new Event('input', { bubbles: true }))
  })
  assert.equal(await legend(), 'Posted')
  assert.equal(await page.$eval('input[name="phase"]:checked', (node) => node.value), 'posted')
  await page.type('input[aria-label="TikTok link"]', 'https://www.tiktok.com/@me/video/1')
  assert.ok(await noSidewaysScroll(page))
  await page.evaluate(() => [...document.querySelectorAll('button')].find((button) => button.textContent.trim() === 'Save').click())
  await page.waitForFunction(() => document.body.textContent.includes('Saved'))

  // Back on the Idea Bank: the tile shows both platforms posted, without growing.
  await page.goto(`${studio.url}/#planner/ideas`, { waitUntil: 'networkidle0' })
  await page.waitForSelector('.backlog .idea-card')
  const label = await page.$$eval('.backlog .idea-card', (cards) => cards.find((card) => card.textContent.includes('Kyoto at 4am')).querySelector('.platform-icons').getAttribute('aria-label'))
  assert.equal(label, 'TikTok: posted, Instagram Reel: posted')
  // Fully posted ideas leave the backlog ranking: a tick instead of a number, and no drag handle; the rest count 1, 2, 3...
  const rows = await page.$$eval('.backlog .idea-card', (cards) => cards.map((card) => [card.querySelector('.idea-rank').textContent.trim(), !!card.querySelector('button.drag-handle'), card.textContent.includes('Kyoto at 4am')]))
  const kyoto = rows.find((row) => row[2])
  assert.deepEqual([kyoto[0], kyoto[1]], ['✓', false])
  const numbered = rows.filter((row) => row[0] !== '✓').map((row) => row[0])
  assert.deepEqual(numbered, numbered.map((_, i) => `#${i + 1}`))
  assert.ok(rows.filter((row) => row[0] !== '✓').every((row) => row[1]), 'ranked ideas can be dragged')

  // Reload: everything was saved.
  await page.goto(`${studio.url}/#planner/idea/overdue`, { waitUntil: 'networkidle0' })
  await page.waitForSelector('.pub-list')
  assert.deepEqual(await page.$$eval('.pub-row input[type="date"]', (inputs) => inputs.map((input) => input.value)), [today, '2026-12-01'])
  assert.equal(await page.$eval('input[aria-label="TikTok link"]', (node) => node.value), 'https://www.tiktok.com/@me/video/1')

  // The dashboard counts it as one more published idea and two more platform posts.
  await page.goto(`${studio.url}/#home`, { waitUntil: 'networkidle0' })
  await waitForDashboard(page)
  assert.equal(await page.$eval('.dash-metric-value', (node) => node.textContent), '3 ideas')
  assert.match(await page.$eval('.dash-metric-note', (node) => node.textContent), /^4 platform posts/)
  assert.deepEqual(errors, [])
  await page.close()
})

// UI test for Account Analytics, in Chrome against the local mock studio (never a real database): the tile on
// Analytics, the empty state, adding accounts (duplicates refused), linking existing publications only after
// confirming, the account choice on the idea page (automatic with one account, a required pick with several), archiving,
// and the page fitting a phone.
import test, { after, before } from 'node:test'
import assert from 'node:assert/strict'
import { existsSync } from 'node:fs'
import puppeteer from 'puppeteer-core'
import { exampleCards, startMockStudio } from './mockStudio.mjs'
import { cleanCards } from '../server/planner.mjs'

const CHROME = [process.env.CHROME_PATH, '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome', '/usr/bin/google-chrome', '/usr/bin/google-chrome-stable', '/usr/bin/chromium-browser', '/usr/bin/chromium']
  .find((path) => path && existsSync(path))
const REEL = { id: 'reel', kind: 'content', title: 'Lantern festival reel', platforms: ['ig-reel'], phase: 'posted', rank: 50, publications: { 'ig-reel': { status: 'posted', date: '2026-12-01', url: '', verified: true } } }
const POST = { id: 'post', kind: 'content', title: 'Rice terraces carousel', platforms: ['ig-post'], phase: 'concept', rank: 60 }

let studio
let browser
before(async () => {
  assert.ok(CHROME, 'Google Chrome not found. Install it or set CHROME_PATH.')
  studio = await startMockStudio({ cards: cleanCards([...exampleCards(), REEL, POST]) })
  browser = await puppeteer.launch({ executablePath: CHROME, headless: true, args: ['--no-sandbox'] })
})
after(async () => { await browser?.close(); await studio?.close() })

const set = (page, selector, value) => page.evaluate((sel, val) => {
  const node = document.querySelector(sel)
  Object.getOwnPropertyDescriptor(node.constructor.prototype, 'value').set.call(node, val)
  node.dispatchEvent(new Event(node.tagName === 'SELECT' ? 'change' : 'input', { bubbles: true }))
}, selector, value)
const click = (page, label, scope = 'body') => page.evaluate((text, within) => {
  const button = [...document.querySelector(within).querySelectorAll('button')].find((item) => item.textContent.trim().startsWith(text))
  if (!button) throw new Error(`No button "${text}"`)
  button.click()
}, label, scope)
const card = async (id) => (await studio.fake.sql('select data from studio_cards where id = $1', [id])).rows[0]?.data
const accounts = async () => (await studio.fake.sql("select data from studio_cards where data->>'kind' = 'account' order by data->>'handle'")).rows.map((row) => row.data)
const until = async (check) => { for (let i = 0; i < 50; i += 1) { if (await check()) return; await new Promise((r) => setTimeout(r, 100)) } throw new Error('timed out') }
const text = (page, selector) => page.$eval(selector, (node) => node.textContent.replace(/\s+/g, ' ').trim())
const addAccount = async (page, platform, handle) => {
  await click(page, 'Add account', '.accounts-head')
  await page.waitForSelector('.dialog select')
  await set(page, '.dialog select', platform)
  await set(page, '.dialog .handle-input input', handle)
  await click(page, 'Add account', '.dialog')
}

test('Account Analytics: empty state, adding accounts, linking existing publications after confirming, duplicates refused, archiving', async () => {
  const page = await browser.newPage()
  const errors = []
  page.on('pageerror', (error) => errors.push(error.message))
  await page.setViewport({ width: 1280, height: 900 })
  await page.goto(`${studio.url}/#analytics`, { waitUntil: 'networkidle0' })
  await page.click('a.tool-card[href="#analytics/accounts"]')
  await page.waitForSelector('.accounts-empty')
  assert.match(await text(page, '.accounts-empty'), /No accounts yet/)
  assert.equal(await page.$eval('nav a.active .nav-label', (node) => node.textContent.trim()), 'Analytics')

  // Nothing typed: a clear message, nothing saved.
  await click(page, 'Add account', '.accounts-empty')
  await page.waitForSelector('.dialog')
  await click(page, 'Add account', '.dialog')
  assert.match(await text(page, '.dialog [role="alert"]'), /Pick a platform/)
  await click(page, 'Add account', '.dialog') // still open
  await page.click('.dialog .close')

  // The first Instagram account: offered the existing Instagram publications, linked only on confirming.
  await addAccount(page, 'instagram', '@mercedes.schmitt')
  await page.waitForSelector('[aria-labelledby="link-account-title"]')
  const offered = await page.$$eval('[aria-labelledby="link-account-title"] li', (nodes) => nodes.map((node) => node.textContent))
  assert.ok(offered.some((item) => /Lantern festival reel · Instagram Reel$/.test(item)))
  assert.ok(offered.some((item) => /Rice terraces carousel · Instagram Post$/.test(item)))
  assert.ok(offered.every((item) => /· Instagram (Reel|Post)$/.test(item)), 'only Instagram publications are offered')
  assert.equal((await card('reel')).publications['ig-reel'].account, undefined)
  await click(page, `Link all ${offered.length}`, '[aria-labelledby="link-account-title"]')
  const [ig] = await accounts()
  await until(async () => (await card('reel')).publications['ig-reel']?.account === ig.id)
  assert.deepEqual((await card('reel')).publications['ig-reel'], { status: 'posted', date: '2026-12-01', url: '', verified: true, account: ig.id }) // date unchanged
  await page.waitForSelector('.account-content tbody tr')
  assert.match(await text(page, '.account-tab.active'), /@mercedes\.schmitt/)
  const listed = await page.$$eval('.account-content td[data-label="Idea"]', (nodes) => nodes.map((node) => node.textContent))
  assert.equal(listed.length, offered.length)
  assert.ok(listed.some((item) => item.endsWith('Lantern festival reel')) && listed.some((item) => item.endsWith('Rice terraces carousel')))

  // The same handle again (any case) is refused; a second Instagram account isn't offered the old publications.
  await addAccount(page, 'instagram', 'Mercedes.Schmitt')
  assert.match(await text(page, '.dialog [role="alert"]'), /already set up on Instagram/)
  await page.click('.dialog .close')
  await addAccount(page, 'instagram', 'actuallyonmymind')
  await until(async () => (await accounts()).length === 2)
  assert.equal(await page.$('[aria-labelledby="link-account-title"]'), null)
  assert.deepEqual(await page.$$eval('.account-tab', (nodes) => nodes.map((node) => node.textContent.replace(/ on .*/, ''))), ['@actuallyonmymind', '@mercedes.schmitt'])

  // Archive: off the tabs (history kept), back with Show archived.
  await page.goto(`${studio.url}/#analytics/accounts/${ig.id}`, { waitUntil: 'networkidle0' })
  await page.waitForSelector('.account-details')
  await click(page, 'Archive', '.account-details')
  await until(async () => (await card(ig.id)).archived === true)
  await page.goto(`${studio.url}/#analytics/accounts`, { waitUntil: 'networkidle0' })
  await page.waitForSelector('.account-tab')
  assert.equal(await page.$$eval('.account-tab', (nodes) => nodes.length), 1)
  await click(page, 'Show archived (1)')
  await page.waitForFunction(() => document.querySelectorAll('.account-tab').length === 2)
  assert.equal((await card('reel')).publications['ig-reel'].account, ig.id)
  // An archived account's own address opens it (with the archived tabs shown).
  await page.goto(`${studio.url}/#analytics/accounts/${ig.id}`, { waitUntil: 'networkidle0' })
  await page.waitForFunction(() => [...document.querySelectorAll('.account-details button')].some((node) => node.textContent === 'Restore'))
  await click(page, 'Restore', '.account-details')
  await until(async () => (await card(ig.id)).archived === false)
  assert.deepEqual(errors, [])
  await page.close()
})

test('idea page: several accounts means picking one; a platform with one account is linked on its own; none links to setup', async () => {
  const page = await browser.newPage()
  const errors = []
  page.on('pageerror', (error) => errors.push(error.message))
  await page.setViewport({ width: 1280, height: 900 })
  const igIds = (await accounts()).filter((item) => item.platform === 'instagram').map((item) => item.id)
  assert.equal(igIds.length, 2)
  // Unlink the post so it needs a pick.
  await studio.fake.sql("update studio_cards set data = jsonb_set(data, '{publications}', '{}'::jsonb) where id = 'post'")
  await page.goto(`${studio.url}/#planner/idea/post`, { waitUntil: 'networkidle0' })
  await page.waitForSelector('select[aria-label="Instagram Post account"]')
  assert.equal(await page.$eval('select[aria-label="Instagram Post account"]', (node) => node.getAttribute('aria-invalid')), 'true')
  assert.match(await text(page, '.pub-account-pick'), /pick the one this goes out on/)
  // No TikTok account yet: adding TikTok offers the setup link and still saves.
  await page.evaluate(() => [...document.querySelectorAll('input[name="platforms"]')].find((node) => node.value === 'tiktok').click())
  await page.waitForFunction(() => [...document.querySelectorAll('.pub-account')].some((node) => node.textContent.includes('No TikTok account set up yet')))
  await set(page, 'select[aria-label="Instagram Post account"]', igIds[1])
  await page.click('.idea-page button[type="submit"]')
  await until(async () => (await card('post')).publications?.['ig-post']?.account === igIds[1])
  assert.equal((await card('post')).publications.tiktok, undefined)

  // One TikTok account: a TikTok added from now on is linked on its own, with no choice shown.
  await page.goto(`${studio.url}/#analytics/accounts`, { waitUntil: 'networkidle0' })
  await page.waitForSelector('.accounts-head')
  await addAccount(page, 'tiktok', 'actuallyonmymind')
  await until(async () => (await accounts()).some((item) => item.platform === 'tiktok'))
  const tt = (await accounts()).find((item) => item.platform === 'tiktok')
  await page.goto(`${studio.url}/#planner/idea/reel`, { waitUntil: 'networkidle0' })
  await page.waitForSelector('input[name="platforms"]')
  await page.evaluate(() => [...document.querySelectorAll('input[name="platforms"]')].find((node) => node.value === 'tiktok').click())
  await page.waitForFunction(() => [...document.querySelectorAll('.pub-account')].some((node) => node.textContent.includes('@actuallyonmymind')))
  assert.equal(await page.$('select[aria-label="TikTok account"]'), null)
  await page.click('.idea-page button[type="submit"]')
  await until(async () => (await card('reel')).publications?.tiktok?.account === tt.id)
  assert.deepEqual(errors, [])
  await page.close()
})

test('Account Analytics fits a phone: tabs, details and the content list', async () => {
  const page = await browser.newPage()
  await page.setViewport({ width: 390, height: 844, isMobile: true, hasTouch: true })
  await page.goto(`${studio.url}/#analytics/accounts`, { waitUntil: 'networkidle0' })
  await page.waitForSelector('.account-details')
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth), true)
  const tabHeight = await page.$eval('.account-tab', (node) => node.getBoundingClientRect().height)
  assert.ok(tabHeight >= 44, 'tabs are big enough to tap')
  await click(page, 'Add account', '.accounts-head')
  await page.waitForSelector('.dialog .handle-input input')
  assert.equal(await page.$eval('.dialog .handle-input input', (node) => getComputedStyle(node).fontSize), '16px') // no zoom on focus
  assert.equal(await page.evaluate(() => document.querySelector('.dialog').getBoundingClientRect().right <= window.innerWidth), true)
  await page.close()
})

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
// Manage accounts (top right) holds Add account, and Edit / Archive / Restore / Delete for each account.
const openManage = async (page) => {
  if (!(await page.$('.manage-dialog'))) await click(page, 'Manage accounts', '.accounts-head')
  await page.waitForSelector('.manage-dialog')
}
const manage = async (page, action, handle, platform = '') => {
  await openManage(page)
  await page.evaluate((label, network) => {
    const rows = [...document.querySelectorAll('.manage-list li')].filter((row) => !network || row.querySelector('.muted').textContent.startsWith(network))
    const button = rows.flatMap((row) => [...row.querySelectorAll('button')]).find((node) => node.textContent.replace(/\s+/g, ' ').trim() === label)
    if (!button) throw new Error(`No button "${label}"`)
    button.click()
  }, `${action} @${handle}`, platform)
}
const addAccount = async (page, platform, handle) => {
  await openManage(page)
  await click(page, 'Add account', '.manage-dialog')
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
  // Only what's posted is listed (the carousel is linked but not posted yet).
  assert.ok(listed.length > 0 && listed.length < offered.length)
  assert.ok(listed.some((item) => item.endsWith('Lantern festival reel')))
  assert.ok(!listed.some((item) => item.endsWith('Rice terraces carousel')))
  assert.equal((await card('post')).publications['ig-post'].account, ig.id)

  // The same handle again (any case) is refused; a second Instagram account isn't offered the old publications.
  await addAccount(page, 'instagram', 'Mercedes.Schmitt')
  assert.match(await text(page, '.dialog [role="alert"]'), /already set up on Instagram/)
  await page.click('.dialog .close')
  await addAccount(page, 'instagram', 'actuallyonmymind')
  await until(async () => (await accounts()).length === 2)
  assert.equal(await page.$('[aria-labelledby="link-account-title"]'), null)
  assert.deepEqual(await page.$$eval('.account-tab', (nodes) => nodes.map((node) => node.textContent.replace(/ on .*/, ''))), ['@actuallyonmymind', '@mercedes.schmitt'])

  // There's no details card under the tabs any more: account actions live in Manage accounts.
  assert.equal(await page.$('.account-details'), null)
  // Archive: off the tabs (history kept), back with Show archived.
  await manage(page, 'Archive', 'mercedes.schmitt')
  await until(async () => (await card(ig.id)).archived === true)
  await page.click('.manage-dialog .close')
  await page.goto(`${studio.url}/#analytics/accounts`, { waitUntil: 'networkidle0' })
  await page.waitForSelector('.account-tab')
  assert.equal(await page.$$eval('.account-tab', (nodes) => nodes.length), 1)
  await click(page, 'Show archived (1)')
  await page.waitForFunction(() => document.querySelectorAll('.account-tab').length === 2)
  assert.equal((await card('reel')).publications['ig-reel'].account, ig.id)
  // An archived account's own address opens it (with the archived tabs shown).
  await page.goto(`${studio.url}/#analytics/accounts/${ig.id}`, { waitUntil: 'networkidle0' })
  await page.waitForSelector('.account-archived-note')
  await manage(page, 'Restore', 'mercedes.schmitt')
  await until(async () => (await card(ig.id)).archived === false)
  await page.click('.manage-dialog .close')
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

test('account tab: published content is posted only, newest first, with Open idea; snapshots are added, corrected and kept', async () => {
  const page = await browser.newPage()
  const errors = []
  page.on('pageerror', (error) => errors.push(error.message))
  await page.setViewport({ width: 1280, height: 900 })
  const ig = (await accounts()).find((item) => item.platform === 'instagram' && item.handle === 'mercedes.schmitt')
  await page.goto(`${studio.url}/#analytics/accounts/${ig.id}`, { waitUntil: 'networkidle0' })
  await page.waitForSelector('.account-snapshots')

  // Published content: only posted publications, newest posted date first, each with Open idea.
  const rows = await page.$$eval('.account-content tbody tr', (nodes) => nodes.map((node) => ({ date: node.querySelector('[data-label="Published"]').textContent, idea: node.querySelector('[data-label="Idea"]').textContent, open: node.querySelector('a.button')?.getAttribute('href') })))
  assert.ok(rows.length >= 1)
  assert.ok(!rows.some((row) => row.idea.endsWith('Rice terraces carousel')), 'the unposted carousel isn’t listed')
  const dates = rows.map((row) => Date.parse(row.date))
  assert.deepEqual(dates, [...dates].sort((a, b) => b - a))
  const reel = rows.find((row) => row.idea.endsWith('Lantern festival reel'))
  assert.equal(reel.open, '#planner/idea/reel')

  // Add a snapshot: follower total plus weekly numbers.
  await click(page, 'Add snapshot', '.account-snapshots')
  await page.waitForSelector('.snapshot-dialog')
  const field = (label) => `.snapshot-dialog label:has(> input[type="text"]):nth-of-type(1)`
  const setMetric = (label, value) => page.evaluate((name, val) => {
    const box = [...document.querySelectorAll('.snapshot-metrics label')].find((node) => node.firstChild.textContent.trim() === name).querySelector('input')
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(box, val)
    box.dispatchEvent(new Event('input', { bubbles: true }))
  }, label, value)
  void field
  await set(page, '.snapshot-dialog input[type="datetime-local"]', '2026-12-27T09:30')
  await setMetric('Total followers', '12.4K')
  await setMetric('Followers gained', '310')
  await setMetric('Views', '1.2M')
  await click(page, 'Add snapshot', '.snapshot-dialog')
  await until(async () => (await card(ig.id)).snapshots?.length === 1)
  const [stored] = (await card(ig.id)).snapshots
  assert.deepEqual([stored.capturedAt, stored.periodStart, stored.periodEnd], ['2026-12-27T09:30', '2026-12-21', '2026-12-27']) // last 7 days by default
  assert.deepEqual(stored.metrics, { followers: 12400, followersGained: 310, views: 1200000 }) // blanks not stored as 0
  await page.waitForSelector('.account-snapshot')
  assert.match(await text(page, '.account-latest'), /12,400/)
  assert.match(await text(page, '.account-snapshot'), /7 days: Dec 21 – Dec 27/)

  // The same moment again is refused; a correction keeps the same snapshot.
  await click(page, 'Add snapshot', '.account-snapshots')
  await page.waitForSelector('.snapshot-dialog')
  await set(page, '.snapshot-dialog input[type="datetime-local"]', '2026-12-27T09:30')
  await setMetric('Total followers', '12500')
  await click(page, 'Add snapshot', '.snapshot-dialog')
  assert.match(await text(page, '.snapshot-dialog [role="alert"]'), /already a snapshot captured at 2026-12-27 09:30/)
  await page.click('.snapshot-dialog .close')
  await click(page, 'Correct', '.account-snapshot')
  await page.waitForSelector('.snapshot-dialog')
  await setMetric('Views', '1.25M')
  await click(page, 'Save correction', '.snapshot-dialog')
  await until(async () => (await card(ig.id)).snapshots[0].metrics.views === 1250000)
  assert.equal((await card(ig.id)).snapshots.length, 1)
  assert.equal((await card(ig.id)).snapshots[0].id, stored.id)
  assert.deepEqual(errors, [])
  await page.close()
})

test('audience cards are the platform’s own; deleting an account asks first, removes its snapshots and unlinks its posts', async () => {
  const page = await browser.newPage()
  const errors = []
  page.on('pageerror', (error) => errors.push(error.message))
  await page.setViewport({ width: 1280, height: 900 })
  const tt = (await accounts()).find((item) => item.platform === 'tiktok')
  const ig = (await accounts()).find((item) => item.platform === 'instagram' && item.handle === 'mercedes.schmitt')
  // Instagram's snapshot view.
  await page.goto(`${studio.url}/#analytics/accounts/${ig.id}`, { waitUntil: 'networkidle0' })
  await click(page, 'Add snapshot', '.account-snapshots')
  await page.waitForSelector('.snapshot-dialog')
  const legends = await page.$$eval('.card-input > legend', (nodes) => nodes.map((node) => node.textContent))
  assert.ok(legends.includes('When followers are most active') && legends.includes('Interactions by content type'))
  assert.ok(!legends.includes('Traffic sources'), 'traffic sources are TikTok’s')
  const labels = await page.$$eval('.snapshot-metrics label', (nodes) => nodes.map((node) => node.firstChild.textContent.trim()))
  assert.ok(!labels.includes('Likes') && !labels.includes('Watch time'), 'Instagram records interactions by content type')
  // Gender over 100% is refused; then a valid gender split, a top country and the busiest days and hours.
  const typeIn = (selector, value) => set(page, selector, value)
  const genderBox = (option) => `.card-input:has(legend) input[type="text"]`
  void genderBox
  await page.evaluate(() => {
    const field = [...document.querySelectorAll('.card-input')].find((node) => node.querySelector('legend').textContent === 'Gender')
    const [women, men] = field.querySelectorAll('input')
    for (const [box, val] of [[women, '70'], [men, '40%']]) { Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(box, val); box.dispatchEvent(new Event('input', { bubbles: true })) }
  })
  await typeIn('.snapshot-dialog input[type="datetime-local"]', '2026-12-26T20:00')
  await click(page, 'Add snapshot', '.snapshot-dialog')
  assert.match(await text(page, '.snapshot-dialog [role="alert"]'), /Gender adds up to 110%/)
  await page.evaluate(() => {
    const setBox = (box, val) => { Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(box, val); box.dispatchEvent(new Event('input', { bubbles: true })) }
    const field = (name) => [...document.querySelectorAll('.card-input')].find((node) => node.querySelector('legend').textContent.startsWith(name))
    setBox(field('Gender').querySelectorAll('input')[1], '30')
    setBox(field('Top countries').querySelector('input[aria-label="Top countries 1: name"]'), 'Singapore')
    setBox(field('Top countries').querySelector('input[aria-label="Top countries 1: percent"]'), '24')
    const times = field('When followers')
    for (const name of ['Tue', 'Wed', 'Thu']) [...times.querySelectorAll('.time-row')[0].querySelectorAll('label')].find((node) => node.textContent === name).querySelector('input').click()
  })
  // The time zone the app lists, a range for row 1, then Sunday's histogram bars.
  await set(page, '.tz-field select', '+08:00')
  await set(page, 'select[aria-label="Row 1: from"]', '3')
  await set(page, 'select[aria-label="Row 1: to"]', '6')
  const bars = ['1,240', '1.2K', '980', '770', '500', '220', '230', '640'] // the numbers the app shows
  for (const [i, hour] of ['12a', '3a', '6a', '9a', '12p', '3p', '6p', '9p'].entries()) await set(page, `input[aria-label="Sun ${hour} bar"]`, bars[i])
  // A country that isn't real is refused; the box suggests real ones.
  assert.equal(await page.$eval('input[aria-label="Top countries 1: name"]', (node) => node.getAttribute('list')), 'places-countries')
  assert.ok(await page.$eval('#places-countries', (node) => node.options.length > 190))
  await set(page, 'input[aria-label="Top countries 1: name"]', 'Singapre')
  await click(page, 'Add snapshot', '.snapshot-dialog')
  assert.match(await text(page, '.snapshot-dialog [role="alert"]'), /“Singapre” isn’t a country on the list/)
  await set(page, 'input[aria-label="Top countries 1: name"]', 'singapore')
  await click(page, 'Add snapshot', '.snapshot-dialog')
  const igSnapshot = async () => (await card(ig.id)).snapshots?.find((item) => item.capturedAt === '2026-12-26T20:00')
  await until(async () => Boolean(await igSnapshot()))
  assert.deepEqual((await igSnapshot()).breakdowns, { activeTimes: { utcOffset: '+08:00', peaks: [{ days: ['tue', 'wed', 'thu'], from: 3, to: 6 }], levels: { sun: [1240, 1200, 980, 770, 500, 220, 230, 640] } }, topCountries: [{ name: 'Singapore', percent: 24 }], gender: { women: 70, men: 30 } })
  await page.waitForSelector('.breakdown-card')
  assert.match(await text(page, '.account-snapshot-list'), /When followers are most active · GMT\+8\s*Tue, Wed, Thu 3 AM – 6 AM/)
  assert.match(await text(page, '.heatmap'), /Sun\s*1,240\s*1,200\s*980\s*770\s*500\s*220\s*230\s*640/)
  assert.match(await text(page, '.account-snapshot-list'), /Women\s*70%/)

  // TikTok's snapshot view: Overview, Viewers and Followers, like its analytics.
  await page.goto(`${studio.url}/#analytics/accounts/${tt.id}`, { waitUntil: 'networkidle0' })
  await click(page, 'Add snapshot', '.account-snapshots')
  await page.waitForSelector('.snapshot-dialog')
  assert.deepEqual(await page.$$eval('.snapshot-section > h3', (nodes) => nodes.map((node) => node.textContent)), ['Overview', 'Viewers', 'Followers'])
  const ttLegends = await page.$$eval('.card-input > legend', (nodes) => nodes.map((node) => node.textContent))
  assert.deepEqual(ttLegends, ['Traffic sources', 'Search queries', 'Viewer gender', 'Viewer age', 'Viewer locations (countries)', 'When viewers are most active (last 7 days)', 'Follower gender', 'Follower age', 'Follower locations (countries)', 'When followers are most active'])
  const fieldIn = (legend, label) => `.snapshot-section:has(> h3) .snapshot-metrics label:has(> input)`
  void fieldIn
  const setNumber = (label, value) => page.evaluate((name, val) => {
    const box = [...document.querySelectorAll('.snapshot-metrics label')].find((node) => node.firstChild.textContent.trim() === name).querySelector('input')
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(box, val)
    box.dispatchEvent(new Event('input', { bubbles: true }))
  }, label, value)
  await set(page, '.snapshot-dialog input[type="datetime-local"]', '2026-12-26T21:00')
  await setNumber('Post views', '48.2K')
  await setNumber('Est. rewards (USD)', '$12.40')
  await setNumber('Total viewers', '21K')
  await setNumber('Total followers', '3,120')
  await setNumber('Net followers', '-3')
  await page.evaluate(() => {
    const setBox = (box, val) => { Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(box, val); box.dispatchEvent(new Event('input', { bubbles: true })) }
    const field = (name) => [...document.querySelectorAll('.card-input')].find((node) => node.querySelector(':scope > legend').textContent === name)
    const [forYou, search] = field('Traffic sources').querySelectorAll('input')
    setBox(forYou, '82'); setBox(search, '9.5')
    setBox(field('Search queries').querySelector('input[aria-label="Search queries 1: name"]'), 'akihabara japan')
    setBox(field('Search queries').querySelector('input[aria-label="Search queries 1: percent"]'), '6.3')
    setBox(field('Viewer locations (countries)').querySelector('input[aria-label="Viewer locations (countries) 1: name"]'), 'Japn')
  })
  // Peak viewer time, to the quarter hour, and one hourly bar.
  await set(page, 'select[aria-label="Peak 1: from"]', '20:15')
  await set(page, 'select[aria-label="Peak 1: to"]', '21:00')
  await set(page, 'input[aria-label="9 PM bar"]', '100')
  await click(page, 'Add snapshot', '.snapshot-dialog')
  assert.match(await text(page, '.snapshot-dialog [role="alert"]'), /“Japn” isn’t a country on the list/)
  await set(page, 'input[aria-label="Viewer locations (countries) 1: name"]', 'Japan')
  await click(page, 'Add snapshot', '.snapshot-dialog')
  await until(async () => (await card(tt.id)).snapshots?.length === 1)
  const ttSnap = (await card(tt.id)).snapshots[0]
  assert.deepEqual(ttSnap.metrics, { followers: 3120, netFollowers: -3, views: 48200, reach: 21000, rewards: 12.4 })
  assert.deepEqual(ttSnap.breakdowns.trafficSources, { for_you: 82, search: 9.5 })
  assert.deepEqual(ttSnap.breakdowns.searchQueries, [{ name: 'akihabara japan', percent: 6.3 }])
  assert.deepEqual(ttSnap.breakdowns.viewerCountries, [{ name: 'Japan', percent: null }])
  assert.deepEqual(ttSnap.breakdowns.viewerActiveTimes.peaks, [{ from: '20:15', to: '21:00' }])
  assert.equal(ttSnap.breakdowns.viewerActiveTimes.levels[21], 100)
  await page.waitForSelector('.snapshot-view-section')
  assert.deepEqual(await page.$$eval('.snapshot-section-title', (nodes) => nodes.map((node) => node.textContent)), ['Overview', 'Viewers', 'Followers'])
  assert.match(await text(page, '.account-snapshot-list'), /Est\. rewards \(USD\)\s*\$12\.40/)
  assert.match(await text(page, '.account-snapshot-list'), /Net followers\s*−3/)
  assert.match(await text(page, '.account-snapshot-list'), /8:15 PM – 9:00 PM/)
  assert.ok(await page.$('.hour-chart'))

  // Delete: asks first and says what goes; posts stay, unlinked.
  const linked = await studio.fake.sql("select id from studio_cards where data->'publications'->'tiktok'->>'account' = $1", [tt.id])
  assert.ok(linked.rows.length >= 1)
  await manage(page, 'Delete', tt.handle, 'TikTok')
  assert.match(await text(page, '.manage-confirm'), /Its 1 snapshot will be deleted\. 1 linked post will stay, unlinked\. This can’t be undone; archiving keeps the history instead\./)
  await click(page, 'Keep it', '.manage-confirm')
  assert.ok(await card(tt.id))
  await manage(page, 'Delete', tt.handle, 'TikTok')
  await click(page, 'Yes, delete', '.manage-confirm')
  await until(async () => !(await card(tt.id)))
  const reel = await card(linked.rows[0].id)
  assert.equal(reel.publications.tiktok?.account, undefined)
  assert.ok(reel.platforms.includes('tiktok'))
  assert.deepEqual(errors, [])
  await page.close()
})

test('Account Analytics fits a phone: tabs, details and the content list', async () => {
  const page = await browser.newPage()
  await page.setViewport({ width: 390, height: 844, isMobile: true, hasTouch: true })
  await page.goto(`${studio.url}/#analytics/accounts`, { waitUntil: 'networkidle0' })
  await page.waitForSelector('.account-tab')
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth), true)
  const tabHeight = await page.$eval('.account-tab', (node) => node.getBoundingClientRect().height)
  assert.ok(tabHeight >= 44, 'tabs are big enough to tap')
  await openManage(page)
  assert.equal(await page.evaluate(() => document.querySelector('.manage-dialog').getBoundingClientRect().right <= window.innerWidth), true)
  await click(page, 'Add account', '.manage-dialog')
  await page.waitForSelector('.dialog .handle-input input')
  assert.equal(await page.$eval('.dialog .handle-input input', (node) => getComputedStyle(node).fontSize), '16px') // no zoom on focus
  assert.equal(await page.evaluate(() => document.querySelector('.dialog').getBoundingClientRect().right <= window.innerWidth), true)
  await page.close()
})

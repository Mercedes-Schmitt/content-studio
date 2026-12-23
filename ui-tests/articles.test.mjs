// UI test for the Blog Articles page, in Chrome against the local mock studio and an in-memory site repo (never the
// real GitHub repo): drafts and published sections, Read draft, linking articles to ideas, publishing with the facts
// check, scheduling and cancelling, and phone layout.
import test, { after, before } from 'node:test'
import assert from 'node:assert/strict'
import { existsSync } from 'node:fs'
import puppeteer from 'puppeteer-core'
import { startMockStudio } from './mockStudio.mjs'
import { field } from '../server/drafts.mjs'

const CHROME = [process.env.CHROME_PATH, '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome', '/usr/bin/google-chrome', '/usr/bin/google-chrome-stable', '/usr/bin/chromium-browser', '/usr/bin/chromium']
  .find((path) => path && existsSync(path))
const PHONE = { width: 390, height: 844, isMobile: true, hasTouch: true, deviceScaleFactor: 2 }
const LAPTOP = { width: 1280, height: 900 }

let studio
let browser
before(async () => {
  assert.ok(CHROME, 'Google Chrome not found. Install it or set CHROME_PATH.')
  studio = await startMockStudio()
  browser = await puppeteer.launch({ executablePath: CHROME, headless: true, args: ['--no-sandbox'] })
})
after(async () => { await browser?.close(); await studio?.close() })

async function open(viewport, hash = '#articles') {
  const page = await browser.newPage()
  const errors = []
  page.on('pageerror', (error) => errors.push(error.message))
  page.on('console', (message) => { if (message.type() === 'error') errors.push(message.text()) })
  await page.setViewport(viewport)
  await page.goto(`${studio.url}/${hash}`, { waitUntil: 'networkidle0' })
  await page.waitForSelector(hash.startsWith('#planner') ? '.idea-page' : '.drafts-table')
  return { page, errors }
}
const texts = (page, selector) => page.$$eval(selector, (nodes) => nodes.map((node) => node.textContent.trim()))
const click = (page, label, scope = 'body') => page.evaluate((text, within) => {
  const button = [...document.querySelector(within).querySelectorAll('button')].find((item) => item.textContent.trim() === text && !item.disabled)
  if (!button) throw new Error(`No enabled button "${text}"`)
  button.click()
}, label, scope)
const setValue = (page, selector, value) => page.evaluate((sel, val) => {
  const input = document.querySelector(sel)
  Object.getOwnPropertyDescriptor(input.constructor.prototype, 'value').set.call(input, val)
  input.dispatchEvent(new Event('input', { bubbles: true }))
}, selector, value)
const row = (page, slug) => page.evaluate((s) => [...document.querySelectorAll('.drafts-table tbody tr')].find((tr) => tr.textContent.includes(s))?.textContent || '', slug)

test('blog articles: the menu name, the title, drafts then published, Read draft, and linking an article to an idea', async () => {
  const { page, errors } = await open(LAPTOP, '#drafts') // the old address still opens the page
  assert.ok((await texts(page, '#studio-nav .nav-label')).includes('Blog Articles'))
  assert.equal(await page.$eval('.drafts h1', (node) => node.textContent), 'Articles')
  assert.deepEqual((await texts(page, '.drafts-heading')).map((text) => text.replace(/\d+$/, '').trim()), ['Drafts', 'Published'])
  const read = await page.$$eval('.drafts-table:not(.published) a.button', (links) => links.map((a) => [a.textContent, a.href, a.target]))
  assert.deepEqual(read[0], ['Read draft', 'https://drafts-preview.example/stories/bali-on-30-a-day/', '_blank'])
  assert.equal(await page.$eval('.drafts-table.published a.button', (a) => a.href), 'https://actuallyonmymind.com/stories/kyoto-all-nighter/')

  // Link the published Kyoto story to an idea. The dialog lists only article ideas that aren't linked yet.
  await click(page, 'Link idea', '.drafts-table.published')
  await page.waitForSelector('.dialog datalist')
  const options = await page.$$eval('#link-idea-options option', (nodes) => nodes.map((node) => node.value))
  assert.equal(options.length, 1) // only the blog idea: the reel, carousel and video ideas aren't articles
  assert.match(options[0], /^IDEA-\d{3} · Japan rail pass: is it worth it\?$/)
  // Clicking outside the box does nothing; the X closes it without saving.
  await page.mouse.click(5, 5)
  assert.ok(await page.$('.dialog'), 'still open after clicking outside')
  await page.click('.dialog .close')
  await page.waitForFunction(() => !document.querySelector('.dialog'))
  assert.equal(await page.$('.drafts-table.published .drafts-idea-ref'), null)
  // Save without picking says so; picking from the list and saving links it.
  await click(page, 'Link idea', '.drafts-table.published')
  await page.waitForSelector('.dialog input[list]')
  await click(page, 'Save', '.dialog')
  assert.match(await page.$eval('.dialog [role="alert"]', (node) => node.textContent), /Pick an idea from the list/)
  await page.type('.dialog input[list]', options[0])
  await click(page, 'Save', '.dialog')
  await page.waitForFunction(() => !document.querySelector('.dialog'))
  await page.waitForSelector('.drafts-table.published .drafts-idea-ref')
  const ref = options[0].split(' · ')[0]
  assert.deepEqual(await page.$eval('.drafts-table.published .drafts-idea-ref', (a) => [a.textContent, a.getAttribute('href'), a.target]), [ref, '#planner/idea/blog', '_blank'])
  await page.waitForFunction(() => !document.body.textContent.includes('Saving…'))
  // That idea is no longer offered for another article.
  await click(page, 'Link idea', '.drafts-table:not(.published)')
  await page.waitForSelector('.dialog')
  assert.match(await page.$eval('.dialog [role="status"]', (node) => node.textContent), /already linked/)
  assert.equal(await page.$eval('.dialog button[type="submit"]', (node) => node.disabled), true)
  await page.keyboard.press('Escape')
  await page.waitForFunction(() => !document.querySelector('.dialog'))
  // It's saved: still linked after a reload.
  await page.reload({ waitUntil: 'networkidle0' })
  await page.waitForSelector('.drafts-table.published .drafts-idea-ref')
  assert.deepEqual(errors, [])
})

test('the idea page: no separate Blog article line, a Blog link that suggests unlinked published articles, and no shot list when footage isn\'t required', async () => {
  const { page, errors } = await open(LAPTOP, '#planner/idea/blog')
  await page.waitForSelector('.idea-page')
  assert.equal(await page.$('.idea-article'), null)
  // Mark the blog posted so its link can be filled, then pick the published article from the suggestions.
  await page.select('select[aria-label="Blog status"]', 'posted')
  await page.waitForSelector('#blog-article-urls option')
  const offered = await page.$$eval('#blog-article-urls option', (nodes) => nodes.map((node) => [node.value, node.textContent]))
  assert.ok(offered.some(([value]) => value === 'https://actuallyonmymind.com/stories/kyoto-all-nighter/'), JSON.stringify(offered))
  // The link from Blog Articles (earlier test) already filled it in; clear it, which unlinks, then pick it again.
  await setValue(page, 'input[aria-label="Blog link"]', '')
  await setValue(page, 'input[aria-label="Blog link"]', 'https://actuallyonmymind.com/stories/kyoto-all-nighter/')
  // Footage: the shot list shows until footage is "Not required".
  const footage = await page.evaluateHandle(() => [...document.querySelectorAll('.idea-page label')].find((label) => label.firstChild.textContent.trim() === 'Footage status').querySelector('select'))
  assert.ok(await page.evaluate(() => document.body.textContent.includes('Shot list')))
  await footage.select('not-required')
  assert.equal(await page.evaluate(() => document.body.textContent.includes('Shot list')), false)
  await footage.select('filmed')
  assert.ok(await page.evaluate(() => document.body.textContent.includes('Shot list')))
  await footage.select('not-required')
  await page.click('.idea-page button[type="submit"]')
  // Wait until the database has it.
  const stored = async () => (await studio.fake.sql("select data from studio_cards where data->>'id' = 'blog'")).rows[0]?.data
  for (let i = 0; i < 50 && (await stored())?.article !== 'kyoto-all-nighter'; i += 1) await new Promise((resolve) => setTimeout(resolve, 100))
  const card = await stored()
  assert.deepEqual([card.article, card.footage, card.publications.blog.url], ['kyoto-all-nighter', 'not-required', 'https://actuallyonmymind.com/stories/kyoto-all-nighter/'])
  // Saved: the Blog Articles page shows this idea's reference on the Kyoto story.
  await page.goto(`${studio.url}/#articles`, { waitUntil: 'networkidle0' })
  await page.waitForSelector('.drafts-table.published .drafts-idea-ref')
  assert.equal(await page.$eval('.drafts-table.published .drafts-idea-ref', (a) => a.getAttribute('href')), '#planner/idea/blog')
  assert.deepEqual(errors, [])
})

// Runs first, while the ready draft is still a draft (the laptop test publishes it).
test('drafts on a phone: rows become cards, nothing wider than the screen, 16px inputs', async () => {
  const { page, errors } = await open(PHONE)
  assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth))
  assert.equal(await page.$eval('.drafts-table thead', (node) => getComputedStyle(node).display), 'none')
  await click(page, 'Schedule', '.drafts-table')
  await page.waitForSelector('.dialog input[type="datetime-local"]')
  assert.ok(parseFloat(await page.$eval('.dialog input[type="datetime-local"]', (node) => getComputedStyle(node).fontSize)) >= 16)
  assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth))
  await click(page, 'Not now', '.dialog')
  const smallest = await page.$$eval('.drafts *', (nodes) => Math.min(...nodes.filter((n) => n.offsetParent && [...n.childNodes].some((c) => c.nodeType === 3 && c.textContent.trim())).map((n) => parseFloat(getComputedStyle(n).fontSize))))
  assert.ok(smallest >= 12, `smallest text ${smallest}px`)
  assert.deepEqual(errors, [])
})

test('drafts on a laptop: statuses, publish with the facts check, schedule, cancel', async () => {
  const { page, errors } = await open(LAPTOP)
  assert.deepEqual(await texts(page, '.drafts-table:not(.published) .drafts-slug'), ['bali-on-30-a-day', 'where-to-stay-in-singapore'])
  assert.deepEqual(await texts(page, '.drafts-table.published .drafts-slug'), ['kyoto-all-nighter'])
  assert.deepEqual(await texts(page, '.drafts-status'), ['Ready', 'Not ready'])
  assert.match(await row(page, 'where-to-stay'), /1 “To fill” mark left, 1 photo placeholder left/)
  const blockedButtons = await page.evaluate(() => [...document.querySelectorAll('.drafts-table tbody tr')[1].querySelectorAll('.drafts-actions button')].filter((b) => ['Publish now', 'Schedule'].includes(b.textContent)).map((b) => b.disabled))
  assert.deepEqual(blockedButtons, [true, true])

  // Schedule: the facts box is required, then it's scheduled and still a draft.
  await click(page, 'Schedule', '.drafts-table')
  await page.waitForSelector('.dialog input[type="datetime-local"]')
  await setValue(page, '.dialog input[type="datetime-local"]', '2099-01-05T09:30')
  await click(page, 'Schedule', '.dialog')
  assert.match(await page.$eval('.dialog [role="alert"]', (node) => node.textContent), /confirm the facts/)
  await page.click('.drafts-check input')
  await click(page, 'Schedule', '.dialog')
  await page.waitForFunction(() => !document.querySelector('.dialog'))
  assert.match(await page.$eval('.drafts-notice', (node) => node.textContent), /will be published on Jan 5, 2099, 9:30 am/)
  assert.match(await row(page, 'bali'), /Scheduled.*Jan 5, 2099, 9:30 am/)
  assert.equal(field(studio.github.files.get('bali-on-30-a-day.mdx'), 'publishAt'), '2099-01-05T09:30')
  assert.equal(field(studio.github.files.get('bali-on-30-a-day.mdx'), 'draft'), 'true')

  // Cancel the schedule, then publish now (facts were confirmed when it was scheduled, so no box this time).
  await click(page, 'Cancel schedule', '.drafts-table')
  await page.waitForFunction(() => document.querySelector('.drafts-notice')?.textContent.includes('no longer scheduled'))
  assert.equal(field(studio.github.files.get('bali-on-30-a-day.mdx'), 'publishAt'), undefined)
  await click(page, 'Publish now', '.drafts-table')
  await page.waitForSelector('.dialog')
  assert.equal(await page.$('.drafts-check'), null)
  await click(page, 'Publish now', '.dialog')
  await page.waitForFunction(() => !document.querySelector('.dialog'))
  assert.match(await page.$eval('.drafts-notice', (node) => node.textContent), /is published\. The site is rebuilding/)
  assert.equal(await page.$eval('.drafts-notice a', (node) => node.href), 'https://actuallyonmymind.com/stories/bali-on-30-a-day/')
  assert.deepEqual(await texts(page, '.drafts-table:not(.published) .drafts-slug'), ['where-to-stay-in-singapore'])
  assert.deepEqual(await texts(page, '.drafts-table.published .drafts-slug'), ['bali-on-30-a-day', 'kyoto-all-nighter']) // newest first
  assert.equal(field(studio.github.files.get('bali-on-30-a-day.mdx'), 'draft'), 'false')
  assert.deepEqual(studio.github.commits.map((c) => c.message.split(' ')[0]), ['Schedule', 'Unschedule', 'Publish'])
  assert.deepEqual(errors, [])
})

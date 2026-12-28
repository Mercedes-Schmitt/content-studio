// UI test: the Google Search Console link is a banner on the SEO page (opens in a new tab), not a tile on Analytics.
import test, { after, before } from 'node:test'
import assert from 'node:assert/strict'
import { existsSync } from 'node:fs'
import puppeteer from 'puppeteer-core'
import { exampleCards, startMockStudio } from './mockStudio.mjs'
import { cleanCards } from '../server/planner.mjs'

const CHROME = [process.env.CHROME_PATH, '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome', '/usr/bin/google-chrome', '/usr/bin/google-chrome-stable', '/usr/bin/chromium-browser', '/usr/bin/chromium']
  .find((path) => path && existsSync(path))

let studio
let browser
before(async () => {
  assert.ok(CHROME, 'Google Chrome not found. Install it or set CHROME_PATH.')
  studio = await startMockStudio({ cards: cleanCards(exampleCards()) })
  browser = await puppeteer.launch({ executablePath: CHROME, headless: true, args: ['--no-sandbox'] })
})
after(async () => { await browser?.close(); await studio?.close() })

test('Search Console is a banner on SEO and no longer a tile on Analytics; it fits on a phone', async () => {
  const page = await browser.newPage()
  await page.setViewport({ width: 390, height: 844, isMobile: true, hasTouch: true })
  await page.goto(`${studio.url}/#seo`, { waitUntil: 'networkidle0' })
  const banner = await page.waitForSelector('a.tool-banner')
  const info = await banner.evaluate((node) => ({ href: node.href, target: node.target, rel: node.rel, text: node.textContent, right: node.getBoundingClientRect().right }))
  assert.equal(info.href, 'https://search.google.com/search-console')
  assert.equal(info.target, '_blank')
  assert.match(info.rel, /noopener/)
  assert.match(info.text, /Google Search Console.*opens in a new tab/)
  assert.ok(info.right <= 390, 'the banner fits the phone screen')
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth), true)

  await page.goto(`${studio.url}/#analytics`, { waitUntil: 'networkidle0' })
  await page.waitForSelector('.tool-card')
  const tiles = await page.$$eval('.tool-card strong', (nodes) => nodes.map((node) => node.textContent))
  assert.ok(tiles.some((text) => text.startsWith('Umami')))
  assert.ok(!tiles.some((text) => text.includes('Search Console')))
  await page.close()
})

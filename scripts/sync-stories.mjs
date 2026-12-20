// Makes server/generated/stories.json: each published story's title and Quick answers, read from the blog's content
// in the site repo. The Share page uses this snapshot, so run it (deploy does) after publishing a story.
// Only published stories are kept: this file is committed, and the studio's repo is public, so drafts never go in it.
// Where the site repo is: SITE_DIR in .env, else the folder next to this repo (../actuallyonmymind-site), else (while
// the studio still lives inside the site repo) the parent folder.
import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { parseStory } from '../server/share.mjs'

const root = fileURLToPath(new URL('..', import.meta.url))
const out = join(root, 'server/generated/stories.json')
const WRITING = 'apps/blog/src/content/writing'

let siteDir = process.env.SITE_DIR || ''
try {
  for (const line of readFileSync(join(root, '.env'), 'utf8').split('\n')) {
    const match = line.match(/^\s*SITE_DIR\s*=\s*(.*?)\s*$/)
    if (match && !siteDir) siteDir = match[1].replace(/^(['"])(.*)\1$/, '$2')
  }
} catch { /* no .env */ }
const storiesDir = [siteDir, join(root, '..', 'actuallyonmymind-site'), join(root, '..')]
  .filter(Boolean).map((dir) => join(resolve(root, dir), WRITING)).find((dir) => existsSync(dir))
if (!storiesDir) {
  console.warn('Stories snapshot not refreshed: set SITE_DIR in .env to the site repo folder. Keeping the current snapshot.')
  process.exit(0)
}

const names = readdirSync(storiesDir).filter((name) => name.endsWith('.mdx')).sort()
const stories = names.map((name) => parseStory(name.replace(/\.mdx$/, ''), readFileSync(join(storiesDir, name), 'utf8'))).filter((story) => !story.draft)
mkdirSync(join(root, 'server/generated'), { recursive: true })
writeFileSync(out, `${JSON.stringify(stories, null, 2)}\n`)
console.log(`Stories snapshot: ${stories.length} published (drafts left out) -> server/generated/stories.json`)

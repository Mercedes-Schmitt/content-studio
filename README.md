# Content Studio

Mercedes' private web app for planning content for actuallyonmymind.com and mercedesschmitt.com: a dashboard, content
planner, SEO to-dos, Reddit answers to share, analytics shortcuts and the publish log.

It runs on Cloudflare at **content.actuallyonmymind.com**: the built page is served as static files and one small Worker
handles `/api/*`. Nothing depends on a particular computer. It isn't part of either website and isn't deployed with them.

This repo is public: it holds code only. Content, drafts, tokens and keys live in the database, in `.env` (never
committed) and in Cloudflare secrets. The websites are in a separate private repo; the only link is the Share page's
stories snapshot (`npm run stories`), which reads published stories from that repo's folder next to this one (or
`SITE_DIR` in `.env`).

```
npm install
npm run dev        # http://127.0.0.1:5300 (page + API together)
npm test           # fast unit tests
npm run test:integration  # API + website against an in-memory Postgres with the real SQL
npm run check      # all tests, OpenAPI freshness check and build (what CI runs)
npm run deploy     # refresh the stories snapshot, build, and deploy to Cloudflare
```

Everything in `server/` runs in the Worker (and in the Vite dev server through `server/devAdapter.mjs`), so restart
`npm run dev` after changing it; the page hot-reloads.

## Who can use it

Sign in with your Quest email and password. Only accounts listed in the `studio_admins` table get in, and the server
checks that on every request (`server/auth.mjs`), not just the page. Every database call then uses the signed-in
admin's own token, so Supabase's row-level security applies as well.

## Setup (once)

1. `.env` (never committed; see `.env.example`): `VITE_SUPABASE_URL` and `VITE_SUPABASE_ANON_KEY`, the same two values
   Quest uses. The deploy passes them to the Worker, so they aren't in git.
2. In the Supabase SQL editor run `supabase/studio.sql` (tables and rules; then add yourself as admin with the insert at
   the bottom), `supabase/studio-hosting.sql` (the publish log; its last lines set the deploy secret) and
   `supabase/studio-api.sql` (idea references, versions and the external API).
3. Put the same deploy secret in the site repo's `.env` as `STUDIO_LOG_SECRET`. The site deploys use it to add a Publish log entry.
4. Optional, for SEO reports: create a fine-grained GitHub token with read-only **Contents** access to the site repo, then
   `npx wrangler secret put GITHUB_TOKEN`. Without it the SEO page just stops picking up new daily reports.
5. Optional, for publishing from the **Blog Articles** page: create a fine-grained GitHub token for the site repo only, with
   **Contents: Read and write**, then `npx wrangler secret put GITHUB_PUBLISH_TOKEN`. The site repo's
   `.github/workflows/deploy-blog.yml` then deploys the blog whenever a story is published (it needs the
   `CLOUDFLARE_API_TOKEN` and `CLOUDFLARE_ACCOUNT_ID` secrets in the site repo's GitHub settings). Without the token the
   page only lists articles. For **Read draft**, save the site's hidden draft preview address (the "drafts" preview alias
   the deploy workflow uploads) as a secret: `npx wrangler secret put DRAFT_PREVIEW_URL`. It's a secret, not a var in
   `wrangler.jsonc`, because this repo is public and the address should stay unlisted.
6. `npm run deploy`. The first deploy attaches content.actuallyonmymind.com (Cloudflare creates the DNS record).

## Where things live

- **Planner cards** (content ideas and SEO to-dos): Supabase `studio_cards`. A card's hidden `kind` (`content` or `seo`, list
  in `shared/plannerFields.mjs`) decides which page shows it. Supabase's free plan has no automatic backups.
- **Publish log**: Supabase `studio_publish_log`, appended by `scripts/log-publish.mjs` in the site repo at the end of
  `npm run deploy:blog` / `deploy:pro`. Deploy with `-- --note "what went out"`.
- **SEO reports**: the daily run pushes `report.json` and `indexing.json` to a branch of the site repo; the Worker reads them
  from GitHub (cached ten minutes) and merges new ones into the SEO to-dos (`server/seo.mjs`).
- **Share** (Reddit): this week's picks come from `server/generated/stories.json`, a snapshot of the published stories'
  Quick answers (`npm run stories`; deploy refreshes it, so redeploy after publishing a story). What you've answered is
  in `studio_kv`. Reddit blocks unauthenticated searching, so it builds search links instead. No article links.

- **Blog Articles**: every blog story, read live from the site repo on GitHub (`server/drafts.mjs`): drafts first, then
  published. Each can be linked to the idea it came from, saved on the idea as `article` (its file name;
  `shared/articles.mjs`). Publish
  sets `draft: false` and today's date in the story's frontmatter; Schedule writes `publishAt: "YYYY-MM-DDTHH:MM"` (studio
  time) and a cron trigger (every 15 minutes, `server/worker.mjs`) publishes it when due. Each change is a commit to the
  site repo's `main`, and the site's deploy workflow takes it live. Nothing about drafts is stored in this (public) repo.

## External API (ChatGPT and other apps)

`/api/v1/*` lets an outside app read ideas and, after you approve a preview, create and update them. It uses its own
tokens, not your login. How to set it up, create tokens and use it: `docs/api/README.md`; the full specification:
`docs/api/openapi.json`. Code: `server/api/`.

## Code map

- `server/router.mjs`: the API as `Request -> Response`. `server/worker.mjs`: the Worker entry. `wrangler.jsonc`: hosting.
- `server/auth.mjs`: sign-in and admin check. `server/cardStore.mjs`: cards (saves only what changed, with version checks). `server/kv.mjs`: small state.
- `server/drafts.mjs`: the Blog Articles page (GitHub reads and commits, the scheduled publish).
- `server/api/`: the external API. `server/testing/`: test-only helpers (in-memory Supabase and GitHub, schema check).
- `src/pages/`: one file per section. `src/Gate.jsx` and `src/auth.js`: the sign-in screen.
- Fonts and colors come from the brand guide in `docs/brand/`.

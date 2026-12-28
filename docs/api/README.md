# Content Studio API v1

A private API so apps such as ChatGPT (through an MCP connector) can read your content ideas and, with your approval,
create and develop them. Content Studio stays the single source of truth: the API reads and writes the same
`studio_cards` rows the website uses, through the same validation.

- **Base URL:** `https://content.actuallyonmymind.com/api/v1` (local: `http://127.0.0.1:5300/api/v1`)
- **Specification:** [`openapi.json`](openapi.json), generated from the code (`npm run api:docs`). This file is the authority
  on fields, allowed values, limits and responses; this page only explains how to use it.

## Endpoints

| Method | Path | What it does |
|---|---|---|
| GET | `/content-ideas` | List, search and filter ideas (compact summaries, 20 per page, up to 100) |
| GET | `/content-ideas/{id}` | One idea in full; `{id}` is the internal id or the reference (`IDEA-012`) |
| POST | `/content-ideas` | Create one idea, or up to 20 with `{ "ideas": [...] }` (preview, then commit) |
| PATCH | `/content-ideas/{id}` | Change some fields, or append hooks, notes or shots (preview, then commit) |
| GET | `/content-ideas/{id}/analytics` | Performance snapshots per platform, latest first, and whether more can be added |
| POST | `/content-ideas/{id}/analytics` | Record a new snapshot for one platform (preview, then commit) |
| PATCH | `/content-ideas/{id}/analytics/{snapshot_id}` | Correct a snapshot (preview, then commit) |
| POST | `/backlog/rank` | Move one or more ideas to positions in the backlog (preview the new order, then commit) |
| POST | `/analytics/snapshots` | Record several snapshots across ideas at once (one preview and approval, all or nothing) |
| GET | `/content-metadata` | Allowed values, limits, your series and the destinations you've used |
| GET | `/accounts` | Your social media accounts (Instagram, TikTok, YouTube); filter by `platform`, `status` |
| POST | `/accounts` | Add an account (preview, then commit); the first on a platform can take over its existing publications |
| GET | `/accounts/{id}` | One account, with every publication linked to it |
| PATCH | `/accounts/{id}` | Edit the handle, display name or profile link, or archive/restore (preview, then commit) |
| GET | `/accounts/{id}/snapshots` | An account's analytics snapshots (latest first) and which metrics its platform has |
| POST | `/accounts/{id}/snapshots` | Record an account snapshot (preview, then commit) |
| PATCH | `/accounts/{id}/snapshots/{snapshot_id}` | Correct an account snapshot (preview, then commit) |
| GET | `/blog-articles` | Blog stories (draft, scheduled, published) with dates, what blocks a draft and the linked idea |
| POST | `/series` | Create a series, or get the existing one with that name (preview, then commit) |

Not supported, on purpose: deleting ideas or analytics snapshots, renaming or deleting series (do those on the website), publishing to social
media, SEO to-dos and anything else in the studio.

## Authentication

Every request sends an integration token: `Authorization: Bearer csk_...`. Tokens are separate from your Quest login,
belong to your studio admin account, and are either **read** (GET only) or **write** (GET plus preview/commit). The
database stores only a SHA-256 hash; the token itself is shown once, when it's created. Every request is checked:
the token exists, isn't revoked or expired, its account is still a studio admin, and it's under 120 requests a minute.

### Create, rotate and revoke tokens

Run these in the Supabase SQL editor (they can't be called through the API). Copy the token straight into the app that
needs it; don't save it anywhere else.

```sql
-- New token: account email, a name for the app, 'read' or 'write', days until it expires (0 = never).
select * from public.studio_api_create_credential('your-quest-email@example.com', 'ChatGPT', 'write', 90);

-- See your tokens (only the last 4 characters are kept, for recognising them).
select id, name, scope, token_hint, created_at, expires_at, revoked_at, last_used_at from public.studio_api_credentials order by created_at desc;

-- Replace a token: returns a new one; the old one stops working after the grace period in minutes (0 = now).
select * from public.studio_api_rotate_credential('<credential id>', 90, 10);

-- Stop a token immediately.
select public.studio_api_revoke_credential('<credential id>');
```

## Preview and commit (every write)

Nothing is written until you've approved it. Each write is sent twice:

1. **Preview:** send the request with `"mode": "preview"` (or no mode). Nothing changes. The reply shows exactly what
   would happen (each proposed idea, or each field change with its current and proposed value, marked
   `replaces_creative_content` when existing writing would be replaced), any likely duplicates, and a `preview_token`
   that lasts 15 minutes.
2. **The app shows you the preview and asks.** A token or a preview_token is never approval by itself.
3. **Commit:** only after you approve, the app sends **the same request** with `"mode": "commit"`, the `preview_token`
   and `"user_approved": true`. Creates also need an `Idempotency-Key` header. To accept only part of a preview, add
   `"exclude": ["<change_id>", ...]` with ids from the preview.

A commit is refused if anything differs from the preview, the preview expired or came from another token, or the idea
changed in the meantime (409: get it again and preview again).

```http
POST /api/v1/content-ideas
Authorization: Bearer csk_...
Content-Type: application/json

{ "title": "What's in my bag: Japan edition", "destination": "Japan", "platforms": ["ig-reel"], "footage_status": "not-filmed", "mode": "preview" }
```

```http
POST /api/v1/content-ideas
Authorization: Bearer csk_...
Idempotency-Key: 6f1c2b7e-japan-bag
Content-Type: application/json

{ "title": "What's in my bag: Japan edition", "destination": "Japan", "platforms": ["ig-reel"], "footage_status": "not-filmed",
  "mode": "commit", "preview_token": "<from the preview>", "user_approved": true }
```

## Working on an idea over several conversations

- Find it: `GET /content-ideas?q=nikko` or `GET /content-ideas/IDEA-042`. Lists return summaries with `has_caption`,
  `has_script`, etc.; get one idea (or only some fields, `?fields=caption,script`) when you need the full text.
- Change it: `PATCH /content-ideas/IDEA-042` with `expected_version` (from the GET) and only the fields that change.
  A field at the top level replaces its value (`null` clears it). `"append": { "hooks": [...], "notes": "...",
  "shot_list": [...] }` adds without replacing; anything already there is skipped, so a retry never adds it twice.
- `preferred_hook` must be one of the idea's hooks (existing or added in the same update).
- Setting `target_post_date` is only a plan: it never marks the idea scheduled or posts anything.
- Platforms: an idea can be for none, one or several, as `"platforms": ["tiktok", "blog"]`. It's still one idea (one
  phase, post date, caption, script and shot list) and is listed once. Add one without touching the others with
  `"append": { "platforms": ["blog"] }`; send `"platforms": [...]` to replace the list, or `null` to clear it.
  `GET /content-ideas?platform=blog` finds every idea that's for the blog, whatever else it's for.
- The older single `"platform": "tiktok"` is still accepted (deprecated): on a create it means `"platforms":
  ["tiktok"]`, on an update it adds that platform. It never removes one. Reads only return `platforms`.
- Publishing per platform: each platform an idea is for has its own `status` (`not-posted`, `scheduled`, `posted`),
  `published_date` and optional `url`, under `publishing.publications`. Update only what changed, one platform at a
  time: `"publications": [{ "platform": "tiktok", "status": "posted", "published_date": "2026-12-20" }]`. Platforms
  not listed are left alone, and so are fields left out. `posted` with no date uses today; dates can't be in the
  future. `publishing.publication_status` shows the idea as a whole: `posted`, `partially-posted`, `scheduled` or
  `not-posted` (filter with `?publication_status=`). `publishing.blog_article` is the blog article linked to the idea on
  the website's Blog Articles page (`slug` and `url`), or null; it's read-only through the API. Each platform is its own change in the preview
  (`publications.tiktok`), so it can be excluded on its own.
- The `posted` phase follows the platforms: it's set when every platform is posted and cleared when one isn't. Sending
  `"phase": "posted"` (as older integrations do) marks every platform posted, today unless it already has a date.
- `date_verified: false` marks a published date carried over from the target post date when per-platform publishing
  was introduced (single-platform Posted ideas only). Send the date again to confirm it. Ideas that were Posted on
  several platforms were not given dates.
- Blog posts: platform `blog`. They go through the same phases (concept, script, production, scheduled, posted) and take the
  same fields. On an idea only for the blog, `caption` holds the article draft and `script` the article outline (the
  website shows them as "Article draft" and "Article outline"; `field_labels` in `GET /content-metadata` says so too).
- Analytics: snapshots of a post's numbers, per platform, kept as history. Only for a platform marked `posted` with a
  `published_date` (otherwise 409 `analytics_not_allowed`, with the reason). Send `captured_at` (when the numbers were
  read; for a screenshot, when it was taken) as studio time `2026-12-20T14:30` or a timestamp with `Z`/offset; it can't
  be before the published date or in the future. `created_at` is when it was entered. Every metric is optional and a
  metric left out is unknown (`null`), never zero. `calculated` has engagement, save, share and follower rates (per
  view) and average % watched, each with its formula and denominator, or `null` with the reason. The same capture time
  twice, or the same numbers twice on one day, is 409 `duplicate_snapshot`; committing a snapshot needs an
  `Idempotency-Key`, and a retry returns the first result. Snapshots are cumulative readings: compare them over time,
  never add them up. Recording analytics never changes the idea's other fields and doesn't need `expected_version`.
- Publishing changes that would leave analytics invalid (unposting a platform, a published date after its earliest
  snapshot, removing the platform) are refused with 409 `analytics_conflict`. Delete the snapshots on the website first.
- Per-post details (Dec 27): each publication can have `published_time` (HH:MM, studio time; post ages then come in
  hours, `post_age_hours`) and, for `ig-reel`, `distribution` (`regular`, `trial-only`, `trial-shared`). Ideas can have
  `production_hours`. Instagram snapshots can have `scope` (`instagram` or `facebook-instagram`); never compare snapshots
  with different scopes. New optional metrics: `retention_3s_percent`, `completion_rate_percent`, `link_clicks`. New
  calculated rates: `engagement_rate_by_reach` and `utility_actions_per_1000`; each rate now has `value` and `unit`
  (`percent` or `per_1000_views`), and `value_percent` stays for percentages.
- Accounts (Dec 28): each Instagram, TikTok or YouTube publication can be linked to the account it goes out on with
  `publications[].account_id` (an id from `GET /accounts`; Instagram accounts cover `ig-reel` and `ig-post`, YouTube
  covers `yt-short` and `yt-long`; the blog has none). Full ideas return `account_id` and `account_handle` per
  publication. A platform added to an idea is linked on its own when exactly one active account fits; with several,
  previews warn `account_needed` and you pick one. Existing publications are only linked with approval: per idea, or
  all at once when adding the first account on a platform (`link_existing_publications: true`; the preview lists each
  link). Handles are unique per platform, ignoring case (409 `duplicate_account`). Links use the account id, so a
  handle change keeps them. Archived accounts keep their history but can't be picked. Filter ideas with
  `GET /content-ideas?account_id=...`. Needs `supabase/studio-accounts.sql` run once.
- Account analytics (Dec 28): `POST /accounts/{id}/snapshots` with `captured_at` (when the numbers were read),
  `period_start`/`period_end` (the reporting period, e.g. the app's last 7 days; needed for anything but `followers`),
  `source` and `metrics`. `followers` is the total as of the capture time; the others (`followers_gained`,
  `followers_lost`, `views`, `accounts_reached`, `profile_visits`, `likes`, `comments`, `shares`, `saves`,
  `watch_time_seconds`, `returning_viewers`, `external_link_clicks`) cover the period. Each platform has its own set
  (`available_metrics` in the GET). Unknown stays null, never 0. Snapshots are kept as history; a correction (PATCH)
  keeps the same id. Same capture time twice is 409 `duplicate_snapshot`. Never add snapshots up: periods can overlap.
  `breakdowns` holds the audience and content cards each platform shows (`available_breakdowns` in the GET):
  `active_times` (rows of `days` with their busiest `hours`, each day in one row), `top_countries` and `top_cities`
  (`[{ name, percent }]`, real places only; cities as "City, Country"), `top_languages`, `age_ranges` and `gender`
  (percent per option), `views_by_content_type` (percent per content type), and on Instagram
  `interactions_by_content_type` (counts: `{ "reels": { "likes": 1200, "comments": 40 } }`). Instagram's likes,
  comments, shares, reposts and replies go there, not in `metrics`.
- Blog articles (Dec 28): `GET /blog-articles` lists every story in the site repo, unpublished first, with `status`
  (`draft`, `scheduled`, `published`), `date`, `publish_at` (scheduled time, studio time), `needs_fact_check`, `ready`,
  `blocking` (what still stops a draft), `url` once live, and `linked_idea`. Filter with `?status=draft,scheduled`.
  Read-only: publishing and scheduling stay on the website. The hidden draft preview address is never returned.
- Backlog ranking: `POST /backlog/rank` with `{ "moves": [{ "idea": "IDEA-012", "position": 1 }, ...] }` puts each idea at
  an exact position (1 = top) in the active backlog: ideas not yet posted on all their platforms. Fully posted ideas
  aren't ranked (their `rank` is null) and can't be moved. Other ideas keep their relative order and shift around the
  moved ones. The preview returns the whole new order; a commit after someone else reordered is refused with 409
  `version_conflict` (preview again). Only `rank` changes.
- Batches: `POST /analytics/snapshots` with `{ "snapshots": [{ "idea": "IDEA-012", "platform": "tiktok", "captured_at":
  "2026-12-20T14:30", "metrics": { "views": 1200 } }, ...] }` records up to 50 snapshots, for any ideas and platforms, in
  one preview and one approval. Each entry is checked like a single snapshot, in order (so two entries can't record the
  same moment). All or nothing: any problem refuses the whole batch, listed by entry (`snapshots[2].captured_at`);
  fix or `exclude` those entries (by `change_id`) and preview again. Commit needs an Idempotency-Key; a retry replays.
- Incremental sync: `GET /content-ideas?updated_since=2026-12-20T10:00:00Z&sort=updated&order=asc`.

## Duplicates and retries

- A create whose title and destination match an existing idea (ignoring case and spacing; platforms don't count) is
  listed under `possible_duplicates` in the preview and refused at commit (409) unless that idea has
  `"allow_duplicate": true` or is excluded. To make an existing idea cover another platform, add the platform to it
  instead (`append.platforms`).
- `Idempotency-Key` (required to commit a create or series, optional for updates): repeating a request with the same key
  and body returns the first result (`"replayed": true`) instead of writing again; the same key with a different body
  is a 409.

## Errors

Always JSON: `{ "error": { "code": "...", "message": "...", "details": [{ "field", "code", "message" }] } }`.
400 invalid request, 401 bad credential, 403 read-only token, 404 no such idea, 409 duplicate / version / idempotency
conflict, 413 too large (256 KB), 429 rate limit, 500 server error, 503 not set up.

## Setup and deployment

1. **Database:** run `supabase/studio-api.sql` once in the Supabase SQL editor (after `studio.sql`). It keeps every
   existing card, gives existing ideas references in the order they were created, and adds the API's tables and
   functions. Until it's run, the website keeps working as before and the API answers 503.
2. **Preview secret:** a long random string (32+ characters) that signs previews. It's a Worker secret, never in git:
   `npx wrangler secret put STUDIO_API_PREVIEW_SECRET` (and the same line in `.env` for local dev).
   Generate one with `openssl rand -base64 48`.
3. **Deploy:** `npm run deploy`. Then create a token (above) and give it to the app.
4. **Several platforms per idea (December 2026):** after deploying that change, run `supabase/studio-platforms.sql`
   once. It only updates the duplicate check; existing platforms carry over without changing any idea.

No service-role key is used: the Worker calls only the `studio_api_*` database functions with the public key and the
integration token, and those functions do the checking.

## Testing

```
npm test                  # fast unit tests (no database)
npm run test:integration  # the API and website against a throwaway in-memory Postgres loaded with the real SQL files
npm run check             # everything, the OpenAPI freshness check, and the production build
```

The integration tests use PGlite (Postgres in memory) set up like Supabase, so they never touch your real data. To try
the API by hand locally: `npm run dev`, create a token in your Supabase project as above, then
`curl -H "Authorization: Bearer csk_..." http://127.0.0.1:5300/api/v1/content-ideas`. Note that local dev uses your
real Supabase project, so anything you commit there is real.

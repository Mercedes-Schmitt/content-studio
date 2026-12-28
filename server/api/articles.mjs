// Blog articles for the API (GET /api/v1/blog-articles): every story in the site repo, the same list as the Blog
// Articles and Drafts pages, with its status, dates, what still blocks a draft and the idea it's linked to.
// Read-only. The hidden preview site's address is never included.
import { articleUrl } from '../../shared/articles.mjs'
import { ApiError } from './fields.mjs'

export const ARTICLE_STATUSES = ['draft', 'scheduled', 'published']

/** draft (not published, no publish time), scheduled (has a publish time) or published. */
export const articleStatus = (story) => (!story.draft ? 'published' : story.publishAt ? 'scheduled' : 'draft')

/** The query: an optional status (comma-separated). Anything else is refused. */
export function parseArticleQuery(params) {
  const details = []
  for (const key of params.keys()) if (key !== 'status') details.push({ field: key, code: 'unknown_parameter', message: 'Unknown parameter.' })
  const raw = params.get('status')
  const statuses = raw === null ? null : raw.split(',').map((value) => value.trim()).filter(Boolean)
  if (statuses && (!statuses.length || statuses.some((value) => !ARTICLE_STATUSES.includes(value)))) {
    details.push({ field: 'status', code: 'invalid_value', message: `Use one or more of: ${ARTICLE_STATUSES.join(', ')}.` })
  }
  if (details.length) throw new ApiError(400, 'invalid_request', 'Some parameters aren’t valid.', details)
  return { statuses }
}

/**
 * The API's view of the stories, unpublished first (oldest date first), then published (newest first).
 * stories: from listStories (drafts.mjs); ideas: the idea rows ({ card, ref }).
 */
export function articlesOut(stories, ideas, { statuses = null } = {}) {
  const byDate = (a, b) => (a.date || '').localeCompare(b.date || '') || a.slug.localeCompare(b.slug)
  const ordered = [...stories.filter((story) => story.draft).sort(byDate), ...stories.filter((story) => !story.draft).sort((a, b) => byDate(b, a))]
  return ordered
    .filter((story) => !statuses || statuses.includes(articleStatus(story)))
    .map((story) => {
      const idea = ideas.find((row) => row.card.article === story.slug)
      const published = !story.draft
      return {
        slug: story.slug,
        title: story.title || null,
        status: articleStatus(story),
        url: published ? articleUrl(story.slug) : null,
        date: story.date || null,
        publish_at: published ? null : story.publishAt || null,
        needs_fact_check: published ? false : story.needsVerification,
        ready: published ? true : story.ready,
        blocking: published ? [] : story.problems,
        linked_idea: idea ? { id: idea.card.id, ref: idea.ref, title: idea.card.title } : null,
      }
    })
}

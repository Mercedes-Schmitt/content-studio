import { publicationOf } from './publishing.mjs'

// Linking blog articles to planner ideas (the Blog Articles page). The link lives on the idea as `article`: the
// story's file name in the site repo. One article per idea and one idea per article.

/**
 * The idea cards to save so that `slug` is linked to the idea `ideaId` (or to none, with ''). The article's previous
 * idea is unlinked, and the new idea's previous article (if any) is replaced.
 */
export function relink(ideas, slug, ideaId, { published = false } = {}) {
  const changed = []
  for (const idea of ideas) {
    const linkedHere = idea.article === slug
    if (idea.id === ideaId && !linkedHere) changed.push(withBlogUrl({ ...idea, article: slug }, published ? articleUrl(slug) : ''))
    else if (idea.id !== ideaId && linkedHere) changed.push({ ...idea, article: '' })
  }
  return changed
}

export const BLOG_SITE = 'https://actuallyonmymind.com'
/** Where an article is (or will be, once published) on the blog. */
export const articleUrl = (slug) => `${BLOG_SITE}/stories/${slug}/`

/** An idea that can become a blog article: the Written article content type, or the Blog platform. */
export const isArticleIdea = (idea) => (idea.types || []).includes('article') || (idea.platforms || []).includes('blog')

/** How an idea is shown in the Link idea list: "IDEA-012 · Title". */
export const choiceLabel = (idea) => `${idea.ref || 'New idea'} · ${idea.title || 'Untitled idea'}`

/** The ideas the Link idea list offers: article ideas not linked to any article yet, by reference. */
export const linkChoices = (ideas) => ideas
  .filter((idea) => idea.kind === 'content' && isArticleIdea(idea) && !idea.article)
  .sort((a, b) => (!a.ref - !b.ref) || (a.ref || '').localeCompare(b.ref || '', undefined, { numeric: true }) || (a.title || '').localeCompare(b.title || ''))

/** The choice typed or picked in the search box: its exact label, or just its reference (any case). */
export function findChoice(choices, typed) {
  const text = String(typed || '').trim().toLowerCase()
  if (!text) return undefined
  return choices.find((idea) => choiceLabel(idea).toLowerCase() === text) || choices.find((idea) => idea.ref && idea.ref.toLowerCase() === text)
}

/** The article file name in a blog address ("https://actuallyonmymind.com/stories/kyoto/"), or ''. */
export function slugFromUrl(url) {
  const match = String(url || '').trim().match(/^https?:\/\/(?:www\.)?actuallyonmymind\.com\/stories\/([a-z0-9]+(?:-[a-z0-9]+)*)\/?(?:[?#].*)?$/i)
  return match ? match[1].toLowerCase() : ''
}

/**
 * The published articles an idea's Blog link can offer: those no other idea is linked to (this idea's own article
 * stays in the list). published: [{ slug, title }].
 */
export const urlChoices = (published, cards, ideaId) => published.filter((story) => !cards.some((card) => card.id !== ideaId && card.article === story.slug))

/**
 * What an idea's article link becomes when its Blog link changes from `before` to `after`: the article at the new
 * address if it's one of the offered ones, nothing if the old address was the linked article's, otherwise unchanged.
 */
export function articleAfterUrl(current, before, after, offered) {
  const slug = slugFromUrl(after)
  if (slug && offered.some((story) => story.slug === slug)) return slug
  if (current && slugFromUrl(before) === current) return ''
  return current || ''
}

// A published article's address also goes into the idea's Blog link, if the idea is for the blog and has none yet.
function withBlogUrl(idea, url) {
  if (!url || !(idea.platforms || []).includes('blog') || publicationOf(idea, 'blog').url) return idea
  return { ...idea, publications: { ...(idea.publications || {}), blog: { ...publicationOf(idea, 'blog'), url } } }
}

/** The idea an article is linked to, or undefined. */
export const ideaFor = (ideas, slug) => ideas.find((idea) => idea.article === slug)

// Linking blog articles to planner ideas (the Blog Articles page). The link lives on the idea as `article`: the
// story's file name in the site repo. One article per idea and one idea per article.

/**
 * The idea cards to save so that `slug` is linked to the idea `ideaId` (or to none, with ''). The article's previous
 * idea is unlinked, and the new idea's previous article (if any) is replaced.
 */
export function relink(ideas, slug, ideaId) {
  const changed = []
  for (const idea of ideas) {
    const linkedHere = idea.article === slug
    if (idea.id === ideaId && !linkedHere) changed.push({ ...idea, article: slug })
    else if (idea.id !== ideaId && linkedHere) changed.push({ ...idea, article: '' })
  }
  return changed
}

export const BLOG_SITE = 'https://actuallyonmymind.com'
/** Where an article is (or will be, once published) on the blog. */
export const articleUrl = (slug) => `${BLOG_SITE}/stories/${slug}/`

/** The idea an article is linked to, or undefined. */
export const ideaFor = (ideas, slug) => ideas.find((idea) => idea.article === slug)

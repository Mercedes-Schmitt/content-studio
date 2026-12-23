import { useEffect, useState } from 'react'

// The blog's published articles ([{ slug, title }]), from the same list as the Blog Articles page. Fetched once and
// kept for five minutes, so opening ideas doesn't ask GitHub every time. Empty until loaded, or if it can't load.
const KEEP_MS = 5 * 60 * 1000
let cached = null // { at, promise }

function loadPublished() {
  if (!cached || Date.now() - cached.at > KEEP_MS) {
    const promise = fetch('/api/drafts')
      .then((response) => (response.ok ? response.json() : { published: [] }))
      .then((body) => (body.published || []).map((story) => ({ slug: story.slug, title: story.title || story.slug })))
      .catch(() => [])
    cached = { at: Date.now(), promise }
  }
  return cached.promise
}

/** Published articles, loaded only when wanted (an idea for the blog). */
export function usePublishedArticles(wanted) {
  const [list, setList] = useState([])
  useEffect(() => {
    if (!wanted) return undefined
    let live = true
    loadPublished().then((value) => { if (live) setList(value) })
    return () => { live = false }
  }, [wanted])
  return list
}

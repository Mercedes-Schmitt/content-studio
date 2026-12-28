// The Content Planner's fields, shared by the server (which checks every save) and the page (which shows them).

// The hidden category on every card. It decides which page shows the card: Content Planner (content) or SEO (seo).
// It's stored on the card as "kind". Add a new category here and teach the server's cleanCards what it carries.
export const CATEGORIES = [
  { id: 'content', label: 'Content' },
  { id: 'seo', label: 'SEO' },
  // Not shown on a page of its own: each series you create is one of these cards, and ideas point to it by id, so
  // renaming a series renames it on every idea at once.
  { id: 'series', label: 'Series' },
  // A social media account (Account Analytics): publications point to it by id. See shared/accounts.mjs.
  { id: 'account', label: 'Account' },
]

// Where an idea is in its life. "Scheduled" means it's made and booked to post; "Posted" means it's out. Either way
// there's nothing left to do (see DONE_PHASES).
export const PHASES = [
  { id: 'concept', label: 'Concept' },
  { id: 'script', label: 'Script writing' },
  { id: 'production', label: 'Production' },
  { id: 'scheduled', label: 'Scheduled' },
  { id: 'posted', label: 'Posted' },
]
// The phases with nothing left to do: they don't count as open, or in To film / To edit.
export const DONE_PHASES = ['scheduled', 'posted']
export const isDonePhase = (phase) => DONE_PHASES.includes(phase)

export const PRIORITIES = [
  { id: 'high', label: 'High' },
  { id: 'medium', label: 'Medium' },
  { id: 'low', label: 'Low' },
]

// Type of content: pick any number. Each has its own colour (see .type-* in styles.css).
export const TYPES = [
  { id: 'photo', label: 'Photo(s) / carousel' },
  { id: 'voiceover', label: 'Voice over' },
  { id: 'music-edit', label: 'Music edit' },
  { id: 'ugc', label: 'UGC' },
  { id: 'effortless', label: 'Effortless edit' },
  { id: 'trial-reel', label: 'Trial reel' },
  { id: 'sponsored', label: 'Sponsored content' },
  { id: 'article', label: 'Written article' },
]

// An idea can be for any number of platforms (stored as card.platforms, in this order). It still has one phase, post
// date, script, caption and shot list. Logo shapes from Simple Icons 16.36.0 (CC0 1.0, simpleicons.org), drawn in each brand's colour.
// Blog has no brand, so its icon is a plain page with lines of text (drawn here; evenodd cuts the lines out).
const ICONS = {
  tiktok: { color: '#000000', path: 'M12.525.02c1.31-.02 2.61-.01 3.91-.02.08 1.53.63 3.09 1.75 4.17 1.12 1.11 2.7 1.62 4.24 1.79v4.03c-1.44-.05-2.89-.35-4.2-.97-.57-.26-1.1-.59-1.62-.93-.01 2.92.01 5.84-.02 8.75-.08 1.4-.54 2.79-1.35 3.94-1.31 1.92-3.58 3.17-5.91 3.21-1.43.08-2.86-.31-4.08-1.03-2.02-1.19-3.44-3.37-3.65-5.71-.02-.5-.03-1-.01-1.49.18-1.9 1.12-3.72 2.58-4.96 1.66-1.44 3.98-2.13 6.15-1.72.02 1.48-.04 2.96-.04 4.44-.99-.32-2.15-.23-3.02.37-.63.41-1.11 1.04-1.36 1.75-.21.51-.15 1.07-.14 1.61.24 1.64 1.82 3.02 3.5 2.87 1.12-.01 2.19-.66 2.77-1.61.19-.33.4-.67.41-1.06.1-1.79.06-3.57.07-5.36.01-4.03-.01-8.05.02-12.07z' },
  instagram: { color: '#E1306C', path: 'M7.0301.084c-1.2768.0602-2.1487.264-2.911.5634-.7888.3075-1.4575.72-2.1228 1.3877-.6652.6677-1.075 1.3368-1.3802 2.127-.2954.7638-.4956 1.6365-.552 2.914-.0564 1.2775-.0689 1.6882-.0626 4.947.0062 3.2586.0206 3.6671.0825 4.9473.061 1.2765.264 2.1482.5635 2.9107.308.7889.72 1.4573 1.388 2.1228.6679.6655 1.3365 1.0743 2.1285 1.38.7632.295 1.6361.4961 2.9134.552 1.2773.056 1.6884.069 4.9462.0627 3.2578-.0062 3.668-.0207 4.9478-.0814 1.28-.0607 2.147-.2652 2.9098-.5633.7889-.3086 1.4578-.72 2.1228-1.3881.665-.6682 1.0745-1.3378 1.3795-2.1284.2957-.7632.4966-1.636.552-2.9124.056-1.2809.0692-1.6898.063-4.948-.0063-3.2583-.021-3.6668-.0817-4.9465-.0607-1.2797-.264-2.1487-.5633-2.9117-.3084-.7889-.72-1.4568-1.3876-2.1228C21.2982 1.33 20.628.9208 19.8378.6165 19.074.321 18.2017.1197 16.9244.0645 15.6471.0093 15.236-.005 11.977.0014 8.718.0076 8.31.0215 7.0301.0839m.1402 21.6932c-1.17-.0509-1.8053-.2453-2.2287-.408-.5606-.216-.96-.4771-1.3819-.895-.422-.4178-.6811-.8186-.9-1.378-.1644-.4234-.3624-1.058-.4171-2.228-.0595-1.2645-.072-1.6442-.079-4.848-.007-3.2037.0053-3.583.0607-4.848.05-1.169.2456-1.805.408-2.2282.216-.5613.4762-.96.895-1.3816.4188-.4217.8184-.6814 1.3783-.9003.423-.1651 1.0575-.3614 2.227-.4171 1.2655-.06 1.6447-.072 4.848-.079 3.2033-.007 3.5835.005 4.8495.0608 1.169.0508 1.8053.2445 2.228.408.5608.216.96.4754 1.3816.895.4217.4194.6816.8176.9005 1.3787.1653.4217.3617 1.056.4169 2.2263.0602 1.2655.0739 1.645.0796 4.848.0058 3.203-.0055 3.5834-.061 4.848-.051 1.17-.245 1.8055-.408 2.2294-.216.5604-.4763.96-.8954 1.3814-.419.4215-.8181.6811-1.3783.9-.4224.1649-1.0577.3617-2.2262.4174-1.2656.0595-1.6448.072-4.8493.079-3.2045.007-3.5825-.006-4.848-.0608M16.953 5.5864A1.44 1.44 0 1 0 18.39 4.144a1.44 1.44 0 0 0-1.437 1.4424M5.8385 12.012c.0067 3.4032 2.7706 6.1557 6.173 6.1493 3.4026-.0065 6.157-2.7701 6.1506-6.1733-.0065-3.4032-2.771-6.1565-6.174-6.1498-3.403.0067-6.156 2.771-6.1496 6.1738M8 12.0077a4 4 0 1 1 4.008 3.9921A3.9996 3.9996 0 0 1 8 12.0077' },
  youtube: { color: '#E00000', path: 'M23.498 6.186a3.016 3.016 0 0 0-2.122-2.136C19.505 3.545 12 3.545 12 3.545s-7.505 0-9.377.505A3.017 3.017 0 0 0 .502 6.186C0 8.07 0 12 0 12s0 3.93.502 5.814a3.016 3.016 0 0 0 2.122 2.136c1.871.505 9.376.505 9.376.505s7.505 0 9.377-.505a3.015 3.015 0 0 0 2.122-2.136C24 15.93 24 12 24 12s0-3.93-.502-5.814zM9.545 15.568V8.432L15.818 12l-6.273 3.568z' },
  youtubeshorts: { color: '#E00000', path: 'm18.931 9.99-1.441-.601 1.717-.913a4.48 4.48 0 0 0 1.874-6.078 4.506 4.506 0 0 0-6.09-1.874L4.792 5.929a4.504 4.504 0 0 0-2.402 4.193 4.521 4.521 0 0 0 2.666 3.904c.036.012 1.442.6 1.442.6l-1.706.901a4.51 4.51 0 0 0-2.369 3.967A4.528 4.528 0 0 0 6.93 24c.725 0 1.437-.174 2.08-.508l10.21-5.406a4.494 4.494 0 0 0 2.39-4.192 4.525 4.525 0 0 0-2.678-3.904ZM9.597 15.19V8.824l6.007 3.184z' },
  blog: { color: '#1F6F5C', fillRule: 'evenodd', path: 'M5 2h10l5 5v14a1 1 0 0 1-1 1H5a1 1 0 0 1-1-1V3a1 1 0 0 1 1-1zM7 10.5h10V12H7zM7 14h10v1.5H7zM7 17.5h7V19H7z' },
}

export const PLATFORMS = [
  { id: 'tiktok', label: 'TikTok', icon: ICONS.tiktok },
  { id: 'ig-reel', label: 'Instagram Reel', icon: ICONS.instagram },
  { id: 'ig-post', label: 'Instagram Post', icon: ICONS.instagram },
  { id: 'yt-short', label: 'YouTube Short', icon: ICONS.youtubeshorts },
  { id: 'yt-long', label: 'YouTube (long)', icon: ICONS.youtube },
  { id: 'blog', label: 'Blog', icon: ICONS.blog },
]

// The caption and script fields hold the written part of an idea. For a blog post that's the article itself, so
// the website names them for what they hold; the stored fields (and the API's names) stay caption and script.
const WRITING_LABELS = {
  default: { caption: 'Caption', script: 'Script' },
  blog: { caption: 'Article draft', script: 'Article outline' },
}
/**
 * The label for the caption or script field on an idea for these platforms (a list, or one id). An idea that's only
 * for the blog gets the blog's names (['blog'], 'script' → 'Article outline'); any other mix keeps Caption and Script.
 */
export function writingLabel(platforms, field) {
  const list = [].concat(platforms || []).filter(Boolean)
  return (list.length === 1 && WRITING_LABELS[list[0]] ? WRITING_LABELS[list[0]] : WRITING_LABELS.default)[field]
}
/** Every platform whose caption and script go by other names, for the API's metadata. */
export const writingLabels = () => Object.fromEntries(Object.entries(WRITING_LABELS).filter(([id]) => id !== 'default'))

// Optional extras on a content idea. Every one can be left blank, so older ideas stay valid as they are.
export const PILLARS = [
  { id: 'educational', label: 'Educational' },
  { id: 'inspirational', label: 'Inspirational' },
  { id: 'storytelling', label: 'Storytelling' },
  { id: 'humor', label: 'Humor' },
  { id: 'practical', label: 'Practical travel' },
  { id: 'lifestyle', label: 'Lifestyle' },
]

export const FOOTAGE = [
  { id: 'not-filmed', label: 'Not filmed' },
  { id: 'partial', label: 'Partially filmed' },
  { id: 'filmed', label: 'Filmed' },
  { id: 'not-required', label: 'Not required' },
]

export const EFFORTS = [
  { id: 'low', label: 'Low' },
  { id: 'medium', label: 'Medium' },
  { id: 'high', label: 'High' },
]

// Longest allowed text for each content idea field. caption is as long as script because a blog idea keeps its
// article draft there. The server's save check and the API both use these.
export const LIMITS = {
  title: 200, notes: 5000, inspiration: 2000, hook: 500, hooks: 10, caption: 50000, music: 300, script: 50000,
  destination: 100, seriesName: 80, shot: 300, shots: 100,
}

export const ids = (list) => list.map((item) => item.id)

/**
 * An idea's platforms from whatever it was saved with, so no existing association is lost:
 * - platforms: a list of platform ids (now);
 * - platform: one id (before multiple platforms; also what a page or app from before then still sends). It's added to
 *   the list, never used to remove one, so an out-of-date page can't wipe the platforms it doesn't know about;
 * - platforms as free text ("TikTok, Instagram"), from before platforms were a fixed choice: matched where it's clear.
 * Returns them in PLATFORMS order, each once.
 */
export function platformsFrom(raw) {
  const known = ids(PLATFORMS)
  const found = new Set()
  const list = Array.isArray(raw.platforms) ? raw.platforms : []
  if (list.length && list.every((id) => known.includes(id))) list.forEach((id) => found.add(id))
  else if (raw.platforms !== undefined && raw.platform === undefined) found.add(guessPlatform(raw.platforms))
  if (known.includes(raw.platform)) found.add(raw.platform)
  return known.filter((id) => found.has(id))
}
export const labelOf = (list, id) => list.find((item) => item.id === id)?.label || ''

// Cards saved before phases existed used these stages; this is where each one lands now.
export const OLD_STAGE_TO_PHASE = { idea: 'concept', planning: 'script', filming: 'production', editing: 'production', ready: 'scheduled', posted: 'posted' }

// Matches old free-text platform names ("TikTok, Instagram") to the new single choice, where it's clear.
export function guessPlatform(names) {
  const text = [].concat(names || []).join(' ').toLowerCase()
  if (/\bblog/.test(text)) return 'blog'
  if (/tik\s*tok/.test(text)) return 'tiktok'
  if (/short/.test(text)) return 'yt-short'
  if (/youtube/.test(text)) return 'yt-long'
  if (/reel/.test(text)) return 'ig-reel'
  if (/insta|\big\b/.test(text)) return 'ig-post'
  return ''
}

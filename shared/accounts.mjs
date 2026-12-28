// Social media accounts (Account Analytics). Each account is a card of kind "account":
//   { id, kind: 'account', title: handle, platform, handle, displayName, profileUrl, archived, archivedAt }
// platform is the network (instagram, tiktok, youtube), not a publication platform: an Instagram account covers both
// Instagram Reels and Instagram Posts. Publications point at an account by its id (publications[platform].account),
// never by handle, so changing a handle keeps every association. Archived accounts keep their history but can't be
// picked for a new publication. Accounts are never deleted.

export const ACCOUNT_PLATFORMS = [
  { id: 'instagram', label: 'Instagram', publishes: ['ig-reel', 'ig-post'], icon: 'ig-reel' },
  { id: 'tiktok', label: 'TikTok', publishes: ['tiktok'], icon: 'tiktok' },
  { id: 'youtube', label: 'YouTube', publishes: ['yt-short', 'yt-long'], icon: 'yt-long' },
]
export const ACCOUNT_PLATFORM_IDS = ACCOUNT_PLATFORMS.map((item) => item.id)
export const HANDLE_MAX = 50
export const DISPLAY_NAME_MAX = 80
export const PROFILE_URL_MAX = 300

const HANDLE = /^[A-Za-z0-9._-]+$/

/** The account network a publication platform goes out on ('instagram' for ig-reel), or '' (blog has none). */
export const accountPlatformFor = (platform) => ACCOUNT_PLATFORMS.find((item) => item.publishes.includes(platform))?.id || ''
export const accountPlatformLabel = (id) => ACCOUNT_PLATFORMS.find((item) => item.id === id)?.label || id

/** A handle as stored: without the leading @ and surrounding spaces. '' if it isn't a valid handle. */
export function cleanHandle(value) {
  const handle = String(value ?? '').trim().replace(/^@+/, '')
  return handle && handle.length <= HANDLE_MAX && HANDLE.test(handle) ? handle : ''
}
export const handleKey = (handle) => String(handle || '').toLowerCase()
export const accountLabel = (account) => (account ? `@${account.handle}` : '')

const text = (value, max) => (typeof value === 'string' ? value.trim().slice(0, max) : '')
export const isProfileUrl = (value) => typeof value === 'string' && value.length <= PROFILE_URL_MAX && /^https?:\/\/[^\s]+$/i.test(value)

/** The account fields of a card, cleaned. Returns null when the card can't be an account (bad platform or handle). */
export function cleanAccount(raw) {
  const platform = ACCOUNT_PLATFORM_IDS.includes(raw.platform) ? raw.platform : ''
  const handle = cleanHandle(raw.handle ?? raw.title)
  if (!platform || !handle) return null
  const profileUrl = text(raw.profileUrl, PROFILE_URL_MAX)
  return {
    title: handle,
    platform,
    handle,
    displayName: text(raw.displayName, DISPLAY_NAME_MAX),
    profileUrl: isProfileUrl(profileUrl) ? profileUrl : '',
    archived: raw.archived === true,
    archivedAt: raw.archived === true ? text(raw.archivedAt, 40) : '',
  }
}

export const accountsOf = (cards) => (cards || []).filter((card) => card.kind === 'account')
/** Accounts on one network, active ones first then archived, each group by handle. */
export const accountsOn = (cards, platform) => accountsOf(cards).filter((account) => account.platform === platform)
  .sort((a, b) => Number(a.archived) - Number(b.archived) || handleKey(a.handle).localeCompare(handleKey(b.handle)))
export const activeAccountsOn = (cards, platform) => accountsOn(cards, platform).filter((account) => !account.archived)
/** The active accounts a publication platform can be linked to (Instagram accounts for an Instagram Reel). */
export const accountsForPublication = (cards, platform) => (accountPlatformFor(platform) ? activeAccountsOn(cards, accountPlatformFor(platform)) : [])

/** Why this handle can't be used on this network, or ''. id: the account being edited (it may keep its own handle). */
export function accountProblem(cards, { platform, handle, id = '' }) {
  if (!ACCOUNT_PLATFORM_IDS.includes(platform)) return `Pick a platform: ${ACCOUNT_PLATFORMS.map((item) => item.label).join(', ')}.`
  const clean = cleanHandle(handle)
  if (!String(handle ?? '').trim().replace(/^@+/, '')) return 'Enter the account handle.'
  if (!clean) return `A handle can only have letters, numbers, dots, underscores and hyphens (at most ${HANDLE_MAX}).`
  const taken = accountsOn(cards, platform).find((account) => account.id !== id && handleKey(account.handle) === handleKey(clean))
  if (taken) return `@${taken.handle} is already set up on ${accountPlatformLabel(platform)}${taken.archived ? ' (archived)' : ''}.`
  return ''
}

/** The account a new publication on this platform gets on its own: the only active account, or '' (none, or several). */
export function autoAccount(cards, platform) {
  const options = accountsForPublication(cards, platform)
  return options.length === 1 ? options[0].id : ''
}

/**
 * The idea with accounts set on platforms that were just added (not on `before`, or every platform for a new idea),
 * where exactly one active account fits and none was chosen. Existing publications are never changed here: linking
 * them is an explicit step (linkPublications).
 */
export function withAutoAccounts(card, before, cards) {
  const added = (card.platforms || []).filter((platform) => !(before?.platforms || []).includes(platform))
  let publications = card.publications || {}
  for (const platform of added) {
    const account = autoAccount(cards, platform)
    if (!account || publications[platform]?.account) continue
    publications = { ...publications, [platform]: { status: 'not-posted', date: '', url: '', verified: true, ...publications[platform], account } }
  }
  return publications === card.publications ? card : { ...card, publications }
}

/** Publications on this network not linked to any account: [{ card, platform }], ideas in planner order. */
export function unlinkedPublications(cards, accountPlatform) {
  const out = []
  for (const card of cards || []) {
    if (card.kind !== 'content') continue
    for (const platform of card.platforms || []) {
      if (accountPlatformFor(platform) === accountPlatform && !card.publications?.[platform]?.account) out.push({ card, platform })
    }
  }
  return out
}

/** The ideas to save so that each of these publications ([{ card, platform }]) is linked to the account. */
export function linkPublications(items, accountId) {
  const changed = new Map()
  for (const { card, platform } of items) {
    const current = changed.get(card.id) || card
    const record = { status: 'not-posted', date: '', url: '', verified: true, ...(current.publications?.[platform] || {}), account: accountId }
    changed.set(card.id, { ...current, publications: { ...(current.publications || {}), [platform]: record } })
  }
  return [...changed.values()]
}

/** Every publication linked to this account: [{ card, platform, record }]. */
export function publicationsOfAccount(cards, accountId) {
  const out = []
  for (const card of cards || []) {
    if (card.kind !== 'content') continue
    for (const [platform, record] of Object.entries(card.publications || {})) if (record?.account === accountId && (card.platforms || []).includes(platform)) out.push({ card, platform, record })
  }
  return out
}

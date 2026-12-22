// Settings for the dashboard. Change the numbers here; the dashboard page and its calculations read them, so nothing
// else needs to change.

// Weekly posting goals, checked over the last 7 days (today included). Each counts Posted ideas that include that
// platform. min is the goal; max is the top of the range (going over it is fine, never a failure); leave max out for a
// single number. Add a line here to track another platform.
export const POSTING_GOALS = [
  { id: 'reels', label: 'Instagram Reels', platform: 'ig-reel', min: 2, max: 3 },
  { id: 'photos', label: 'Instagram photos / carousels', platform: 'ig-post', min: 1, max: 2 },
  { id: 'blog', label: 'Blog articles', platform: 'blog', min: 2 },
]

// How many days each part of the dashboard looks at. Every period includes today.
export const PERIODS = {
  due: 7, // "Due within 7 days" and the upcoming part of "What to work on next"
  rhythm: 7, // posting goals
  balance: 30, // the content balance's "Last 30 days"
}

// How many rows the lists show before linking to the full view.
export const LIST_LENGTHS = { next: 8, backlog: 5 }

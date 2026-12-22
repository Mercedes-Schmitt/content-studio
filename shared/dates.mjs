// Calendar dates as "YYYY-MM-DD" text, the way ideas store them. Kept as plain text (never a time of day), so a
// date means the same day whatever timezone the page is opened in.

/** Today's date in a timezone (the studio's STUDIO_TIMEZONE), e.g. "2026-12-22". */
export function localToday(timeZone = 'Asia/Singapore', at = new Date()) {
  try { return new Intl.DateTimeFormat('en-CA', { timeZone, year: 'numeric', month: '2-digit', day: '2-digit' }).format(at) } catch { return at.toISOString().slice(0, 10) }
}

/** The date n days after (or before, if n is negative) a "YYYY-MM-DD" date. Crosses months and years correctly. */
export function addDays(date, n) {
  const [y, m, d] = date.split('-').map(Number)
  return new Date(Date.UTC(y, m - 1, d + n)).toISOString().slice(0, 10)
}

/** Whether a "YYYY-MM-DD" date is between from and to, both included. A missing date is never in range. */
export const inDays = (date, from, to) => Boolean(date) && date >= from && date <= to

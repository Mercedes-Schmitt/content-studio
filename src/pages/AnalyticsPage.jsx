import { AccountsPage } from './AccountsPage.jsx'

// Shortcuts to the tools where the numbers live. Direct connections (Umami's API, Google's) can replace these later.
const TOOLS = [
  {
    name: 'Umami',
    href: 'https://cloud.umami.is',
    blurb: 'Privacy-friendly web analytics for actuallyonmymind.com and mercedesschmitt.com. See visitors, page views, top stories, where readers come from, and link clicks. No cookies, so no banner needed.',
    use: 'Check which stories get read and what Reddit or TikTok send your way.',
  },
  {
    name: 'Google Search Console',
    href: 'https://search.google.com/search-console',
    blurb: 'Google’s own view of your websites: which searches show your pages, how many people click through, and whether Google has indexed each page. This is also where you submit your sitemap.',
    use: 'Check indexing and the searches that find your stories.',
  },
]

export function AnalyticsPage({ route = '' }) {
  // Analytics › Account Analytics lives at #analytics/accounts (and #analytics/accounts/<account id>).
  if (route === 'accounts' || route.startsWith('accounts/')) return <AccountsPage route={route} />
  return (
    <section>
      <p className="kicker">Every channel</p>
      <h1>Analytics</h1>
      <p className="lede">Where to look at your numbers. Account Analytics is here in the studio; the other tiles open the tool in a new tab.</p>
      <ul className="tool-cards">
        <li>
          <a className="card tool-card" href="#analytics/accounts">
            <strong>Account Analytics<span aria-hidden="true" className="tool-arrow"> →</span></strong>
            <span className="tool-blurb">Your Instagram, TikTok and YouTube accounts, one tab each: followers, views and reach for the account as a whole, and the content published on it.</span>
            <span className="tool-use">Add your accounts and see how each one is growing.</span>
          </a>
        </li>
        {TOOLS.map((tool) => (
          <li key={tool.name}>
            <a className="card tool-card" href={tool.href} target="_blank" rel="noopener noreferrer">
              <strong>{tool.name}<span aria-hidden="true" className="tool-arrow"> ↗</span><span className="sr-only"> (opens in a new tab)</span></strong>
              <span className="tool-blurb">{tool.blurb}</span>
              <span className="tool-use">{tool.use}</span>
            </a>
          </li>
        ))}
      </ul>
    </section>
  )
}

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

export function AnalyticsPage() {
  return (
    <section>
      <p className="kicker">Every channel</p>
      <h1>Analytics</h1>
      <p className="lede">Where to look at your numbers. Each tile opens the tool in a new tab.</p>
      <ul className="tool-cards">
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

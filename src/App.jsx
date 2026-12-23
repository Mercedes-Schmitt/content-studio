import { useEffect, useRef, useState } from 'react'
import { mayLeave } from './leaveGuard.js'
import { setStudioTimeZone } from './planner/bits.jsx'
import { DashboardPage } from './pages/DashboardPage.jsx'
import { ArticlesPage } from './pages/ArticlesPage.jsx'
import { AnalyticsPage } from './pages/AnalyticsPage.jsx'
import { PlannerPage } from './pages/PlannerPage.jsx'
import { PublishLogPage } from './pages/PublishLogPage.jsx'
import { SeoPage } from './pages/SeoPage.jsx'
import { SharePage } from './pages/SharePage.jsx'

const SECTIONS = [
  { id: 'planner', label: 'Content Planner', icon: '◷', Page: PlannerPage },
  { id: 'articles', label: 'Blog Articles', icon: '✐', Page: ArticlesPage },
  { id: 'analytics', label: 'Analytics', icon: '▥', Page: AnalyticsPage },
  { id: 'seo', label: 'SEO', icon: '↗', Page: SeoPage },
  { id: 'share', label: 'Share', icon: '✎', Page: SharePage },
  { id: 'publish-log', label: 'Publish log', icon: '☰', Page: PublishLogPage },
]

// The dashboard is the home page, first in the menu. Its address is #home (any unknown address also lands there).
const HOME = { id: 'home', label: 'Dashboard', icon: '⌂' }

// The section lives in the address (#planner, #seo, #share) so the browser's back button and bookmarks work.
const COLLAPSE_KEY = 'studio-menu-collapsed'
const savedCollapsed = () => { try { return localStorage.getItem(COLLAPSE_KEY) === '1' } catch { return false } }

// "#planner/idea/abc" is the Content Planner section, with "idea/abc" as the page inside it.
function placeFromHash() {
  const [given, ...rest] = window.location.hash.slice(1).split('/')
  const id = given === 'drafts' ? 'articles' : given // the page's old address still works
  return SECTIONS.some((section) => section.id === id) ? { section: id, route: rest.join('/') } : { section: 'home', route: '' }
}

export function App({ onSignOut }) {
  const [me, setMe] = useState(null)
  const [place, setPlace] = useState(placeFromHash)
  const { section, route } = place
  const historyIdx = useRef(0)
  const undoing = useRef(false)
  const [menuOpen, setMenuOpen] = useState(false)
  // Desktop only: shrink the black menu to a narrow icon strip so the page gets the room. Remembered between visits.
  const [collapsed, setCollapsedState] = useState(savedCollapsed)
  const toggleCollapsed = () => setCollapsedState((value) => { try { localStorage.setItem(COLLAPSE_KEY, value ? '0' : '1') } catch { /* fine without */ } return !value })

  useEffect(() => {
    fetch('/api/me').then((response) => response.json()).then((body) => { setStudioTimeZone(body.timezone); setMe(body) }).catch(() => setMe({ name: 'there' }))
    // Each history entry is numbered, so a cancelled move can be undone in the right direction (a link or the
    // browser's forward button is undone with back, the browser's back button with forward) without leaving extra
    // entries behind.
    if (window.history.state?.studioIdx === undefined) window.history.replaceState({ studioIdx: 0 }, '')
    historyIdx.current = window.history.state.studioIdx
    const onHash = () => {
      if (undoing.current) { undoing.current = false; return }
      const idx = window.history.state?.studioIdx
      // A page with unsaved changes can say no: then the address goes back to where it was, and nothing moves.
      if (!mayLeave()) {
        undoing.current = true
        if (idx === undefined || idx > historyIdx.current) window.history.back()
        else window.history.forward()
        return
      }
      if (idx === undefined) { historyIdx.current += 1; window.history.replaceState({ studioIdx: historyIdx.current }, '') } else historyIdx.current = idx
      setPlace(placeFromHash())
      setMenuOpen(false)
    }
    window.addEventListener('hashchange', onHash)
    return () => window.removeEventListener('hashchange', onHash)
  }, [])

  const current = SECTIONS.find((item) => item.id === section)

  return (
    <div className={`shell${collapsed ? ' collapsed' : ''}`}>
      <aside className={`sidebar${menuOpen ? ' open' : ''}`}>
        <div className="sidebar-top">
          <a className="wordmark" href="#">Content <em>Studio</em></a>
          <button type="button" className="collapse-toggle" aria-expanded={!collapsed} aria-controls="studio-nav" aria-label={collapsed ? 'Expand menu' : 'Collapse menu'} title={collapsed ? 'Expand menu' : 'Collapse menu'} onClick={toggleCollapsed}>
            <span aria-hidden="true">{collapsed ? '»' : '«'}</span>
          </button>
          <button type="button" className="menu-toggle" aria-expanded={menuOpen} aria-controls="studio-nav" onClick={() => setMenuOpen((open) => !open)}>{menuOpen ? 'Close' : 'Menu'}</button>
        </div>
        <nav id="studio-nav" aria-label="Studio sections">
          {[HOME, ...SECTIONS].map((item) => (
            <a key={item.id} href={`#${item.id}`} className={section === item.id ? 'active' : ''} aria-current={section === item.id ? 'page' : undefined} title={collapsed ? item.label : undefined}>
              <span className="nav-icon" aria-hidden="true">{item.icon}</span><span className="nav-label">{item.label}</span>
            </a>
          ))}
        </nav>
        {me?.email && <p className="signed-in">Signed in as {me.email}</p>}
        <button type="button" className="sign-out" onClick={onSignOut} title={collapsed ? 'Sign out' : undefined}><span className="nav-icon" aria-hidden="true">⏻</span><span className="nav-label">Sign out</span></button>
      </aside>

      <main className={`content${current ? '' : ' wide'}`}>
        {current ? <current.Page route={route} /> : <DashboardPage name={me?.name} timeZone={me?.timezone} />}
      </main>
    </div>
  )
}

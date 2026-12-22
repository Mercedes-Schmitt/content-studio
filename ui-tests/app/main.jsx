// The real studio app, already signed in, for the UI tests (ui-tests/mockStudio.mjs serves it with a test database).
import { createRoot } from 'react-dom/client'
import { App } from '../../src/App.jsx'
import '../../src/styles.css'

createRoot(document.getElementById('root')).render(<App onSignOut={() => {}} />)

import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import '../popup/styles.css'
import { HeirClaimStandaloneApp } from './HeirClaimStandaloneApp'

const rootEl = document.getElementById('root')
if (!rootEl) {
  throw new Error('Missing #root element in heir.html')
}

createRoot(rootEl).render(
  <StrictMode>
    <HeirClaimStandaloneApp />
  </StrictMode>,
)

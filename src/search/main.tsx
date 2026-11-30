import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import './search.css'
import SearchApp from './SearchApp.tsx'

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <SearchApp />
  </StrictMode>,
)

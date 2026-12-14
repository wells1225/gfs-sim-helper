import '@fontsource-variable/plus-jakarta-sans'
import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import { App } from './App.tsx'
import { initMotionPreference } from './lib/motion.ts'
import './styles.css'

// Apply persisted/OS reduced-motion preference synchronously before initial paint (CSP-safe: no inline script).
initMotionPreference()

const root = document.getElementById('root')
if (!root) {
  throw new Error('Root element not found')
}

createRoot(root).render(
  <StrictMode>
    <App />
  </StrictMode>
)

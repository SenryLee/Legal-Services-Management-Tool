import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import './index.css'
import App from './App.tsx'
import { ErrorBoundary } from './ErrorBoundary.tsx'
import { LiquidGlassProvider } from './liquid-glass/LiquidGlassProvider'

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <ErrorBoundary>
      <LiquidGlassProvider />
      <App />
    </ErrorBoundary>
  </StrictMode>,
)

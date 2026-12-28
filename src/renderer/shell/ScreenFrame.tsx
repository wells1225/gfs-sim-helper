import { forwardRef, type ReactNode } from 'react'
import type { Route } from '../nav.tsx'
import { TITLE_OF } from './hubs.ts'

export interface ScreenFrameProps {
  screen: Route['screen']
  phase: 0 | 1
  children: ReactNode
}

/**
 * Focusable wrapper around the current screen. Deliberately a <div> (not <main>) because screens own their own <main>.
 */
export const ScreenFrame = forwardRef<HTMLDivElement, ScreenFrameProps>(function ScreenFrame({ screen, phase, children }, ref) {
  return (
    <div
      id="screen"
      data-testid="screen-stage"
      ref={ref}
      tabIndex={-1}
      aria-label={TITLE_OF[screen]}
      className={`min-w-0 flex-1 scroll-mt-4 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring ${
        phase === 0 ? 'motion-page-enter-a' : 'motion-page-enter-b'
      }`}
    >
      {children}
    </div>
  )
})

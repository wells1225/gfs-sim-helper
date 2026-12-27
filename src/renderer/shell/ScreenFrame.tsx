import { forwardRef, type ReactNode } from 'react'
import type { Route } from '../nav.tsx'
import { TITLE_OF } from './hubs.ts'

export interface ScreenFrameProps {
  screen: Route['screen']
  children: ReactNode
}

/**
 * Focusable wrapper around the current screen. Deliberately a <div> (not <main>) because screens own their own <main>.
 */
export const ScreenFrame = forwardRef<HTMLDivElement, ScreenFrameProps>(function ScreenFrame({ screen, children }, ref) {
  return (
    <div id="screen" ref={ref} tabIndex={-1} aria-label={TITLE_OF[screen]} className="flex-1 outline-none">
      {children}
    </div>
  )
})

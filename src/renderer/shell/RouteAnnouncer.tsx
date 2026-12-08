import { useEffect, useRef, useState } from 'react'
import type { Route } from '../nav.tsx'
import { TITLE_OF } from './hubs.ts'

export interface RouteAnnouncerProps {
  route: Route
  pending: boolean
}

/**
 * Polite live region announcing route changes ("Showing: <title>").
 * Intentionally has no role="status" so unscoped getByRole('status') queries in tests never match it.
 */
export function RouteAnnouncer({ route, pending }: RouteAnnouncerProps) {
  const [message, setMessage] = useState('')
  const initializedRef = useRef(false)
  const prevScreenRef = useRef<Route['screen'] | null>(null)
  const prevRouteRef = useRef<Route>(route)
  const lastMessageRef = useRef('')

  useEffect(() => {
    if (pending) return

    if (!initializedRef.current) {
      initializedRef.current = true
      prevScreenRef.current = route.screen
      prevRouteRef.current = route
      return
    }

    if (prevRouteRef.current === route) return

    const prevScreen = prevScreenRef.current
    prevScreenRef.current = route.screen
    prevRouteRef.current = route

    if (prevScreen === 'start') return

    const nextText = `Showing: ${TITLE_OF[route.screen]}`
    let rafId = 0
    if (lastMessageRef.current === nextText) {
      setMessage('')
      rafId = requestAnimationFrame(() => {
        setMessage(nextText)
      })
    } else {
      lastMessageRef.current = nextText
      setMessage(nextText)
    }
    return () => {
      if (rafId) cancelAnimationFrame(rafId)
    }
  }, [route, pending])

  return (
    <div aria-live="polite" aria-atomic="true" className="sr-only">
      {message}
    </div>
  )
}

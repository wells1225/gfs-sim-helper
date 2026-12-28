import { useEffect, useRef, type RefObject } from 'react'
import type { Route } from '../nav.tsx'

export const LATE_HEADING_MS = 1500

function isSkippedElement(el: Element, root: HTMLElement): boolean {
  let cursor: Element | null = el
  while (cursor && cursor !== root) {
    if (
      cursor.hasAttribute('hidden') ||
      cursor.getAttribute('aria-hidden') === 'true' ||
      cursor.matches('[role="dialog"], [role="alertdialog"], [role="menu"]')
    ) {
      return true
    }
    cursor = cursor.parentElement
  }
  return false
}

/**
 * Find the first visible screen heading in document order, skipping anything hidden, aria-hidden, or inside a dialog or menu:
 * 1. h1  2. h2  3. [data-slot="card-title"]  4. root (#screen) itself.
 */
export function findScreenHeading(root: HTMLElement): HTMLElement {
  const selectors = ['h1', 'h2', '[data-slot="card-title"]'] as const
  for (const selector of selectors) {
    const candidates = root.querySelectorAll<HTMLElement>(selector)
    for (const candidate of candidates) {
      if (!isSkippedElement(candidate, root)) {
        return candidate
      }
    }
  }
  return root
}

/** Focus the screen heading (or #screen), adding tabindex="-1" only when the element has none. */
export function focusScreenTarget(root: HTMLElement): HTMLElement {
  const target = findScreenHeading(root)
  if (!target.hasAttribute('tabindex')) {
    target.setAttribute('tabindex', '-1')
  }
  target.focus({ preventScroll: true })
  return target
}

function safeScrollTo(y: number): void {
  if (typeof window === 'undefined' || typeof window.scrollTo !== 'function') return
  try {
    window.scrollTo(0, y)
  } catch {
    // Some test environments stub scrollTo without implementing it.
  }
}

export interface UseRouteFocusOptions {
  route: Route
  pending: boolean
  screenRef: RefObject<HTMLDivElement | null>
  restoreScroll: boolean
  restoreScrollY: number | null
}

/**
 * Moves focus to the new screen's heading on route changes without editing any screen or nav.tsx:
 * - skips first mount, startup recovery wait, and the boot redirect out of 'start'
 * - never steals focus if a screen already focused an element inside #screen
 * - watches up to LATE_HEADING_MS for a late heading when only #screen matched initially
 * - scrolls to top on push/hub navigation, or restores saved scrollY after 2 rAFs on Back or Forward
 */
export function useRouteFocus({ route, pending, screenRef, restoreScroll, restoreScrollY }: UseRouteFocusOptions): void {
  const initializedRef = useRef(false)
  const prevScreenRef = useRef<Route['screen'] | null>(null)
  const prevRouteRef = useRef<Route>(route)

  useEffect(() => {
    if (pending) return

    // Cold launch (or first render after startup recovery finishes): record baseline without moving focus.
    if (!initializedRef.current) {
      initializedRef.current = true
      prevScreenRef.current = route.screen
      prevRouteRef.current = route
      return
    }

    // No actual route change (e.g., another prop changed).
    if (prevRouteRef.current === route) return

    const prevScreen = prevScreenRef.current
    prevScreenRef.current = route.screen
    prevRouteRef.current = route

    // Boot redirect out of 'start' moves no focus.
    if (prevScreen === 'start') return

    const root = screenRef.current
    if (!root) return

    const cleanups: (() => void)[] = []

    const active = document.activeElement
    const screenFocusedChild = active instanceof Node && active !== root && root.contains(active)

    if (!screenFocusedChild) {
      const target = focusScreenTarget(root)

      if (target === root && typeof MutationObserver !== 'undefined') {
        const observer = new MutationObserver(() => {
          if (document.activeElement !== root) {
            observer.disconnect()
            return
          }
          const heading = findScreenHeading(root)
          if (heading !== root) {
            observer.disconnect()
            clearTimeout(timer)
            if (!heading.hasAttribute('tabindex')) {
              heading.setAttribute('tabindex', '-1')
            }
            heading.focus({ preventScroll: true })
          }
        })
        observer.observe(root, {
          childList: true,
          subtree: true,
          attributes: true,
          attributeFilter: ['hidden', 'aria-hidden']
        })
        const timer = setTimeout(() => {
          observer.disconnect()
        }, LATE_HEADING_MS)
        cleanups.push(() => {
          observer.disconnect()
          clearTimeout(timer)
        })
      }
    }

    if (restoreScroll && restoreScrollY !== null) {
      let cancelled = false
      let raf2 = 0
      const raf1 = requestAnimationFrame(() => {
        if (cancelled) return
        raf2 = requestAnimationFrame(() => {
          if (!cancelled) safeScrollTo(restoreScrollY)
        })
      })
      cleanups.push(() => {
        cancelled = true
        cancelAnimationFrame(raf1)
        if (raf2) cancelAnimationFrame(raf2)
      })
    } else if (root.getBoundingClientRect().top < 0) {
      root.scrollIntoView?.({ block: 'start' })
    } else {
      safeScrollTo(0)
    }

    return () => {
      for (const cleanup of cleanups) cleanup()
    }
  }, [route, pending, screenRef, restoreScroll, restoreScrollY])
}

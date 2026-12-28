import { useLayoutEffect, useRef, type RefObject } from 'react'
import type { Route } from '../nav.tsx'

export const LATE_HEADING_MS = 1500
const SLOW_HEADING_MS = 60_000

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

function focusTarget(target: HTMLElement): void {
  if (!target.hasAttribute('tabindex')) {
    target.setAttribute('tabindex', '-1')
  }
  target.focus({ preventScroll: true })
}

const FOCUS_REVEAL_MARGIN_PX = 8

/**
 * Scroll by the minimum vertical amount needed to bring `target` (and a small focus-ring margin)
 * inside the viewport. Does nothing when the element is already fully visible or unlaid out.
 */
export function revealTargetIfClipped(target: HTMLElement): void {
  if (typeof window === 'undefined') return
  const viewportHeight = window.innerHeight
  if (!Number.isFinite(viewportHeight) || viewportHeight <= 0) return
  const rect = target.getBoundingClientRect()
  if (rect.height <= 0) return
  if (rect.top >= 0 && rect.bottom <= viewportHeight) return

  let delta = 0
  if (rect.top < 0 || rect.height >= viewportHeight) {
    const targetTop =
      rect.height >= viewportHeight
        ? 0
        : Math.min(FOCUS_REVEAL_MARGIN_PX, Math.max(0, viewportHeight - rect.height))
    delta = Math.round(rect.top - targetTop)
  } else if (rect.bottom > viewportHeight) {
    const overflow = Math.ceil(rect.bottom - viewportHeight)
    const extra = Math.min(FOCUS_REVEAL_MARGIN_PX, Math.max(0, Math.floor(rect.top) - overflow))
    delta = overflow + extra
  }

  if (delta !== 0) {
    const currentY = typeof window.scrollY === 'number' ? window.scrollY : 0
    safeScrollTo(Math.max(0, currentY + delta))
  }
}

/** Focus the screen heading (or #screen), adding tabindex="-1" only when the element has none. */
export function focusScreenTarget(root: HTMLElement, options?: { reveal?: boolean }): HTMLElement {
  const target = findScreenHeading(root)
  focusTarget(target)
  if (options?.reveal) revealTargetIfClipped(target)
  return target
}

function watchScreenFocus(root: HTMLElement, focusedTarget: HTMLElement, revealOnUpgrade: boolean): () => void {
  function stop() {
    observer.disconnect()
    document.removeEventListener('focusin', onFocusIn, true)
    document.removeEventListener('keydown', stop, true)
    document.removeEventListener('pointerdown', stop, true)
    clearTimeout(timer)
  }

  function onFocusIn(event: FocusEvent) {
    if (event.target !== focusedTarget) stop()
  }

  const observer = new MutationObserver(() => {
    const active = document.activeElement
    if (focusedTarget === root) {
      if (active !== root) return
    } else {
      if (focusedTarget.isConnected) return
      if (active && active !== root && active !== document.body && active !== document.documentElement) return stop()
    }

    const next = findScreenHeading(root)
    if (next === focusedTarget) return
    if (next === root) {
      // Loading and results may be separate commits. Allow a short gap for the heading.
      focusedTarget = root
      clearTimeout(timer)
      timer = setTimeout(stop, LATE_HEADING_MS)
      focusTarget(next)
    } else {
      stop()
      focusTarget(next)
      if (revealOnUpgrade) revealTargetIfClipped(next)
    }
  })
  observer.observe(root, {
    childList: true,
    subtree: true,
    attributes: true,
    attributeFilter: ['hidden', 'aria-hidden']
  })
  let timer = setTimeout(stop, focusedTarget === root ? LATE_HEADING_MS : SLOW_HEADING_MS)
  document.addEventListener('focusin', onFocusIn, true)
  document.addEventListener('keydown', stop, true)
  document.addEventListener('pointerdown', stop, true)
  return stop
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
  departedScrollY: number
}

/**
 * Moves focus to the new screen's heading on route changes without editing any screen or nav.tsx:
 * - skips first mount, startup recovery wait, and the boot redirect out of 'start'
 * - never steals focus if a screen already focused an element inside #screen
 * - waits briefly for a late heading, or up to a minute for an untouched loading title to be replaced
 * - aligns the screen on navigation from a scrolled page, or restores scrollY after 2 rAFs on Back or Forward
 */
export function useRouteFocus({
  route, pending, screenRef, restoreScroll, restoreScrollY, departedScrollY
}: UseRouteFocusOptions): void {
  const initializedRef = useRef(false)
  const prevScreenRef = useRef<Route['screen'] | null>(null)
  const prevRouteRef = useRef<Route>(route)

  useLayoutEffect(() => {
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
    const isRestore = restoreScroll && restoreScrollY !== null
    let focusedTarget: HTMLElement | null = null

    if (!screenFocusedChild) {
      focusedTarget = focusScreenTarget(root)

      if (typeof MutationObserver !== 'undefined') {
        cleanups.push(watchScreenFocus(root, focusedTarget, !isRestore))
      }
    }

    if (isRestore) {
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
    } else {
      const { height, top } = root.getBoundingClientRect()
      if (height > 0 && (top < 0 || departedScrollY > 0)) {
        root.scrollIntoView?.({ block: 'start' })
      } else {
        safeScrollTo(0)
      }
      if (focusedTarget !== null) {
        revealTargetIfClipped(focusedTarget)
      }
    }

    return () => {
      for (const cleanup of cleanups) cleanup()
    }
  }, [route, pending, screenRef, restoreScroll, restoreScrollY, departedScrollY])
}

import { useCallback, useLayoutEffect, useRef } from 'react'
import type { HubId } from '../../shared/patchday.ts'
import { NAV_STACK_MAX, useNav, type Route } from '../nav.tsx'
import { HUB_OF, PARENT_OF, SUBTAB_OF } from './hubs.ts'

type Screen = Route['screen']

interface ShadowEntry {
  route: Route
  scrollY: number
}

type PendingOp =
  | { kind: 'open-hub'; target: Route }
  | { kind: 'replace'; target: Route }
  | { kind: 'back'; restoreScrollY: number }

interface PendingNormalize {
  pops: number
  target: Route
}

export interface ShellHistory {
  route: Route
  lastSub: Partial<Record<HubId, Screen>>
  canGoBack: boolean
  backTarget: Route | null
  lastNavWasBack: boolean
  restoreScrollY: number | null
  openHub(target: Route): void
  openTab(targetScreen: Screen): void
  goBack(): void
}

/** Deep equality over Route, covering every route param. */
export function routesEqual(a: Route, b: Route): boolean {
  if (a.screen !== b.screen) return false
  switch (a.screen) {
    case 'send-to-tyler':
      return a.folderPath === (b as Extract<Route, { screen: 'send-to-tyler' }>).folderPath
    case 'ask-for-help':
      return b.screen === 'ask-for-help' && a.provider === b.provider
    case 'mods': {
      if (b.screen !== 'mods' || a.query !== b.query) return false
      const left = a.review
      const right = b.review
      if (!left || !right) return left === right
      return (
        left.scanId === right.scanId &&
        left.groupIds.length === right.groupIds.length &&
        left.groupIds.every((id, index) => id === right.groupIds[index])
      )
    }
    case 'ask-tyler':
      return a.initialText === (b as Extract<Route, { screen: 'ask-tyler' }>).initialText
    case 'mod-maker': {
      const other = b as Extract<Route, { screen: 'mod-maker' }>
      return a.fixProjectId === other.fixProjectId && a.fixGroupId === other.fixGroupId
    }
    case 'studio3d':
      return a.initialPrompt === (b as Extract<Route, { screen: 'studio3d' }>).initialPrompt
    default:
      return true
  }
}

function currentScrollY(): number {
  return typeof window !== 'undefined' && typeof window.scrollY === 'number' ? window.scrollY : 0
}

function recordLastSub(map: Partial<Record<HubId, Screen>>, screen: Screen): void {
  const hub = HUB_OF[screen]
  const sub = SUBTAB_OF[screen]
  if (hub !== null && sub !== null) {
    map[hub] = sub
  }
}

function clampShadow(entries: ShadowEntry[]): ShadowEntry[] {
  return entries.length > NAV_STACK_MAX ? entries.slice(entries.length - NAV_STACK_MAX) : entries
}

/**
 * Shell-level navigation state layered cleanly over frozen nav.tsx:
 * - tracks per-hub lastSub (session memory, component-scoped)
 * - tracks shadow stack with saved scrollY for BackBar labels and scroll restore
 * - collapses start/welcome redirects so neither is ever a Back target
 * - clears the stack on hub clicks and replaces on sibling sub-tab clicks
 */
export function useShellHistory(): ShellHistory {
  const { route, go, back, canGoBack: navCanGoBack } = useNav()

  const shadowRef = useRef<ShadowEntry[]>([{ route, scrollY: 0 }])
  const lastSubRef = useRef<Partial<Record<HubId, Screen>>>({})
  const lastRouteRef = useRef<Route>(route)
  const pendingOpRef = useRef<PendingOp | null>(null)
  const pendingNormalizeRef = useRef<PendingNormalize | null>(null)
  const lastNavWasBackRef = useRef(false)
  const restoreScrollYRef = useRef<number | null>(null)

  // Seed initial route's lastSub once (idempotent).
  if (lastRouteRef.current === route && shadowRef.current.length === 1 && shadowRef.current[0]?.route === route) {
    recordLastSub(lastSubRef.current, route.screen)
  }

  // Reconcile shadow stack when route changes (guarded by lastRouteRef so StrictMode double-render is idempotent).
  if (lastRouteRef.current !== route) {
    const prevRoute = lastRouteRef.current
    const op = pendingOpRef.current
    pendingOpRef.current = null
    lastRouteRef.current = route
    recordLastSub(lastSubRef.current, route.screen)

    const shadow = shadowRef.current
    const savedScroll = currentScrollY()

    if (op?.kind === 'open-hub') {
      shadowRef.current = [{ route, scrollY: 0 }]
      lastNavWasBackRef.current = false
      restoreScrollYRef.current = null
    } else if (op?.kind === 'replace') {
      const next = [...shadow.slice(0, -1), { route, scrollY: 0 }]
      shadowRef.current = clampShadow(next)
      lastNavWasBackRef.current = false
      restoreScrollYRef.current = null
    } else if (op?.kind === 'back') {
      if (shadow.length >= 2) {
        shadowRef.current = shadow.slice(0, -1)
      } else {
        shadowRef.current = [{ route, scrollY: 0 }]
      }
      lastNavWasBackRef.current = true
      restoreScrollYRef.current = op.restoreScrollY
    } else if (prevRoute.screen === 'start' || prevRoute.screen === 'welcome') {
      // S5: leaving start or welcome replaces so neither is ever a Back target.
      const onlyBootBelow = shadow.every((e) => e.route.screen === 'start' || e.route.screen === 'welcome')
      if (onlyBootBelow) {
        if (navCanGoBack) {
          pendingNormalizeRef.current = { pops: shadow.length, target: route }
        }
        shadowRef.current = [{ route, scrollY: 0 }]
      } else {
        if (navCanGoBack) {
          pendingNormalizeRef.current = { pops: 1, target: route }
        }
        shadowRef.current = [...shadow.slice(0, -1), { route, scrollY: 0 }]
      }
      lastNavWasBackRef.current = false
      restoreScrollYRef.current = null
    } else if (shadow.length >= 2 && shadow[shadow.length - 2]!.route === route) {
      // External nav.back() call returned the exact prior route object.
      const restored = shadow[shadow.length - 2]!
      shadowRef.current = shadow.slice(0, -1)
      lastNavWasBackRef.current = true
      restoreScrollYRef.current = restored.scrollY
    } else if (routesEqual(route, prevRoute)) {
      // S2: external go() to same route as top; collapse duplicate in nav stack.
      const top = shadow[shadow.length - 1]!
      shadowRef.current = [...shadow.slice(0, -1), { route, scrollY: top.scrollY }]
      if (navCanGoBack) {
        pendingNormalizeRef.current = { pops: 1, target: route }
      }
      lastNavWasBackRef.current = false
      restoreScrollYRef.current = null
    } else if (shadow.length >= 2 && routesEqual(route, shadow[shadow.length - 2]!.route)) {
      // S3: external go() back to entry right below top; pop instead of growing the stack.
      const below = shadow[shadow.length - 2]!
      shadowRef.current = [...shadow.slice(0, -2), { route, scrollY: below.scrollY }]
      if (navCanGoBack) {
        pendingNormalizeRef.current = { pops: 2, target: route }
      }
      lastNavWasBackRef.current = true
      restoreScrollYRef.current = below.scrollY
    } else {
      // Standard push from a screen's go() call: save previous screen's scrollY.
      const updated = shadow.map((entry, idx) =>
        idx === shadow.length - 1 ? { ...entry, scrollY: savedScroll } : entry
      )
      shadowRef.current = clampShadow([...updated, { route, scrollY: 0 }])
      lastNavWasBackRef.current = false
      restoreScrollYRef.current = null
    }
  }

  useLayoutEffect(() => {
    const norm = pendingNormalizeRef.current
    if (!norm) return
    pendingNormalizeRef.current = null
    for (let i = 0; i < norm.pops; i += 1) {
      back()
    }
    go(norm.target, { replace: true })
  }, [route, navCanGoBack, back, go])

  const shadow = shadowRef.current
  const parentScreen = PARENT_OF[route.screen]
  const backTarget: Route | null =
    shadow.length >= 2
      ? shadow[shadow.length - 2]!.route
      : parentScreen !== null
        ? ({ screen: parentScreen } as Route)
        : null
  const canGoBack = backTarget !== null

  const openHub = useCallback(
    (target: Route) => {
      const current = lastRouteRef.current
      if (routesEqual(current, target) && !navCanGoBack && shadowRef.current.length <= 1) {
        return
      }
      pendingOpRef.current = { kind: 'open-hub', target }
      // Clear any stacked entries in frozen nav.tsx; extra back() calls on a 1-entry stack are no-ops.
      for (let i = 0; i < NAV_STACK_MAX - 1; i += 1) {
        back()
      }
      go(target, { replace: true })
    },
    [back, go, navCanGoBack]
  )

  const goBack = useCallback(() => {
    const current = lastRouteRef.current
    const entries = shadowRef.current
    if (entries.length >= 2) {
      const restore = entries[entries.length - 2]!.scrollY
      pendingOpRef.current = { kind: 'back', restoreScrollY: restore }
      back()
      return
    }
    const parent = PARENT_OF[current.screen]
    if (parent !== null) {
      pendingOpRef.current = { kind: 'back', restoreScrollY: 0 }
      back({ screen: parent } as Route)
    }
  }, [back])

  const openTab = useCallback(
    (targetScreen: Screen) => {
      const current = lastRouteRef.current
      const target = { screen: targetScreen } as Route
      // S2: clicking the already-active tab screen is a no-op.
      if (routesEqual(current, target)) return

      const entries = shadowRef.current
      const below = entries.length >= 2 ? entries[entries.length - 2]!.route : null

      // If current screen is a tab root of the same hub, replace so Back doesn't cycle through sibling tabs.
      if (SUBTAB_OF[current.screen] === current.screen) {
        // S4: if replacing would duplicate the entry below, pop instead.
        if (below && routesEqual(below, target)) {
          goBack()
          return
        }
        pendingOpRef.current = { kind: 'replace', target }
        go(target, { replace: true })
        return
      }

      // Deeper screen (e.g. send-to-tyler -> Check-up): S3 pop if target is right below top.
      if (below && routesEqual(below, target)) {
        goBack()
        return
      }

      go(target)
    },
    [go, goBack]
  )

  return {
    route,
    lastSub: lastSubRef.current,
    canGoBack,
    backTarget,
    lastNavWasBack: lastNavWasBackRef.current,
    restoreScrollY: restoreScrollYRef.current,
    openHub,
    openTab,
    goBack
  }
}

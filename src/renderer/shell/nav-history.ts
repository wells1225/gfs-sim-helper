import { useCallback, useLayoutEffect, useMemo, useRef } from 'react'
import type { HubId } from '../../shared/patchday.ts'
import { useNav, useNavHistory, type Route } from '../nav.tsx'
import { HUB_OF, PARENT_OF, SUBTAB_OF } from './hubs.ts'

type Screen = Route['screen']

interface ShadowEntry {
  route: Route
  scrollY: number
}

export interface ShellHistory {
  route: Route
  lastSub: Partial<Record<HubId, Screen>>
  canGoBack: boolean
  backTarget: Route | null
  canGoForward: boolean
  forwardTarget: Route | null
  lastNavRestoresScroll: boolean
  restoreScrollY: number | null
  departedScrollY: number
  openHub(target: Route): void
  openTab(targetScreen: Screen): void
  goBack(): void
  goForward(): void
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

function isBoot(route: Route): boolean {
  return route.screen === 'start' || route.screen === 'welcome'
}

/** Mirror the provider's two bounded stacks, attaching scroll positions to the original route objects. */
export function useShellHistory(): ShellHistory {
  const { route, go, back, forward } = useNav()
  const history = useNavHistory()
  const shadowRef = useRef<ShadowEntry[]>([])
  const forwardRef = useRef<ShadowEntry[]>([])
  const lastSubRef = useRef<Partial<Record<HubId, Screen>>>({})
  const scrollRef = useRef<{ restoreScrollY: number | null; departedScrollY: number }>({
    restoreScrollY: null, departedScrollY: 0
  })

  // Read scroll before React replaces the old screen and the browser clamps the document height.
  const { shadow, ahead, restoreScrollY, departedScrollY, pops, lastSub } = useMemo(() => {
    const previous = shadowRef.current
    const departed = previous.at(-1)
    const saved = new Map([...previous, ...forwardRef.current].map(entry => [entry.route, entry.scrollY]))
    let departedScrollY = departed ? currentScrollY() : 0
    if (departed) saved.set(departed.route, departedScrollY)
    const entryFor = (item: Route): ShadowEntry => ({ route: item, scrollY: saved.get(item) ?? 0 })
    const ahead = history.forwardStack.map(entryFor)
    const stack = history.stack
    const below = stack.at(-2)
    const returning = departed !== undefined && ahead.at(-1)?.route === departed.route
    const advancing = forwardRef.current.at(-1)?.route === route
    let restoreScrollY = returning || advancing ? entryFor(route).scrollY : null
    let pops = 0

    if (departed?.route === route && below !== route) {
      // A normalization below commits the same destination again.
      restoreScrollY = scrollRef.current.restoreScrollY
      departedScrollY = scrollRef.current.departedScrollY
    } else if (below && !returning && !advancing) {
      if (isBoot(below)) {
        // A batched start → welcome → destination redirect can contain both boot entries.
        while (pops < stack.length - 1 && isBoot(stack.at(-2 - pops)!)) pops++
      } else if (routesEqual(route, below)) {
        pops = 1
      } else if (below === departed?.route && stack.length >= 3 && routesEqual(route, stack.at(-3)!)) {
        // An in-screen link back to the previous destination collapses the round trip.
        pops = 2
        restoreScrollY = saved.get(stack.at(-3)!) ?? 0
      }
    }
    const shadow = stack.slice(0, -1 - pops).map(entryFor)
    shadow.push({ route, scrollY: restoreScrollY ?? 0 })
    const lastSub = { ...lastSubRef.current }
    recordLastSub(lastSub, route.screen)
    return { shadow, ahead, restoreScrollY, departedScrollY, pops, lastSub }
  }, [history, route])

  useLayoutEffect(() => {
    shadowRef.current = shadow
    forwardRef.current = ahead
    lastSubRef.current = lastSub
    scrollRef.current = { restoreScrollY, departedScrollY }
    if (pops) {
      for (let i = 0; i < pops; i++) back()
      go(route, { replace: true })
    }
  }, [shadow, ahead, lastSub, restoreScrollY, departedScrollY, pops, back, go, route])

  const parent = PARENT_OF[route.screen]
  const backTarget = shadow.at(-2)?.route ?? (parent ? { screen: parent } : null)
  const forwardTarget = ahead.at(-1)?.route ?? null

  const openHub = useCallback((target: Route) => {
    go(target, { reset: true })
  }, [go])

  const goBack = useCallback(() => {
    back(parent ? { screen: parent } : undefined)
  }, [back, parent])

  const openTab = useCallback((screen: Screen) => {
    // Sibling tabs share one entry. A deeper screen links back to its owning tab.
    go({ screen } as Route, { replace: SUBTAB_OF[route.screen] === route.screen })
  }, [go, route.screen])

  return {
    route,
    lastSub,
    canGoBack: backTarget !== null,
    backTarget,
    canGoForward: forwardTarget !== null,
    forwardTarget,
    lastNavRestoresScroll: restoreScrollY !== null,
    restoreScrollY,
    departedScrollY,
    openHub,
    openTab,
    goBack,
    goForward: forward
  }
}

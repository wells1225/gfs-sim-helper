import type { AssistProvider } from '../shared/model.ts'
import { createContext, useCallback, useContext, useMemo, useReducer, type ReactNode } from 'react'

export type Route =
  | { screen: 'start' }
  | { screen: 'welcome' }
  | { screen: 'setup-wizard' }
  | { screen: 'pick-folder' }
  | { screen: 'what-happened' }
  | { screen: 'check-up' }
  | { screen: 'send-to-tyler'; folderPath?: string } // the folder to check again when the check-up was cleared
  | { screen: 'about' }
  | { screen: 'mods'; query?: string; review?: { scanId: string; groupIds: string[] } }
  | { screen: 'history' }
  | { screen: 'fifty-fifty' }
  | { screen: 'ai-helpers' }
  | { screen: 'ask-for-help'; provider?: AssistProvider }
  | { screen: 'key-setup' }
  | { screen: 'share' }
  | { screen: 'share-setup' }
  | { screen: 'share-old-saves' }
  | { screen: 'share-settings' }
  | { screen: 'patch-day' }
  | { screen: 'save-copies' }
  | { screen: 'ask-tyler'; initialText?: string }
  | { screen: 'ask-tyler-setup' }
  | { screen: 'mod-maker'; fixProjectId?: string; fixGroupId?: string }
  | { screen: 'studio3d'; initialPrompt?: string } // v0.6.0 3D Creator; initialPrompt: handed over from Mod Maker
  | { screen: 'theme-packs' } // v0.7.0 Theme Packs; in the nav only once THEMEPACK_READY
  | { screen: 'cc-inspector' } // v0.8.0 CC Inspector; in the nav only once CC_INSPECTOR_READY
  | { screen: 'play-sets' } // v0.9.0 Play Sets; in the nav only once PLAY_SETS_READY

export interface NavContextValue {
  route: Route
  /** Push by default; with replace, swap the top entry. Existing go(route) calls behave as before. */
  go(route: Route, opts?: { replace?: boolean }): void
  /** Pop. With one entry left, replace it with fallback when given; otherwise do nothing. */
  back(fallback?: Route): void
  canGoBack: boolean
}

/** The most entries the back stack keeps; the oldest drop first (v0.11.0 contract). */
export const NAV_STACK_MAX = 20

type NavAction = { kind: 'go'; route: Route; replace: boolean } | { kind: 'back'; fallback: Route | undefined }

export function navReducer(stack: readonly Route[], action: NavAction): readonly Route[] {
  if (action.kind === 'go') {
    const base = action.replace ? stack.slice(0, -1) : stack
    const next = [...base, action.route]
    return next.length > NAV_STACK_MAX ? next.slice(next.length - NAV_STACK_MAX) : next
  }
  if (stack.length >= 2) return stack.slice(0, -1)
  if (action.fallback !== undefined) return [action.fallback]
  return stack
}

const NavContext = createContext<NavContextValue | null>(null)

export function NavProvider({
  initial = { screen: 'start' },
  children
}: {
  initial?: Route
  children: ReactNode
}) {
  const [stack, dispatch] = useReducer(navReducer, [initial])
  const go = useCallback((next: Route, opts?: { replace?: boolean }) => {
    dispatch({ kind: 'go', route: next, replace: opts?.replace === true })
  }, [])
  const back = useCallback((fallback?: Route) => {
    dispatch({ kind: 'back', fallback })
  }, [])
  const route = stack[stack.length - 1] ?? initial
  const canGoBack = stack.length >= 2
  const value = useMemo(() => ({ route, go, back, canGoBack }), [route, go, back, canGoBack])
  return <NavContext.Provider value={value}>{children}</NavContext.Provider>
}

export function useOptionalNav(): NavContextValue | null {
  return useContext(NavContext)
}

export function useNav(): NavContextValue {
  const ctx = useContext(NavContext)
  if (!ctx) {
    throw new Error('useNav must be used inside NavProvider')
  }
  return ctx
}

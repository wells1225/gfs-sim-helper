import type { AssistProvider } from '../shared/model.ts'
import { createContext, useCallback, useContext, useMemo, useState, type ReactNode } from 'react'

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
  go(route: Route): void
}

const NavContext = createContext<NavContextValue | null>(null)

export function NavProvider({
  initial = { screen: 'start' },
  children
}: {
  initial?: Route
  children: ReactNode
}) {
  const [route, setRoute] = useState<Route>(initial)
  const go = useCallback((next: Route) => {
    setRoute(next)
  }, [])
  const value = useMemo(() => ({ route, go }), [route, go])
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

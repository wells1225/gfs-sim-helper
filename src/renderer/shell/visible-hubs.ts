import { CC_INSPECTOR_READY, PLAY_SETS_READY, STUDIO3D_READY, THEMEPACK_READY } from '../../shared/model.ts'
import type { HubId } from '../../shared/patchday.ts'
import { FIXES_READY } from '../fixes/feature.ts'
import { MAKER_READY } from '../maker/feature.ts'
import type { Route } from '../nav.tsx'
import { REQUESTS_READY } from '../requests/feature.ts'
import { SAVE_COPIES_READY } from '../savecopies/feature.ts'
import { SHARE_READY } from '../share/feature.ts'
import { HUB_OF, HUBS, type Hub, type HubTab } from './hubs.ts'

type Screen = Route['screen']

/** Feature flags that decide which hubs and section tabs are offered. */
export interface ShellFlags {
  fixes: boolean
  ccInspector: boolean
  playSets: boolean
  saveCopies: boolean
  share: boolean
  maker: boolean
  studio3d: boolean
  themePack: boolean
  requests: boolean
}

export interface ResolvedHub {
  id: HubId
  label: string
  root: Screen
  tabs: readonly HubTab[]
}

export function defaultShellFlags(): ShellFlags {
  return {
    fixes: FIXES_READY,
    ccInspector: CC_INSPECTOR_READY,
    playSets: PLAY_SETS_READY,
    saveCopies: SAVE_COPIES_READY,
    share: SHARE_READY,
    maker: MAKER_READY,
    studio3d: STUDIO3D_READY,
    themePack: THEMEPACK_READY,
    requests: REQUESTS_READY
  }
}

function tabReady(tab: HubTab, flags: ShellFlags): boolean {
  switch (tab.screen) {
    case 'mods':
      return flags.fixes
    case 'cc-inspector':
      return flags.ccInspector
    case 'play-sets':
      return flags.playSets
    case 'save-copies':
      return flags.saveCopies
    case 'share':
      return flags.share
    case 'mod-maker':
      return flags.maker
    case 'studio3d':
      return flags.studio3d
    case 'theme-packs':
      return flags.themePack
    case 'ask-tyler':
      return flags.requests
    default:
      return tab.ready
  }
}

/**
 * Visible hubs in HUB_IDS order, with only ready tabs kept and each hub's root resolved to its first ready tab if
 * the listed root is not ready. History is hidden when fixes are off; Patch Day is always shown.
 */
export function visibleHubs(overrides?: Partial<ShellFlags>): ResolvedHub[] {
  const flags: ShellFlags = overrides ? { ...defaultShellFlags(), ...overrides } : defaultShellFlags()
  const out: ResolvedHub[] = []

  for (const hub of HUBS) {
    if (hub.tabs.length === 0) {
      if (hub.id === 'history' && !flags.fixes) continue
      out.push({ id: hub.id, label: hub.label, root: hub.root, tabs: [] })
      continue
    }

    const readyTabs = hub.tabs
      .filter((tab) => tabReady(tab, flags))
      .map((tab) => ({ ...tab, ready: true }))
    if (readyTabs.length === 0) continue

    const rootReady = readyTabs.some((tab) => tab.screen === hub.root)
    out.push({
      id: hub.id,
      label: hub.label,
      root: rootReady ? hub.root : readyTabs[0]!.screen,
      tabs: readyTabs
    })
  }

  return out
}

/**
 * Target screen when clicking a hub button. Home always opens what-happened (never check-up, which scans on mount).
 * Other hubs restore their last visited ready sub-tab for this session, or fall back to their resolved root.
 */
export function hubTarget(hub: ResolvedHub, lastSub: Partial<Record<HubId, Screen>>): Screen {
  if (hub.id === 'home' || hub.tabs.length === 0) return hub.root
  const remembered = lastSub[hub.id]
  if (remembered && hub.tabs.some((tab) => tab.screen === remembered && tab.ready)) {
    return remembered
  }
  return hub.root
}

/**
 * aria-current value for a hub button in Primary nav.
 * Single-screen hubs (Patch Day, History) get 'page' when current; tabbed hubs get 'true' (the active sub-tab gets 'page').
 */
export function hubCurrent(hub: Pick<Hub, 'id' | 'root' | 'tabs'>, route: Route): 'page' | 'true' | undefined {
  if (HUB_OF[route.screen] !== hub.id) return undefined
  if (hub.tabs.length === 0 && route.screen === hub.root) return 'page'
  return 'true'
}

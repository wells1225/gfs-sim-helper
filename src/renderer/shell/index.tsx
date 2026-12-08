// v0.11.0 hub shell (docs/plan/v0.11.0-patch-day.md). Contract stub: PR-1 (feat/v0110-shell) builds HubShell. The
// props below are frozen: App.tsx builds every piece and the shell only lays them out. Never mounted while HUBS_READY
// is false.
import type { ReactNode } from 'react'
import type { BannerId } from '../../shared/patchday.ts'

/**
 * What App.tsx hands the hub shell.
 *
 * - The hub row (HUBS in ./hubs.ts) stays visible and enabled on 'welcome' and 'pick-folder', as today's flat nav is;
 *   it is disabled only while recoveryPending.
 * - banners holds every BannerId: App builds each element (null when that banner has nothing to say or is not split
 *   out yet); the shell orders them by BANNER_IDS and caps them, and never folds the ALWAYS_SHOWN_BANNERS.
 */
export interface HubShellProps {
  recoveryPending: boolean
  recoveryWait: ReactNode // today's "Checking your last session..." card, or null
  banners: Record<BannerId, ReactNode>
  screen: ReactNode // renderScreen(route, api !== null)
  playButton: ReactNode // null while recoveryPending
  footer: ReactNode
}

export function HubShell(_props: HubShellProps): ReactNode {
  return null
}

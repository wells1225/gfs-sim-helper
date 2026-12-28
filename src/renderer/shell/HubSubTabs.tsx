import { Button } from '../components/ui/button.tsx'
import type { Route } from '../nav.tsx'
import { SUBTAB_OF } from './hubs.ts'
import { moveNavFocus } from './useShellKeys.ts'
import type { ResolvedHub } from './visible-hubs.ts'

export interface HubSubTabsProps {
  hub: ResolvedHub
  route: Route
  disabled: boolean
  onSelectTab: (screen: Route['screen']) => void
}

/**
 * Section navigation row for a hub with one or more ready sub-tabs (shown even with a single ready tab, e.g. Saves
 * while SHARE_READY is false). Uses buttons with aria-current="page" (not ARIA tabs) to stay clear of screen tablists.
 */
export function HubSubTabs({ hub, route, disabled, onSelectTab }: HubSubTabsProps) {
  if (hub.tabs.length === 0) return null
  const activeTab = SUBTAB_OF[route.screen]

  return (
    <nav aria-label="Section" className="flex min-w-0 flex-wrap items-center gap-1" onKeyDown={moveNavFocus}>
      {hub.tabs.map((tab) => {
        const active = activeTab === tab.screen
        return (
          <Button
            key={tab.screen}
            variant={active ? 'secondary' : 'ghost'}
            size="sm"
            className="motion-nav-item px-2 sm:px-2.5"
            disabled={disabled}
            aria-current={active ? 'page' : undefined}
            onClick={() => onSelectTab(tab.screen)}
          >
            {tab.label}
          </Button>
        )
      })}
    </nav>
  )
}

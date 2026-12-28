import { Settings } from 'lucide-react'
import type { HubId } from '../../shared/patchday.ts'
import { Button } from '../components/ui/button.tsx'
import type { Route } from '../nav.tsx'
import { moveNavFocus } from './useShellKeys.ts'
import { hubCurrent, hubTarget, type ResolvedHub } from './visible-hubs.ts'

export interface HubNavProps {
  hubs: readonly ResolvedHub[]
  route: Route
  lastSub: Partial<Record<HubId, Route['screen']>>
  disabled: boolean
  onSelectHub: (targetScreen: Route['screen']) => void
}

/**
 * Six-hub primary navigation row. Stays on a single row (no flex-wrap), visible and enabled on welcome and
 * pick-folder, disabled only while startup recovery is running.
 */
export function HubNav({ hubs, route, lastSub, disabled, onSelectHub }: HubNavProps) {
  return (
    <nav
      aria-label="Primary"
      className="flex max-w-full min-w-0 items-center gap-0.5 overflow-x-auto overflow-y-hidden pb-1.5 [scrollbar-width:thin] sm:gap-1"
      onKeyDown={moveNavFocus}
    >
      {hubs.map((hub) => {
        const current = hubCurrent(hub, route)
        const active = current !== undefined
        return (
          <Button
            key={hub.id}
            variant={active ? 'secondary' : 'ghost'}
            size="sm"
            className="motion-nav-item shrink-0 whitespace-nowrap px-2 focus-visible:-outline-offset-2 sm:px-2.5"
            onFocus={event => event.currentTarget.scrollIntoView?.({ inline: 'nearest', block: 'nearest' })}
            disabled={disabled}
            aria-current={current}
            onClick={() => onSelectHub(hubTarget(hub, lastSub))}
          >
            {hub.label}
          </Button>
        )
      })}
    </nav>
  )
}

export interface AboutButtonProps {
  active: boolean
  disabled: boolean
  onClick: () => void
}

/** Gear button in the header brand row. Accessible name is exactly "About". */
export function AboutButton({ active, disabled, onClick }: AboutButtonProps) {
  return (
    <Button
      variant={active ? 'secondary' : 'ghost'}
      size="sm"
      disabled={disabled}
      aria-current={active ? 'page' : undefined}
      onClick={onClick}
    >
      <Settings className="size-4" aria-hidden="true" />
      About
    </Button>
  )
}

// v0.11.0 hub shell (docs/plan/v0.11.0-patch-day.md). Built against the frozen HubShellProps contract:
// App.tsx builds every piece and the shell lays them out. Never mounted while HUBS_READY is false.
import { useCallback, useMemo, useRef, type ReactNode } from 'react'
import { APP_TITLE } from '../../shared/app.ts'
import type { BannerId } from '../../shared/patchday.ts'
import { Emblem } from '../components/Emblem.tsx'
import { Button } from '../components/ui/button.tsx'
import { Toaster } from '../components/ui/sonner.tsx'
import { useOptionalApi } from '../fixes/optional-api.ts'
import type { Route } from '../nav.tsx'
import { BackBar } from './BackBar.tsx'
import { BannerSlot } from './BannerSlot.tsx'
import { useShellFlagOverrides } from './flags-context.tsx'
import { HUB_OF } from './hubs.ts'
import { AboutButton, HubNav } from './HubNav.tsx'
import { HubSubTabs } from './HubSubTabs.tsx'
import { useShellHistory } from './nav-history.ts'
import { RouteAnnouncer } from './RouteAnnouncer.tsx'
import { ScreenFrame } from './ScreenFrame.tsx'
import { SkipToScreen } from './SkipToScreen.tsx'
import { focusScreenTarget, useRouteFocus } from './useRouteFocus.ts'
import { useShellKeys } from './useShellKeys.ts'
import { visibleHubs } from './visible-hubs.ts'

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

export function HubShell({
  recoveryPending,
  recoveryWait,
  banners,
  screen,
  playButton,
  footer
}: HubShellProps): ReactNode {
  const api = useOptionalApi()
  const flagOverrides = useShellFlagOverrides()
  const hubs = useMemo(() => visibleHubs(flagOverrides), [flagOverrides])
  const { route, lastSub, canGoBack, backTarget, lastNavWasBack, restoreScrollY, openHub, openTab, goBack } =
    useShellHistory()

  const screenRef = useRef<HTMLDivElement | null>(null)

  useRouteFocus({
    route,
    pending: recoveryPending,
    screenRef,
    isBack: lastNavWasBack,
    restoreScrollY
  })

  useShellKeys({
    disabled: recoveryPending,
    canGoBack,
    onBack: goBack
  })

  const handleSkipToScreen = useCallback(() => {
    if (screenRef.current) {
      focusScreenTarget(screenRef.current)
    }
  }, [])

  const currentHubId = HUB_OF[route.screen]
  const activeHub = currentHubId ? hubs.find((h) => h.id === currentHubId) ?? null : null
  const showBack = canGoBack && backTarget !== null
  const showSubTabs = activeHub !== null && activeHub.tabs.length > 0

  return (
    <div className="flex min-h-screen flex-col bg-background text-foreground">
      <SkipToScreen disabled={recoveryPending} onSkip={handleSkipToScreen} />

      <header className="border-b border-border bg-card/80 backdrop-blur-xs">
        <div className="mx-auto flex w-full max-w-3xl flex-col gap-2 px-5 py-3">
          <div className="flex items-center justify-between gap-4">
            <div className="flex items-center gap-2.5">
              <Emblem className="size-8" />
              <span className="text-base font-semibold tracking-tight">{APP_TITLE}</span>
            </div>
            <div className="flex items-center gap-2">
              {api && (
                <Button
                  variant={route.screen === 'ai-helpers' ? 'secondary' : 'ghost'}
                  size="sm"
                  disabled={recoveryPending}
                  aria-current={route.screen === 'ai-helpers' ? 'page' : undefined}
                  onClick={() => openHub({ screen: 'ai-helpers' })}
                >
                  AI helpers
                </Button>
              )}
              <AboutButton
                active={route.screen === 'about'}
                disabled={recoveryPending}
                onClick={() => openHub({ screen: 'about' })}
              />
              {!recoveryPending && playButton}
            </div>
          </div>

          <HubNav
            hubs={hubs}
            route={route}
            lastSub={lastSub}
            disabled={recoveryPending}
            onSelectHub={(targetScreen) => openHub({ screen: targetScreen } as Route)}
          />

          {(showBack || showSubTabs) && (
            <div className="flex flex-wrap items-center gap-2 border-t border-border/60 pt-2">
              {showBack && backTarget && (
                <BackBar targetScreen={backTarget.screen} disabled={recoveryPending} onBack={goBack} />
              )}
              {showSubTabs && activeHub && (
                <HubSubTabs hub={activeHub} route={route} disabled={recoveryPending} onSelectTab={openTab} />
              )}
            </div>
          )}
        </div>
      </header>

      <div className="mx-auto flex w-full max-w-3xl flex-1 flex-col gap-4 px-5 py-6">
        {recoveryPending ? (
          recoveryWait
        ) : (
          <>
            <BannerSlot banners={banners} routeKey={route} />
            <ScreenFrame ref={screenRef} screen={route.screen}>
              {screen}
            </ScreenFrame>
          </>
        )}
      </div>

      <footer className="border-t border-border bg-card/60">
        <div className="mx-auto w-full max-w-3xl px-5 py-3 text-center text-sm text-muted-foreground">{footer}</div>
      </footer>

      <RouteAnnouncer route={route} pending={recoveryPending} />
      <Toaster />
    </div>
  )
}

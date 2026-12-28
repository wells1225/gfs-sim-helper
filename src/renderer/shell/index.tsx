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
  const {
    route, lastSub, canGoBack, backTarget, canGoForward, forwardTarget,
    lastNavRestoresScroll, restoreScrollY, departedScrollY, openHub, openTab, goBack, goForward
  } = useShellHistory()
  const previousScreen = useRef(route.screen)
  const screenPhase = useRef<0 | 1>(0)
  if (previousScreen.current !== route.screen) {
    previousScreen.current = route.screen
    screenPhase.current = screenPhase.current === 0 ? 1 : 0
  }

  const screenRef = useRef<HTMLDivElement | null>(null)

  useRouteFocus({
    route,
    pending: recoveryPending,
    screenRef,
    restoreScroll: lastNavRestoresScroll,
    restoreScrollY,
    departedScrollY
  })

  useShellKeys({
    disabled: recoveryPending,
    canGoBack,
    canGoForward,
    onBack: goBack,
    onForward: goForward
  })

  const handleSkipToScreen = useCallback(() => {
    if (screenRef.current) {
      focusScreenTarget(screenRef.current, { reveal: true })
    }
  }, [])

  const currentHubId = HUB_OF[route.screen]
  const activeHub = currentHubId ? hubs.find((h) => h.id === currentHubId) ?? null : null
  const showBack = canGoBack && backTarget !== null
  const showForward = canGoForward && forwardTarget !== null
  const showSubTabs = activeHub !== null && activeHub.tabs.length > 0

  return (
    <div className="flex min-h-screen flex-col text-foreground">
      <SkipToScreen disabled={recoveryPending} onSkip={handleSkipToScreen} />

      <header className="border-b border-border bg-card/90 shadow-xs">
        <div className="mx-auto flex w-full max-w-4xl flex-col gap-1.5 px-3 py-2 sm:px-5">
          <div className="flex flex-wrap items-center justify-between gap-1.5">
            <button
              type="button"
              disabled={recoveryPending || route.screen === 'start' || route.screen === 'welcome'}
              aria-current={route.screen === 'what-happened' ? 'page' : undefined}
              onClick={() => openHub({ screen: 'what-happened' })}
              className="group -mx-1.5 flex cursor-pointer items-center gap-2.5 rounded-xl px-1.5 py-0.5 text-left transition-colors hover:bg-accent/60 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring disabled:cursor-default disabled:hover:bg-transparent"
            >
              <Emblem className="size-8 sm:size-9" />
              <span>
                <span className="block font-display text-xl font-bold leading-tight tracking-tight">{APP_TITLE}</span>
                <span className="sr-only"> home</span>
                <span aria-hidden="true" className="hidden text-[0.6875rem] text-muted-foreground sm:block">
                  Game &amp; mod studio
                </span>
              </span>
            </button>
            <div className="flex min-w-0 flex-wrap items-center gap-1">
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

          {(showBack || showForward || showSubTabs) && (
            <div className="flex flex-wrap items-center gap-1 border-t border-border/60 pt-1">
              <BackBar
                backTarget={backTarget}
                forwardTarget={forwardTarget}
                disabled={recoveryPending}
                onBack={goBack}
                onForward={goForward}
              />
              {showSubTabs && activeHub && (
                <HubSubTabs hub={activeHub} route={route} disabled={recoveryPending} onSelectTab={openTab} />
              )}
            </div>
          )}
        </div>
      </header>

      <div className="mx-auto flex w-full max-w-4xl flex-1 flex-col gap-4 px-3 py-4 sm:px-5">
        {recoveryPending ? (
          recoveryWait
        ) : (
          <>
            <BannerSlot banners={banners} routeKey={route} />
            <ScreenFrame ref={screenRef} screen={route.screen} phase={screenPhase.current}>
              {screen}
            </ScreenFrame>
          </>
        )}
      </div>

      <footer className="border-t border-border bg-secondary/70">
        <div className="mx-auto w-full max-w-4xl px-3 py-3 text-center text-sm text-muted-foreground sm:px-5">{footer}</div>
      </footer>

      <RouteAnnouncer route={route} pending={recoveryPending} />
      <Toaster />
    </div>
  )
}

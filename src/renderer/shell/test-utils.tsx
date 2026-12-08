import type { ReactElement, ReactNode } from 'react'
import { BANNER_IDS, type BannerId } from '../../shared/patchday.ts'
import { ApiProvider } from '../api.tsx'
import { NavProvider, useNav, type NavContextValue, type Route } from '../nav.tsx'
import { SessionProvider } from '../session.tsx'
import type { FakeApi } from '../testing/fake-api.ts'
import { ShellFlagsContext } from './flags-context.tsx'
import { TITLE_OF } from './hubs.ts'
import { HubShell, type HubShellProps } from './index.tsx'
import type { ShellFlags } from './visible-hubs.ts'

export const TEST_FOOTER =
  'Your existing saves and households are never overwritten · A backup is made before any change'

export function emptyBanners(overrides: Partial<Record<BannerId, ReactNode>> = {}): Record<BannerId, ReactNode> {
  const map = {} as Record<BannerId, ReactNode>
  for (const id of BANNER_IDS) {
    map[id] = overrides[id] ?? null
  }
  return map
}

export interface RenderHubShellOptions {
  initialRoute?: Route
  api?: FakeApi
  flags?: Partial<ShellFlags>
  recoveryPending?: boolean
  recoveryWait?: ReactNode
  banners?: Partial<Record<BannerId, ReactNode>>
  playButton?: ReactNode
  footer?: ReactNode
  renderScreen?: (route: Route) => ReactNode
}

function DefaultScreen({ route }: { route: Route }) {
  return (
    <main>
      <h1>{TITLE_OF[route.screen]}</h1>
      <output data-testid="current-route">{JSON.stringify(route)}</output>
    </main>
  )
}

export function renderHubShell<R extends { rerender(ui: ReactElement): void }>(
  renderFn: (ui: ReactElement) => R,
  options: RenderHubShellOptions = {}
) {
  const {
    initialRoute = { screen: 'what-happened' },
    api,
    flags,
    recoveryPending = false,
    recoveryWait = null,
    banners,
    playButton = <button type="button">Play The Sims 4</button>,
    footer = TEST_FOOTER,
    renderScreen
  } = options

  let latestNav!: NavContextValue

  function Harness({
    pending,
    wait,
    bannerMap,
    play,
    foot
  }: {
    pending: boolean
    wait: ReactNode
    bannerMap: Record<BannerId, ReactNode>
    play: ReactNode
    foot: ReactNode
  }) {
    const nav = useNav()
    latestNav = nav
    const screenNode = pending ? null : renderScreen ? renderScreen(nav.route) : <DefaultScreen route={nav.route} />
    const props: HubShellProps = {
      recoveryPending: pending,
      recoveryWait: pending ? wait : null,
      banners: pending ? emptyBanners() : bannerMap,
      screen: screenNode,
      playButton: pending ? null : play,
      footer: foot
    }
    return <HubShell {...props} />
  }

  const wrap = (inner: ReactNode): ReactElement => {
    const withProviders = (
      <SessionProvider>
        <NavProvider initial={initialRoute}>
          <ShellFlagsContext.Provider value={flags}>{inner}</ShellFlagsContext.Provider>
        </NavProvider>
      </SessionProvider>
    )
    return api ? <ApiProvider value={api}>{withProviders}</ApiProvider> : withProviders
  }

  const resolvedBanners = emptyBanners(banners)
  const result = renderFn(
    wrap(
      <Harness
        pending={recoveryPending}
        wait={recoveryWait}
        bannerMap={resolvedBanners}
        play={playButton}
        foot={footer}
      />
    )
  )

  return {
    ...result,
    getNav: () => latestNav,
    rerenderShell(next: Partial<RenderHubShellOptions>) {
      const nextPending = next.recoveryPending ?? recoveryPending
      const nextWait = next.recoveryWait !== undefined ? next.recoveryWait : recoveryWait
      const nextBanners = next.banners ? emptyBanners(next.banners) : resolvedBanners
      const nextPlay = next.playButton !== undefined ? next.playButton : playButton
      const nextFoot = next.footer !== undefined ? next.footer : footer
      result.rerender(
        wrap(
          <Harness
            pending={nextPending}
            wait={nextWait}
            bannerMap={nextBanners}
            play={nextPlay}
            foot={nextFoot}
          />
        )
      )
    }
  }
}

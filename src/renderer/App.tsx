import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { APP_TITLE } from '../shared/app.ts'
import type { Progress, StartupRecovery } from '../shared/model.ts'
import { CC_INSPECTOR_READY, HUBS_READY, PLAY_SETS_READY, STUDIO3D_READY, THEMEPACK_READY } from '../shared/model.ts'
import { About } from './About.tsx'
import { ProvidersScreen } from './assist/ProvidersScreen.tsx'
import { AskScreen } from './assist/AskScreen.tsx'
import { KeySetupScreen } from './assist/KeySetupScreen.tsx'
import { CcInspectorScreen } from './ccinspector/CcInspectorScreen.tsx'
import { Emblem } from './components/Emblem.tsx'
import { StatusText } from './components/motion/MotionPrimitives.tsx'
import { Button } from './components/ui/button.tsx'
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from './components/ui/card.tsx'
import { Toaster } from './components/ui/sonner.tsx'
import { FiftyFiftyScreen } from './fiftyfifty/FiftyFiftyScreen.tsx'
import { ResumeBanner } from './fiftyfifty/ResumeBanner.tsx'
import { FIXES_READY } from './fixes/feature.ts'
import { HistoryScreen } from './fixes/HistoryScreen.tsx'
import { ModsScreen } from './fixes/ModsScreen.tsx'
import { useOptionalApi } from './fixes/optional-api.ts'
import { RecoveryNotice } from './fixes/RecoveryNotice.tsx'
import { useMotionPreference } from './lib/motion.ts'
import { NavProvider, useNav, type Route } from './nav.tsx'
import { MAKER_READY } from './maker/feature.ts'
import { ModMakerScreen } from './maker/ModMakerScreen.tsx'
import { Studio3dScreen } from './studio3d/Studio3dScreen.tsx'
import { ThemePackScreen } from './themepack/ThemePackScreen.tsx'
import { PatchGuardBanner } from './patchguard/PatchGuardBanner.tsx'
import { PlayButton } from './patchguard/PlayButton.tsx'
import { PatchDayScreen } from './patchday/PatchDayScreen.tsx'
import { PlaySetsBanner, PlaySetsScreen } from './playsets/index.tsx'
import { AskTylerScreen } from './requests/AskTylerScreen.tsx'
import { AskTylerSetupScreen } from './requests/AskTylerSetupScreen.tsx'
import { REQUESTS_READY } from './requests/feature.ts'
import { SAVE_COPIES_READY } from './savecopies/feature.ts'
import { SaveCopiesScreen } from './savecopies/SaveCopiesScreen.tsx'
import { CheckUp } from './screens/CheckUp.tsx'
import { PickFolder } from './screens/PickFolder.tsx'
import { SendToTyler } from './screens/SendToTyler.tsx'
import { Start } from './screens/Start.tsx'
import { Welcome } from './screens/Welcome.tsx'
import { SetupWizard } from './setup/SetupWizard.tsx'
import { WhatHappened } from './screens/WhatHappened.tsx'
import { SessionProvider } from './session.tsx'
import { HubShell } from './shell/index.tsx'
import { hasOpenOverlay } from './shell/useShellKeys.ts'
import { SHARE_READY } from './share/feature.ts'
import { OldSavesScreen } from './share/OldSavesScreen.tsx'
import { SetupScreen } from './share/SetupScreen.tsx'
import { ShareBanner } from './share/ShareBanner.tsx'
import { ShareScreen } from './share/ShareScreen.tsx'
import { SharingSettingsScreen } from './share/SharingSettingsScreen.tsx'
import { UpdateBanner } from './update/UpdateBanner.tsx'
import { UpdateRow } from './update/UpdateRow.tsx'

const RECOVERY_WAIT_DELAY_MS = 250

function renderScreen(route: Route, hasApi: boolean) {
  switch (route.screen) {
    case 'start':
      return <Start />
    case 'welcome':
      return <Welcome />
    case 'setup-wizard':
      return <SetupWizard mode="reopen" />
    case 'pick-folder':
      return <PickFolder />
    case 'what-happened':
      return <WhatHappened />
    case 'check-up':
      return <CheckUp />
    case 'send-to-tyler':
      return <SendToTyler />
    case 'about':
      return (
        <>
          <About />
          {hasApi && <UpdateRow />}
        </>
      )
    case 'mods':
      return <ModsScreen />
    case 'history':
      return <HistoryScreen />
    case 'fifty-fifty':
      return <FiftyFiftyScreen />
    case 'ai-helpers':
      return <ProvidersScreen />
    case 'ask-for-help':
      return <AskScreen initialProvider={route.provider} />
    case 'key-setup':
      return <KeySetupScreen />
    case 'share':
      return <ShareScreen />
    case 'share-setup':
      return <SetupScreen />
    case 'share-old-saves':
      return <OldSavesScreen />
    case 'share-settings':
      return <SharingSettingsScreen />
    case 'patch-day':
      return <PatchDayScreen />
    case 'save-copies':
      return <SaveCopiesScreen />
    case 'ask-tyler':
      return <AskTylerScreen initialText={route.initialText} />
    case 'ask-tyler-setup':
      return <AskTylerSetupScreen />
    case 'mod-maker':
      return <ModMakerScreen fixProjectId={route.fixProjectId} fixGroupId={route.fixGroupId} />
    case 'studio3d':
      return <Studio3dScreen initialPrompt={route.initialPrompt} autoInstall3d={route.autoInstall3d} />
    case 'theme-packs':
      return <ThemePackScreen />
    case 'cc-inspector':
      return <CcInspectorScreen />
    case 'play-sets':
      return <PlaySetsScreen />
  }
}

function recoveryProgressCopy(progress: Progress | null): { label: string; detail: string | null } | null {
  if (!progress) return null
  if (progress.task === 'backup') {
    if (progress.total === null) {
      return { label: 'Making a safety copy first...', detail: 'Counting files to protect...' }
    }
    const verb = progress.stage === 'checking' ? 'Checking' : 'Copying'
    return {
      label: 'Making a safety copy first...',
      detail: `${verb} ${progress.done.toLocaleString()} of ${progress.total.toLocaleString()} files`
    }
  }
  if (progress.task === 'fix') {
    return {
      label: 'Putting files back...',
      detail:
        progress.total !== null ? `${progress.done.toLocaleString()} of ${progress.total.toLocaleString()} steps` : null
    }
  }
  return null
}

function Shell() {
  const api = useOptionalApi()
  const { route, go } = useNav()
  useMotionPreference()
  const stageRef = useRef<HTMLDivElement>(null)
  useLayoutEffect(() => {
    // A link partway down a long page should never open the next screen halfway through its steps.
    const stage = stageRef.current
    if (stage && stage.getBoundingClientRect().top < 0) stage.scrollIntoView({ block: 'start' })
  }, [route.screen])
  const prevScreenRef = useRef(route.screen)
  const screenPhaseRef = useRef<0 | 1>(0)
  if (prevScreenRef.current !== route.screen) {
    prevScreenRef.current = route.screen
    screenPhaseRef.current = screenPhaseRef.current === 0 ? 1 : 0
  }
  const [recoveryState, setRecoveryState] = useState<{ api: NonNullable<typeof api>; value: StartupRecovery } | null>(
    null
  )
  const [showRecoveryWait, setShowRecoveryWait] = useState(false)
  const [recoveryProgress, setRecoveryProgress] = useState<Progress | null>(null)

  const recovery = api !== null && recoveryState?.api === api ? recoveryState.value : null
  const recoveryPending = api !== null && recovery === null
  const recoveryPendingRef = useRef(recoveryPending)
  recoveryPendingRef.current = recoveryPending

  useEffect(() => {
    if (!api) return
    let cancelled = false
    api
      .invoke('journal:recovery')
      .then((answer) => {
        if (!cancelled) setRecoveryState({ api, value: answer })
      })
      .catch(() => {
        if (!cancelled) setRecoveryState({ api, value: { status: 'failed' } })
      })
    return () => {
      cancelled = true
    }
  }, [api])

  useEffect(() => {
    if (!api || !recoveryPending) {
      setShowRecoveryWait(false)
      setRecoveryProgress(null)
      return
    }
    const timer = setTimeout(() => {
      setShowRecoveryWait(true)
    }, RECOVERY_WAIT_DELAY_MS)
    const unsubscribe = api.onProgress((progress) => {
      if (progress.task === 'backup' || progress.task === 'fix') {
        setRecoveryProgress(progress)
      }
    })
    return () => {
      clearTimeout(timer)
      unsubscribe()
    }
  }, [api, recoveryPending])

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (recoveryPendingRef.current) return
      if ((event.ctrlKey || event.metaKey) && event.shiftKey && event.key.toLowerCase() === 'k') {
        if (event.defaultPrevented || hasOpenOverlay()) return
        event.preventDefault()
        go({ screen: 'key-setup' })
      }
    }
    window.addEventListener('keydown', onKeyDown)
    return () => {
      window.removeEventListener('keydown', onKeyDown)
    }
  }, [go])

  const navGroups = [
    {
      label: 'Care',
      items: [
        { label: 'Check-up', screen: 'check-up' },
        ...(FIXES_READY ? [{ label: 'Your mods', screen: 'mods' as const }] : []),
        ...(SAVE_COPIES_READY ? [{ label: 'Save copies', screen: 'save-copies' as const }] : []),
        ...(PLAY_SETS_READY ? [{ label: 'Play sets', screen: 'play-sets' as const }] : []),
        ...(SHARE_READY ? [{ label: 'Share saves', screen: 'share' as const }] : []),
        ...(FIXES_READY ? [{ label: 'History', screen: 'history' as const }] : [])
      ]
    },
    {
      label: 'Create',
      items: [
        ...(STUDIO3D_READY ? [{ label: 'Make furniture', screen: 'studio3d' as const }] : []),
        ...(MAKER_READY ? [{ label: 'Make a mod', screen: 'mod-maker' as const }] : []),
        ...(THEMEPACK_READY ? [{ label: 'Theme Packs', screen: 'theme-packs' as const }] : []),
        ...(CC_INSPECTOR_READY ? [{ label: 'Custom content', screen: 'cc-inspector' as const }] : [])
      ]
    },
    {
      label: 'Help',
      items: [
        ...(REQUESTS_READY ? [{ label: 'Ask Tyler for a mod', screen: 'ask-tyler' as const }] : []),
        ...(api ? [{ label: 'AI helpers', screen: 'ai-helpers' as const }] : []),
        { label: 'About', screen: 'about' }
      ]
    }
  ] satisfies { label: string; items: { label: string; screen: Route['screen'] }[] }[]

  const homeDisabled = recoveryPending || route.screen === 'start' || route.screen === 'welcome'
  const progressCopy = recoveryProgressCopy(recoveryProgress)

  // The flat layout remains available if the shell flag is switched off.
  if (HUBS_READY) {
    return (
      <HubShell
        recoveryPending={recoveryPending}
        recoveryWait={
          recoveryPending ? (
            <div
              role="status"
              aria-live="polite"
              className={showRecoveryWait ? 'flex flex-1 items-center justify-center py-12' : 'flex-1'}
            >
              {showRecoveryWait && (
                <Card className="w-full max-w-lg">
                  <CardHeader>
                    <CardTitle>Checking your last session...</CardTitle>
                    <CardDescription>
                      Making sure your last change finished cleanly. Your saves and households are never touched.
                    </CardDescription>
                  </CardHeader>
                  {progressCopy && (
                    <CardContent className="text-sm text-muted-foreground">
                      <StatusText as="p" text={progressCopy.label} className="font-medium text-foreground" />
                      {progressCopy.detail && <p>{progressCopy.detail}</p>}
                    </CardContent>
                  )}
                </Card>
              )}
            </div>
          ) : null
        }
        banners={{
          // Nothing is mounted while recovery is pending, as in the flat nav.
          recovery: recoveryPending ? null : <RecoveryNotice recovery={recovery} />,
          'playsets-interrupted': recoveryPending ? null : <PlaySetsBanner />, // renders both play-set alerts until split
          'playsets-mods-off': null,
          fifty: recoveryPending ? null : <ResumeBanner />,
          'play-notice': recoveryPending ? null : <PatchGuardBanner />, // renders the game-update alert too until split
          'game-update': null,
          'app-update': recoveryPending || api === null ? null : <UpdateBanner />,
          share: recoveryPending ? null : <ShareBanner />
        }}
        screen={recoveryPending ? null : renderScreen(route, api !== null)}
        playButton={recoveryPending ? null : <PlayButton />}
        footer="Your existing saves and households are never overwritten · A backup is made before any change"
      />
    )
  }

  return (
    <div className="flex min-h-screen flex-col text-foreground">
      <header className="border-b border-border bg-card/90 shadow-xs">
        <div className="mx-auto flex w-full max-w-4xl flex-col gap-1.5 px-5 py-2">
          <div className="flex items-center justify-between gap-4">
            <button
              type="button"
              disabled={homeDisabled}
              aria-current={route.screen === 'what-happened' ? 'page' : undefined}
              onClick={() => go({ screen: 'what-happened' })}
              className="group -mx-1.5 flex cursor-pointer items-center gap-2.5 rounded-xl px-1.5 py-0.5 text-left transition-colors hover:bg-accent/60 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring disabled:cursor-default disabled:hover:bg-transparent"
            >
              <Emblem className="size-9" />
              <span>
                <span className="block font-display text-xl font-bold leading-tight tracking-tight">{APP_TITLE}</span>
                <span className="sr-only"> home</span>
                <span aria-hidden="true" className="hidden text-[0.6875rem] text-muted-foreground sm:block">
                  Game &amp; mod studio
                </span>
              </span>
            </button>
            {!recoveryPending && <PlayButton />}
          </div>

          <nav aria-label="Primary" className="grid gap-0.5 border-t pt-1.5">
            {navGroups.map(({ label, items }) => items.length > 0 && (
              <div key={label} className="grid grid-cols-[3.75rem_1fr] items-baseline gap-1 sm:grid-cols-[4.5rem_1fr]">
                <span className="text-[0.6875rem] font-semibold tracking-wider text-muted-foreground uppercase">{label}</span>
                <div className="flex min-w-0 flex-wrap gap-0.5 border-l pl-1 sm:pl-2">
                  {items.map((item) => {
                    const active = route.screen === item.screen
                    return (
                      <Button
                        key={item.screen}
                        variant={active ? 'secondary' : 'ghost'}
                        size="sm"
                        className="motion-nav-item min-h-7 px-2 py-1 text-[0.8125rem] aria-current:bg-accent aria-current:text-accent-foreground sm:px-2.5"
                        disabled={recoveryPending}
                        aria-current={active ? 'page' : undefined}
                        onClick={() => go({ screen: item.screen })}
                      >
                        {item.label}
                      </Button>
                    )
                  })}
                </div>
              </div>
            ))}
          </nav>
        </div>
      </header>

      <div className="mx-auto flex w-full max-w-4xl flex-1 flex-col gap-4 px-5 py-4">
        {recoveryPending ? (
          <div
            role="status"
            aria-live="polite"
            className={showRecoveryWait ? 'flex flex-1 items-center justify-center py-12' : 'flex-1'}
          >
            {showRecoveryWait && (
              <Card className="w-full max-w-lg">
                <CardHeader>
                  <CardTitle>Checking your last session...</CardTitle>
                  <CardDescription>
                    Making sure your last change finished cleanly. Your saves and households are never touched.
                  </CardDescription>
                </CardHeader>
                {progressCopy && (
                  <CardContent className="text-sm text-muted-foreground">
                    <StatusText as="p" text={progressCopy.label} className="font-medium text-foreground" />
                    {progressCopy.detail && <p>{progressCopy.detail}</p>}
                  </CardContent>
                )}
              </Card>
            )}
          </div>
        ) : (
          <>
            {api !== null && <UpdateBanner />}
            <PatchGuardBanner />
            <PlaySetsBanner />
            <ShareBanner />
            <RecoveryNotice recovery={recovery} />
            <ResumeBanner />
            <div
              ref={stageRef}
              data-testid="screen-stage"
              className={screenPhaseRef.current === 0 ? 'flex-1 scroll-mt-4 motion-page-enter-a' : 'flex-1 scroll-mt-4 motion-page-enter-b'}
            >
              {renderScreen(route, api !== null)}
            </div>
          </>
        )}
      </div>

      <footer className="border-t border-border bg-secondary/70">
        <div className="mx-auto w-full max-w-4xl px-5 py-3 text-center text-sm text-muted-foreground">
          {/* PR 14 changes this line again when Share saves lands (briefs/pr-14.md, contract request 9). */}
          Your existing saves and households are never overwritten · A backup is made before any change
        </div>
      </footer>

      <Toaster />
    </div>
  )
}

export function App({ initialRoute = { screen: 'start' } }: { initialRoute?: Route } = {}) {
  return (
    <SessionProvider>
      <NavProvider initial={initialRoute}>
        <Shell />
      </NavProvider>
    </SessionProvider>
  )
}

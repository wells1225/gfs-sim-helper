import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react'
import type { AssistStatus, Studio3dAddonStatus, Studio3dPcCheckResult, Studio3dProject } from '../../shared/model.ts'
import { useApi } from '../api.tsx'
import { CreateRoutingBanner } from '../create/CreateRoutingBanner.tsx'
import { Local3dPromptDialog } from '../create/Local3dPromptDialog.tsx'
import { isLocalGpuCapableTier, resolveCreateRouting, shouldOfferLocal3dPopup } from '../create/routing.ts'
import { claimFirstCreationCelebration, dismissLocal3dPrompt, isLocal3dPromptDismissed } from '../lib/preferences.ts'
import { useOptionalNav } from '../nav.tsx'
import { ModularBuilder } from './builder/ModularBuilder.tsx'
import type { ChairDraft } from './builder/chair-draft.ts'
import { Creations } from './creations/Creations.tsx'
import { DescribeMode } from './describe/DescribeMode.tsx'
import { PhotoMode } from './photo/PhotoMode.tsx'
import { PictureMode } from './picture/PictureMode.tsx'
import { AddonSetup } from './setup/AddonSetup.tsx'

const jumpStyle = 'min-h-8 cursor-pointer text-sm font-medium text-primary underline underline-offset-4'

function editing() {
  const active = document.activeElement
  return active instanceof HTMLElement && (active.matches('input, textarea, select') || active.isContentEditable)
}

function jumpTo(id: string, block: ScrollLogicalPosition = 'start') {
  const target = document.getElementById(id)
  target?.focus({ preventScroll: true })
  target?.scrollIntoView?.({ block, behavior: 'instant' })
}

/** The 3D Creator: Picture mode and the builder work with no download; the add-on card sets up the other ways to make things. */
export function Studio3dScreen({
  initialPrompt,
  autoInstall3d
}: {
  initialPrompt?: string
  autoInstall3d?: boolean
}) {
  const api = useApi()
  const nav = useOptionalNav()
  const [projects, setProjects] = useState<Studio3dProject[] | null | 'failed'>(null)
  const [openId, setOpenId] = useState<string | null>(null)
  const [justCreatedId, setJustCreatedId] = useState<string | null>(null)
  const pendingCreation = useRef<{ id: string; deferReveal: boolean } | null>(null)
  const [deferredId, setDeferredId] = useState<string | null>(null)
  const deferred = deferredId && Array.isArray(projects) && projects.find((project) => project.id === deferredId)
  const [missingCreation, setMissingCreation] = useState(false)
  const [refreshing, setRefreshing] = useState(false)
  const [showFirstConfetti, setShowFirstConfetti] = useState(false)
  const [pcCheck, setPcCheck] = useState<Studio3dPcCheckResult | null>(null)
  const [addonStatus, setAddonStatus] = useState<Studio3dAddonStatus | null>(null)
  const [assistStatus, setAssistStatus] = useState<AssistStatus | null>(null)
  const [promptDismissed, setPromptDismissed] = useState<boolean>(() => isLocal3dPromptDismissed())
  const [popupOpen, setPopupOpen] = useState(false)
  const [autoInstallSignal, setAutoInstallSignal] = useState(0)
  const autoInstallConsumedRef = useRef(false)
  const [builderDraft, setBuilderDraft] = useState<ChairDraft | null>(null)
  const asked = useRef(0)
  const lowMemory = pcCheck?.tier === 'tight-local'

  const reveal = useCallback((id: string) => {
    setDeferredId(null)
    setOpenId(id)
    setJustCreatedId(id)
    if (claimFirstCreationCelebration()) setShowFirstConfetti(true)
  }, [])

  const refresh = useCallback(async () => {
    const ticket = ++asked.current
    setRefreshing(true)
    const list = await api.invoke('studio3d:projects').catch(() => null)
    if (ticket !== asked.current) return
    setRefreshing(false)
    const pending = pendingCreation.current
    if (list === null) {
      // Keep any swatch editor mounted while she's typing.
      const keepEditor = pending !== null && editing()
      setProjects((current) => keepEditor && Array.isArray(current) ? current : 'failed')
      setMissingCreation(pending !== null)
      return
    }
    setProjects(list)
    const retryFocused = document.activeElement?.id === 'studio3d-retry'
    if (pending === null) {
      if (retryFocused) jumpTo('studio3d-creations')
      return
    }
    // A successful build can precede its entry in the list. Keep the request across retries.
    if (!list.some((project) => project.id === pending.id)) {
      setMissingCreation(true)
      return
    }
    pendingCreation.current = null
    setMissingCreation(false)
    // Keep a draft or a warning in view unless she explicitly returned to refresh the list.
    if (editing() || (pending.deferReveal && !retryFocused)) setDeferredId(pending.id)
    else reveal(pending.id)
  }, [api, reveal])

  useLayoutEffect(() => {
    if (missingCreation && !pendingCreation.current?.deferReveal && !editing()) jumpTo('studio3d-retry', 'center')
  }, [missingCreation])

  const handleCreated = useCallback(
    (projectId: string, deferReveal = false) => {
      pendingCreation.current = { id: projectId, deferReveal }
      setDeferredId(null)
      setMissingCreation(false)
      void refresh()
    },
    [refresh]
  )

  useEffect(() => {
    void refresh()
    return () => {
      asked.current++
    }
  }, [refresh])

  useEffect(() => {
    let active = true
    void api
      .invoke('studio3d:pc-status')
      .then((status) => {
        if (active) setPcCheck(status?.lastCheck ?? null)
      })
      .catch(() => {
        // Leave standard UI note if PC status could not be read.
      })
    void api
      .invoke('assist:status')
      .then((status) => {
        if (active) setAssistStatus(status)
      })
      .catch(() => {
        // Leave default provider state when assist status is unavailable.
      })
    return () => {
      active = false
    }
  }, [api])

  const offerLocalPopup = shouldOfferLocal3dPopup({
    pcCheck,
    addon: addonStatus,
    dismissed: promptDismissed
  })

  useEffect(() => {
    if (offerLocalPopup) setPopupOpen(true)
  }, [offerLocalPopup])

  useEffect(() => {
    if (!autoInstall3d || autoInstallConsumedRef.current) return
    if (!addonStatus?.ready) return
    autoInstallConsumedRef.current = true
    nav?.go(
      { screen: 'studio3d', ...(initialPrompt !== undefined ? { initialPrompt } : {}) },
      { replace: true }
    )
    setAutoInstallSignal((n) => n + 1)
    document.querySelector('[data-testid="studio3d-addon-setup"]')?.scrollIntoView?.({ block: 'start' })
  }, [autoInstall3d, addonStatus?.ready, initialPrompt, nav])

  const routingSummary =
    pcCheck !== null
      ? resolveCreateRouting({
          surface: 'furniture',
          pcCheck,
          addon: addonStatus,
          chatgptReady: assistStatus?.plan === 'ready',
          claudeKeyReady: assistStatus?.key === 'set'
        })
      : null

  const popupTier = pcCheck && isLocalGpuCapableTier(pcCheck.tier) ? pcCheck.tier : null

  return (
    <section aria-labelledby="studio3d-title" className="space-y-6">
      {popupTier && (
        <Local3dPromptDialog
          open={popupOpen}
          tier={popupTier}
          addon={addonStatus}
          onAccept={() => {
            dismissLocal3dPrompt()
            setPromptDismissed(true)
            setPopupOpen(false)
            setAutoInstallSignal((n) => n + 1)
            document.querySelector('[data-testid="studio3d-addon-setup"]')?.scrollIntoView?.({ block: 'start' })
          }}
          onDecline={() => {
            dismissLocal3dPrompt()
            setPromptDismissed(true)
          }}
          onClose={() => setPopupOpen(false)}
          onOpenChatGpt={() => {
            setPopupOpen(false)
            nav?.go({ screen: 'ai-helpers' })
          }}
          onOpenKeySetup={() => {
            setPopupOpen(false)
            nav?.go({ screen: 'key-setup' })
          }}
        />
      )}
      <header className="space-y-1">
        <h1 id="studio3d-title" className="studio-heading font-display text-3xl font-semibold leading-tight tracking-tight">
          Make furniture
        </h1>
        <p className="text-muted-foreground">Make your own decor for The Sims 4. You choose when anything goes into your game.</p>
        <div role="group" aria-label="Jump to" className="flex flex-wrap gap-x-3 gap-y-1 sm:gap-x-5">
          <button type="button" className={jumpStyle} onClick={() => jumpTo('studio3d-build')}>
            Build your own
          </button>
          <button
            type="button"
            className={`${jumpStyle} grid place-items-center`}
            aria-describedby={deferred ? 'studio3d-update' : undefined}
            onClick={() => deferred ? reveal(deferred.id) : jumpTo('studio3d-creations')}
          >
            {/* Reserve both labels' space so a background completion can't wrap the row above her draft. */}
            <span className="col-start-1 row-start-1 aria-hidden:invisible" aria-hidden={Boolean(deferred)}>Your creations</span>
            <span className="col-start-1 row-start-1 aria-hidden:invisible" aria-hidden={!deferred}>View new creation</span>
          </button>
          <button
            type="button"
            className={jumpStyle}
            aria-label="Make a picture from words on this PC"
            onClick={() => jumpTo('local-picture-prompt', 'center')}
          >
            Picture from words on this PC
          </button>
        </div>
        <span id="studio3d-update" role="status" className="sr-only">
          {deferred && `${deferred.title} is in Your creations. Choose View new creation when you’re ready.`}
          {missingCreation && 'Choose Refresh creations in Your creations to check for your new item.'}
        </span>
      </header>
      <PictureMode onCreated={(project) => handleCreated(project.id)} />
      <section id="studio3d-build" aria-label="Build your own" tabIndex={-1} className="scroll-mt-4 rounded-2xl">
        <ModularBuilder draft={builderDraft} onCreated={(project) => handleCreated(project.id)} />
      </section>
      {routingSummary && (
        <CreateRoutingBanner
          summary={routingSummary}
          onInstallLocal={() => {
            document.querySelector('[data-testid="studio3d-addon-setup"]')?.scrollIntoView?.({ block: 'start' })
          }}
          onSwitchToCloud={() => jumpTo('studio3d-describe')}
          onOpenChatGpt={nav ? () => nav.go({ screen: 'ai-helpers' }) : undefined}
          onOpenKeySetup={nav ? () => nav.go({ screen: 'key-setup' }) : undefined}
        />
      )}
      <section id="studio3d-describe" tabIndex={-1} className="scroll-mt-4">
        <DescribeMode initialPrompt={initialPrompt} assistStatus={assistStatus} onCreated={handleCreated} />
      </section>
      <Creations
        projects={projects}
        openId={openId}
        justCreatedId={justCreatedId}
        missingCreation={missingCreation}
        refreshing={refreshing}
        showFirstConfetti={showFirstConfetti}
        onConfettiDone={() => setShowFirstConfetti(false)}
        onOpen={(id) => {
          if (id === deferredId) setDeferredId(null)
          setOpenId(id)
          if (id !== justCreatedId) setJustCreatedId(null)
        }}
        onChanged={() => void refresh()}
      />
      <section aria-labelledby="studio3d-more" className="space-y-3">
        <h2 id="studio3d-more" className="text-xl font-semibold">
          More ways to make things
        </h2>
        <p className="text-sm text-muted-foreground">Local pictures and Photo to 3D each need a one-time download. You choose which tools to install.</p>
        <PhotoMode
          lowMemory={lowMemory}
          onBuildUsableChair={setBuilderDraft}
          onCreated={(project) => handleCreated(project.id)}
        />
        <AddonSetup
          onPcChecked={setPcCheck}
          onAddonStatusChange={setAddonStatus}
          autoInstallSignal={autoInstallSignal}
        />
      </section>
    </section>
  )
}

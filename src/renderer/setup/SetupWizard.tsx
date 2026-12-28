import {
  AlertCircle,
  ArrowLeft,
  ArrowRight,
  Box,
  Check,
  CheckCircle2,
  CircleDashed,
  Cpu,
  FolderSearch,
  HardDrive,
  Heart,
  Image as ImageIcon,
  Layers,
  LoaderCircle,
  Monitor,
  RefreshCw,
  Search,
  ShieldAlert,
  ShieldCheck,
  Sparkles,
  Wand2
} from 'lucide-react'
import { useCallback, useEffect, useRef, useState } from 'react'
import { DEDICATION } from '../../shared/app.ts'
import type {
  AssistStatus,
  LocateView,
  PlanAction,
  PlanState,
  Studio3dAddonStatus,
  Studio3dPcCheckResult
} from '../../shared/model.ts'
import { STUDIO3D_READY } from '../../shared/model.ts'
import { useApi } from '../api.tsx'
import { ExpandablePanel } from '../assist/ExpandablePanel.tsx'
import signInWithChatGpt from '../assist/sign-in-with-chatgpt-black.svg'
import '../assist/assist.css'
import { ReadingNookVignette } from '../components/CottageMotifs.tsx'
import { Alert, AlertDescription, AlertTitle } from '../components/ui/alert.tsx'
import { Badge, type BadgeProps } from '../components/ui/badge.tsx'
import { Button } from '../components/ui/button.tsx'
import { Card, CardContent, CardDescription, CardFooter, CardHeader, CardTitle } from '../components/ui/card.tsx'
import { cn } from '../lib/utils.ts'
import { useNav } from '../nav.tsx'
import { useSession } from '../session.tsx'
import { formatSize } from '../studio3d/setup/words.ts'
import {
  buildHardwareSummary,
  LOCAL_PICTURE_DOWNLOAD_BYTES,
  TIER_OFFERED_DOWNLOAD_BYTES,
  type WizardHardwareSummary
} from './model-catalog.ts'
import {
  getWizardState,
  markWizardDone,
  markWizardSkipped,
  saveWizardProgress,
  stepIndexOf,
  WIZARD_STEPS,
  type WizardStepId
} from './wizard-state.ts'

const STEP_META: Readonly<Record<WizardStepId, { number: number; shortLabel: string; label: string }>> = {
  welcome: { number: 1, shortLabel: 'Welcome', label: 'Welcome' },
  pc: { number: 2, shortLabel: 'PC & game', label: 'Your PC & game' },
  ai: { number: 3, shortLabel: 'AI helpers', label: 'AI helpers' },
  'first-object': { number: 4, shortLabel: 'First object', label: 'First object' }
}

const PLAN_DESCRIPTIONS: Record<PlanState, string> = {
  ready: 'Connected · Plan usage enabled',
  permission: 'Signed in · Allow plan usage to ask a question',
  disconnected: 'Signed out · Optional',
  connecting: 'Finish signing in with your browser',
  reauth_required: 'Sign in again to reconnect',
  unavailable: 'ChatGPT sign-in is unavailable in this installation',
  failed: 'Couldn’t finish that step. Check your connection and try again.',
  'local-only': 'Signed out on this PC. Check ChatGPT settings to finish disconnecting.',
  ineligible: 'Check that your account and workspace allow plan usage.'
}

type PlanBadgeMeta = {
  label: string
  variant: NonNullable<BadgeProps['variant']>
  icon: 'ok' | 'busy' | 'warn' | 'reauth' | 'error' | 'idle'
}

const PLAN_BADGE_META: Record<PlanState, PlanBadgeMeta> = {
  ready: { label: 'Connected', variant: 'ok', icon: 'ok' },
  permission: { label: 'Permission needed', variant: 'warn', icon: 'warn' },
  disconnected: { label: 'Optional', variant: 'secondary', icon: 'idle' },
  connecting: { label: 'Signing in…', variant: 'info', icon: 'busy' },
  reauth_required: { label: 'Reconnect needed', variant: 'warn', icon: 'reauth' },
  unavailable: { label: 'Unavailable', variant: 'secondary', icon: 'idle' },
  failed: { label: 'Needs attention', variant: 'destructive', icon: 'error' },
  'local-only': { label: 'Check ChatGPT', variant: 'warn', icon: 'warn' },
  ineligible: { label: 'Not eligible', variant: 'warn', icon: 'error' }
}

function PlanStatusIcon({ icon }: { icon: PlanBadgeMeta['icon'] }) {
  switch (icon) {
    case 'ok':
      return <CheckCircle2 aria-hidden="true" />
    case 'busy':
      return <LoaderCircle className="assist-spin" aria-hidden="true" />
    case 'warn':
      return <ShieldAlert aria-hidden="true" />
    case 'reauth':
      return <RefreshCw aria-hidden="true" />
    case 'error':
      return <AlertCircle aria-hidden="true" />
    case 'idle':
      return <CircleDashed aria-hidden="true" />
  }
}

function sameFolderPath(a: string, b: string): boolean {
  const normalize = (value: string) => value.trim().replace(/[\\/]+$/, '').toLowerCase()
  return normalize(a) === normalize(b)
}

type DetectionState =
  | { kind: 'idle' }
  | { kind: 'checking' }
  | {
      kind: 'done'
      located: LocateView | null
      locateError: boolean
      pcCheck: Studio3dPcCheckResult | null
      pcError: 'disabled' | 'failed' | null
      addon: Studio3dAddonStatus | null
      summary: WizardHardwareSummary | null
      settingsKnown: boolean
    }

export interface SetupWizardProps {
  mode?: 'first-run' | 'reopen'
  studio3dEnabled?: boolean
}

export function SetupWizard({ mode = 'first-run', studio3dEnabled = STUDIO3D_READY }: SetupWizardProps) {
  const api = useApi()
  const { go, back } = useNav()
  const { setScan } = useSession()

  const initialPersisted = useRef(getWizardState())
  const resumedFromStep =
    initialPersisted.current.status === 'in-progress' && initialPersisted.current.step !== 'welcome'
      ? initialPersisted.current.step
      : null

  const [step, setStep] = useState<WizardStepId>(() => resumedFromStep ?? 'welcome')
  const [resumedBanner, setResumedBanner] = useState<boolean>(() => resumedFromStep !== null)
  const [exiting, setExiting] = useState(false)
  const [detection, setDetection] = useState<DetectionState>({ kind: 'idle' })
  const [selectedFolder, setSelectedFolder] = useState<string | null>(null)
  const [folderSaveState, setFolderSaveState] = useState<'idle' | 'saving' | 'saved' | 'error'>('idle')

  const [assistStatus, setAssistStatus] = useState<AssistStatus | null>(null)
  const [assistLoadError, setAssistLoadError] = useState<string | null>(null)
  const [planBusy, setPlanBusy] = useState<PlanAction | undefined>(undefined)
  const [planNotice, setPlanNotice] = useState<string>('')
  const [planTransition, setPlanTransition] = useState<'connected' | 'disconnected' | 'cancelled' | null>(null)

  const mountedRef = useRef(true)
  const exitBusyRef = useRef(false)
  const detectBusyRef = useRef(false)
  const folderBusyRef = useRef(false)
  /** The folder save still running: resolves to the saved folder, or null when it failed. */
  const folderSaveRef = useRef<Promise<string | null> | null>(null)
  /** Bumped by every step move and by leaving setup, so a move that waited on a folder save never lands late. */
  const navSeqRef = useRef(0)
  const planBusyActionRef = useRef<PlanAction | null>(null)
  const planSeqRef = useRef(0)
  const stepHeadingRef = useRef<HTMLHeadingElement | null>(null)
  const hasNavigatedStepRef = useRef(false)

  useEffect(() => {
    mountedRef.current = true
    return () => {
      mountedRef.current = false
      planSeqRef.current += 1
      planBusyActionRef.current = null
    }
  }, [])

  useEffect(() => {
    if (!hasNavigatedStepRef.current) return
    stepHeadingRef.current?.focus()
  }, [step])

  // Read-only AI status check only when she visits Step 3 (never triggers sign-in or network auth).
  useEffect(() => {
    if (step !== 'ai') return
    let live = true
    const seqAtStart = planSeqRef.current
    setAssistLoadError(null)
    api
      .invoke('assist:status')
      .then((value) => {
        if (live && planSeqRef.current === seqAtStart) setAssistStatus(value)
      })
      .catch(() => {
        if (live && planSeqRef.current === seqAtStart) {
          setAssistStatus(null)
          setAssistLoadError('Couldn’t read AI helper status right now. You can continue without signing in.')
        }
      })
    return () => {
      live = false
    }
  }, [api, step])

  const plan: PlanState = assistStatus?.plan ?? 'unavailable'

  // If she returns to Step 3 while browser sign-in is already in progress, poll local status only.
  useEffect(() => {
    if (step !== 'ai' || plan !== 'connecting' || planBusy) return
    let live = true
    const seqAtStart = planSeqRef.current
    const timer = setTimeout(() => {
      api
        .invoke('assist:status')
        .then((value) => {
          if (live && planSeqRef.current === seqAtStart) setAssistStatus(value)
        })
        .catch(() => {
          if (live && planSeqRef.current === seqAtStart) setPlanNotice(PLAN_DESCRIPTIONS.failed)
        })
    }, 1000)
    return () => {
      live = false
      clearTimeout(timer)
    }
  }, [api, plan, planBusy, step, assistStatus])

  const moveToStep = useCallback((next: WizardStepId) => {
    // Leaving setup has already recorded where she left it; a late step move must not mark it in progress again.
    if (exitBusyRef.current) return
    navSeqRef.current += 1
    hasNavigatedStepRef.current = true
    setResumedBanner(false)
    saveWizardProgress(next)
    setStep(next)
  }, [])

  const goBack = useCallback(() => {
    const idx = stepIndexOf(step)
    if (idx > 0) {
      moveToStep(WIZARD_STEPS[idx - 1]!)
    }
  }, [moveToStep, step])

  const exitSetup = useCallback(
    async (action: 'skip' | 'check-up' | 'studio3d', pointerClick = false) => {
      if (exitBusyRef.current || (action === 'studio3d' && !studio3dEnabled)) return
      exitBusyRef.current = true
      navSeqRef.current += 1
      setExiting(true)
      try {
        // A fast lookup can put a Home button under the second click of a double-click.
        // Keep the disabled shortcut there briefly during lookup. Keyboard activation is immediate.
        const clickSettled = pointerClick ? new Promise<void>((resolve) => setTimeout(resolve, 300)) : null
        // The welcome shortcut skips the remaining steps, but explicitly asks to open Check-up.
        if (step === 'first-object') {
          markWizardDone()
        } else {
          markWizardSkipped(step)
        }
        // Start this immediately, but let a pending folder choice settle before opening Check-up.
        const welcomeSave =
          mode === 'first-run' ? api.invoke('settings:update', { welcome: 'seen' }).catch(() => null) : null
        const savedFolder = folderSaveRef.current ? await folderSaveRef.current : null
        await welcomeSave
        if (!mountedRef.current) return
        if (mode === 'reopen' && action === 'skip') {
          back({ screen: 'about' })
          return
        }
        if (action === 'studio3d') {
          go({ screen: 'studio3d' })
          return
        }

        let located = detection.kind === 'done' ? detection.located : null
        let needsFolder = selectedFolder === null && savedFolder === null
        if (action === 'check-up' && needsFolder) {
          // She can reach either Check-up shortcut without visiting the PC step that loads her choice.
          const settings = await api.invoke('settings:get').catch(() => null)
          if (!mountedRef.current) return
          needsFolder = !settings?.folderPath?.trim()
          if (needsFolder && !located) located = await api.invoke('locate:run').catch(() => null)
        }
        if (clickSettled) await clickSettled
        if (!mountedRef.current) return
        go(needsFolder && located && located.folders.length > 1 ? { screen: 'pick-folder' } : { screen: 'what-happened' })
      } finally {
        exitBusyRef.current = false
        if (mountedRef.current) setExiting(false)
      }
    },
    [api, back, detection, go, mode, selectedFolder, step, studio3dEnabled]
  )

  const runDetection = useCallback(async () => {
    if (detectBusyRef.current) return
    detectBusyRef.current = true
    setDetection({ kind: 'checking' })
    setFolderSaveState('idle')
    try {
      const [locateOutcome, pcOutcome, settingsOutcome] = await Promise.allSettled([
        api.invoke('locate:run'),
        studio3dEnabled ? api.invoke('studio3d:pc-check') : Promise.resolve(null),
        api.invoke('settings:get')
      ])

      const located = locateOutcome.status === 'fulfilled' ? locateOutcome.value : null
      const locateError = locateOutcome.status === 'rejected'
      const settingsKnown = settingsOutcome.status === 'fulfilled'
      const existingFolder =
        settingsOutcome.status === 'fulfilled' && typeof settingsOutcome.value?.folderPath === 'string' && settingsOutcome.value.folderPath.trim() !== ''
          ? settingsOutcome.value.folderPath
          : null

      let pcCheck: Studio3dPcCheckResult | null = null
      let pcError: 'disabled' | 'failed' | null = null
      if (!studio3dEnabled) {
        pcError = 'disabled'
      } else if (pcOutcome.status === 'fulfilled' && pcOutcome.value !== null) {
        pcCheck = pcOutcome.value
      } else {
        pcError = 'failed'
      }

      let addon: Studio3dAddonStatus | null = null
      if (studio3dEnabled && pcCheck !== null) {
        try {
          addon = await api.invoke('studio3d:addon-status')
        } catch {
          addon = null
        }
      }

      if (!mountedRef.current) return
      if (settingsKnown) {
        setSelectedFolder((prev) => prev ?? existingFolder)
      }
      const summary = pcCheck !== null ? buildHardwareSummary(pcCheck, addon) : null
      setDetection({
        kind: 'done',
        located,
        locateError,
        pcCheck,
        pcError,
        addon,
        summary,
        settingsKnown
      })
    } finally {
      detectBusyRef.current = false
    }
  }, [api, studio3dEnabled])

  const pickSimsFolder = useCallback(
    async (folderPath: string): Promise<boolean> => {
      if (folderBusyRef.current) return false
      folderBusyRef.current = true
      setFolderSaveState('saving')
      const save = (async (): Promise<string | null> => {
        try {
          const updated = await api.invoke('settings:update', { folderPath })
          const saved = updated.folderPath ?? folderPath
          // A check-up of another folder must not be acted on any more, even if she has already left setup.
          setScan((prev) => (prev !== null && !sameFolderPath(prev.folder.path, saved) ? null : prev))
          if (mountedRef.current) {
            setSelectedFolder(saved)
            setFolderSaveState('saved')
          }
          return saved
        } catch {
          if (mountedRef.current) setFolderSaveState('error')
          return null
        }
      })()
      folderSaveRef.current = save
      void save.then(() => {
        if (folderSaveRef.current === save) folderSaveRef.current = null
        folderBusyRef.current = false
      })
      const saved = await save
      return saved !== null && mountedRef.current
    },
    [api, setScan]
  )

  const navigateStep = useCallback(
    async (target: WizardStepId, options?: { skipFolderSave?: boolean }) => {
      if (exitBusyRef.current) return
      const navSeq = ++navSeqRef.current
      const movingForwardFromPc = step === 'pc' && stepIndexOf(target) > stepIndexOf('pc')
      const singleFolder =
        detection.kind === 'done' && detection.settingsKnown && detection.located?.folders.length === 1
          ? detection.located.folders[0]!
          : null

      const pendingSave = folderSaveRef.current
      if (movingForwardFromPc && pendingSave !== null) {
        // A folder save is still running: wait for it, and stay on Step 2 (which shows the error) if it failed.
        const saved = await pendingSave
        if (!mountedRef.current || navSeqRef.current !== navSeq) return
        if (saved === null && !options?.skipFolderSave) return
      } else if (movingForwardFromPc && !options?.skipFolderSave && singleFolder !== null && selectedFolder === null) {
        const saved = await pickSimsFolder(singleFolder.path)
        if (!saved || !mountedRef.current || navSeqRef.current !== navSeq) return
      }
      moveToStep(target)
    },
    [detection, moveToStep, pickSimsFolder, selectedFolder, step]
  )

  const runPlanAction = useCallback(
    async (action: PlanAction) => {
      if (action === 'cancel') {
        if (planBusyActionRef.current === 'cancel') return
      } else if (planBusyActionRef.current !== null) {
        return
      }
      const seq = ++planSeqRef.current
      planBusyActionRef.current = action
      setPlanNotice('')
      setPlanTransition(null)
      setPlanBusy(action)
      try {
        const next = await api.invoke('assist:plan', action)
        if (!mountedRef.current || planSeqRef.current !== seq) return
        if (next === 'failed' || next === 'ineligible') {
          setPlanNotice(PLAN_DESCRIPTIONS[next])
        } else if (action !== 'usage') {
          setAssistStatus((current) => (current ? { ...current, plan: next } : current))
          if (action === 'connect' && next === 'permission') {
            setPlanTransition('connected')
          } else if (action === 'disconnect' && next === 'disconnected') {
            setPlanTransition('disconnected')
          } else if (action === 'cancel' && next === 'disconnected') {
            setPlanTransition('cancelled')
          }
        }
      } catch {
        if (mountedRef.current && planSeqRef.current === seq) {
          setPlanNotice(PLAN_DESCRIPTIONS.failed)
        }
      } finally {
        if (planSeqRef.current === seq) {
          planBusyActionRef.current = null
          if (mountedRef.current) setPlanBusy(undefined)
        }
      }
    },
    [api]
  )

  const currentIndex = stepIndexOf(step)
  const freeTools = studio3dEnabled ? 'Check-up and Modular Builder are free' : 'Check-up is free'
  const signingIn = planBusy === 'connect' || planBusy === 'enable' || planBusy === 'cancel' || plan === 'connecting'
  const effectivePlan: PlanState = signingIn ? 'connecting' : plan
  const badgeMeta = PLAN_BADGE_META[effectivePlan]
  const showConsentSteps = assistStatus !== null && plan !== 'unavailable' && effectivePlan !== 'ready'
  const consentStep1Done = effectivePlan === 'permission'
  const consentStep1Active = effectivePlan === 'connecting' && planBusy !== 'enable' && planBusy !== 'cancel'
  const consentStep2Active = effectivePlan === 'permission' || planBusy === 'enable'

  const detectedSummary = detection.kind === 'done' ? detection.summary : null
  const localPictureSizeLabel = detectedSummary?.localPictureSizeLabel ?? formatSize(LOCAL_PICTURE_DOWNLOAD_BYTES)
  const modelSizeRangeLabel = detectedSummary
    ? detectedSummary.downloadSizeLabel
    : `${formatSize(TIER_OFFERED_DOWNLOAD_BYTES['procedural-only'])} – ${formatSize(TIER_OFFERED_DOWNLOAD_BYTES['high-local'])}`

  const stepNavigation = (
    <nav aria-label="Setup steps" className="w-full">
      <ol className="grid grid-cols-2 gap-1.5 sm:grid-cols-4">
        {WIZARD_STEPS.map((id, idx) => {
          const meta = STEP_META[id]
          const active = id === step
          const past = idx < currentIndex
          return (
            <li key={id} className="min-w-0">
              <button
                type="button"
                aria-current={active ? 'step' : undefined}
                onClick={() => void navigateStep(id)}
                className={cn(
                  'flex w-full cursor-pointer items-center gap-2 rounded-xl border px-2.5 py-2 text-left text-sm font-medium transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring',
                  active
                    ? 'border-blush-border bg-blush-soft text-blush-foreground shadow-xs'
                    : past
                      ? 'border-severity-ok-border/70 bg-severity-ok-bg/60 text-foreground hover:bg-severity-ok-bg'
                      : 'border-border bg-card/70 text-muted-foreground hover:bg-muted/60 hover:text-foreground'
                )}
              >
                <span
                  className={cn(
                    'flex size-5 shrink-0 items-center justify-center rounded-full text-[11px] font-semibold',
                    active
                      ? 'bg-primary text-primary-foreground'
                      : past
                        ? 'bg-severity-ok text-primary-foreground'
                        : 'bg-muted text-muted-foreground'
                  )}
                  aria-hidden="true"
                >
                  {past ? <Check className="size-3" strokeWidth={2.5} /> : meta.number}
                </span>
                <span className="min-w-0 break-words">{meta.shortLabel}</span>
              </button>
            </li>
          )
        })}
      </ol>
    </nav>
  )

  return (
    <main className="assist-scope mx-auto flex w-full max-w-4xl flex-col gap-4 py-1" data-testid="setup-wizard">
      {step === 'welcome' && (
        <Card className="gap-3 p-3 sm:gap-4 sm:p-5" data-testid="wizard-step-welcome">
          <CardHeader className="grid grid-cols-[minmax(0,1fr)_30%] items-center gap-2 md:grid-cols-[1.15fr_0.95fr] md:gap-3">
            <div className="flex flex-col items-start gap-1 sm:gap-2.5">
              <Badge variant="blush" className="hidden sm:inline-flex">
                <Heart className="text-blush" aria-hidden="true" />
                A little help for Lila
              </Badge>
              <h1
                ref={stepHeadingRef}
                tabIndex={-1}
                className="font-display text-2xl font-bold leading-tight tracking-tight text-balance text-foreground focus:outline-none sm:text-3xl lg:text-[2.25rem]"
              >
                Welcome to Sims Helper
              </h1>
              <p className="text-sm text-balance text-foreground/90 sm:text-base sm:leading-relaxed">
                Hi Lila! Tyler made this to help you check your mods and understand crashes.
              </p>
            </div>
            <div className="md:row-span-2">
              <ReadingNookVignette />
            </div>
            <div className="col-span-full flex min-w-0 flex-col items-center gap-2 text-center md:col-span-1">
              <div className="grid w-full gap-2 min-[460px]:grid-cols-2">
                <Button
                  size="lg"
                  className="w-full px-2"
                  aria-describedby="wizard-optional-setup"
                  disabled={exiting}
                  onClick={() => moveToStep('pc')}
                >
                  Start guided setup
                  <ArrowRight className="size-4" strokeWidth={1.75} aria-hidden="true" />
                </Button>
                <Button
                  size="lg"
                  variant="outline"
                  className="w-full px-2"
                  aria-describedby="wizard-check-up-description"
                  disabled={exiting}
                  onClick={(event) => void exitSetup('check-up', event.detail > 0)}
                >
                  {exiting ? 'Opening your check-up…' : "Let's take a look"}
                  <ArrowRight className="size-4" strokeWidth={1.75} aria-hidden="true" />
                </Button>
              </div>

              <p id="wizard-optional-setup" className="text-sm text-balance text-muted-foreground">
                <strong className="block font-semibold text-foreground">Setup is optional.</strong> {freeTools} with no sign-in.
              </p>
              <Button
                type="button"
                variant="ghost"
                size="sm"
                className="text-muted-foreground"
                disabled={exiting}
                onClick={() => void exitSetup('skip')}
              >
                {mode === 'reopen' ? 'Close setup guide' : 'Skip setup for now'}
              </Button>
            </div>
          </CardHeader>

          {stepNavigation}

          <CardContent className="grid gap-3 rounded-xl border bg-muted/70 p-3.5 md:grid-cols-3">
            <div className="flex items-start gap-2 text-sm">
              <Search className="mt-0.5 size-5 shrink-0 text-primary" strokeWidth={1.75} aria-hidden="true" />
              <div id="wizard-check-up-description">
                <p className="font-semibold text-foreground">What Check-up does</p>
                <p className="text-sm text-muted-foreground">
                  It reads your mods and recent crash logs without changing anything.
                </p>
              </div>
            </div>

            <div className="flex items-start gap-2 text-sm">
              <ShieldCheck className="mt-0.5 size-5 shrink-0 text-primary" strokeWidth={1.75} aria-hidden="true" />
              <div>
                <p className="font-semibold text-foreground">Your saves always come first</p>
                <p className="text-sm text-muted-foreground">
                  Never changes your saves or households. Nothing downloads or signs in until you click.
                </p>
              </div>
            </div>

            <div className="flex items-start gap-2 text-sm">
              <Sparkles className="mt-0.5 size-5 shrink-0 text-primary" strokeWidth={1.75} aria-hidden="true" />
              <div>
                <p className="font-semibold text-foreground">Come back anytime</p>
                <p className="text-sm text-muted-foreground">
                  Open the setup guide again from About whenever you like.
                </p>
              </div>
            </div>
          </CardContent>

          <CardFooter className="justify-center pt-0">
            <p className="inline-flex items-center gap-1.5 text-sm text-muted-foreground">
              <Heart className="size-3.5 fill-blush text-blush" strokeWidth={1.75} aria-hidden="true" />
              {DEDICATION}
            </p>
          </CardFooter>
        </Card>
      )}

      {step !== 'welcome' && stepNavigation}

      {resumedBanner && (
        <div
          role="status"
          className="motion-expand-enter flex flex-wrap items-center justify-between gap-2 rounded-lg border border-severity-info-border bg-severity-info-bg/70 px-3.5 py-2 text-xs text-foreground"
          data-testid="wizard-resumed-banner"
        >
          <span>Picked up where you left off (step {currentIndex + 1} of {WIZARD_STEPS.length}).</span>
          <Button type="button" variant="ghost" size="sm" className="h-7 px-2 text-xs" onClick={() => moveToStep('welcome')}>
            Start at step 1
          </Button>
        </div>
      )}

      {step === 'pc' && (
        <Card className="gap-4 p-6" data-testid="wizard-step-pc">
          <CardHeader className="gap-1.5">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <Badge variant="blush">Step 2 of 4 · Optional check</Badge>
              <span className="text-xs text-muted-foreground">Zero downloads · Never changes your game</span>
            </div>
            <h1
              ref={stepHeadingRef}
              tabIndex={-1}
              className="font-display text-3xl font-bold leading-tight tracking-tight text-foreground focus:outline-none"
            >
              Check your Sims 4 folder &amp; PC
            </h1>
            <CardDescription>
              When you click below, Sims Helper looks for your Sims 4 installation
              {studio3dEnabled ? ' and checks what 3D tools fit this PC' : ''}. Nothing is downloaded, and your game
              folders and saves are never changed.
            </CardDescription>
          </CardHeader>

          <CardContent className="gap-4">
            {studio3dEnabled && (
              <div
                className="flex items-start gap-2.5 rounded-lg border border-border/80 bg-background/60 px-3.5 py-2.5 text-xs leading-relaxed text-muted-foreground"
                id="wizard-pc-report-notice"
                data-testid="wizard-pc-report-notice"
              >
                <Cpu className="mt-0.5 size-4 shrink-0 text-primary" aria-hidden="true" />
                <p>
                  <span className="font-medium text-foreground">Sims Helper saves the result on this PC.</span> If your{' '}
                  <strong>Sims Helper Mods</strong> folder is connected, anyone with access can see the
                  summary. Tyler may get it by email. It’s shared on the first check and when results change.
                  It lists your graphics card and driver, memory, processor, free space and suggested 3D tools,
                  never your name, files, mods or saves.
                </p>
              </div>
            )}

            <div className="flex flex-wrap items-center gap-3 rounded-xl border border-border bg-muted/40 p-4">
              <div className="min-w-0 flex-1 space-y-0.5">
                <p className="text-sm font-semibold text-foreground">
                  {detection.kind === 'done'
                    ? 'Check finished on this PC'
                    : detection.kind === 'checking'
                      ? 'Checking your Sims 4 folder and PC…'
                      : 'Ready when you are'}
                </p>
                <p className="text-xs text-muted-foreground">
                  Looks at folder locations{studio3dEnabled ? ', free disk space, and graphics info' : ''}. Never scans
                  Mods or starts a download.
                </p>
              </div>
              <Button
                type="button"
                variant={detection.kind === 'done' ? 'outline' : 'default'}
                aria-describedby={studio3dEnabled ? 'wizard-pc-report-notice' : undefined}
                disabled={detection.kind === 'checking'}
                onClick={() => void runDetection()}
              >
                {detection.kind === 'checking' ? (
                  <>
                    <LoaderCircle className="assist-spin size-4" aria-hidden="true" />
                    Checking…
                  </>
                ) : detection.kind === 'done' ? (
                  <>
                    <RefreshCw className="size-4" aria-hidden="true" />
                    Check again
                  </>
                ) : (
                  <>
                    <FolderSearch className="size-4" aria-hidden="true" />
                    Check my Sims folder &amp; PC
                  </>
                )}
              </Button>
            </div>

            {detection.kind === 'idle' && (
              <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2" data-testid="wizard-pc-idle-preview">
                <div className="rounded-lg border border-border/80 bg-background/60 p-3.5 text-sm">
                  <p className="font-medium text-foreground">No-download tools included</p>
                  <p className="mt-1 text-xs leading-relaxed text-muted-foreground">
                    Check-up, Modular Furniture Builder, and Picture to Wall Art work right away with 0 MB to download.
                  </p>
                </div>
                <div className="rounded-lg border border-border/80 bg-background/60 p-3.5 text-sm">
                  <p className="font-medium text-foreground">Optional local AI tools</p>
                  <p className="mt-1 text-xs leading-relaxed text-muted-foreground">
                    Checking shows the exact model that fits your PC (406 MB – 11.1 GB) plus optional local pictures (
                    {formatSize(LOCAL_PICTURE_DOWNLOAD_BYTES)}).
                  </p>
                </div>
              </div>
            )}

            {detection.kind === 'done' && (
              <div className="motion-expand-enter space-y-3" role="status" aria-live="polite" data-testid="wizard-pc-results">
                <div className="rounded-xl border border-border bg-card p-4 space-y-2.5">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="flex items-center gap-2">
                      <FolderSearch className="size-4 shrink-0 text-primary" aria-hidden="true" />
                      <h2 className="text-sm font-semibold text-foreground">The Sims 4 installation</h2>
                    </div>
                    {detection.locateError ? (
                      <Badge variant="warn">Couldn&apos;t check</Badge>
                    ) : detection.located && detection.located.folders.length > 0 ? (
                      <Badge variant="ok">
                        <CheckCircle2 aria-hidden="true" />
                        {detection.located.folders.length === 1
                          ? 'Folder found'
                          : `${detection.located.folders.length} folders found`}
                      </Badge>
                    ) : (
                      <Badge variant="secondary">Not found yet</Badge>
                    )}
                  </div>

                  {detection.locateError ? (
                    <p className="text-sm text-muted-foreground">
                      Couldn&apos;t check for The Sims 4 folders right now. You can try again or pick your folder later
                      in Check-up.
                    </p>
                  ) : detection.located && detection.located.folders.length === 0 ? (
                    <p className="text-sm text-muted-foreground">
                      We didn&apos;t spot a Sims 4 folder automatically. That&apos;s okay — you can still pick one later
                      or make objects right away.
                    </p>
                  ) : detection.located && detection.located.folders.length === 1 ? (
                    (() => {
                      const onlyFolder = detection.located.folders[0]!
                      const isSaved = selectedFolder !== null && sameFolderPath(selectedFolder, onlyFolder.path)
                      const hasOtherSaved = selectedFolder !== null && !isSaved
                      return (
                        <div className="space-y-2 text-sm">
                          <p className="wrap-anywhere font-mono text-xs text-foreground/90">{onlyFolder.path}</p>
                          <div className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
                            {detection.located.game ? (
                              <span>
                                Game {detection.located.game.version} · {detection.located.game.packs.length}{' '}
                                {detection.located.game.packs.length === 1 ? 'pack' : 'packs'}
                              </span>
                            ) : (
                              <span>Game install folder not detected yet (folder check still works).</span>
                            )}
                            {onlyFolder.inOneDrive && <Badge variant="warn">Inside OneDrive</Badge>}
                            {detection.located.gameRunning === 'running' && (
                              <Badge variant="info">Sims 4 is open</Badge>
                            )}
                          </div>
                          <div className="flex flex-wrap items-center gap-2 pt-0.5">
                            {isSaved ? (
                              <>
                                <Badge variant="ok">
                                  <Check className="size-3" aria-hidden="true" />
                                  Saved
                                </Badge>
                                <span className="text-xs text-muted-foreground">
                                  Saved for Check-up and Make furniture.
                                </span>
                              </>
                            ) : (
                              <>
                                <Button
                                  type="button"
                                  size="sm"
                                  variant="outline"
                                  disabled={folderSaveState === 'saving'}
                                  onClick={() => void pickSimsFolder(onlyFolder.path)}
                                >
                                  {folderSaveState === 'saving' ? 'Saving…' : 'Use this folder'}
                                </Button>
                                <span className="text-xs text-muted-foreground">
                                  {hasOtherSaved
                                    ? 'Keeping your saved folder unless you choose Use this folder.'
                                    : 'Confirm now or click Next to save this folder for Check-up and Make furniture.'}
                                </span>
                              </>
                            )}
                          </div>
                          {folderSaveState === 'error' && (
                            <Alert variant="destructive" className="assist-reveal flex-row items-start gap-2.5">
                              <AlertCircle className="mt-0.5 size-4 shrink-0" aria-hidden="true" />
                              <AlertDescription>
                                Couldn&apos;t save your Sims 4 folder right now. Try again, or continue without saving
                                it.
                              </AlertDescription>
                            </Alert>
                          )}
                        </div>
                      )
                    })()
                  ) : detection.located ? (
                    <div className="space-y-2">
                      <p className="text-xs text-muted-foreground">
                        More than one Sims 4 folder is on this PC. You can optionally choose your main folder now or
                        pick it later.
                      </p>
                      <div className="flex flex-col gap-1.5">
                        {detection.located.folders.map((folder) => {
                          const picked = selectedFolder !== null && sameFolderPath(selectedFolder, folder.path)
                          return (
                            <button
                              key={folder.path}
                              type="button"
                              aria-pressed={picked}
                              disabled={folderSaveState === 'saving'}
                              onClick={() => void pickSimsFolder(folder.path)}
                              className={cn(
                                'flex w-full cursor-pointer flex-wrap items-center justify-between gap-2 rounded-lg border px-3 py-2 text-left text-xs transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring',
                                picked
                                  ? 'border-severity-ok-border bg-severity-ok-bg/70 text-foreground'
                                  : 'border-border bg-background/60 text-foreground hover:bg-muted/60'
                              )}
                            >
                              <span className="min-w-0 flex-1 wrap-anywhere font-mono">{folder.path}</span>
                              <span className="flex shrink-0 items-center gap-1.5">
                                {folder.inOneDrive && <Badge variant="warn">OneDrive</Badge>}
                                {picked && <Badge variant="ok">Selected</Badge>}
                              </span>
                            </button>
                          )
                        })}
                      </div>
                      {folderSaveState === 'error' && (
                        <p className="text-xs text-destructive">Couldn&apos;t save that folder choice. You can pick it later.</p>
                      )}
                    </div>
                  ) : null}
                </div>

                <div className="rounded-xl border border-border bg-card p-4 space-y-3" data-testid="wizard-hardware-card">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="flex items-center gap-2">
                      <HardDrive className="size-4 shrink-0 text-primary" aria-hidden="true" />
                      <h2 className="text-sm font-semibold text-foreground">Recommended 3D tools &amp; download sizes</h2>
                    </div>
                    {detection.summary ? (
                      <Badge variant={detection.summary.guide.supportsPhotoTo3d ? 'ok' : 'secondary'}>
                        {detection.summary.guide.badge}
                      </Badge>
                    ) : (
                      <Badge variant="secondary">
                        {detection.pcError === 'disabled' ? '3D tools off' : 'Unavailable'}
                      </Badge>
                    )}
                  </div>

                  {detection.pcError === 'disabled' ? (
                    <p className="text-sm text-muted-foreground">
                      3D Creator tools are turned off in this build. You can still run Check-up and manage mods without
                      any extra downloads.
                    </p>
                  ) : detection.pcError === 'failed' || !detection.summary ? (
                    <p className="text-sm text-muted-foreground">
                      Couldn&apos;t read your graphics card or disk info right now. You can still use Check-up and
                      no-download tools (0 MB), or retry later on Make furniture.
                    </p>
                  ) : (
                    <>
                      <div className="rounded-lg border border-border/80 bg-muted/40 p-3 space-y-1.5">
                        <div className="flex flex-wrap items-center justify-between gap-2">
                          <p className="text-sm font-semibold text-foreground">{detection.summary.guide.modelName}</p>
                          <div className="flex flex-wrap items-center gap-1.5">
                            <Badge variant={detection.summary.alreadyInstalled ? 'ok' : 'info'}>
                              {detection.summary.alreadyInstalled
                                ? 'Already installed'
                                : `${detection.summary.downloadSizeLabel} download`}
                            </Badge>
                            {detection.summary.freeDiskLabel && (
                              <Badge variant={detection.summary.enoughDisk === false ? 'warn' : 'outline'}>
                                {detection.summary.freeDiskLabel}
                              </Badge>
                            )}
                          </div>
                        </div>
                        <p className="text-xs leading-relaxed text-muted-foreground">
                          {detection.summary.guide.detail}
                        </p>
                        {detection.summary.enoughDisk === false && (
                          <p className="text-xs font-medium text-severity-warn">
                            Disk space looks tight for the optional 3D download. No-download tools still work with 0 MB.
                          </p>
                        )}
                        {detection.summary.tip && (
                          <p className="text-xs text-muted-foreground">{detection.summary.tip}</p>
                        )}
                      </div>

                      <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                        <div className="rounded-lg border border-border/80 bg-background/60 p-3 space-y-1">
                          <div className="flex items-center justify-between gap-2">
                            <span className="text-xs font-semibold text-foreground">Optional local picture maker</span>
                            <Badge variant={detection.summary.localPictureInstalled ? 'ok' : 'outline'}>
                              {detection.summary.localPictureInstalled
                                ? 'Installed'
                                : `${detection.summary.localPictureSizeLabel}`}
                            </Badge>
                          </div>
                          <p className="text-xs leading-relaxed text-muted-foreground">
                            {detection.summary.guide.supportsLocalPictures
                              ? 'Optional SD-Turbo download to make pictures from words on this PC. Never downloaded automatically.'
                              : 'Needs an NVIDIA graphics card. You can still use your own pictures with 0 MB download.'}
                          </p>
                        </div>

                        <div className="rounded-lg border border-severity-ok-border/70 bg-severity-ok-bg/40 p-3 space-y-1">
                          <div className="flex items-center justify-between gap-2">
                            <span className="text-xs font-semibold text-foreground">Modular &amp; Picture</span>
                            <Badge variant="ok" className="shrink-0">0 MB · Ready now</Badge>
                          </div>
                          <p className="text-xs leading-relaxed text-muted-foreground">
                            Build lamps, tables, chairs, wall art, and rugs right away with zero downloads.
                          </p>
                        </div>
                      </div>

                      <ExpandablePanel
                        label="See exact tool breakdown"
                        openLabel="Hide tool breakdown"
                        triggerClassName="w-full px-2 py-1 text-xs"
                        contentClassName="space-y-1.5 px-2 pt-2 text-xs"
                      >
                        <ul className="space-y-1">
                          {detection.summary.components.map((item) => (
                            <li key={item.id} className="flex items-center justify-between gap-2 text-muted-foreground">
                              <span className="text-foreground/90">{item.label}</span>
                              <span className="tabular-nums">
                                {item.installed ? 'Installed' : item.sizeLabel}
                              </span>
                            </li>
                          ))}
                          {detection.summary.guide.supportsLocalPictures && (
                            <li className="flex items-center justify-between gap-2 border-t border-border/60 pt-1 text-muted-foreground">
                              <span className="text-foreground/90">Local picture maker (SD-Turbo, optional)</span>
                              <span className="tabular-nums">{detection.summary.localPictureSizeLabel}</span>
                            </li>
                          )}
                        </ul>
                      </ExpandablePanel>
                    </>
                  )}
                </div>
              </div>
            )}
          </CardContent>

          <CardFooter className="flex-wrap items-center justify-between gap-2 border-t border-border/70 pt-4">
            <Button type="button" variant="outline" onClick={goBack}>
              <ArrowLeft className="size-4" aria-hidden="true" />
              Back
            </Button>

            <div className="flex flex-wrap items-center gap-2">
              <Button
                type="button"
                variant="ghost"
                size="sm"
                className="text-muted-foreground"
                disabled={exiting}
                onClick={() => void exitSetup('skip')}
              >
                Skip setup
              </Button>
              {folderSaveState === 'error' && (
                <Button
                  type="button"
                  variant="outline"
                  disabled={exiting}
                  onClick={() => void navigateStep('ai', { skipFolderSave: true })}
                >
                  Continue without saving
                </Button>
              )}
              <Button
                type="button"
                disabled={folderSaveState === 'saving'}
                onClick={() => void navigateStep('ai')}
              >
                {folderSaveState === 'saving'
                  ? 'Saving folder…'
                  : detection.kind === 'done'
                    ? 'Next: AI helpers'
                    : 'Skip check & continue'}
                <ArrowRight className="size-4" aria-hidden="true" />
              </Button>
            </div>
          </CardFooter>
        </Card>
      )}

      {step === 'ai' && (
        <Card className="gap-4 p-6" data-testid="wizard-step-ai">
          <CardHeader className="gap-1.5">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <Badge variant="blush">Step 3 of 4 · Completely optional</Badge>
              {assistStatus && (
                <Badge key={effectivePlan} variant={badgeMeta.variant} className="assist-status-swap">
                  <PlanStatusIcon icon={badgeMeta.icon} />
                  {badgeMeta.label}
                </Badge>
              )}
            </div>
            <h1
              ref={stepHeadingRef}
              tabIndex={-1}
              className="font-display text-3xl font-bold leading-tight tracking-tight text-foreground focus:outline-none"
            >
              Optional AI helpers
            </h1>
            <CardDescription>
              {freeTools} with no sign-in. You can connect an eligible ChatGPT plan to ask questions about a check-up.
            </CardDescription>
          </CardHeader>

          <CardContent className="gap-3.5">
            {!assistStatus && !assistLoadError && (
              <div className="flex items-center gap-2.5 rounded-lg border border-border bg-muted/40 p-4 text-sm text-muted-foreground">
                <LoaderCircle className="assist-spin size-4 shrink-0" aria-hidden="true" />
                Checking AI helper status…
              </div>
            )}

            {assistLoadError && (
              <Alert variant="warn" className="flex-row items-start gap-2.5">
                <AlertCircle className="mt-0.5 size-4 shrink-0" aria-hidden="true" />
                <AlertDescription>{assistLoadError}</AlertDescription>
              </Alert>
            )}

            {assistStatus && (
              <div
                className={cn(
                  'assist-card rounded-xl border p-4 space-y-3',
                  effectivePlan === 'ready'
                    ? 'assist-card-active border-severity-ok-border bg-severity-ok-bg/50'
                    : effectivePlan === 'permission' || effectivePlan === 'reauth_required'
                      ? 'assist-card-attention border-severity-warn-border bg-card'
                      : 'border-border bg-card'
                )}
              >
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex items-center gap-2.5">
                    <span className="flex size-8 shrink-0 items-center justify-center rounded-lg bg-accent text-accent-foreground">
                      <Sparkles className="size-4" strokeWidth={1.75} aria-hidden="true" />
                    </span>
                    <div>
                      <p className="text-sm font-semibold text-foreground">ChatGPT personal plan</p>
                      <p role="status" aria-live="polite" className="text-xs text-muted-foreground">
                        {PLAN_DESCRIPTIONS[effectivePlan]}
                      </p>
                    </div>
                  </div>
                </div>

                {showConsentSteps && (
                  <ol aria-label="ChatGPT sign-in steps" className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
                    <li
                      className={cn(
                        'inline-flex items-center gap-1.5 rounded-full border px-2.5 py-1 transition-colors',
                        consentStep1Done
                          ? 'border-severity-ok-border bg-severity-ok-bg font-medium text-severity-ok'
                          : consentStep1Active
                            ? 'border-severity-info-border bg-severity-info-bg font-medium text-severity-info'
                            : 'border-border bg-muted/40'
                      )}
                    >
                      {consentStep1Done ? (
                        <Check className="size-3.5" aria-hidden="true" />
                      ) : consentStep1Active ? (
                        <LoaderCircle className="assist-spin size-3.5" aria-hidden="true" />
                      ) : (
                        <span aria-hidden="true">1.</span>
                      )}
                      <span>Sign in in browser</span>
                    </li>
                    <li
                      className={cn(
                        'inline-flex items-center gap-1.5 rounded-full border px-2.5 py-1 transition-colors',
                        consentStep2Active
                          ? 'border-severity-warn-border bg-severity-warn-bg font-medium text-severity-warn'
                          : 'border-border bg-muted/40'
                      )}
                    >
                      {consentStep2Active && planBusy === 'enable' ? (
                        <LoaderCircle className="assist-spin size-3.5" aria-hidden="true" />
                      ) : (
                        <span aria-hidden="true">2.</span>
                      )}
                      <span>Allow plan usage</span>
                    </li>
                  </ol>
                )}

                {planTransition === 'connected' && effectivePlan === 'permission' && (
                  <p className="text-xs text-foreground">
                    One last step: click <strong>Allow plan usage</strong> below if you want to finish connecting.
                  </p>
                )}
                {planTransition === 'cancelled' && effectivePlan === 'disconnected' && (
                  <p className="text-xs text-muted-foreground">
                    Sign-in cancelled. You can continue without signing in or connect later in AI helpers.
                  </p>
                )}
                {planTransition === 'disconnected' && effectivePlan === 'disconnected' && (
                  <p className="text-xs text-muted-foreground">Disconnected on this PC.</p>
                )}

                {planNotice && (
                  <Alert variant="destructive" className="assist-reveal flex-row items-start gap-2.5">
                    <AlertCircle className="mt-0.5 size-4 shrink-0" aria-hidden="true" />
                    <AlertDescription>{planNotice}</AlertDescription>
                  </Alert>
                )}

                <p className="text-xs leading-relaxed text-muted-foreground">
                  Browser sign-in asks for profile and email access and sends OpenAI a random ID for this installation.
                  You review the check-up summary before you send it.
                </p>

                <div className="flex flex-wrap items-center gap-2">
                  {signingIn ? (
                    <Button
                      type="button"
                      variant="outline"
                      disabled={planBusy === 'cancel'}
                      onClick={() => void runPlanAction('cancel')}
                    >
                      {planBusy === 'cancel' && <LoaderCircle className="assist-spin size-4" aria-hidden="true" />}
                      {planBusy === 'cancel' ? 'Cancelling…' : 'Cancel sign-in'}
                    </Button>
                  ) : plan === 'permission' ? (
                    <Button type="button" disabled={!!planBusy} onClick={() => void runPlanAction('enable')}>
                      Allow plan usage
                    </Button>
                  ) : plan === 'ready' ? (
                    <Button
                      type="button"
                      variant="ghost"
                      size="sm"
                      disabled={!!planBusy}
                      onClick={() => void runPlanAction('disconnect')}
                    >
                      {planBusy === 'disconnect' ? 'Disconnecting…' : 'Disconnect'}
                    </Button>
                  ) : plan !== 'unavailable' ? (
                    <button
                      type="button"
                      className="assist-chatgpt-btn"
                      disabled={!!planBusy}
                      onClick={() => void runPlanAction('connect')}
                    >
                      <img width="215" className="h-auto max-w-full" alt="Sign in with ChatGPT" src={signInWithChatGpt} />
                    </button>
                  ) : null}

                  {plan === 'permission' && (
                    <Button
                      type="button"
                      variant="ghost"
                      size="sm"
                      disabled={!!planBusy}
                      onClick={() => void runPlanAction('disconnect')}
                    >
                      Disconnect
                    </Button>
                  )}
                </div>
              </div>
            )}

            <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2">
              <div className="flex items-start gap-2.5 rounded-lg border border-border/80 bg-muted/40 p-3 text-xs">
                <Monitor className="mt-0.5 size-4 shrink-0 text-muted-foreground" aria-hidden="true" />
                <div>
                  <p className="font-medium text-foreground">On-PC 3D tools stay separate</p>
                  <p className="mt-0.5 text-muted-foreground">
                    Local rendering uses no ChatGPT allowance or API credits.
                  </p>
                </div>
              </div>

              <div className="flex items-start gap-2.5 rounded-lg border border-border/80 bg-muted/40 p-3 text-xs">
                <Cpu className="mt-0.5 size-4 shrink-0 text-muted-foreground" aria-hidden="true" />
                <div>
                  <p className="font-medium text-foreground">
                    Claude API:{' '}
                    {assistStatus?.key === 'set'
                      ? 'Ready'
                      : assistStatus?.key === 'encryption-unavailable'
                        ? 'Unavailable'
                        : 'Optional'}
                  </p>
                  <p className="mt-0.5 text-muted-foreground">
                    Anthropic bills Claude requests separately, even with ChatGPT connected.
                    Manage Claude in AI helpers.
                  </p>
                </div>
              </div>
            </div>
          </CardContent>

          <CardFooter className="flex-wrap items-center justify-between gap-2 border-t border-border/70 pt-4">
            <Button type="button" variant="outline" onClick={goBack}>
              <ArrowLeft className="size-4" aria-hidden="true" />
              Back
            </Button>

            <div className="flex flex-wrap items-center gap-2">
              <Button
                type="button"
                variant="ghost"
                size="sm"
                className="text-muted-foreground"
                disabled={exiting}
                onClick={() => void exitSetup('skip')}
              >
                Skip setup
              </Button>
              <Button type="button" onClick={() => moveToStep('first-object')}>
                {effectivePlan === 'ready' ? 'Next: First object' : 'Continue without signing in'}
                <ArrowRight className="size-4" aria-hidden="true" />
              </Button>
            </div>
          </CardFooter>
        </Card>
      )}

      {step === 'first-object' && (
        <Card className="gap-4 p-6" data-testid="wizard-step-first-object">
          <CardHeader className="gap-1.5">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <Badge variant="ok">Step 4 of 4 · Ready to create</Badge>
              <span className="text-xs text-muted-foreground">Reopen anytime in About</span>
            </div>
            <h1
              ref={stepHeadingRef}
              tabIndex={-1}
              className="font-display text-3xl font-bold leading-tight tracking-tight text-foreground focus:outline-none"
            >
              Create your first Sims 4 object
            </h1>
            <CardDescription>
              {studio3dEnabled
                ? 'Modular Builder and Picture Mode are free. No sign-in or extra download needed.'
                : 'You can go straight to your free Check-up without signing in.'}
            </CardDescription>
          </CardHeader>

          <CardContent className="gap-4">
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              <div className="flex flex-col gap-2 rounded-xl border border-severity-ok-border bg-severity-ok-bg/45 p-4">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span className="inline-flex items-center gap-1.5 text-sm font-semibold text-foreground">
                    <Box className="size-4 text-primary" aria-hidden="true" />
                    No-download route
                  </span>
                  <Badge variant="ok">0 MB · Ready now</Badge>
                </div>
                <p className="text-xs leading-relaxed text-foreground/90">
                  Best way to try your first object right away:
                </p>
                <ul className="space-y-1.5 text-xs text-muted-foreground">
                  <li className="flex items-start gap-2">
                    <Layers className="mt-0.5 size-3.5 shrink-0 text-primary" aria-hidden="true" />
                    <span>
                      <strong className="text-foreground">Modular Builder:</strong> mix shapes and materials for lamps,
                      tables, chairs, and decor.
                    </span>
                  </li>
                  <li className="flex items-start gap-2">
                    <ImageIcon className="mt-0.5 size-3.5 shrink-0 text-primary" aria-hidden="true" />
                    <span>
                      <strong className="text-foreground">Picture Mode:</strong> turn any photo on your PC into wall
                      art or a rug.
                    </span>
                  </li>
                </ul>
              </div>

              <div className="flex flex-col gap-2 rounded-xl border border-border bg-muted/35 p-4">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span className="inline-flex items-center gap-1.5 text-sm font-semibold text-foreground">
                    <Wand2 className="size-4 text-primary" aria-hidden="true" />
                    Optional local AI tools
                  </span>
                  <Badge variant="outline">{modelSizeRangeLabel}</Badge>
                </div>
                <p className="text-xs leading-relaxed text-muted-foreground">
                  {detectedSummary
                    ? `Recommended for this PC: ${detectedSummary.guide.modelName}.`
                    : 'Optional one-time downloads for Photo to 3D and custom shapes.'}
                </p>
                <p className="text-xs leading-relaxed text-muted-foreground">
                  Optional local picture generator (SD-Turbo): {localPictureSizeLabel}. Nothing downloads until you
                  click Install on Make furniture.
                </p>
              </div>
            </div>

            <div className="rounded-xl border border-border/80 bg-background/60 p-4 space-y-2">
              <p className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">
                How your first creation reaches The Sims 4
              </p>
              <ol className="grid grid-cols-1 gap-2 text-xs text-muted-foreground sm:grid-cols-3">
                <li className="rounded-lg bg-muted/50 p-2.5">
                  <span className="font-semibold text-foreground">1. Pick a route</span>
                  <p className="mt-0.5">Start with Modular Builder or Picture Mode with 0 MB download.</p>
                </li>
                <li className="rounded-lg bg-muted/50 p-2.5">
                  <span className="font-semibold text-foreground">2. Preview in 3D</span>
                  <p className="mt-0.5">Spin your object, check swatches, and save favorites in drafts.</p>
                </li>
                <li className="rounded-lg bg-muted/50 p-2.5">
                  <span className="font-semibold text-foreground">3. Add when ready</span>
                  <p className="mt-0.5">Click Add to my game — we back up first and Undo is always in History.</p>
                </li>
              </ol>
            </div>

            {!studio3dEnabled && (
              <Alert variant="info">
                <AlertTitle>Make furniture is currently off</AlertTitle>
                <AlertDescription>
                  3D Creator isn&apos;t enabled in this build yet. You can head straight to Check-up to inspect your
                  mods.
                </AlertDescription>
              </Alert>
            )}
          </CardContent>

          <CardFooter className="flex-wrap items-center justify-between gap-2 border-t border-border/70 pt-4">
            <Button type="button" variant="outline" onClick={goBack}>
              <ArrowLeft className="size-4" aria-hidden="true" />
              Back
            </Button>

            <div className="flex flex-wrap items-center gap-2">
              <Button
                type="button"
                variant={studio3dEnabled ? 'outline' : 'default'}
                disabled={exiting}
                onClick={(event) => void exitSetup('check-up', event.detail > 0)}
              >
                Go to Check-up
                <ArrowRight className="size-4" aria-hidden="true" />
              </Button>
              {studio3dEnabled && (
                <Button type="button" disabled={exiting} onClick={() => void exitSetup('studio3d')}>
                  Open Make furniture
                  <ArrowRight className="size-4" aria-hidden="true" />
                </Button>
              )}
            </div>
          </CardFooter>
        </Card>
      )}
    </main>
  )
}

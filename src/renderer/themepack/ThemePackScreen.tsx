import { AlertTriangle, Info, RefreshCw, Send, Wallet } from 'lucide-react'
import { useCallback, useEffect, useRef, useState } from 'react'
import type { FixOutcome, ThemePackBuildOutcome, ThemePackStatus, ThemePackView } from '../../shared/model.ts'
import { Alert, AlertDescription, AlertTitle } from '../components/ui/alert.tsx'
import { Button } from '../components/ui/button.tsx'
import { Card } from '../components/ui/card.tsx'
import { useOptionalApi } from '../fixes/optional-api.ts'
import { LOAD_FAILED_COPY, refusalMessage } from '../fixes/words.ts'
import { formatDollars } from '../maker/words.ts'
import { useNav } from '../nav.tsx'
import { InstallFolderPrompt, needsGameFolder } from '../screens/InstallFolderPrompt.tsx'
import {
  activeThemePackPlan,
  cancelThemePackPlan,
  clearThemePackPlanDone,
  onThemePackPlanDone,
  startThemePackPlan,
  takeThemePackPlanDone,
  type ActiveThemePackPlan,
  type ThemePackPlanDone
} from './active-call.ts'
import { IdeaCard, type IdeaStep } from './IdeaCard.tsx'
import { PackList } from './PackList.tsx'
import { LEFT_OUT_NOTE } from './words.ts'

interface Notice {
  tone: 'ok' | 'info' | 'warn'
  title: string
  detail: string
  history?: boolean
}

const ADDED: Notice = {
  tone: 'ok',
  title: 'Added to your game',
  detail: 'Find it in your game. To take it out, use Undo in History.'
}
const DELETED: Notice = { tone: 'info', title: 'Deleted', detail: 'The pack is gone from Sims Helper. Your game and saves were not touched.' }
const NOT_DELETED: Notice = {
  tone: 'warn',
  title: 'That pack wasn’t deleted',
  detail: 'If it’s in your game, take it out with Undo in History first, then try again.',
  history: true
}
const UNEXPECTED: Notice = { tone: 'warn', title: 'Something went wrong', detail: 'Nothing was changed. Try again in a moment.' }

function buildNotice(outcome: ThemePackBuildOutcome): Notice {
  if (outcome.status === 'ready') {
    const detail = 'Click Add to my game when you want to play with it.'
    return { tone: 'ok', title: 'Your theme pack is ready', detail: outcome.leftOut > 0 ? `${detail} ${LEFT_OUT_NOTE}` : detail }
  }
  if (outcome.status === 'failed') return { tone: 'warn', title: 'Your theme pack isn’t finished yet', detail: outcome.message }
  return { tone: 'warn', title: 'Your theme pack isn’t finished yet', detail: 'Sims Helper can’t finish it right now. Try again in a moment.' }
}

function installNotice(outcome: FixOutcome): Notice | 'choose-folder' {
  if (outcome.status === 'done') return ADDED
  if (outcome.status === 'stopped-part-way') return { tone: 'warn', title: 'Adding the pack stopped partway', detail: outcome.detail, history: true }
  if (needsGameFolder(outcome.refusal)) return 'choose-folder'
  const copy = refusalMessage(outcome.refusal)
  return { tone: copy.tone === 'info' ? 'info' : 'warn', title: copy.title, detail: copy.detail }
}

export function ThemePackScreen() {
  const api = useOptionalApi()
  const { go } = useNav()

  const [status, setStatus] = useState<ThemePackStatus | null>(null)
  const [packs, setPacks] = useState<ThemePackView[]>([])
  const [loadFailed, setLoadFailed] = useState(false)
  // A plan still running from an earlier visit comes back with her idea, its progress and its Cancel button.
  const [idea, setIdea] = useState(() => activeThemePackPlan(api)?.idea ?? '')
  const [step, setStep] = useState<IdeaStep>(() => {
    const running = activeThemePackPlan(api)
    return running ? { phase: 'planning', preview: running.preview } : { phase: 'compose' }
  })
  const [checkError, setCheckError] = useState(false)
  const [installingId, setInstallingId] = useState<string | null>(null)
  const [deletingId, setDeletingId] = useState<string | null>(null)
  const [buildingId, setBuildingId] = useState<string | null>(null)
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null)
  const [notice, setNotice] = useState<Notice | 'choose-folder' | null>(null)

  // Claimed before the first await, so a double click never sends twice.
  const ideaBusy = useRef(false)
  const fileBusy = useRef(false)
  const mounted = useRef(true)
  useEffect(() => {
    mounted.current = true
    return () => {
      mounted.current = false
    }
  }, [])

  const refresh = useCallback(async () => {
    if (!api) return
    try {
      const [nextStatus, nextPacks] = await Promise.all([api.invoke('themepack:status'), api.invoke('themepack:list')])
      if (!mounted.current) return
      setStatus(nextStatus)
      setPacks(nextPacks)
      setLoadFailed(false)
    } catch {
      if (mounted.current) setLoadFailed(true)
    }
  }, [api])

  useEffect(() => {
    void refresh()
  }, [refresh])

  const handlePlanDone = useCallback(
    (done: ThemePackPlanDone) => {
      const outcome = done.outcome.ok ? done.outcome.result : { status: 'failed' as const, message: UNEXPECTED.detail, spentCents: 0 }
      setStep({ phase: 'done', outcome })
      // A made pack clears the box; anything else keeps her words, even if she was away, for Send idea to Tyler.
      setIdea(outcome.status === 'ready' || outcome.status === 'draft' ? '' : done.plan.idea)
      void refresh()
    },
    [refresh]
  )
  const handlePlanDoneRef = useRef(handlePlanDone)
  handlePlanDoneRef.current = handlePlanDone

  useEffect(() => {
    if (!api) return
    const stop = onThemePackPlanDone(api, (done) => {
      if (mounted.current) handlePlanDoneRef.current(done)
    })
    // A plan that ended before this screen listened: while she was away, or between the first render and now.
    const missed = takeThemePackPlanDone(api)
    if (missed) handlePlanDoneRef.current(missed)
    return stop
  }, [api])

  const askTyler = useCallback(() => {
    const text = idea.trim()
    go(text ? { screen: 'ask-tyler', initialText: text } : { screen: 'ask-tyler' })
  }, [go, idea])

  const onIdeaChange = (text: string) => {
    setIdea(text)
    setCheckError(false)
    if (step.phase === 'done') setStep({ phase: 'compose' })
  }

  const onCheck = async () => {
    if (!api || ideaBusy.current || activeThemePackPlan(api)) return
    ideaBusy.current = true
    // A newer idea: a finished plan nobody saw must not show up later over it.
    clearThemePackPlanDone(api)
    setCheckError(false)
    setStep({ phase: 'checking' })
    try {
      const preview = await api.invoke('themepack:preview', { idea })
      if (mounted.current) setStep({ phase: 'confirm', preview })
    } catch {
      if (mounted.current) {
        setCheckError(true)
        setStep({ phase: 'compose' })
      }
    } finally {
      ideaBusy.current = false
    }
  }

  // The plan is claimed for this api before anything is sent, so a double click, or a click on a screen opened again,
  // never starts a second paid plan. Its result comes back through handlePlanDone, or as a toast if she has left.
  const onPlan = () => {
    if (!api || ideaBusy.current || step.phase !== 'confirm') return
    const { preview } = step
    const plan: ActiveThemePackPlan = { previewId: preview.id, packId: preview.packId, idea, preview }
    if (!startThemePackPlan(api, plan, () => api.invoke('themepack:plan', { previewId: preview.id }))) return
    setStep({ phase: 'planning', preview })
  }

  const onCancelPlan = () => {
    if (!api || step.phase !== 'planning') return
    cancelThemePackPlan(api)
  }

  const onInstall = async (pack: ThemePackView) => {
    if (!api || fileBusy.current) return
    fileBusy.current = true
    setInstallingId(pack.packId)
    setNotice(null)
    let nextNotice: Notice | 'choose-folder' = UNEXPECTED
    try {
      const outcome = await api.invoke('themepack:install', { packId: pack.packId })
      nextNotice = installNotice(outcome)
    } catch {
      nextNotice = UNEXPECTED
    }
    try {
      await refresh()
    } finally {
      fileBusy.current = false
      if (mounted.current) {
        setInstallingId(null)
        setNotice(nextNotice)
      }
    }
  }

  // Makes a saved plan's furniture and builds the pack. Nothing is sent to Claude, so nothing is spent.
  const onBuild = async (pack: ThemePackView) => {
    if (!api || fileBusy.current) return
    fileBusy.current = true
    setBuildingId(pack.packId)
    setNotice(null)
    let nextNotice: Notice = UNEXPECTED
    try {
      const outcome = await api.invoke('themepack:build', { packId: pack.packId })
      nextNotice = buildNotice(outcome)
    } catch {
      nextNotice = UNEXPECTED
    }
    try {
      await refresh()
    } finally {
      fileBusy.current = false
      if (mounted.current) {
        setBuildingId(null)
        setNotice(nextNotice)
      }
    }
  }

  const onConfirmDelete = async (pack: ThemePackView) => {
    if (!api || fileBusy.current) return
    fileBusy.current = true
    setDeletingId(pack.packId)
    setNotice(null)
    let nextNotice: Notice = UNEXPECTED
    try {
      const outcome = await api.invoke('themepack:delete', { packId: pack.packId })
      // Sims Helper's own copy is gone when there is nothing left to do: nothing in her game changed.
      const gone = outcome.status === 'refused' && outcome.refusal.why === 'out-of-date' && outcome.refusal.detail === 'nothing-to-do'
      nextNotice = gone ? DELETED : NOT_DELETED
    } catch {
      nextNotice = UNEXPECTED
    }
    try {
      await refresh()
    } finally {
      fileBusy.current = false
      if (mounted.current) {
        setDeletingId(null)
        setConfirmDeleteId(null)
        setNotice(nextNotice)
      }
    }
  }

  const budget = status?.budget ?? null
  const ideaRunning = step.phase === 'checking' || step.phase === 'planning'
  const canUse = api !== null && status !== null && status.ready && status.hasKey && !(budget?.damaged ?? false)

  return (
    <div className="flex flex-col gap-5">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="flex min-w-0 flex-1 flex-col gap-1">
          <h1 className="studio-heading font-display text-3xl font-semibold leading-tight tracking-tight text-foreground">Theme Packs</h1>
          <p className="text-[0.9375rem] text-muted-foreground">
            Make your own little pack: a few pieces of furniture or decor, and the gameplay that goes with them. Sims Helper
            checks every pack for safety and makes a backup before adding it to your game.
          </p>
        </div>
        <Button variant="outline" size="sm" disabled={api === null || ideaRunning} onClick={() => void refresh()} className="shrink-0">
          <RefreshCw className="size-4" strokeWidth={1.75} aria-hidden="true" />
          Refresh
        </Button>
      </div>

      {budget && !budget.damaged && (
        <Card className="flex-row flex-wrap items-center justify-between gap-2 px-4 py-3">
          <span className="inline-flex items-center gap-2 text-sm font-semibold text-foreground tabular-nums">
            <Wallet className="size-4 text-primary" strokeWidth={1.75} aria-hidden="true" />
            {formatDollars(budget.monthlyRemainingCents)} of {formatDollars(budget.monthlyCapCents)} left this month
          </span>
          <span className="text-xs text-muted-foreground tabular-nums">Up to {formatDollars(budget.perModCapCents)} per pack</span>
        </Card>
      )}

      {budget?.damaged && (
        <Alert variant="warn">
          <AlertTitle>Pack making is paused for safety</AlertTitle>
          <AlertDescription>
            Sims Helper couldn’t read its monthly budget, so it won’t spend anything. Ask Tyler to check it, or send your idea to
            him instead.
          </AlertDescription>
        </Alert>
      )}

      {status !== null && !status.ready && (
        <Alert variant="info">
          <AlertTitle>Theme Packs aren’t ready on this PC yet</AlertTitle>
          <AlertDescription>Tyler is still checking them in the game. You can send your idea to him instead.</AlertDescription>
        </Alert>
      )}

      {status !== null && status.ready && !status.hasKey && (
        <Alert variant="info">
          <AlertTitle>Pack making isn’t set up on this PC yet</AlertTitle>
          <AlertDescription className="flex flex-col gap-2">
            <span>Tyler needs to set it up first. You can send your idea to him in the meantime.</span>
            <div>
              <Button variant="outline" size="sm" className="bg-card text-foreground" onClick={askTyler}>
                <Send className="size-4" strokeWidth={1.75} aria-hidden="true" />
                Send idea to Tyler
              </Button>
            </div>
          </AlertDescription>
        </Alert>
      )}

      {loadFailed && (
        <Alert variant="warn">
          <AlertTitle className="flex items-center gap-2">
            <AlertTriangle className="size-4" aria-hidden="true" />
            {LOAD_FAILED_COPY.title}
          </AlertTitle>
          <AlertDescription>{LOAD_FAILED_COPY.detail}</AlertDescription>
        </Alert>
      )}

      <IdeaCard
        idea={idea}
        step={step}
        canUse={canUse}
        checkError={checkError}
        onIdeaChange={onIdeaChange}
        onCheck={() => void onCheck()}
        onPlan={onPlan}
        onCancelPlan={onCancelPlan}
        onChangeIdea={() => setStep({ phase: 'compose' })}
        onAskTyler={askTyler}
      />

      {notice === 'choose-folder' ? (
        <InstallFolderPrompt action="Add to my game" onSaved={() => void refresh()} />
      ) : notice && (
        <Alert variant={notice.tone}>
          <AlertTitle className="flex items-center gap-2">
            <Info className="size-4" aria-hidden="true" />
            {notice.title}
          </AlertTitle>
          <AlertDescription className="flex flex-col gap-2">
            <span>{notice.detail}</span>
            {notice.history && (
              <div>
                <Button variant="outline" size="sm" className="bg-card text-foreground" onClick={() => go({ screen: 'history' })}>
                  Open History
                </Button>
              </div>
            )}
          </AlertDescription>
        </Alert>
      )}

      <PackList
        packs={packs}
        busy={api === null || installingId !== null || deletingId !== null || buildingId !== null}
        installingId={installingId}
        deletingId={deletingId}
        buildingId={buildingId}
        confirmDeleteId={confirmDeleteId}
        onInstall={(pack) => void onInstall(pack)}
        onBuild={(pack) => void onBuild(pack)}
        onAskDelete={(pack) => setConfirmDeleteId(pack.packId)}
        onConfirmDelete={(pack) => void onConfirmDelete(pack)}
        onKeep={() => setConfirmDeleteId(null)}
        onOpenHistory={() => go({ screen: 'history' })}
      />
    </div>
  )
}

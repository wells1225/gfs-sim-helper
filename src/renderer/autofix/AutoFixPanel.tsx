import {
  AlertTriangle,
  Eye,
  FolderSearch,
  LayoutGrid,
  LoaderCircle,
  MapPinOff,
  Send,
  ShieldCheck,
  Undo2,
  Wand2,
  Wrench,
  type LucideIcon
} from 'lucide-react'
import { useEffect, useId, useRef, useState } from 'react'
import { toast } from 'sonner'
import type {
  AutoFixIssue,
  AutoFixPlanPreview,
  AutoFixRunOutcome,
  Progress,
  Scan,
  Symptom
} from '../../shared/model.ts'
import { StatusText, SuccessCheck } from '../components/motion/MotionPrimitives.tsx'
import { Alert, AlertDescription, AlertTitle } from '../components/ui/alert.tsx'
import { Badge } from '../components/ui/badge.tsx'
import { Button } from '../components/ui/button.tsx'
import { Card, CardContent, CardDescription, CardFooter, CardHeader, CardTitle } from '../components/ui/card.tsx'
import { Progress as ProgressBar } from '../components/ui/progress.tsx'
import { sameFolder } from '../fixes/HistoryScreen.tsx'
import { useOptionalApi } from '../fixes/optional-api.ts'
import { progressCopy, refusalMessage } from '../fixes/words.ts'
import { useNav } from '../nav.tsx'
import { useSession } from '../session.tsx'

interface IssueOption {
  id: AutoFixIssue
  buttonLabel: string
  shortLabel: string
  icon: LucideIcon
}

const ISSUE_OPTIONS: readonly IssueOption[] = [
  {
    id: 'crashing',
    buttonLabel: 'Fix why my game is crashing',
    shortLabel: 'Game crashing',
    icon: AlertTriangle
  },
  {
    id: 'broken-ui',
    buttonLabel: 'Fix why my menus look broken',
    shortLabel: 'Broken UI / menus',
    icon: LayoutGrid
  },
  {
    id: 'mods-not-showing',
    buttonLabel: "Fix why my mods aren't loading",
    shortLabel: 'Mods not loading',
    icon: FolderSearch
  },
  {
    id: 'world-select-loop',
    buttonLabel: 'Fix why it kicks me to the map',
    shortLabel: 'World-map loop',
    icon: MapPinOff
  },
  {
    id: 'other',
    buttonLabel: 'Fix everything safe automatically',
    shortLabel: 'Fix all safe issues',
    icon: Wrench
  }
]

export function defaultIssueForSymptom(symptom: Symptom): AutoFixIssue {
  switch (symptom) {
    case 'broken-ui':
      return 'broken-ui'
    case 'mods-not-showing':
      return 'mods-not-showing'
    case 'world-select-loop':
      return 'world-select-loop'
    case 'closes':
    case 'freezes':
    case 'wont-load':
      return 'crashing'
    default:
      return 'other'
  }
}

export function AutoFixPanel({ scan }: { scan: Scan }) {
  const api = useOptionalApi()
  const { go } = useNav()
  const { scan: sessionScan, setScan } = useSession()

  const [selectedIssue, setSelectedIssue] = useState<AutoFixIssue | null>(null)
  const [preview, setPreview] = useState<AutoFixPlanPreview | null>(null)
  const [showAiConsent, setShowAiConsent] = useState(false)
  const [loadingPreview, setLoadingPreview] = useState(false)
  const [loadingAi, setLoadingAi] = useState(false)
  const [running, setRunning] = useState(false)
  const [undoing, setUndoing] = useState(false)
  const [progress, setProgress] = useState<Progress | null>(null)
  const [result, setResult] = useState<AutoFixRunOutcome | null>(null)
  const [errorText, setErrorText] = useState<string | null>(null)

  const mountedRef = useRef(true)
  const actionBusyRef = useRef(false)
  const aiBusyRef = useRef(false)
  const lastOwnScanIdRef = useRef<string | null>(null)
  // Only the newest preview request may fill the panel: an older answer or failure that lands late is ignored.
  const previewSeqRef = useRef(0)
  const consentId = useId()
  const reviewText = useRef<HTMLPreElement>(null)
  const reviewButton = useRef<HTMLButtonElement>(null)

  useEffect(() => {
    if (showAiConsent) reviewText.current?.focus()
    else reviewButton.current?.focus()
  }, [showAiConsent])

  useEffect(() => {
    mountedRef.current = true
    return () => {
      mountedRef.current = false
    }
  }, [])

  // Reset stale preview/result when an external Check again produces a new scan.
  useEffect(() => {
    if (lastOwnScanIdRef.current === scan.id) return
    previewSeqRef.current += 1
    setLoadingPreview(false)
    setLoadingAi(false)
    setSelectedIssue(null)
    setPreview(null)
    setShowAiConsent(false)
    setResult(null)
    setErrorText(null)
  }, [scan.id])

  useEffect(() => {
    if (!api || (!running && !undoing)) {
      setProgress(null)
      return
    }
    return api.onProgress((next) => {
      if (mountedRef.current && (next.task === 'backup' || next.task === 'fix' || next.task === 'scan')) {
        setProgress(next)
      }
    })
  }, [api, running, undoing])

  const suggestedIssue = defaultIssueForSymptom(scan.symptom)

  async function openPlan(issue: AutoFixIssue, useAi = false, aiPreviewId?: string) {
    if (!api || actionBusyRef.current || running || undoing) return
    if (useAi && aiBusyRef.current) return
    if (useAi) aiBusyRef.current = true
    const seq = ++previewSeqRef.current
    setSelectedIssue(issue)
    // The plan shown so far belongs to the last issue: never leave it to run under this one.
    setPreview(null)
    setResult(null)
    setErrorText(null)
    setShowAiConsent(false)
    if (useAi) setLoadingAi(true)
    else setLoadingPreview(true)
    try {
      const next = await api.invoke('autofix:preview', {
        issue,
        useAi,
        scanId: scan.id,
        ...(aiPreviewId ? { aiPreviewId } : {})
      })
      if (mountedRef.current && previewSeqRef.current === seq) setPreview(next)
    } catch {
      if (mountedRef.current && previewSeqRef.current === seq) {
        setErrorText('We could not put a fix plan together right now. Try running Check again.')
      }
    } finally {
      if (useAi) aiBusyRef.current = false
      if (mountedRef.current && previewSeqRef.current === seq) {
        setLoadingPreview(false)
        setLoadingAi(false)
      }
    }
  }

  async function runPlan() {
    if (!api || !preview || preview.steps.length === 0 || actionBusyRef.current || running || undoing) return
    actionBusyRef.current = true
    // A check-up of another folder may finish before this run does: then this run's result never replaces it.
    // Another check-up of this same folder may have looked before the change: once files moved, it is dropped.
    const startedScanId = sessionScan?.id ?? scan.id
    const startedFolderPath = sessionScan?.folder.path ?? scan.folder.path
    const replaceOwnScan = (next: Scan | null, changedDisk: boolean) =>
      setScan((prev) => {
        if (!prev) return prev
        if (prev.id === startedScanId) return next
        if (changedDisk && sameFolder(prev.folder.path, startedFolderPath)) return null
        return prev
      })
    setRunning(true)
    setErrorText(null)
    setProgress(null)
    try {
      const outcome = await api.invoke('autofix:run', { planId: preview.planId })
      // The app's check-up and her toast follow the run even if she left this screen; only this panel's own state
      // waits for it to still be here.
      const mounted = mountedRef.current
      if (mounted) setResult(outcome)
      if (outcome.status === 'done') {
        if (mounted) {
          setPreview(null)
          setShowAiConsent(false)
          lastOwnScanIdRef.current = outcome.scan.id
        }
        replaceOwnScan(outcome.scan, outcome.entries.length > 0)
        const hasUndoable = outcome.entries.some((e) => e.undo === 'can-undo')
        toast.success('Auto-fix finished safely', {
          description: hasUndoable
            ? 'Your Saves and Tray were never touched. You can undo mod and setting changes in History.'
            : 'Your Saves and Tray were never touched. Temporary cache files rebuild when you play.'
        })
      } else if (outcome.status === 'stopped-part-way') {
        if (mounted) {
          setPreview(null)
          setShowAiConsent(false)
        }
        if (outcome.scan) {
          if (mounted) lastOwnScanIdRef.current = outcome.scan.id
          replaceOwnScan(outcome.scan, outcome.entries.length > 0)
          // Said as a toast too, so she still hears it if she already left Check-up.
          toast.warning('Auto-fix stopped part way', { description: outcome.detail })
        } else {
          // Files changed but no fresh check-up came back: never keep showing findings for files already moved.
          replaceOwnScan(null, outcome.entries.length > 0)
          toast.warning('Fresh check-up needed', { description: outcome.detail })
        }
      }
    } catch {
      if (mountedRef.current) {
        setErrorText('Auto-fix could not finish. Nothing in your Saves or Tray was touched — check History.')
      }
    } finally {
      actionBusyRef.current = false
      if (mountedRef.current) setRunning(false)
    }
  }

  async function undoRun(runId: string) {
    if (!api || actionBusyRef.current || undoing || running) return
    actionBusyRef.current = true
    // Same for an undo: it drops a check-up of the folder it put files back in, never another folder's.
    const startedFolderPath = sessionScan?.folder.path ?? scan.folder.path
    setUndoing(true)
    setErrorText(null)
    try {
      const undone = await api.invoke('autofix:undo-run', { runId })
      const mounted = mountedRef.current
      // Anything put back makes the check-up from before stale, even if she left this screen meanwhile.
      if (undone.status === 'done' || (undone.status === 'stopped-part-way' && undone.entries.length > 0)) {
        const restoredFolders =
          undone.entries.length > 0 ? undone.entries.map((e) => e.folderPath) : [startedFolderPath]
        setScan((prev) => (prev && restoredFolders.some((fp) => sameFolder(prev.folder.path, fp)) ? null : prev))
      }
      if (undone.status === 'done') {
        const hadCacheClear =
          result?.status === 'done' && result.entries.some((entry) => entry.action === 'clear-caches')
        if (mounted) setResult(null)
        toast('Auto-fix undone', {
          description: hadCacheClear
            ? 'Your mod and setting changes are back as they were. Temporary caches rebuild automatically.'
            : 'Your mod and setting changes are back as they were.'
        })
      } else if (undone.status === 'stopped-part-way' && undone.entries.length > 0) {
        // The check-up is gone, and this panel with it: the toast is where she reads what happened.
        if (mounted) setResult(null)
        toast.warning('Undo stopped part way', { description: undone.detail })
      } else if (!mounted) {
        return
      } else if (undone.status === 'refused') {
        setErrorText(refusalMessage(undone.refusal).detail)
      } else {
        setErrorText(undone.detail)
      }
    } catch {
      if (mountedRef.current) setErrorText('Could not undo right now. Try again from History.')
    } finally {
      actionBusyRef.current = false
      if (mountedRef.current) setUndoing(false)
    }
  }

  const prog = progressCopy(progress)

  return (
    <Card className="border-primary/30 bg-card p-5 shadow-xs" data-testid="autofix-panel">
      <CardHeader className="flex flex-col gap-1.5 p-0">
        <div className="flex flex-wrap items-center gap-2">
          <span className="flex size-8 items-center justify-center rounded-lg bg-primary/10 text-primary">
            <Wand2 className="size-4" strokeWidth={1.75} aria-hidden="true" />
          </span>
          <CardTitle className="text-base font-bold">One-click guided fix</CardTitle>
          <Badge variant="secondary">Backup first · 1-click Undo</Badge>
        </div>
        <CardDescription>
          Pick what&apos;s going wrong and we&apos;ll show you the exact safe steps before changing anything. Your
          Saves and Tray are never touched.
        </CardDescription>
      </CardHeader>

      <CardContent className="mt-4 flex flex-col gap-4 p-0">
        <div className="flex flex-wrap gap-2">
          {ISSUE_OPTIONS.map((option) => {
            const Icon = option.icon
            const isActive = selectedIssue === option.id
            const isPrimary = selectedIssue === null ? option.id === suggestedIssue : isActive
            return (
              <Button
                key={option.id}
                variant={isPrimary ? 'default' : 'outline'}
                size="sm"
                disabled={loadingPreview || loadingAi || running || undoing}
                onClick={() => void openPlan(option.id, false)}
              >
                <Icon className="size-4" strokeWidth={1.75} aria-hidden="true" />
                {option.buttonLabel}
              </Button>
            )
          })}
        </div>

        {(loadingPreview || loadingAi) && (
          <div className="motion-ai-shimmer motion-expand-enter flex items-center gap-2.5 rounded-lg bg-muted/50 px-4 py-3 text-sm text-muted-foreground">
            <LoaderCircle className="size-4 animate-spin text-primary" aria-hidden="true" />
            <StatusText
              text={loadingAi ? 'Asking Claude about your summary…' : 'Building your safe fix plan…'}
            />
          </div>
        )}

        {(running || undoing) && (
          <div className="motion-expand-enter flex flex-col gap-2 rounded-lg bg-muted/50 px-4 py-3 text-sm">
            <div className="flex items-center gap-2 font-medium text-foreground">
              <LoaderCircle className="size-4 animate-spin text-primary" aria-hidden="true" />
              <StatusText text={prog?.heading ?? (undoing ? 'Putting your files back…' : 'Applying safe fixes…')} />
            </div>
            {prog && (
              <>
                <ProgressBar value={prog.percent} aria-label="Auto-fix progress" />
                {prog.detail && <p className="text-xs text-muted-foreground">{prog.detail}</p>}
              </>
            )}
          </div>
        )}

        {errorText && (
          <Alert variant="warn">
            <AlertTitle>Could not finish right now</AlertTitle>
            <AlertDescription>{errorText}</AlertDescription>
          </Alert>
        )}

        {result && result.status === 'refused' && (
          <Alert variant={refusalMessage(result.refusal).tone}>
            <AlertTitle>{refusalMessage(result.refusal).title}</AlertTitle>
            <AlertDescription>{refusalMessage(result.refusal).detail}</AlertDescription>
          </Alert>
        )}

        {result && result.status === 'stopped-part-way' && (
          <Alert variant="warn">
            <AlertTitle>Stopped part way through</AlertTitle>
            <AlertDescription className="flex flex-col gap-2">
              <span>{result.detail}</span>
              {(result.skippedNotes ?? []).map((note, idx) => (
                <span key={idx} className="text-xs opacity-90">
                  {note}
                </span>
              ))}
              <div className="flex flex-wrap gap-2">
                <Button variant="outline" size="sm" onClick={() => go({ screen: 'history' })}>
                  Open History
                </Button>
              </div>
            </AlertDescription>
          </Alert>
        )}

        {result && result.status === 'done' && (
          <Alert variant="ok" data-testid="autofix-done" className="motion-expand-enter">
            <div className="flex items-start gap-2.5">
              <SuccessCheck className="mt-0.5 size-5 shrink-0" />
              <div className="flex flex-1 flex-col gap-2">
                <AlertTitle>
                  {result.entries.length > 0
                    ? `All done — finished ${result.entries.length} safe ${result.entries.length === 1 ? 'change' : 'changes'}`
                    : 'Checked everything — no files needed to move'}
                </AlertTitle>
                <AlertDescription className="flex flex-col gap-1.5">
                  {result.entries.length > 0 && (
                    <ul className="list-disc pl-4 text-sm">
                      {result.entries.map((entry) => (
                        <li key={entry.id}>{entry.summary}</li>
                      ))}
                    </ul>
                  )}
                  {result.skippedNotes.map((note, idx) => (
                    <p key={idx} className="text-xs opacity-90">
                      {note}
                    </p>
                  ))}
                  <div className="mt-1 flex flex-wrap gap-2">
                    {result.entries.some((e) => e.undo === 'can-undo') && (
                      <Button
                        variant="outline"
                        size="sm"
                        disabled={undoing}
                        onClick={() => void undoRun(result.runId)}
                      >
                        <Undo2 className="size-4" strokeWidth={1.75} aria-hidden="true" />
                        Undo this fix
                      </Button>
                    )}
                    <Button variant="ghost" size="sm" onClick={() => go({ screen: 'history' })}>
                      View in History
                    </Button>
                  </div>
                </AlertDescription>
              </div>
            </div>
          </Alert>
        )}

        {preview && !loadingPreview && !loadingAi && (
          <div className="motion-expand-enter flex flex-col gap-3 rounded-xl border border-border bg-muted/30 p-4" data-testid="autofix-preview">
            <div className="flex flex-col gap-1">
              <h3 className="text-base font-semibold text-foreground">{preview.headline}</h3>
              <p className="text-sm text-muted-foreground">{preview.summary}</p>
            </div>

            {preview.aiUsed && preview.aiExplanation && preview.aiExplanation !== preview.summary && (
              <Alert variant="info" data-testid="autofix-ai-explanation">
                <AlertTitle>AI check result</AlertTitle>
                <AlertDescription>{preview.aiExplanation}</AlertDescription>
              </Alert>
            )}

            {preview.steps.length > 0 && (
              <ol className="flex flex-col gap-2">
                {preview.steps.map((step, index) => (
                  <li
                    key={step.id}
                    className="flex items-start gap-2.5 rounded-lg border border-border bg-card px-3 py-2 text-sm"
                  >
                    <span className="mt-0.5 flex size-5 shrink-0 items-center justify-center rounded-full bg-primary/10 text-xs font-semibold text-primary tabular-nums">
                      {index + 1}
                    </span>
                    <div className="flex flex-1 flex-col gap-0.5">
                      <div className="flex flex-wrap items-center gap-1.5">
                        <span className="font-medium text-foreground">{step.label}</span>
                        {step.source === 'ai' && <Badge variant="secondary">AI verified</Badge>}
                        {!step.undoable && <Badge variant="secondary">Rebuilds itself</Badge>}
                      </div>
                      <span className="text-xs text-muted-foreground">{step.detail}</span>
                    </div>
                  </li>
                ))}
              </ol>
            )}

            {showAiConsent && preview.aiPreviewText && selectedIssue && (
              <div
                className="flex flex-col gap-2 rounded-lg border border-border bg-card p-3"
                data-testid="autofix-ai-consent"
              >
                <p id={consentId} className="text-sm">
                  If you send this text to Claude, it can include your chosen issue, crash summary, game version,
                  error log details, mod names, mod file names and check-up findings. Anthropic bills this API
                  request separately, even with ChatGPT connected.
                </p>
                <pre
                  ref={reviewText}
                  tabIndex={0}
                  role="region"
                  aria-label="Text to review before sending"
                  aria-describedby={consentId}
                  className="max-h-40 overflow-auto rounded-md bg-muted/60 p-2.5 font-mono text-xs whitespace-pre-wrap wrap-anywhere text-foreground/90 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring"
                >
                  {preview.aiPreviewText}
                </pre>
                <div className="flex flex-wrap gap-2">
                  <Button
                    size="sm"
                    aria-describedby={consentId}
                    disabled={loadingAi || running}
                    onClick={() => void openPlan(selectedIssue, true, preview.planId)}
                  >
                    <Send className="size-3.5" strokeWidth={1.75} aria-hidden="true" />
                    Send to AI diagnosis
                  </Button>
                  <Button variant="ghost" size="sm" onClick={() => setShowAiConsent(false)}>
                    Don&apos;t send
                  </Button>
                </div>
              </div>
            )}

            {preview.advisories.length > 0 && (
              <div className="rounded-lg bg-muted/60 px-3 py-2 text-xs text-muted-foreground">
                <p className="font-medium text-foreground">Also good to know (not changed automatically):</p>
                <ul className="mt-1 list-disc space-y-1 pl-4">
                  {preview.advisories.map((note, idx) => (
                    <li key={idx}>{note}</li>
                  ))}
                </ul>
              </div>
            )}

            <CardFooter className="flex flex-wrap items-center gap-2 p-0 pt-1">
              {preview.steps.length > 0 && (
                <Button disabled={running || undoing} onClick={() => void runPlan()}>
                  <ShieldCheck className="size-4" strokeWidth={1.75} aria-hidden="true" />
                  Fix this for me
                </Button>
              )}

              {preview.canOfferAi && preview.aiPreviewText && selectedIssue && !showAiConsent && (
                <Button
                  ref={reviewButton}
                  variant="secondary"
                  disabled={loadingAi || running}
                  onClick={() => setShowAiConsent(true)}
                >
                  <Eye className="size-4" strokeWidth={1.75} aria-hidden="true" />
                  Review AI diagnosis
                </Button>
              )}

              {preview.recommendSmartFiftyFifty && (
                <Button variant="outline" onClick={() => go({ screen: 'fifty-fifty' })}>
                  Start Smart 50/50 test
                  {preview.prioritizedFiftyGroupIds.length > 0
                    ? ` (${preview.prioritizedFiftyGroupIds.length} newest/script mods first)`
                    : ''}
                </Button>
              )}

              <Button
                variant="ghost"
                size="sm"
                disabled={running}
                onClick={() => {
                  previewSeqRef.current += 1
                  setPreview(null)
                  setSelectedIssue(null)
                  setShowAiConsent(false)
                }}
              >
                Cancel
              </Button>
            </CardFooter>
          </div>
        )}
      </CardContent>
    </Card>
  )
}

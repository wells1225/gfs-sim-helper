import {
  AlertTriangle,
  ChevronDown,
  Clock,
  History as HistoryIcon,
  Info,
  Layers,
  ShieldAlert,
  Undo2,
  Wand2
} from 'lucide-react'
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { toast } from 'sonner'
import type { FixOutcome, FixRefusal, JournalEntry, Progress } from '../../shared/model.ts'
import { Skeleton, StatusText } from '../components/motion/MotionPrimitives.tsx'
import { Alert, AlertDescription, AlertTitle } from '../components/ui/alert.tsx'
import { Badge } from '../components/ui/badge.tsx'
import { Button } from '../components/ui/button.tsx'
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '../components/ui/card.tsx'
import { Progress as ProgressBar } from '../components/ui/progress.tsx'
import { Separator } from '../components/ui/separator.tsx'
import { useNav } from '../nav.tsx'
import { useSession } from '../session.tsx'
import { groupHistoryEntries, type HistoryRow } from './history-groups.ts'
import { HISTORY_UNAVAILABLE, splitHistory } from './history-readability.ts'
import { useOptionalApi } from './optional-api.ts'
import { SafetyCopiesCard } from './SafetyCopiesCard.tsx'
import {
  LOAD_FAILED_COPY,
  UNEXPECTED_COPY,
  formatEntryTimestamp,
  formatStepSummary,
  progressCopy,
  refusalMessage
} from './words.ts'

/** One spelling for a Windows folder path: forward slashes, no trailing slash, any casing. */
export function normalizeFolderPath(p: string): string {
  return p.replaceAll('\\', '/').replace(/\/+$/, '').toLowerCase()
}

export function sameFolder(a: string, b: string): boolean {
  return normalizeFolderPath(a) === normalizeFolderPath(b)
}

type UndoFailure = FixRefusal | 'unexpected'
type UndoError =
  | { entryId: string; refusal: UndoFailure }
  | { runId: string; refusal: UndoFailure; showSteps: boolean }

export function HistoryScreen() {
  const api = useOptionalApi()
  const { go } = useNav()
  const { setScan } = useSession()

  const [entries, setEntries] = useState<JournalEntry[]>([])
  const [loading, setLoading] = useState(true)
  const [loadFailed, setLoadFailed] = useState(false)
  const headingRef = useRef<HTMLHeadingElement>(null)
  const focusHeadingRef = useRef(false)
  const [undoingId, setUndoingId] = useState<string | null>(null)
  const [pruningBackups, setPruningBackups] = useState(false)
  const [backupRefreshKey, setBackupRefreshKey] = useState(0)
  const [progress, setProgress] = useState<Progress | null>(null)
  const [expandedSessions, setExpandedSessions] = useState<Record<string, boolean>>({})
  const [errorState, setErrorState] = useState<UndoError | null>(null)
  const failedRun = errorState && 'runId' in errorState ? errorState : null
  const [partWayMessage, setPartWayMessage] = useState<string | null>(null)
  const [focusEntryId, setFocusEntryId] = useState<string | null>(null)

  const mountedRef = useRef(true)
  const undoBusyRef = useRef(false)

  useEffect(() => {
    mountedRef.current = true
    return () => {
      mountedRef.current = false
    }
  }, [])

  const load = useCallback(async () => {
    if (!api) {
      setLoading(false)
      return
    }
    setLoading(true)
    try {
      const list = await api.invoke('journal:list')
      if (mountedRef.current) {
        setEntries(list)
        setLoadFailed(false)
      }
    } catch {
      // Keep what is on screen: a failed load must never look like an empty History.
      if (mountedRef.current) {
        setLoadFailed(true)
      }
    } finally {
      if (mountedRef.current) {
        setLoading(false)
      }
    }
  }, [api])

  useEffect(() => {
    void load()
  }, [load])

  // Try again goes away once the list loads, so keep keyboard focus on the page.
  useEffect(() => {
    if (loading || !focusHeadingRef.current) return
    focusHeadingRef.current = false
    const active = document.activeElement
    if (!active || active === document.body) {
      headingRef.current?.focus()
    }
  }, [loading, loadFailed])

  useEffect(() => {
    if (!api || !undoingId) {
      setProgress(null)
      return
    }
    return api.onProgress((p) => {
      if (mountedRef.current && (p.task === 'backup' || p.task === 'fix')) {
        setProgress(p)
      }
    })
  }, [api, undoingId])

  const { readable, unavailable } = useMemo(() => splitHistory(entries), [entries])
  const rows = useMemo<HistoryRow[]>(() => groupHistoryEntries(readable), [readable])

  // The Undo button turns into a label or its row is dropped, so keep keyboard focus on the page.
  useEffect(() => {
    if (!focusEntryId) return
    const active = document.activeElement
    if (!active || active === document.body) {
      const row = document.getElementById(`history-entry-${focusEntryId}`)
      ;(row ?? headingRef.current)?.focus()
    }
    setFocusEntryId(null)
  }, [focusEntryId, entries])

  const handleUndo = useCallback(
    async (entry: JournalEntry) => {
      if (!api || undoBusyRef.current || undoingId !== null || pruningBackups) return
      undoBusyRef.current = true
      setErrorState(null)
      setPartWayMessage(null)
      setProgress(null)
      setUndoingId(entry.id)

      try {
        let outcome: FixOutcome
        try {
          outcome = await api.invoke('journal:undo', { entryId: entry.id })
        } catch {
          if (mountedRef.current) {
            setErrorState({ entryId: entry.id, refusal: 'unexpected' })
          }
          return
        }
        // Anything put back makes a check-up of that folder stale, even if she left History meanwhile.
        // A check-up of another folder that finished meanwhile stays.
        if (outcome.status === 'done' || outcome.status === 'stopped-part-way') {
          const restoredFolder = outcome.entry.folderPath
          setScan((prev) => (prev && sameFolder(prev.folder.path, restoredFolder) ? null : prev))
        }
        if (!mountedRef.current) return

        if (outcome.status === 'done') {
          setEntries((prev) => prev.map((e) => (e.id === entry.id ? outcome.entry : e)))
          setBackupRefreshKey((n) => n + 1)
          setFocusEntryId(entry.id)
          toast('Undone', { description: `Put everything back for: ${entry.summary}` })
          return
        }

        if (outcome.status === 'refused') {
          // An in-progress entry that never ran is dropped from the journal on undo: nothing changed, so nothing to say.
          const neverRan =
            entry.status === 'in-progress' && entry.steps.every((s) => s.state === 'pending')
          if (outcome.refusal.why === 'out-of-date' && outcome.refusal.detail === 'nothing-to-do' && neverRan) {
            setEntries((prev) => prev.filter((e) => e.id !== entry.id))
            setBackupRefreshKey((n) => n + 1)
            setFocusEntryId(entry.id)
            return
          }
          setErrorState({ entryId: entry.id, refusal: outcome.refusal })
          return
        }

        setEntries((prev) => prev.map((e) => (e.id === entry.id ? outcome.entry : e)))
        setBackupRefreshKey((n) => n + 1)
        setPartWayMessage(outcome.detail || 'Undo stopped partway through.')
      } finally {
        undoBusyRef.current = false
        if (mountedRef.current) {
          setUndoingId((current) => (current === entry.id ? null : current))
        }
      }
    },
    [api, undoingId, pruningBackups, setScan]
  )

  const handleUndoAutoFixRun = useCallback(
    async ({ runId, interruptedCount, canUndoCount }: Extract<HistoryRow, { kind: 'auto-fix' }>) => {
      if (!api || undoBusyRef.current || undoingId !== null || pruningBackups) return
      undoBusyRef.current = true
      const runKey = `run:${runId}`
      const reportFailure = (refusal: UndoFailure) => {
        // Only reveal the existing controls. Each step still needs its own click and safety checks.
        const showSteps = canUndoCount > 0 && (refusal === 'unexpected' || refusal.why === 'not-started')
        if (showSteps) setExpandedSessions((prev) => ({ ...prev, [`af:${runId}`]: true }))
        setErrorState({ runId, refusal, showSteps })
      }
      setErrorState(null)
      setPartWayMessage(null)
      setProgress(null)
      setUndoingId(runKey)
      try {
        const outcome = await api.invoke('autofix:undo-run', { runId })
        // Anything put back makes a check-up of that folder stale, even if she left History meanwhile.
        // A check-up of another folder that finished meanwhile stays.
        if (outcome.status === 'done' || (outcome.status === 'stopped-part-way' && outcome.entries.length > 0)) {
          const restoredFolders = outcome.entries.map((e) => e.folderPath)
          setScan((prev) => (prev && restoredFolders.some((fp) => sameFolder(prev.folder.path, fp)) ? null : prev))
        }
        if (!mountedRef.current) return
        if (outcome.status === 'done') {
          const updatedById = new Map(outcome.entries.map((e) => [e.id, e]))
          setEntries((prev) => prev.map((e) => updatedById.get(e.id) ?? e))
          setBackupRefreshKey((n) => n + 1)
          const count = outcome.entries.length
          toast(count === 1 ? '1 step undone' : `${count} steps undone`, {
            description: interruptedCount > 0
              ? 'Check the details in History to undo interrupted steps separately.'
              : undefined
          })
          return
        }
        if (outcome.status === 'refused') {
          reportFailure(outcome.refusal)
          return
        }
        const updatedById = new Map(outcome.entries.map((e) => [e.id, e]))
        setEntries((prev) => prev.map((e) => updatedById.get(e.id) ?? e))
        setBackupRefreshKey((n) => n + 1)
        setPartWayMessage(outcome.detail || 'Undo stopped partway through.')
      } catch {
        if (mountedRef.current) reportFailure('unexpected')
      } finally {
        undoBusyRef.current = false
        if (mountedRef.current) setUndoingId((current) => (current === runKey ? null : current))
      }
    },
    [api, undoingId, pruningBackups, setScan]
  )

  const toggleSession = (sessionId: string) => {
    setExpandedSessions((prev) => ({ ...prev, [sessionId]: !prev[sessionId] }))
  }

  const renderEntryStatus = (entry: JournalEntry) => {
    if (entry.status === 'undone') {
      return (
        <Badge variant="secondary" className="text-muted-foreground">
          Undone
        </Badge>
      )
    }

    if (entry.undo === 'cannot-undo') {
      return (
        <span className="text-sm text-muted-foreground">Can&apos;t be undone</span>
      )
    }

    return (
      <div className="flex flex-col items-end gap-2 sm:flex-row sm:items-center">
        {(entry.status === 'needs-attention' || entry.status === 'in-progress') && (
          <Badge variant="warn">Needs attention</Badge>
        )}
        <Button
          variant="outline"
          size="sm"
          disabled={undoingId !== null || pruningBackups}
          onClick={() => void handleUndo(entry)}
        >
          <Undo2 className="size-4" aria-hidden="true" />
          {undoingId === entry.id ? 'Undoing…' : 'Undo'}
        </Button>
      </div>
    )
  }

  const progressText = progressCopy(progress)

  return (
    <main className="flex flex-col gap-5">
      <div className="flex flex-col gap-1">
        <h1
          ref={headingRef}
          tabIndex={-1}
          className="studio-heading font-display text-2xl font-semibold leading-tight tracking-tight text-foreground sm:text-3xl"
        >
          History
        </h1>
        {unavailable.length === 0 && (
          <p className="text-[0.9375rem] text-muted-foreground">
            Every change made to your Mods folder or settings is saved here so you can put things back in one click.
          </p>
        )}
      </div>

      {unavailable.length > 0 && (
        <Alert variant="warn">
          <AlertTitle>{HISTORY_UNAVAILABLE}</AlertTitle>
          <AlertDescription>
            We couldn’t read some changes, so we can’t show them or offer Undo for them.
          </AlertDescription>
        </Alert>
      )}

      <SafetyCopiesCard
        busy={undoingId !== null}
        refreshKey={backupRefreshKey}
        onPruningChange={setPruningBackups}
      />

      {undoingId && (
        <div
          aria-live="polite"
          className="motion-expand-enter flex flex-col gap-2 rounded-xl border border-border bg-card px-4 py-3.5 shadow-xs"
        >
          <div className="flex items-center justify-between gap-2 text-sm font-medium text-foreground">
            <StatusText text={progress ? progressText.heading : 'Putting files back…'} />
            {progressText.detail && (
              <span className="tabular-nums text-muted-foreground">{progressText.detail}</span>
            )}
          </div>
          <ProgressBar value={progressText.percent} aria-label="Undo progress" />
        </div>
      )}

      {errorState && (() => {
        const copy =
          errorState.refusal === 'unexpected' ? UNEXPECTED_COPY : refusalMessage(errorState.refusal)
        const variant =
          copy.tone === 'destructive' ? 'destructive' : copy.tone === 'info' ? 'info' : 'warn'
        const Icon =
          copy.tone === 'destructive' ? ShieldAlert : copy.tone === 'info' ? Info : AlertTriangle
        const targetEntry = 'entryId' in errorState ? readable.find((e) => e.id === errorState.entryId) : undefined
        return (
          <Alert variant={variant}>
            <div className="flex items-start gap-2.5">
              <Icon className="mt-0.5 size-4 shrink-0" aria-hidden="true" />
              <div className="flex flex-1 flex-col gap-2">
                <AlertTitle>{failedRun?.showSteps ? 'We couldn’t undo all the steps at once' : copy.title}</AlertTitle>
                <AlertDescription>
                  {failedRun?.showSteps
                    ? 'Check the details of this fix. Where available, choose Undo beside a step to try it separately.'
                    : copy.detail}
                </AlertDescription>
                {copy.canRetry && targetEntry && (
                  <div>
                    <Button
                      variant="outline"
                      size="sm"
                      disabled={undoingId !== null || pruningBackups}
                      onClick={() => void handleUndo(targetEntry)}
                    >
                      Try again
                    </Button>
                  </div>
                )}
              </div>
            </div>
          </Alert>
        )
      })()}

      {partWayMessage && (
        <Alert variant="warn">
          <div className="flex items-start gap-2.5">
            <AlertTriangle className="mt-0.5 size-4 shrink-0" aria-hidden="true" />
            <div className="flex flex-col gap-1">
              <AlertTitle>Undo stopped partway through</AlertTitle>
              <AlertDescription>{partWayMessage}</AlertDescription>
            </div>
          </div>
        </Alert>
      )}

      {loadFailed && (
        <Alert variant="warn">
          <div className="flex items-start gap-2.5">
            <AlertTriangle className="mt-0.5 size-4 shrink-0" aria-hidden="true" />
            <div className="flex flex-1 flex-col gap-2">
              <AlertTitle>{LOAD_FAILED_COPY.title}</AlertTitle>
              <AlertDescription>
                We could not read your list of changes. {LOAD_FAILED_COPY.detail}
              </AlertDescription>
              <div>
                <Button
                  variant="outline"
                  size="sm"
                  disabled={loading}
                  onClick={() => {
                    focusHeadingRef.current = true
                    void load()
                  }}
                >
                  Try again
                </Button>
              </div>
            </div>
          </div>
        </Alert>
      )}

      {loading && rows.length === 0 && (
        <div className="flex flex-col gap-3" aria-busy="true">
          {[0, 1].map((idx) => (
            <Card key={idx} className="gap-2 px-4 py-3.5">
              <Skeleton className="h-4 w-52" />
              <Skeleton className="h-3.5 w-36" />
            </Card>
          ))}
        </div>
      )}

      {!loading && !loadFailed && entries.length === 0 && (
        <Card>
          <CardHeader>
            <CardTitle className="flex items-center gap-2">
              <HistoryIcon className="size-5 text-muted-foreground" aria-hidden="true" />
              No changes yet
            </CardTitle>
            <CardDescription>
              When you run a fix or set a mod aside, it will show up here with an Undo button.
            </CardDescription>
          </CardHeader>
          <CardContent>
            <div>
              <Button variant="outline" onClick={() => go({ screen: 'check-up' })}>
                Go to Check-up
              </Button>
            </div>
          </CardContent>
        </Card>
      )}

      {rows.length > 0 && (
        <section aria-label="Change history" className="flex flex-col gap-3">
          {rows.map((row) => {
            if (row.kind === 'fix') {
              const { entry } = row
              return (
                <Card
                  key={entry.id}
                  id={`history-entry-${entry.id}`}
                  tabIndex={-1}
                  className="gap-0 px-4 py-3.5 outline-hidden"
                >
                  <div className="flex flex-wrap items-center justify-between gap-3">
                    <div className="flex min-w-0 flex-1 flex-col gap-1">
                      <span className="text-[0.9375rem] font-semibold wrap-anywhere text-foreground">
                        {entry.summary}
                      </span>
                      <div className="flex flex-wrap items-center gap-2 text-sm text-muted-foreground tabular-nums">
                        <span className="inline-flex items-center gap-1">
                          <Clock className="size-3.5" aria-hidden="true" />
                          {formatEntryTimestamp(entry.at)}
                        </span>
                        <span>· {formatStepSummary(entry)}</span>
                        {entry.undo === 'cannot-undo' && entry.action === 'clear-caches' && (
                          <span>· Rebuilt automatically by the game</span>
                        )}
                        {entry.undo === 'cannot-undo' && entry.action === 'turn-mods-off' && (
                          <span>· Use Turn mods back on</span>
                        )}
                      </div>
                    </div>

                    <div className="shrink-0">{renderEntryStatus(entry)}</div>
                  </div>
                </Card>
              )
            }

            if (row.kind === 'auto-fix') {
              const expanded = Boolean(expandedSessions[`af:${row.runId}`])
              const failure = failedRun?.runId === row.runId ? failedRun : null
              const showSteps = failure?.showSteps ?? (unavailable.length > 0 && row.canUndoCount > 0)
              const stepLabel = row.entries.length === 1 ? '1 step' : `${row.entries.length} steps`
              return (
                <Card key={`af-${row.runId}`} className="gap-3 px-4 py-3.5">
                  <div className="flex flex-wrap items-center justify-between gap-3">
                    <div className="flex min-w-0 flex-1 flex-col gap-1">
                      <div className="flex flex-wrap items-center gap-2">
                        <Wand2 className="size-4 text-primary" aria-hidden="true" />
                        <span className="text-[0.9375rem] font-semibold text-foreground">
                          Guided auto-fix
                        </span>
                        <Badge variant="secondary" className="tabular-nums">
                          {stepLabel}
                        </Badge>
                        {row.allUndone && (
                          <Badge variant="secondary" className="text-muted-foreground">
                            Undone
                          </Badge>
                        )}
                        {row.needsAttention && <Badge variant="warn">Needs attention</Badge>}
                      </div>

                      <div className="flex flex-wrap items-center gap-2 text-sm text-muted-foreground tabular-nums">
                        <span className="inline-flex items-center gap-1">
                          <Clock className="size-3.5" aria-hidden="true" />
                          {formatEntryTimestamp(row.latestAt)}
                        </span>
                        {row.hasCacheClear && <span>· Cache files rebuild automatically</span>}
                      </div>
                    </div>

                    <div className="flex flex-col items-end gap-2">
                      {!row.allUndone && row.canUndoCount > 0 && (
                        <Button
                          variant="outline"
                          size="sm"
                          disabled={undoingId !== null || pruningBackups}
                          onClick={() => void handleUndoAutoFixRun(row)}
                        >
                          <Undo2 className="size-4" aria-hidden="true" />
                          {undoingId === `run:${row.runId}` ? 'Undoing…' : 'Undo this fix'}
                        </Button>
                      )}
                      <Button
                        variant="ghost"
                        size="sm"
                        aria-expanded={expanded}
                        onClick={() => toggleSession(`af:${row.runId}`)}
                      >
                        {expanded ? 'Hide details' : 'Show details'}
                        <ChevronDown
                          className={`size-4 transition-transform duration-150 ${expanded ? 'rotate-180' : ''}`}
                          aria-hidden="true"
                        />
                      </Button>
                    </div>
                  </div>

                  {(showSteps || (row.interruptedCount > 0 && !failure)) && (
                    <p className="text-sm text-foreground">
                      {row.interruptedCount > 0 && row.canUndoCount > 0 && 'Undo this fix skips interrupted steps. '}
                      {expanded
                        ? 'Save and close The Sims 4, then choose Undo beside '
                        : 'Save and close The Sims 4. Choose Show details, then Undo beside '}
                      {showSteps ? 'one step at a time, where available.' : 'each step marked Needs attention.'}
                    </p>
                  )}

                  {expanded && (
                    <div className="motion-expand-enter flex flex-col gap-3">
                      <Separator />
                      <div className="flex flex-col gap-2.5">
                        {row.entries.map((entry) => (
                          <div
                            key={entry.id}
                            id={`history-entry-${entry.id}`}
                            tabIndex={-1}
                            className="flex items-center justify-between gap-2 text-sm outline-hidden"
                          >
                            <div className="flex min-w-0 flex-1 flex-col gap-0.5 wrap-anywhere">
                              <span className="font-medium text-foreground">{entry.summary}</span>
                              <span className="text-muted-foreground tabular-nums">
                                {formatEntryTimestamp(entry.at)}
                              </span>
                            </div>
                            <div className="shrink-0">{renderEntryStatus(entry)}</div>
                          </div>
                        ))}
                      </div>
                    </div>
                  )}
                </Card>
              )
            }

            if (row.kind === 'play-set') {
              const expanded = Boolean(expandedSessions[`ps:${row.switchId}`])
              const changeLabel =
                row.entries.length === 1 ? '1 change' : `${row.entries.length} changes`
              const isModsOff = row.setId === null && row.entries.some((e) => e.action === 'turn-mods-off')
              return (
                <Card key={`ps-${row.switchId}`} className="gap-3 px-4 py-3.5">
                  <div className="flex flex-wrap items-center justify-between gap-3">
                    <div className="flex min-w-0 flex-1 flex-col gap-1">
                      <div className="flex flex-wrap items-center gap-2">
                        <Layers className="size-4 text-primary" aria-hidden="true" />
                        <span className="text-[0.9375rem] font-semibold text-foreground">
                          {isModsOff ? 'Play without mods' : 'Play set'}
                        </span>
                        <Badge variant="secondary" className="tabular-nums">
                          {changeLabel}
                        </Badge>
                        {row.allUndone && (
                          <Badge variant="secondary" className="text-muted-foreground">
                            Undone
                          </Badge>
                        )}
                        {row.needsAttention && <Badge variant="warn">Needs attention</Badge>}
                      </div>

                      <div className="flex flex-wrap items-center gap-2 text-sm text-muted-foreground tabular-nums">
                        <span className="inline-flex items-center gap-1">
                          <Clock className="size-3.5" aria-hidden="true" />
                          {formatEntryTimestamp(row.latestAt)}
                        </span>
                      </div>
                    </div>

                    <Button
                      variant="ghost"
                      size="sm"
                      aria-expanded={expanded}
                      onClick={() => toggleSession(`ps:${row.switchId}`)}
                    >
                      {expanded ? 'Hide details' : 'Show details'}
                      <ChevronDown
                        className={`size-4 transition-transform duration-150 ${expanded ? 'rotate-180' : ''}`}
                        aria-hidden="true"
                      />
                    </Button>
                  </div>

                  {expanded && (
                    <div className="motion-expand-enter flex flex-col gap-3">
                      <Separator />
                      <div className="flex flex-col gap-2.5">
                        {row.entries.map((entry) => (
                          <div
                            key={entry.id}
                            id={`history-entry-${entry.id}`}
                            tabIndex={-1}
                            className="flex items-center justify-between gap-2 text-sm outline-hidden"
                          >
                            <div className="flex min-w-0 flex-1 flex-col gap-0.5 wrap-anywhere">
                              <span className="font-medium text-foreground">{entry.summary}</span>
                              <span className="text-muted-foreground tabular-nums">
                                {formatEntryTimestamp(entry.at)}
                                {entry.undo === 'cannot-undo' && entry.action === 'turn-mods-off'
                                  ? ' · Use Turn mods back on'
                                  : ''}
                              </span>
                            </div>
                            <div className="shrink-0">{renderEntryStatus(entry)}</div>
                          </div>
                        ))}
                      </div>
                    </div>
                  )}
                </Card>
              )
            }

            const expanded = Boolean(expandedSessions[row.sessionId])
            const roundLabel = row.roundCount === 1 ? '1 round' : `${row.roundCount} rounds`
            const changeLabel =
              row.entries.length === 1 ? '1 change' : `${row.entries.length} changes`

            return (
              <Card key={`ff-${row.sessionId}`} className="gap-3 px-4 py-3.5">
                <div className="flex flex-wrap items-center justify-between gap-3">
                  <div className="flex min-w-0 flex-1 flex-col gap-1">
                    <div className="flex flex-wrap items-center gap-2">
                      <Layers className="size-4 text-primary" aria-hidden="true" />
                      <span className="text-[0.9375rem] font-semibold text-foreground">
                        50/50 test
                      </span>
                      <Badge variant="secondary" className="tabular-nums">
                        {roundLabel} · {changeLabel}
                      </Badge>
                      {row.allUndone && (
                        <Badge variant="secondary" className="text-muted-foreground">
                          Undone
                        </Badge>
                      )}
                      {row.needsAttention && <Badge variant="warn">Needs attention</Badge>}
                    </div>

                    <div className="flex items-center gap-2 text-sm text-muted-foreground tabular-nums">
                      <span className="inline-flex items-center gap-1">
                        <Clock className="size-3.5" aria-hidden="true" />
                        {formatEntryTimestamp(row.latestAt)}
                      </span>
                      {!row.allUndone && row.canUndoCount > 0 && (
                        <span>
                          · {row.canUndoCount} {row.canUndoCount === 1 ? 'mod' : 'mods'} still set aside
                        </span>
                      )}
                    </div>
                  </div>

                  <Button
                    variant="ghost"
                    size="sm"
                    aria-expanded={expanded}
                    onClick={() => toggleSession(row.sessionId)}
                  >
                    {expanded ? 'Hide details' : 'Show details'}
                    <ChevronDown
                      className={`size-4 transition-transform duration-150 ${expanded ? 'rotate-180' : ''}`}
                      aria-hidden="true"
                    />
                  </Button>
                </div>

                {expanded && (
                  <div className="motion-expand-enter flex flex-col gap-3">
                    <Separator />
                    <div className="flex flex-col gap-2.5">
                      {row.entries.map((entry) => (
                        <div
                          key={entry.id}
                          id={`history-entry-${entry.id}`}
                          tabIndex={-1}
                          className="flex items-center justify-between gap-2 text-sm outline-hidden"
                        >
                          <div className="flex min-w-0 flex-1 flex-col gap-0.5 wrap-anywhere">
                            <span className="font-medium text-foreground">{entry.summary}</span>
                            <span className="text-muted-foreground tabular-nums">
                              {entry.origin.by === 'fifty-fifty' ? `Round ${entry.origin.round} · ` : ''}
                              {formatEntryTimestamp(entry.at)}
                            </span>
                          </div>
                          <div className="shrink-0">{renderEntryStatus(entry)}</div>
                        </div>
                      ))}
                    </div>
                  </div>
                )}
              </Card>
            )
          })}
        </section>
      )}
    </main>
  )
}

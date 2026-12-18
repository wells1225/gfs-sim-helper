// v0.10.0 townie fixer card (docs/plan/v0.10.0-cc-perf-and-townie-fixer.md §5.2.8).
// Mounted in CcInspectorScreen outside the summary block so the Done / Undo result survives the snapshot clearing
// after a change. Renders nothing while TOWNIE_FIXER_READY is false or the flag table is empty.
import { useEffect, useRef, useState } from 'react'
import type { CcSnapshotSummary } from '../../shared/ccinspector.ts'
import type { TownieLeftAlone, TownieOutcome, TowniePreview, TownieRefusal, TownieState } from '../../shared/ccv2.ts'
import {
  applyButtonText,
  doneResultText,
  previewSummaryText,
  spaceNeededText,
  TOWNIE_COPY,
  townieFileName,
  townieProgressText,
  townieRefusalText,
  townieSkipText
} from '../../shared/copy/towniefixer.ts'
import type { Progress } from '../../shared/model.ts'
import { StatusText, SuccessCheck } from '../components/motion/MotionPrimitives.tsx'
import { Alert, AlertDescription } from '../components/ui/alert.tsx'
import { Button } from '../components/ui/button.tsx'
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '../components/ui/card.tsx'
import { Progress as ProgressBar } from '../components/ui/progress.tsx'
import { useOptionalApi } from '../fixes/optional-api.ts'

export interface TownieFixerCardProps {
  /** The current snapshot, or null once a change to Mods has cleared it (the card stays mounted to show Done/Undo). */
  summary: CcSnapshotSummary | null
  /** After a change or an undo: the screen reloads its snapshot and the list. */
  onChanged(): Promise<void>
}

type DoneOutcome = Extract<TownieOutcome, { ok: true }>

type CardPhase =
  | { kind: 'idle' }
  | { kind: 'previewing' }
  | { kind: 'preview'; preview: TowniePreview }
  | { kind: 'applying'; progress: Progress | null }
  | { kind: 'result'; outcome: DoneOutcome; undoing: boolean; undoWarning: string | null }
  | { kind: 'undone' }

const MAX_SHOWN_FILES = 50

export function TownieFixerCard({ summary, onChanged }: TownieFixerCardProps) {
  const api = useOptionalApi()
  const [state, setState] = useState<TownieState | null>(null)
  const [phase, setPhase] = useState<CardPhase>({ kind: 'idle' })
  const [refusal, setRefusal] = useState<TownieRefusal | null>(null)
  const [showAllFiles, setShowAllFiles] = useState(false)
  const [showLeftAlone, setShowLeftAlone] = useState(false)
  const lastSnapshotId = useRef<string | null>(summary?.snapshotId ?? null)
  const mountedRef = useRef(true)
  const actionBusyRef = useRef(false)

  useEffect(() => {
    mountedRef.current = true
    return () => {
      mountedRef.current = false
    }
  }, [])

  // Ask main whether the townie fixer is ready. While not ready, the card renders nothing.
  useEffect(() => {
    if (!api) return
    let active = true
    api
      .invoke('towniefix:state')
      .then((res) => {
        if (active) setState(res)
      })
      .catch(() => {
        if (active) setState(null)
      })
    return () => {
      active = false
    }
  }, [api, summary?.snapshotId])

  // If a new non-null snapshot arrives (after a fresh check-up/refresh), drop any preview tied to the old snapshot.
  useEffect(() => {
    const nextId = summary?.snapshotId ?? null
    if (nextId !== null && nextId !== lastSnapshotId.current) {
      setPhase((prev) => (prev.kind === 'preview' ? { kind: 'idle' } : prev))
      setRefusal(null)
    }
    lastSnapshotId.current = nextId
  }, [summary?.snapshotId])

  // Subscribe to progress updates while applying.
  useEffect(() => {
    if (!api || phase.kind !== 'applying') return
    return api.onProgress((p) => {
      if (p.task === 'townie-fix' || p.task === 'backup' || p.task === 'fix') {
        setPhase((cur) => (cur.kind === 'applying' ? { kind: 'applying', progress: p } : cur))
      }
    })
  }, [api, phase.kind])

  if (!api || !state?.ready) return null

  const hasVisibleOutcome = phase.kind === 'result' || phase.kind === 'undone' || refusal !== null
  if (!summary && !hasVisibleOutcome) return null

  const handlePreview = async () => {
    if (!summary || actionBusyRef.current || phase.kind === 'previewing' || phase.kind === 'applying') return
    actionBusyRef.current = true
    setRefusal(null)
    setShowAllFiles(false)
    setShowLeftAlone(false)
    setPhase({ kind: 'previewing' })
    try {
      const res = await api.invoke('towniefix:preview', { snapshotId: summary.snapshotId })
      if (!mountedRef.current) return
      if (res.ok) {
        setPhase({ kind: 'preview', preview: res.value })
      } else {
        setRefusal(res.refusal)
        setPhase({ kind: 'idle' })
      }
    } catch {
      if (mountedRef.current) {
        setRefusal({ why: 'busy' })
        setPhase({ kind: 'idle' })
      }
    } finally {
      actionBusyRef.current = false
    }
  }

  const handleCancel = async () => {
    try {
      await api.invoke('towniefix:cancel')
    } catch {
      // ignore cancel errors; the running call returns its final state
    }
  }

  const handleApply = async (preview: TowniePreview) => {
    if (actionBusyRef.current || phase.kind === 'applying') return
    actionBusyRef.current = true
    setRefusal(null)
    setPhase({ kind: 'applying', progress: null })
    try {
      const res = await api.invoke('towniefix:apply', {
        snapshotId: preview.snapshotId,
        previewId: preview.previewId
      })
      if (!mountedRef.current) return
      if (res.ok) {
        setPhase({ kind: 'result', outcome: res, undoing: false, undoWarning: null })
        try {
          await onChanged()
        } catch {
          // screen reload error does not undo the completed change
        }
      } else {
        setRefusal(res.refusal)
        setPhase({ kind: 'idle' })
      }
    } catch {
      if (mountedRef.current) {
        setRefusal({ why: 'fix', refusal: { why: 'not-started' } })
        setPhase({ kind: 'idle' })
      }
    } finally {
      actionBusyRef.current = false
    }
  }

  const handleUndo = async (outcome: DoneOutcome) => {
    if (actionBusyRef.current) return
    actionBusyRef.current = true
    setPhase({ kind: 'result', outcome, undoing: true, undoWarning: null })
    try {
      const res = await api.invoke('journal:undo', { entryId: outcome.entry.id })
      if (!mountedRef.current) return
      if (res.status === 'done') {
        setPhase({ kind: 'undone' })
        try {
          await onChanged()
        } catch {
          // screen reload error does not undo the completed change
        }
      } else {
        setPhase({
          kind: 'result',
          outcome,
          undoing: false,
          undoWarning: TOWNIE_COPY.undoFailedMessage
        })
      }
    } catch {
      if (mountedRef.current) {
        setPhase({
          kind: 'result',
          outcome,
          undoing: false,
          undoWarning: TOWNIE_COPY.undoFailedMessage
        })
      }
    } finally {
      actionBusyRef.current = false
    }
  }

  const renderLeftAlone = (list: TownieLeftAlone[]) => {
    if (list.length === 0) return null
    return (
      <div className="flex flex-col gap-1.5 rounded-lg border border-border/70 bg-muted/30 p-3">
        <div className="flex items-center justify-between gap-2">
          <span className="text-xs font-medium">
            {TOWNIE_COPY.leftAloneHeading} ({list.length.toLocaleString()})
          </span>
          <Button size="sm" variant="ghost" onClick={() => setShowLeftAlone((v) => !v)}>
            {showLeftAlone ? 'Hide list' : 'Show list'}
          </Button>
        </div>
        {showLeftAlone && (
          <ul className="motion-expand-enter flex max-h-48 flex-col gap-1 overflow-y-auto text-xs text-muted-foreground">
            {list.map((item) => (
              <li key={`${item.packageId}:${item.relPath}`} className="flex flex-col">
                <span className="font-medium text-foreground">{townieFileName(item.relPath)}</span>
                <span>{townieSkipText(item.why)}</span>
              </li>
            ))}
          </ul>
        )}
      </div>
    )
  }

  return (
    <Card>
      <CardHeader>
        <CardTitle>{TOWNIE_COPY.title}</CardTitle>
        <CardDescription>{TOWNIE_COPY.description}</CardDescription>
      </CardHeader>
      <CardContent className="flex flex-col gap-3">
        {refusal && (
          <Alert variant="warn">
            <AlertDescription>{townieRefusalText(refusal)}</AlertDescription>
          </Alert>
        )}

        {phase.kind === 'idle' && summary && (
          <div className="flex flex-wrap items-center gap-2">
            <Button variant="outline" size="sm" disabled={state.busy} onClick={() => void handlePreview()}>
              {TOWNIE_COPY.previewButton}
            </Button>
            {state.busy && <span className="text-xs text-muted-foreground">{TOWNIE_COPY.busyNotice}</span>}
          </div>
        )}

        {phase.kind === 'previewing' && (
          <div className="flex flex-col gap-2">
            <p className="text-sm text-muted-foreground">{TOWNIE_COPY.checkingPreview}</p>
            <div>
              <Button variant="outline" size="sm" onClick={() => void handleCancel()}>
                {TOWNIE_COPY.cancelButton}
              </Button>
            </div>
          </div>
        )}

        {phase.kind === 'preview' && (
          <div className="flex flex-col gap-3">
            {phase.preview.files.length > 0 ? (
              <>
                <div className="flex flex-col gap-1 text-sm">
                  <p className="font-medium">
                    {previewSummaryText(
                      phase.preview.files.length,
                      phase.preview.files.reduce((sum, f) => sum + f.items, 0)
                    )}
                  </p>
                  <p className="text-xs text-muted-foreground">{spaceNeededText(phase.preview.bytes)}</p>
                  {phase.preview.more && <p className="text-xs text-muted-foreground">{TOWNIE_COPY.moreWaiting}</p>}
                </div>

                <ul className="flex max-h-48 flex-col gap-1 overflow-y-auto rounded-lg border border-border/70 p-2.5 text-xs">
                  {(showAllFiles ? phase.preview.files : phase.preview.files.slice(0, MAX_SHOWN_FILES)).map((file) => (
                    <li key={file.packageId} className="flex items-center justify-between gap-2">
                      <span className="truncate font-medium">{townieFileName(file.relPath)}</span>
                      <span className="shrink-0 text-muted-foreground">
                        {file.items.toLocaleString()} {file.items === 1 ? 'item' : 'items'}
                      </span>
                    </li>
                  ))}
                </ul>

                {!showAllFiles && phase.preview.files.length > MAX_SHOWN_FILES && (
                  <div>
                    <Button size="sm" variant="ghost" onClick={() => setShowAllFiles(true)}>
                      Show all {phase.preview.files.length.toLocaleString()} files
                    </Button>
                  </div>
                )}

                {renderLeftAlone(phase.preview.leftAlone)}

                <div className="flex flex-wrap gap-2">
                  <Button size="sm" onClick={() => void handleApply(phase.preview)}>
                    {applyButtonText(phase.preview.files.length)}
                  </Button>
                  <Button size="sm" variant="outline" onClick={() => setPhase({ kind: 'idle' })}>
                    {TOWNIE_COPY.closePreviewButton}
                  </Button>
                </div>
              </>
            ) : (
              <>
                <p className="text-sm text-muted-foreground">{TOWNIE_COPY.nothingToChange}</p>
                {renderLeftAlone(phase.preview.leftAlone)}
                <div>
                  <Button size="sm" variant="outline" onClick={() => setPhase({ kind: 'idle' })}>
                    {TOWNIE_COPY.closePreviewButton}
                  </Button>
                </div>
              </>
            )}
          </div>
        )}

        {phase.kind === 'applying' && (() => {
          const info = townieProgressText(phase.progress)
          return (
            <div className="motion-expand-enter flex flex-col gap-2.5">
              <StatusText as="p" text={info.label} className="text-sm text-muted-foreground" />
              <ProgressBar value={info.pct ?? 20} />
              {info.canCancel && (
                <div>
                  <Button size="sm" variant="outline" onClick={() => void handleCancel()}>
                    {TOWNIE_COPY.cancelButton}
                  </Button>
                </div>
              )}
            </div>
          )
        })()}

        {phase.kind === 'result' && (
          <div className="motion-expand-enter flex flex-col gap-3">
            <Alert variant={phase.outcome.status === 'done' ? 'ok' : 'warn'}>
              <AlertDescription className="flex items-start gap-2">
                {phase.outcome.status === 'done' && <SuccessCheck className="mt-0.5 size-4 shrink-0" />}
                <span>
                  {phase.outcome.status === 'done'
                    ? doneResultText(phase.outcome.items, phase.outcome.files)
                    : TOWNIE_COPY.needsAttentionMessage}
                </span>
              </AlertDescription>
            </Alert>
            {phase.undoWarning && (
              <Alert variant="warn">
                <AlertDescription>{phase.undoWarning}</AlertDescription>
              </Alert>
            )}
            {renderLeftAlone(phase.outcome.leftAlone)}
            <div className="flex flex-wrap gap-2">
              <Button
                size="sm"
                variant="outline"
                disabled={phase.undoing}
                onClick={() => void handleUndo(phase.outcome)}
              >
                {phase.undoing ? TOWNIE_COPY.undoingButton : TOWNIE_COPY.undoButton}
              </Button>
            </div>
          </div>
        )}

        {phase.kind === 'undone' && (
          <Alert variant="ok">
            <AlertDescription>{TOWNIE_COPY.undoneMessage}</AlertDescription>
          </Alert>
        )}
      </CardContent>
    </Card>
  )
}

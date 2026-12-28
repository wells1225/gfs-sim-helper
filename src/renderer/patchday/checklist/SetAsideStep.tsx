import { AlertTriangle, CheckCircle2, Info, Loader2, RotateCcw } from 'lucide-react'
import { useState } from 'react'
import {
  PATCH_DAY_COPY,
  STEP_STATUS_CHIP,
  otherCcLine,
  patchDayRefusalWords,
  setAsideButtonLabel,
  setAsideDoneTitle,
  stepTitle
} from '../../../shared/copy/patchday.ts'
import type { FixRefusal, Progress } from '../../../shared/model.ts'
import {
  PATCH_DAY_CAPS,
  type PatchDayPageKind,
  type PatchDayRefusal,
  type PatchDaySetAsidePreview,
  type PatchDayStep
} from '../../../shared/patchday.ts'
import { Alert, AlertDescription, AlertTitle } from '../../components/ui/alert.tsx'
import { Badge } from '../../components/ui/badge.tsx'
import { Button } from '../../components/ui/button.tsx'
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '../../components/ui/card.tsx'
import { Progress as ProgressBar } from '../../components/ui/progress.tsx'
import { UNEXPECTED_COPY, progressCopy, refusalMessage } from '../../fixes/words.ts'
import { useNav } from '../../nav.tsx'
import { NeedsCheckUpCard } from '../parts/NeedsCheckUpCard.tsx'
import { SetAsideConfirmDialog } from './SetAsideConfirmDialog.tsx'
import { SetAsideRow } from './SetAsideRow.tsx'

export type SetAsideResult =
  | { kind: 'done'; count: number; runId: string }
  | { kind: 'fix-refused'; refusal: FixRefusal }
  | { kind: 'refused'; refusal: PatchDayRefusal }
  | { kind: 'stopped'; detail: string; runId: string | null }
  | { kind: 'unexpected' }

export type UndoSetAsideNotice =
  | { kind: 'done' }
  | { kind: 'refused'; refusal: FixRefusal }
  | { kind: 'stopped'; detail: string }
  | { kind: 'unexpected' }

export interface SetAsideStepProps {
  step: PatchDayStep
  episodeOpen: boolean
  hasWaitingMods: boolean
  skipRefused: boolean
  isNext: boolean
  hasScan: boolean
  gameVersion: string | null
  savesCopied: boolean
  waitForEa: boolean
  otherCount: number
  preview: PatchDaySetAsidePreview | null
  previewLoading: boolean
  previewRefusal: PatchDayRefusal | null
  selectedStepIds: ReadonlySet<string>
  isBusy: boolean
  setAsideBusy: boolean
  undoBusy: boolean
  progress: Progress | null
  loadFailed: boolean
  result: SetAsideResult | null
  undoNotice: UndoSetAsideNotice | null
  openPageNotice: string | null
  onToggleRow: (stepId: string) => void
  onConfirmSetAside: (stepIds: string[]) => Promise<void>
  onUndoAll: (runId: string) => Promise<void>
  onSkipSetAside: () => Promise<void>
  onRefreshPreview: () => void
  onOpenPage: (groupId: string, which: PatchDayPageKind) => void
}

export function SetAsideStep({
  step,
  episodeOpen,
  hasWaitingMods,
  skipRefused,
  isNext,
  hasScan,
  gameVersion,
  savesCopied,
  waitForEa,
  otherCount,
  preview,
  previewLoading,
  previewRefusal,
  selectedStepIds,
  isBusy,
  setAsideBusy,
  undoBusy,
  progress,
  loadFailed,
  result,
  undoNotice,
  openPageNotice,
  onToggleRow,
  onConfirmSetAside,
  onUndoAll,
  onSkipSetAside,
  onRefreshPreview,
  onOpenPage
}: SetAsideStepProps) {
  const { go } = useNav()
  const [confirmPlan, setConfirmPlan] = useState<string | null>(null)

  const rows = preview?.rows ?? []
  const selectedRows = rows.filter((r) => selectedStepIds.has(r.stepId))
  // A later put-back or clear can settle the whole run while this card remains mounted.
  const undoRunId = step.runId
  const showSuccess = result?.kind === 'done' && result.runId === undoRunId
  const prog = progressCopy(progress)

  const handleConfirm = async () => {
    const ids = selectedRows.map((r) => r.stepId)
    setConfirmPlan(null)
    if (ids.length > 0) await onConfirmSetAside(ids)
  }

  return (
    <Card className="gap-3" data-testid="patch-day-step-set-aside">
      <CardHeader>
        <CardTitle className="flex flex-wrap items-center gap-2 text-base">
          <span>{stepTitle('set-aside', step.state)}</span>
          {isNext && <Badge variant="default">{PATCH_DAY_COPY.nextChip}</Badge>}
          <Badge variant={step.state === 'done' ? 'ok' : step.state === 'not-yet' ? 'info' : 'secondary'}>
            {STEP_STATUS_CHIP[step.state]}
          </Badge>
        </CardTitle>
        <CardDescription>{PATCH_DAY_COPY.scopeWhatBreaks}</CardDescription>
      </CardHeader>

      <CardContent className="flex flex-col gap-3">
        {skipRefused && (
          <Alert variant="warn">
            <AlertDescription>{PATCH_DAY_COPY.finishRefused}</AlertDescription>
          </Alert>
        )}
        {undoNotice && (
          <Alert variant={undoNotice.kind === 'done' ? 'ok' : 'warn'}>
            <div className="flex items-start gap-2.5">
              {undoNotice.kind === 'done' ? (
                <CheckCircle2 className="mt-0.5 size-4 shrink-0" aria-hidden="true" />
              ) : (
                <AlertTriangle className="mt-0.5 size-4 shrink-0" aria-hidden="true" />
              )}
              <div className="flex flex-1 flex-col gap-1">
                <AlertTitle>
                  {undoNotice.kind === 'done'
                    ? PATCH_DAY_COPY.undoAllDoneTitle
                    : undoNotice.kind === 'refused'
                      ? refusalMessage(undoNotice.refusal).title
                      : undoNotice.kind === 'stopped'
                        ? 'Undo stopped partway through'
                        : UNEXPECTED_COPY.title}
                </AlertTitle>
                <AlertDescription>
                  {undoNotice.kind === 'done'
                    ? PATCH_DAY_COPY.undoAllDoneDetail
                    : undoNotice.kind === 'refused'
                      ? refusalMessage(undoNotice.refusal).detail
                      : undoNotice.kind === 'stopped'
                        ? undoNotice.detail
                        : UNEXPECTED_COPY.detail}
                </AlertDescription>
              </div>
            </div>
          </Alert>
        )}

        {showSuccess && (
          <Alert variant="ok" data-testid="patch-day-set-aside-done">
            <div className="flex items-start gap-2.5">
              <CheckCircle2 className="mt-0.5 size-4 shrink-0" aria-hidden="true" />
              <div className="flex flex-1 flex-col gap-2">
                <AlertTitle>{setAsideDoneTitle(result.count)}</AlertTitle>
                <AlertDescription>{PATCH_DAY_COPY.setAsideDoneDetail}</AlertDescription>
                {undoRunId && (
                  <div>
                    <Button
                      size="sm"
                      variant="outline"
                      disabled={isBusy || loadFailed}
                      onClick={() => void onUndoAll(undoRunId)}
                    >
                      {undoBusy ? (
                        <Loader2 className="size-4 animate-spin" aria-hidden="true" />
                      ) : (
                        <RotateCcw className="size-4" aria-hidden="true" />
                      )}
                      {PATCH_DAY_COPY.undoAllButton}
                    </Button>
                  </div>
                )}
              </div>
            </div>
          </Alert>
        )}

        {result && result.kind === 'fix-refused' && (() => {
          const copy = refusalMessage(result.refusal)
          return (
            <Alert variant={copy.tone === 'destructive' ? 'destructive' : copy.tone === 'info' ? 'info' : 'warn'}>
              <div className="flex items-start gap-2.5">
                <AlertTriangle className="mt-0.5 size-4 shrink-0" aria-hidden="true" />
                <div className="flex flex-1 flex-col gap-1">
                  <AlertTitle>{copy.title}</AlertTitle>
                  <AlertDescription>{copy.detail}</AlertDescription>
                </div>
              </div>
            </Alert>
          )
        })()}

        {result && result.kind === 'refused' && (() => {
          const words = patchDayRefusalWords(result.refusal)
          return (
            <Alert variant={words.tone}>
              <div className="flex items-start gap-2.5">
                <AlertTriangle className="mt-0.5 size-4 shrink-0" aria-hidden="true" />
                <div className="flex flex-1 flex-col gap-2">
                  <AlertTitle>{words.title}</AlertTitle>
                  <AlertDescription>{words.detail}</AlertDescription>
                  {result.refusal.why === 'out-of-date' && (
                    <div>
                      <Button size="sm" variant="outline" disabled={isBusy} onClick={onRefreshPreview}>
                        {PATCH_DAY_COPY.setAsideRefreshButton}
                      </Button>
                    </div>
                  )}
                </div>
              </div>
            </Alert>
          )
        })()}

        {result && result.kind === 'stopped' && (
          <Alert variant="warn">
            <div className="flex items-start gap-2.5">
              <AlertTriangle className="mt-0.5 size-4 shrink-0" aria-hidden="true" />
              <div className="flex flex-1 flex-col gap-2">
                <AlertTitle>Stopped partway through</AlertTitle>
                <AlertDescription>{result.detail || 'Open History to review or undo what moved.'}</AlertDescription>
                <div className="flex flex-wrap gap-2">
                  <Button size="sm" variant="outline" onClick={() => go({ screen: 'history' })}>
                    Go to History
                  </Button>
                  {undoRunId && (
                    <Button
                      size="sm"
                      variant="outline"
                      disabled={isBusy || loadFailed}
                      onClick={() => void onUndoAll(undoRunId)}
                    >
                      <RotateCcw className="size-4" aria-hidden="true" />
                      {PATCH_DAY_COPY.undoAllButton}
                    </Button>
                  )}
                </div>
              </div>
            </div>
          </Alert>
        )}

        {result && result.kind === 'unexpected' && (
          <Alert variant="warn">
            <div className="flex items-start gap-2.5">
              <AlertTriangle className="mt-0.5 size-4 shrink-0" aria-hidden="true" />
              <div className="flex flex-1 flex-col gap-1">
                <AlertTitle>{UNEXPECTED_COPY.title}</AlertTitle>
                <AlertDescription>{UNEXPECTED_COPY.detail}</AlertDescription>
              </div>
            </div>
          </Alert>
        )}

        {!undoRunId && (hasWaitingMods || undoNotice?.kind === 'stopped' || result?.kind === 'stopped') && (
          <div className="flex flex-wrap items-center gap-2 rounded-lg border border-border bg-muted/30 px-3.5 py-2.5 text-sm">
            <p className="min-w-0 flex-1 basis-60 text-muted-foreground">
              Leave any new copies in Mods. To put other mods back one at a time, open History, choose
              Show details under Guided auto-fix, then Undo beside the mod you want.
            </p>
            <Button size="sm" variant="outline" onClick={() => go({ screen: 'history' })}>
              Open History
            </Button>
          </div>
        )}

        {!showSuccess && result?.kind !== 'stopped' && undoRunId && (
          <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-border bg-muted/30 px-3.5 py-2.5 text-sm">
            <span className="text-muted-foreground">You set mods aside in this step.</span>
            <Button
              size="sm"
              variant="outline"
              disabled={isBusy || loadFailed}
              onClick={() => void onUndoAll(undoRunId)}
            >
              {undoBusy ? (
                <Loader2 className="size-4 animate-spin" aria-hidden="true" />
              ) : (
                <RotateCcw className="size-4" aria-hidden="true" />
              )}
              {PATCH_DAY_COPY.undoAllButton}
            </Button>
          </div>
        )}

        {(setAsideBusy || undoBusy) && (
          <div
            aria-live="polite"
            className="flex flex-col gap-2 rounded-xl border border-border bg-muted/40 px-4 py-3 text-sm"
          >
            <div className="flex items-center gap-2 font-medium text-foreground">
              <Loader2 className="size-4 animate-spin text-primary" aria-hidden="true" />
              <span>{undoBusy ? PATCH_DAY_COPY.undoingAllLabel : prog.heading}</span>
            </div>
            {!undoBusy && prog.detail && <p className="text-xs text-muted-foreground tabular-nums">{prog.detail}</p>}
            {!undoBusy && <ProgressBar value={prog.percent} aria-label={prog.heading} />}
          </div>
        )}

        {openPageNotice && (
          <Alert variant="warn">
            <AlertDescription>{openPageNotice}</AlertDescription>
          </Alert>
        )}

        {step.state === 'skipped' && (
          <p className="text-sm text-muted-foreground">{PATCH_DAY_COPY.setAsideSkippedDetail}</p>
        )}

        {step.state === 'not-needed' && rows.length === 0 ? (
          <p className="text-sm text-muted-foreground">{PATCH_DAY_COPY.setAsideNotNeededDetail}</p>
        ) : !hasScan ? (
          <NeedsCheckUpCard
            showStep={false}
            showBack={false}
            title={PATCH_DAY_COPY.checkUpFirstTitle}
            description={PATCH_DAY_COPY.checkUpFirstDetail}
          />
        ) : previewLoading ? (
          <div className="flex items-center gap-2 text-sm text-muted-foreground" role="status">
            <Loader2 className="size-4 animate-spin text-primary" aria-hidden="true" />
            <span>{PATCH_DAY_COPY.setAsideLoadingPreview}</span>
          </div>
        ) : previewRefusal ? (
          (() => {
            const words = patchDayRefusalWords(previewRefusal)
            return (
              <Alert variant={words.tone}>
                <div className="flex items-start gap-2.5">
                  <Info className="mt-0.5 size-4 shrink-0" aria-hidden="true" />
                  <div className="flex flex-1 flex-col gap-2">
                    <AlertTitle>{words.title}</AlertTitle>
                    <AlertDescription>{words.detail}</AlertDescription>
                    <div className="flex flex-wrap gap-2">
                      {previewRefusal.why === 'no-scan' ? (
                        <Button size="sm" onClick={() => go({ screen: 'check-up' })}>
                          Run a check-up
                        </Button>
                      ) : (
                        <Button size="sm" variant="outline" disabled={isBusy} onClick={onRefreshPreview}>
                          {PATCH_DAY_COPY.setAsideRefreshButton}
                        </Button>
                      )}
                    </div>
                  </div>
                </div>
              </Alert>
            )
          })()
        ) : rows.length === 0 ? (
          <p className="text-sm text-muted-foreground">{PATCH_DAY_COPY.setAsideNotNeededDetail}</p>
        ) : (
          <>
            {waitForEa && (
              <Alert variant="info" data-testid="patch-day-game-bug-hold">
                <div className="flex items-start gap-2.5">
                  <Info className="mt-0.5 size-4 shrink-0" aria-hidden="true" />
                  <AlertDescription>{PATCH_DAY_COPY.gameBugHoldLine}</AlertDescription>
                </div>
              </Alert>
            )}

            <div className="flex flex-col gap-2" aria-label="Mods to look at">
              {rows.map((row) => (
                <SetAsideRow
                  key={row.stepId}
                  row={row}
                  checked={selectedStepIds.has(row.stepId)}
                  disabled={isBusy || loadFailed}
                  gameVersion={gameVersion}
                  onToggle={onToggleRow}
                  onOpenPage={onOpenPage}
                />
              ))}
            </div>

            {rows.length >= PATCH_DAY_CAPS.maxRows && (
              <p className="text-xs text-muted-foreground">{PATCH_DAY_COPY.rowCapNote}</p>
            )}

            <div className="flex flex-wrap items-center gap-2 pt-1">
              <Button
                disabled={selectedRows.length === 0 || isBusy || loadFailed}
                onClick={() => setConfirmPlan(preview?.planId ?? null)}
              >
                {setAsideButtonLabel(selectedRows.length)}
              </Button>
              {episodeOpen && step.state === 'not-yet' && (
                <Button
                  variant="outline"
                  disabled={isBusy || loadFailed}
                  onClick={() => void onSkipSetAside()}
                >
                  {PATCH_DAY_COPY.keepThemButton}
                </Button>
              )}
            </div>
          </>
        )}

        {otherCount > 0 && <p className="text-sm text-muted-foreground">{otherCcLine(otherCount)}</p>}

        <SetAsideConfirmDialog
          open={!loadFailed && confirmPlan !== null && confirmPlan === preview?.planId}
          rows={selectedRows}
          savesCopied={savesCopied}
          busy={isBusy}
          onOpenRemovalSource={(groupId) => onOpenPage(groupId, 'removal-source')}
          onCancel={() => setConfirmPlan(null)}
          onConfirm={() => void handleConfirm()}
        />
      </CardContent>
    </Card>
  )
}

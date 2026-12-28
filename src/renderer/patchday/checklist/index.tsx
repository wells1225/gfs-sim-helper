// v0.11.0 Patch Day checklist (docs/plan/v0.11.0-patch-day.md).
import { AlertTriangle, ChevronDown, ChevronUp, Info, Loader2, ShieldCheck } from 'lucide-react'
import { useId, useState, type ReactNode } from 'react'
import {
  PATCH_DAY_COPY,
  STEP_STATUS_CHIP,
  listFreshnessLine,
  phaseLine,
  stepTitle
} from '../../../shared/copy/patchday.ts'
import { PATCH_DAY_READY } from '../../../shared/patchday.ts'
import { Alert, AlertDescription, AlertTitle } from '../../components/ui/alert.tsx'
import { Badge } from '../../components/ui/badge.tsx'
import { Button } from '../../components/ui/button.tsx'
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '../../components/ui/card.tsx'
import { useNav } from '../../nav.tsx'
import { NeedsCheckUpCard } from '../parts/NeedsCheckUpCard.tsx'
import { SaveCopyStepCard } from '../parts/SaveCopyStepCard.tsx'
import { CacheStep } from './CacheStep.tsx'
import { ChecklistRail } from './ChecklistRail.tsx'
import { PlayStep } from './PlayStep.tsx'
import { PutBackStep } from './PutBackStep.tsx'
import { SetAsideStep } from './SetAsideStep.tsx'
import { NextStepButton, StepSection } from './StepNavigation.tsx'
import { UpdateNoteBanner } from './UpdateNoteBanner.tsx'
import { usePatchDayChecklist } from './usePatchDayChecklist.ts'

export interface PatchDayChecklistProps {
  /** Override PATCH_DAY_READY in tests; defaults to the frozen contract flag. */
  ready?: boolean
}

export function PatchDayChecklist({ ready = PATCH_DAY_READY }: PatchDayChecklistProps = {}): ReactNode {
  const { go } = useNav()
  const stepPrefix = useId()
  const [scopeOpen, setScopeOpen] = useState(true)
  const [showFinishedSteps, setShowFinishedSteps] = useState(false)

  const {
    scan,
    store,
    guardState,
    state,
    phase,
    steps,
    savesStep,
    setAsideStep,
    setAsideOptional,
    cacheStep,
    playStep,
    putBackStep,
    nextStepId: nextPendingStep,
    waitForEa,
    waiting,
    loading,
    loadFailed,
    waitingFailed,
    preview,
    previewLoading,
    previewRefusal,
    selectedStepIds,
    cacheFindingId,
    otherCount,
    isBusy,
    setAsideBusy,
    undoBusy,
    cacheBusy,
    playBusy,
    savingCopy,
    progress,
    setAsideResult,
    undoNotice,
    cacheResult,
    openPageNotice,
    noteLinkFailed,
    finishRefused,
    skipRefused,
    waitingNotice,
    waitingBusyId,
    confirmClear,
    retryLoad,
    retrySaveCopy,
    toggleRow,
    refreshPreview,
    handleOpenRowPage,
    handleOpenNoteSource,
    handleConfirmSetAside,
    handleUndoAll,
    handleSkipSetAside,
    handleClearCaches,
    handleSkipCaches,
    handlePlay,
    handleClearAndPlay,
    handleAllDone,
    handleTurnBackOn,
    handlePutBackAll,
    handleConfirmClearHolding,
    askClear,
    cancelClear
  } = usePatchDayChecklist(ready)

  if (!ready) return null

  const footer = (
    <div className="flex flex-wrap gap-2">
      <Button variant="ghost" onClick={() => go({ screen: 'mods' })}>
        Open Your mods
      </Button>
      <Button variant="ghost" onClick={() => go({ screen: 'history' })}>
        Open History
      </Button>
      <Button variant="ghost" onClick={() => go({ screen: 'what-happened' })}>
        Back
      </Button>
    </div>
  )

  if (loading && !state && !loadFailed) {
    return (
      <main className="flex flex-col gap-5" data-testid="patch-day-checklist">
        <div className="flex flex-col gap-1">
          <h1 className="text-2xl font-semibold tracking-tight text-foreground">{PATCH_DAY_COPY.pageTitle}</h1>
        </div>
        <div className="flex items-center gap-2 text-sm text-muted-foreground" role="status" aria-live="polite">
          <Loader2 className="size-4 animate-spin text-primary" aria-hidden="true" />
          <span>{PATCH_DAY_COPY.loadingLabel}</span>
        </div>
      </main>
    )
  }

  if (loadFailed && !state) {
    return (
      <main className="flex flex-col gap-5" data-testid="patch-day-checklist">
        <div className="flex flex-col gap-1">
          <h1 className="text-2xl font-semibold tracking-tight text-foreground">{PATCH_DAY_COPY.pageTitle}</h1>
        </div>
        <Alert variant="warn" data-testid="patch-day-load-failed">
          <div className="flex items-start gap-2.5">
            <AlertTriangle className="mt-0.5 size-4 shrink-0" aria-hidden="true" />
            <div className="flex flex-1 flex-col gap-2">
              <AlertTitle>{PATCH_DAY_COPY.loadFailedTitle}</AlertTitle>
              <AlertDescription>{PATCH_DAY_COPY.loadFailedDetail}</AlertDescription>
              <div>
                <Button size="sm" variant="outline" disabled={loading || isBusy} onClick={retryLoad}>
                  {PATCH_DAY_COPY.tryAgainButton}
                </Button>
              </div>
            </div>
          </div>
        </Alert>
        {footer}
      </main>
    )
  }

  if (state && !state.ready) {
    return (
      <main className="flex flex-col gap-5" data-testid="patch-day-checklist">
        <div className="flex flex-col gap-1">
          <h1 className="text-2xl font-semibold tracking-tight text-foreground">{PATCH_DAY_COPY.pageTitle}</h1>
        </div>
        <Card>
          <CardHeader>
            <CardTitle>{PATCH_DAY_COPY.notReadyTitle}</CardTitle>
            <CardDescription>{PATCH_DAY_COPY.notReadyDetail}</CardDescription>
          </CardHeader>
        </Card>
        {footer}
      </main>
    )
  }

  const effectiveState = state!
  const freshnessNote = listFreshnessLine(effectiveState.gameVersion, effectiveState.catalogCheckedFor)
  const episodeOpen = effectiveState.episode !== null && effectiveState.episode.closedAt === null
  const isFinished = phase === 'finished'
  const isNoGame = phase === 'no-game'
  const stepsVisible = !isNoGame && (!isFinished || showFinishedSteps)
  const canJump = stepsVisible && !loadFailed
  const nextStepId = canJump ? nextPendingStep : null
  // Discard pending confirmations if the check-up, episode or cache finding changes.
  const cacheContext = `${scan?.id}:${effectiveState.gameVersion}:${episodeOpen}:${cacheFindingId}:${cacheStep.state}:${loadFailed}`
  const nothingToCopy = savesStep.state === 'not-needed'
  const interruptedSetAside = putBackStep.blockedBy === 'set-aside'
  const savesDone = savesStep.state === 'done' || nothingToCopy
  // Patch Guard's session state can outlive the folder that made the copy.
  const copy = guardState.autoSaveCopy
  const checkedInSession =
    copy.status === 'done' && copy.result.kind === 'done' && copy.result.copy.status === 'checked'
  const showSessionCopy = !savesDone && (!checkedInSession || !effectiveState.episode)

  return (
    <main className="flex flex-col gap-5" data-testid="patch-day-checklist">
      <div className="flex flex-wrap items-center justify-between gap-x-2 gap-y-1">
        <h1 className="text-2xl font-semibold tracking-tight text-foreground">{PATCH_DAY_COPY.pageTitle}</h1>
        {nextStepId && <NextStepButton prefix={stepPrefix} step={nextStepId} />}
        <p className="basis-full text-[0.9375rem] text-muted-foreground" data-testid="patch-day-phase-line">
          {interruptedSetAside
            ? 'A mod change needs attention. Open History to check it.'
            : episodeOpen && setAsideOptional && !nextStepId
              ? `If the game went well, choose “${PATCH_DAY_COPY.allDoneButton}” in step 4.`
              : phaseLine(effectiveState)}
        </p>
      </div>

      {loadFailed && (
        <Alert variant="warn" data-testid="patch-day-load-failed">
          <div className="flex items-start gap-2.5">
            <AlertTriangle className="mt-0.5 size-4 shrink-0" aria-hidden="true" />
            <div className="flex flex-1 flex-col gap-2">
              <AlertTitle>{PATCH_DAY_COPY.loadFailedTitle}</AlertTitle>
              <AlertDescription>{PATCH_DAY_COPY.loadFailedDetail}</AlertDescription>
              <div>
                <Button size="sm" variant="outline" disabled={loading || isBusy} onClick={retryLoad}>
                  {PATCH_DAY_COPY.tryAgainButton}
                </Button>
              </div>
            </div>
          </div>
        </Alert>
      )}

      {effectiveState.note && (
        <UpdateNoteBanner
          note={effectiveState.note}
          disabled={isBusy}
          linkFailed={noteLinkFailed}
          onOpenSource={handleOpenNoteSource}
        />
      )}

      {freshnessNote && (
        <Alert variant="info" data-testid="patch-day-freshness-note">
          <div className="flex items-start gap-2.5">
            <Info className="mt-0.5 size-4 shrink-0" aria-hidden="true" />
            <AlertDescription>{freshnessNote}</AlertDescription>
          </div>
        </Alert>
      )}

      <Card role="note" aria-label={PATCH_DAY_COPY.scopeHeading} className="gap-2">
        <CardHeader className="flex flex-row items-center justify-between gap-2">
          <CardTitle className="flex items-center gap-2 text-base">
            <ShieldCheck className="size-5 text-primary" aria-hidden="true" />
            {PATCH_DAY_COPY.scopeHeading}
          </CardTitle>
          <Button
            size="sm"
            variant="ghost"
            aria-label={PATCH_DAY_COPY.scopeHeading}
            aria-expanded={scopeOpen}
            onClick={() => setScopeOpen((open) => !open)}
          >
            {scopeOpen ? (
              <ChevronUp className="size-4" aria-hidden="true" />
            ) : (
              <ChevronDown className="size-4" aria-hidden="true" />
            )}
          </Button>
        </CardHeader>
        {scopeOpen && (
          <CardContent className="flex flex-col gap-1.5 text-sm text-muted-foreground">
            <p>{PATCH_DAY_COPY.scopeWhatBreaks}</p>
            <p>{PATCH_DAY_COPY.scopeWhatWeKnow}</p>
          </CardContent>
        )}
      </Card>

      <ChecklistRail
        targetPrefix={canJump ? stepPrefix : undefined}
        steps={steps}
        nextStepId={nextStepId}
        setAsideOptional={setAsideOptional}
        setAsideCount={preview?.rows.length}
        waitingCount={waiting.length}
      />

      {isNoGame ? (
        <NeedsCheckUpCard
          showStep={false}
          showBack={false}
          title={PATCH_DAY_COPY.checkUpFirstTitle}
          description={PATCH_DAY_COPY.checkUpFirstDetail}
        />
      ) : (
        <>
          {isFinished && (
            <div>
              <Button
                size="sm"
                variant="outline"
                onClick={() => setShowFinishedSteps((open) => !open)}
              >
                {showFinishedSteps ? PATCH_DAY_COPY.hideStepsButton : PATCH_DAY_COPY.showStepsButton}
              </Button>
            </div>
          )}

          {stepsVisible && (
            <div className="flex flex-col gap-5">
              <StepSection prefix={stepPrefix} step="saves-copied">
                <SaveCopyStepCard
                  step={null}
                  testId="patch-day-step-saves-copied"
                  title={nothingToCopy ? 'Nothing to copy' : stepTitle('saves-copied', savesStep.state)}
                  description={nothingToCopy ? 'No saves or households were found to copy.' : PATCH_DAY_COPY.savesCopiedDescription}
                  badge={
                    <>
                      {nextStepId === 'saves-copied' && <Badge variant="default">{PATCH_DAY_COPY.nextChip}</Badge>}
                      <Badge variant={savesStep.state === 'done' ? 'ok' : savesStep.state === 'not-yet' ? 'info' : 'secondary'}>
                        {STEP_STATUS_CHIP[savesStep.state]}
                      </Badge>
                    </>
                  }
                  doneAlready={savesStep.state === 'done'}
                  doneAt={savesStep.at}
                  showIdleButton={savesStep.state === 'not-yet'}
                  idleButtonLabel={PATCH_DAY_COPY.copyNowButton}
                  disabled={isBusy || loadFailed || !store}
                  autoSaveCopy={showSessionCopy ? copy : { status: 'idle' }}
                  onRetry={retrySaveCopy}
                />
              </StepSection>

              <StepSection prefix={stepPrefix} step="set-aside">
                <SetAsideStep
                  interrupted={interruptedSetAside}
                  hasWaitingMods={waiting.length > 0}
                  episodeOpen={episodeOpen}
                  skipRefused={skipRefused === 'skip-set-aside'}
                  step={setAsideStep}
                  optional={setAsideOptional}
                  isNext={nextStepId === 'set-aside'}
                  hasScan={scan !== null}
                  gameVersion={effectiveState.gameVersion}
                  savesCopied={savesDone}
                  waitForEa={waitForEa}
                  otherCount={otherCount}
                  preview={preview}
                  previewLoading={previewLoading}
                  previewRefusal={previewRefusal}
                  selectedStepIds={selectedStepIds}
                  isBusy={isBusy}
                  setAsideBusy={setAsideBusy}
                  undoBusy={undoBusy}
                  progress={progress}
                  loadFailed={loadFailed}
                  result={setAsideResult}
                  undoNotice={undoNotice}
                  openPageNotice={openPageNotice}
                  onToggleRow={toggleRow}
                  onConfirmSetAside={handleConfirmSetAside}
                  onUndoAll={handleUndoAll}
                  onSkipSetAside={handleSkipSetAside}
                  onRefreshPreview={refreshPreview}
                  onOpenPage={handleOpenRowPage}
                />
              </StepSection>

              <StepSection prefix={stepPrefix} step="caches-cleared">
                <CacheStep
                  key={cacheContext}
                  episodeOpen={episodeOpen}
                  skipRefused={skipRefused === 'skip-caches'}
                  step={cacheStep}
                  isNext={nextStepId === 'caches-cleared'}
                  hasScan={scan !== null}
                  cacheFindingId={cacheFindingId}
                  isBusy={isBusy}
                  cacheBusy={cacheBusy}
                  loadFailed={loadFailed}
                  result={cacheResult}
                  onClearCaches={handleClearCaches}
                  onSkipCaches={handleSkipCaches}
                />
              </StepSection>

              <StepSection prefix={stepPrefix} step="played">
                <PlayStep
                  key={`${cacheContext}:${playStep.state}:${effectiveState.episode?.toVersion}:${effectiveState.episode?.noticedAt}`}
                  step={playStep}
                  isNext={nextStepId === 'played'}
                  episodeOpen={episodeOpen}
                  interruptedSetAside={interruptedSetAside}
                  cachesNeedClear={cacheStep.state === 'not-yet'}
                  cacheFindingId={cacheFindingId}
                  disabled={isBusy || guardState.starting || savingCopy || !store}
                  spinning={playBusy || guardState.starting}
                  savingCopy={savingCopy}
                  isBusy={isBusy}
                  loadFailed={loadFailed}
                  finishRefused={finishRefused}
                  onPlay={handlePlay}
                  onClearAndPlay={handleClearAndPlay}
                  onAllDone={handleAllDone}
                />
              </StepSection>

              <StepSection prefix={stepPrefix} step="put-back">
                <PutBackStep
                  interrupted={interruptedSetAside}
                  waiting={waiting}
                  waitingFailed={waitingFailed}
                  notice={waitingNotice}
                  busyId={waitingBusyId}
                  confirmClear={confirmClear}
                  isBusy={isBusy}
                  onTurnBackOn={(mod) => void handleTurnBackOn(mod)}
                  onPutBackAll={(mods) => void handlePutBackAll(mods)}
                  onAskClear={askClear}
                  onCancelClear={cancelClear}
                  onConfirmClear={(mod) => void handleConfirmClearHolding(mod)}
                  onRetryWaiting={retryLoad}
                />
              </StepSection>
            </div>
          )}
        </>
      )}

      {footer}
    </main>
  )
}

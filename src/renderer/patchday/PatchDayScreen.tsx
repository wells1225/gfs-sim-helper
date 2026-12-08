import { PATCH_DAY_READY } from '../../shared/patchday.ts'
import { Button } from '../components/ui/button.tsx'
import { useNav } from '../nav.tsx'
import { PatchDayChecklist } from './checklist/index.tsx'
import { BulkProgress, LoadFailedAlert, ProblemAlert, SuccessAlert } from './parts/BulkStatusAlerts.tsx'
import { ClearOldCopyDialog } from './parts/ClearOldCopyDialog.tsx'
import { NeedsCheckUpCard } from './parts/NeedsCheckUpCard.tsx'
import { BeforeYouPlayCard, PatchDayHeader } from './parts/PatchDayIntro.tsx'
import { PlayStepCard } from './parts/PlayStepCard.tsx'
import { SaveCopyStepCard } from './parts/SaveCopyStepCard.tsx'
import {
  FiftyFiftyNote,
  NoScriptModsCard,
  ScriptModList,
  ScriptModToolbar
} from './parts/ScriptModList.tsx'
import { WaitingOnSection } from './parts/WaitingOnSection.tsx'
import { buildSummaryParts } from './parts/script-items.ts'
import { usePatchDay } from './usePatchDay.ts'

export interface PatchDayScreenProps {
  /** Override PATCH_DAY_READY in tests; defaults to the frozen contract flag. */
  ready?: boolean
}

function LegacyPatchDayScreen() {
  const { go } = useNav()
  const {
    scan,
    store,
    guardState,
    loading,
    loadFailed,
    busy,
    progress,
    problem,
    success,
    waiting,
    waitingNotice,
    waitingBusyId,
    confirmClear,
    readyBusy,
    items,
    inMods,
    setAside,
    canPutBack,
    byFiftyFifty,
    needsAttention,
    isBusy,
    savingCopy,
    showThreeStepFlow,
    retryLoad,
    runAll,
    handleTurnBackOn,
    handleConfirmClearHolding,
    handleReadyAndPlay,
    askClear,
    cancelClear,
    retrySaveCopy
  } = usePatchDay()

  const stepOneCard = showThreeStepFlow && (
    <SaveCopyStepCard step={1} autoSaveCopy={guardState.autoSaveCopy} onRetry={retrySaveCopy} />
  )

  const stepThreeCard = showThreeStepFlow && (
    <PlayStepCard
      step={3}
      disabled={isBusy || guardState.starting || savingCopy || !store}
      spinning={readyBusy || guardState.starting}
      savingCopy={savingCopy}
      onPlay={() => void handleReadyAndPlay()}
    />
  )

  const waitingSection = (waiting.length > 0 || waitingNotice !== null) && (
    <WaitingOnSection
      waiting={waiting}
      notice={waitingNotice}
      busyId={waitingBusyId}
      isBusy={isBusy}
      onTurnBackOn={(mod) => void handleTurnBackOn(mod)}
      onAskClear={askClear}
    />
  )

  const clearConfirmDialog = (
    <ClearOldCopyDialog
      mod={confirmClear}
      onCancel={cancelClear}
      onConfirm={(mod) => void handleConfirmClearHolding(mod)}
    />
  )

  if (!scan) {
    return (
      <main className="flex flex-col gap-5">
        <PatchDayHeader />
        <BeforeYouPlayCard />
        {stepOneCard}
        <NeedsCheckUpCard showStep={showThreeStepFlow} />
        {stepThreeCard}
        {waitingSection}
        {clearConfirmDialog}
      </main>
    )
  }

  const summary = buildSummaryParts(inMods, setAside, needsAttention)
  const setAsideDisabled = isBusy || loading || loadFailed || inMods.length === 0

  return (
    <main className="flex flex-col gap-5">
      <PatchDayHeader />
      <BeforeYouPlayCard />
      {stepOneCard}

      {loadFailed && <LoadFailedAlert disabled={loading || isBusy} onRetry={retryLoad} />}
      {problem && <ProblemAlert problem={problem} />}
      {success && !busy && <SuccessAlert success={success} />}
      {busy && <BulkProgress busy={busy} progress={progress} />}

      {!loading && !loadFailed && items.length === 0 ? (
        <NoScriptModsCard showStep={showThreeStepFlow} />
      ) : (
        <>
          <ScriptModToolbar
            showStep={showThreeStepFlow}
            summary={summary}
            gameVersion={scan.game?.version ?? null}
            setAsideDisabled={setAsideDisabled}
            putBackDisabled={isBusy || loading || loadFailed}
            canPutBackCount={canPutBack.length}
            onSetAsideAll={() => void runAll('set-aside', inMods)}
            onPutBack={() => void runAll('put-back', canPutBack)}
          />
          {byFiftyFifty.length > 0 && <FiftyFiftyNote />}
          <ScriptModList items={items} />
        </>
      )}

      {stepThreeCard}
      {waitingSection}
      {clearConfirmDialog}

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
    </main>
  )
}

export function PatchDayScreen({ ready = PATCH_DAY_READY }: PatchDayScreenProps = {}) {
  if (ready) return <PatchDayChecklist ready />
  return <LegacyPatchDayScreen />
}

import { AlertTriangle, Info, RotateCcw } from 'lucide-react'
import { PATCH_DAY_COPY, putBackAllButtonLabel } from '../../../shared/copy/patchday.ts'
import type { WaitingOnMod } from '../../../shared/model.ts'
import { Alert, AlertDescription, AlertTitle } from '../../components/ui/alert.tsx'
import { Button } from '../../components/ui/button.tsx'
import { LOAD_FAILED_COPY } from '../../fixes/words.ts'
import { ClearOldCopyDialog } from '../parts/ClearOldCopyDialog.tsx'
import { WaitingOnSection } from '../parts/WaitingOnSection.tsx'
import type { WaitingNotice } from '../parts/script-items.ts'

export interface PutBackStepProps {
  interrupted: boolean
  waiting: WaitingOnMod[]
  waitingFailed: boolean
  notice: WaitingNotice | null
  busyId: string | null
  confirmClear: WaitingOnMod | null
  isBusy: boolean
  onTurnBackOn: (mod: WaitingOnMod) => void
  onPutBackAll: (mods: WaitingOnMod[]) => void
  onAskClear: (mod: WaitingOnMod) => void
  onCancelClear: () => void
  onConfirmClear: (mod: WaitingOnMod) => void
  onRetryWaiting: () => void
}

export function PutBackStep({
  interrupted,
  waiting,
  waitingFailed,
  notice,
  busyId,
  confirmClear,
  isBusy,
  onTurnBackOn,
  onPutBackAll,
  onAskClear,
  onCancelClear,
  onConfirmClear,
  onRetryWaiting
}: PutBackStepProps) {
  const updatedRows = waiting.filter((m) => m.state === 'updated')
  const hasCurseForgeWaiting = waiting.some((m) => m.state === 'waiting')

  return (
    <div data-testid="patch-day-step-put-back" className="flex flex-col gap-3">
      {waitingFailed ? (
        <Alert variant="warn">
          <div className="flex items-start gap-2.5">
            <AlertTriangle className="mt-0.5 size-4 shrink-0" aria-hidden="true" />
            <div className="flex flex-1 flex-col gap-2">
              <AlertTitle>{LOAD_FAILED_COPY.title}</AlertTitle>
              <AlertDescription>{LOAD_FAILED_COPY.detail}</AlertDescription>
              <div>
                <Button size="sm" variant="outline" disabled={isBusy} onClick={onRetryWaiting}>
                  {PATCH_DAY_COPY.tryAgainButton}
                </Button>
              </div>
            </div>
          </div>
        </Alert>
      ) : (
        <WaitingOnSection
          waiting={waiting}
          notice={notice}
          busyId={busyId}
          isBusy={isBusy}
          onTurnBackOn={onTurnBackOn}
          onAskClear={onAskClear}
          heading={PATCH_DAY_COPY.putBackTitle}
          intro={interrupted ? 'Check History for the unfinished change from step 2.' : PATCH_DAY_COPY.putBackIntro}
          emptyText={interrupted ? null : PATCH_DAY_COPY.putBackNothing}
          headerAction={
            updatedRows.length >= 2 ? (
              <Button size="sm" disabled={isBusy} onClick={() => onPutBackAll(updatedRows)}>
                <RotateCcw className="size-4" aria-hidden="true" />
                {putBackAllButtonLabel(updatedRows.length)}
              </Button>
            ) : undefined
          }
          extraNotice={
            hasCurseForgeWaiting ? (
              <Alert variant="info" data-testid="patch-day-cf-lag-note">
                <div className="flex items-start gap-2.5">
                  <Info className="mt-0.5 size-4 shrink-0" aria-hidden="true" />
                  <AlertDescription>{PATCH_DAY_COPY.curseForgeLagNote}</AlertDescription>
                </div>
              </Alert>
            ) : undefined
          }
        />
      )}

      <ClearOldCopyDialog mod={confirmClear} onCancel={onCancelClear} onConfirm={onConfirmClear} />
    </div>
  )
}

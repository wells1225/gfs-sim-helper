import { AlertTriangle, CheckCircle2, Loader2 } from 'lucide-react'
import { useState } from 'react'
import { PLAY_SETS_READY } from '../../../shared/corebundle.ts'
import { PATCH_DAY_COPY, STEP_STATUS_CHIP, stepTitle } from '../../../shared/copy/patchday.ts'
import type { PatchDayStep } from '../../../shared/patchday.ts'
import { Alert, AlertDescription } from '../../components/ui/alert.tsx'
import { Badge } from '../../components/ui/badge.tsx'
import { Button } from '../../components/ui/button.tsx'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle
} from '../../components/ui/dialog.tsx'
import { useNav } from '../../nav.tsx'
import { PlayStepCard } from '../parts/PlayStepCard.tsx'

export interface PlayStepProps {
  step: PatchDayStep
  isNext: boolean
  episodeOpen: boolean
  hasScan: boolean
  cachesNeedClear: boolean
  cacheFindingId: string | null
  disabled: boolean
  spinning: boolean
  savingCopy: boolean
  isBusy: boolean
  loadFailed: boolean
  finishRefused: boolean
  modsOffNotice: { tone: 'ok' | 'warn'; text: string } | null
  onPlay: () => Promise<void>
  onClearAndPlay: (findingId: string) => Promise<void>
  onPlayWithoutMods: () => Promise<void>
  onAllDone: () => Promise<void>
}

export function PlayStep({
  step,
  isNext,
  episodeOpen,
  hasScan,
  cachesNeedClear,
  cacheFindingId,
  disabled,
  spinning,
  savingCopy,
  isBusy,
  loadFailed,
  finishRefused,
  modsOffNotice,
  onPlay,
  onClearAndPlay,
  onPlayWithoutMods,
  onAllDone
}: PlayStepProps) {
  const { go } = useNav()
  const [cachePromptOpen, setCachePromptOpen] = useState(false)
  const [modsOffOpen, setModsOffOpen] = useState(false)

  const blockedBySaves = step.state === 'blocked'
  const playDisabled = disabled || blockedBySaves || loadFailed

  const handlePlayClick = () => {
    if (cachesNeedClear && cacheFindingId) {
      setCachePromptOpen(true)
      return
    }
    void onPlay()
  }

  const badge = (
    <>
      {isNext && <Badge variant="default">{PATCH_DAY_COPY.nextChip}</Badge>}
      <Badge
        variant={
          step.state === 'done'
            ? 'ok'
            : step.state === 'blocked'
              ? 'warn'
              : step.state === 'not-yet'
                ? 'info'
                : 'secondary'
        }
      >
        {STEP_STATUS_CHIP[step.state]}
      </Badge>
    </>
  )

  return (
    <>
      <PlayStepCard
        step={null}
        testId="patch-day-step-played"
        title={stepTitle('played', step.state)}
        description={PATCH_DAY_COPY.playTestSaveLine}
        badge={badge}
        disabled={playDisabled}
        spinning={spinning}
        savingCopy={savingCopy}
        blockedMessage={blockedBySaves ? PATCH_DAY_COPY.playBlockedBySavesLine : null}
        onPlay={handlePlayClick}
        extra={
          <div className="flex flex-col gap-3">
            {PLAY_SETS_READY && hasScan && (
              <div>
                <Button
                  size="sm"
                  variant="outline"
                  disabled={isBusy || loadFailed || savingCopy}
                  onClick={() => setModsOffOpen(true)}
                >
                  {PATCH_DAY_COPY.playWithoutModsButton}
                </Button>
              </div>
            )}

            {modsOffNotice && (
              <Alert variant={modsOffNotice.tone}>
                <div className="flex items-start gap-2">
                  {modsOffNotice.tone === 'ok' ? (
                    <CheckCircle2 className="mt-0.5 size-4 shrink-0" aria-hidden="true" />
                  ) : (
                    <AlertTriangle className="mt-0.5 size-4 shrink-0" aria-hidden="true" />
                  )}
                  <AlertDescription>{modsOffNotice.text}</AlertDescription>
                </div>
              </Alert>
            )}

            {episodeOpen && (
              <div
                className="flex flex-col gap-2 rounded-lg border border-border bg-muted/30 px-3.5 py-3"
                data-testid="patch-day-how-did-it-go"
              >
                <p className="text-sm font-semibold text-foreground">{PATCH_DAY_COPY.howDidItGoHeading}</p>
                {finishRefused && (
                  <Alert variant="warn">
                    <AlertDescription>{PATCH_DAY_COPY.finishRefused}</AlertDescription>
                  </Alert>
                )}
                <div className="flex flex-wrap gap-2">
                  <Button
                    size="sm"
                    variant="outline"
                    disabled={isBusy || loadFailed}
                    onClick={() => void onAllDone()}
                  >
                    {isBusy && <Loader2 className="size-3.5 animate-spin" aria-hidden="true" />}
                    {PATCH_DAY_COPY.allDoneButton}
                  </Button>
                  <Button size="sm" variant="ghost" onClick={() => go({ screen: 'what-happened' })}>
                    {PATCH_DAY_COPY.somethingWrongButton}
                  </Button>
                </div>
              </div>
            )}
          </div>
        }
      />

      <Dialog open={cachePromptOpen} onOpenChange={(open) => !open && !isBusy && setCachePromptOpen(false)}>
        <DialogContent data-testid="patch-day-play-cache-prompt">
          <DialogHeader>
            <DialogTitle>{PATCH_DAY_COPY.playCachePromptTitle}</DialogTitle>
            <DialogDescription>{PATCH_DAY_COPY.playCachePromptBody}</DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <Button
              variant="outline"
              disabled={isBusy}
              onClick={() => {
                setCachePromptOpen(false)
                void onPlay()
              }}
            >
              {PATCH_DAY_COPY.playAnywayButton}
            </Button>
            <Button
              disabled={isBusy || !cacheFindingId}
              onClick={() => {
                setCachePromptOpen(false)
                if (cacheFindingId) void onClearAndPlay(cacheFindingId)
              }}
            >
              {PATCH_DAY_COPY.clearAndPlayButton}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <Dialog open={modsOffOpen} onOpenChange={(open) => !open && !isBusy && setModsOffOpen(false)}>
        <DialogContent data-testid="patch-day-mods-off-confirm">
          <DialogHeader>
            <DialogTitle>{PATCH_DAY_COPY.playWithoutModsConfirmTitle}</DialogTitle>
            <DialogDescription>{PATCH_DAY_COPY.playWithoutModsConfirmBody}</DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <Button variant="ghost" disabled={isBusy} onClick={() => setModsOffOpen(false)}>
              {PATCH_DAY_COPY.cancelButton}
            </Button>
            <Button
              disabled={isBusy}
              onClick={() => {
                setModsOffOpen(false)
                void onPlayWithoutMods()
              }}
            >
              {PATCH_DAY_COPY.playWithoutModsConfirmYes}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  )
}

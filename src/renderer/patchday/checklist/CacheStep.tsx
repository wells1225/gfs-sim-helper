import { AlertTriangle, CheckCircle2, Loader2 } from 'lucide-react'
import { useState } from 'react'
import { PATCH_DAY_COPY, STEP_STATUS_CHIP, stepTitle } from '../../../shared/copy/patchday.ts'
import type { FixRefusal } from '../../../shared/model.ts'
import type { PatchDayStep } from '../../../shared/patchday.ts'
import { Alert, AlertDescription, AlertTitle } from '../../components/ui/alert.tsx'
import { Badge } from '../../components/ui/badge.tsx'
import { Button } from '../../components/ui/button.tsx'
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '../../components/ui/card.tsx'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle
} from '../../components/ui/dialog.tsx'
import { UNEXPECTED_COPY, refusalMessage } from '../../fixes/words.ts'
import { useNav } from '../../nav.tsx'

export type CacheStepResult =
  | { kind: 'done' }
  | { kind: 'refused'; refusal: FixRefusal }
  | { kind: 'stopped'; detail: string }
  | { kind: 'unexpected' }

export interface CacheStepProps {
  step: PatchDayStep
  episodeOpen: boolean
  skipRefused: boolean
  isNext: boolean
  hasScan: boolean
  cacheFindingId: string | null
  isBusy: boolean
  cacheBusy: boolean
  loadFailed: boolean
  result: CacheStepResult | null
  onClearCaches: (findingId: string) => Promise<boolean>
  onSkipCaches: () => Promise<void>
}

export function CacheStep({
  step,
  episodeOpen,
  skipRefused,
  isNext,
  hasScan,
  cacheFindingId,
  isBusy,
  cacheBusy,
  loadFailed,
  result,
  onClearCaches,
  onSkipCaches
}: CacheStepProps) {
  const { go } = useNav()
  const [confirmOpen, setConfirmOpen] = useState(false)

  const handleConfirm = async () => {
    setConfirmOpen(false)
    if (cacheFindingId) await onClearCaches(cacheFindingId)
  }

  return (
    <Card className="gap-3" data-testid="patch-day-step-caches-cleared">
      <CardHeader>
        <CardTitle className="flex flex-wrap items-center gap-2 text-base">
          <span>{stepTitle('caches-cleared', step.state)}</span>
          {isNext && <Badge variant="default">{PATCH_DAY_COPY.nextChip}</Badge>}
          <Badge variant={step.state === 'done' ? 'ok' : step.state === 'not-yet' ? 'info' : 'secondary'}>
            {STEP_STATUS_CHIP[step.state]}
          </Badge>
        </CardTitle>
        <CardDescription>{PATCH_DAY_COPY.cacheDetail}</CardDescription>
      </CardHeader>

      <CardContent className="flex flex-col gap-3">
        {skipRefused && (
          <Alert variant="warn">
            <AlertDescription>{PATCH_DAY_COPY.finishRefused}</AlertDescription>
          </Alert>
        )}
        {result && result.kind === 'done' && (
          <Alert variant="ok">
            <div className="flex items-start gap-2.5">
              <CheckCircle2 className="mt-0.5 size-4 shrink-0" aria-hidden="true" />
              <AlertDescription>{PATCH_DAY_COPY.cacheDoneDetail}</AlertDescription>
            </div>
          </Alert>
        )}

        {result && result.kind === 'refused' && (() => {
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

        {result && result.kind === 'stopped' && (
          <Alert variant="warn">
            <div className="flex items-start gap-2.5">
              <AlertTriangle className="mt-0.5 size-4 shrink-0" aria-hidden="true" />
              <div className="flex flex-1 flex-col gap-2">
                <AlertTitle>Stopped partway through</AlertTitle>
                <AlertDescription>{result.detail || 'Open History to see what changed.'}</AlertDescription>
                <div>
                  <Button size="sm" variant="outline" onClick={() => go({ screen: 'history' })}>
                    Go to History
                  </Button>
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

        {step.state === 'done' && !result && (
          <div className="flex items-center gap-2 text-sm text-foreground">
            <CheckCircle2 className="size-4 shrink-0 text-primary" aria-hidden="true" />
            <span>{PATCH_DAY_COPY.cacheDoneDetail}</span>
          </div>
        )}

        {step.state === 'skipped' && (
          <p className="text-sm text-muted-foreground">{PATCH_DAY_COPY.cacheSkippedDetail}</p>
        )}

        {step.state === 'not-needed' && (
          <p className="text-sm text-muted-foreground">{PATCH_DAY_COPY.cacheNotNeededDetail}</p>
        )}

        {step.state === 'not-yet' && (
          <div className="flex flex-col gap-2">
            {cacheFindingId === null && (
              <p className="text-sm text-muted-foreground">
                {hasScan ? PATCH_DAY_COPY.cacheNoFindingNote : PATCH_DAY_COPY.checkUpFirstDetail}
              </p>
            )}
            <div className="flex flex-wrap gap-2">
              {cacheFindingId !== null ? (
                <Button disabled={isBusy || loadFailed} onClick={() => setConfirmOpen(true)}>
                  {cacheBusy && <Loader2 className="size-4 animate-spin" aria-hidden="true" />}
                  {PATCH_DAY_COPY.cacheButton}
                </Button>
              ) : (
                !hasScan && (
                  <Button variant="outline" onClick={() => go({ screen: 'check-up' })}>
                    Run a check-up
                  </Button>
                )
              )}
              {episodeOpen && (
                <Button variant="outline" disabled={isBusy || loadFailed} onClick={() => void onSkipCaches()}>
                  {PATCH_DAY_COPY.skipStepButton}
                </Button>
              )}
            </div>
          </div>
        )}

        <Dialog open={confirmOpen} onOpenChange={(open) => !open && !cacheBusy && setConfirmOpen(false)}>
          <DialogContent data-testid="patch-day-cache-confirm">
            <DialogHeader>
              <DialogTitle>{PATCH_DAY_COPY.cacheConfirmTitle}</DialogTitle>
              <DialogDescription>{PATCH_DAY_COPY.cacheConfirmBody}</DialogDescription>
            </DialogHeader>
            <DialogFooter>
              <Button variant="ghost" disabled={cacheBusy} onClick={() => setConfirmOpen(false)}>
                {PATCH_DAY_COPY.cancelButton}
              </Button>
              <Button disabled={cacheBusy} onClick={() => void handleConfirm()}>
                {PATCH_DAY_COPY.cacheButton}
              </Button>
            </DialogFooter>
          </DialogContent>
        </Dialog>
      </CardContent>
    </Card>
  )
}

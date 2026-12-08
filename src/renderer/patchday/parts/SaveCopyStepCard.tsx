import { AlertTriangle, Loader2 } from 'lucide-react'
import type { ReactNode } from 'react'
import type { IsoTime } from '../../../shared/model.ts'
import { SuccessCheck } from '../../components/motion/MotionPrimitives.tsx'
import { Alert, AlertDescription, AlertTitle } from '../../components/ui/alert.tsx'
import { Badge } from '../../components/ui/badge.tsx'
import { Button } from '../../components/ui/button.tsx'
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '../../components/ui/card.tsx'
import type { AutoSaveCopyState } from '../../patchguard/store.ts'
import { BROKEN_COPY, formatWhen, makeRefusalWords } from '../../savecopies/words.ts'

export interface SaveCopyStepCardProps {
  step?: number | null
  testId?: string
  title?: string
  description?: string
  badge?: ReactNode
  doneAlready?: boolean
  doneAt?: IsoTime | null
  showIdleButton?: boolean
  idleButtonLabel?: string
  disabled?: boolean
  autoSaveCopy: AutoSaveCopyState
  onRetry: () => void
}

export function SaveCopyStepCard({
  step = 1,
  testId = 'patch-day-step-1',
  title = 'Save a copy of my saves',
  description = 'A fresh dated copy of your saves and households before you touch anything after the update.',
  badge,
  doneAlready = false,
  doneAt = null,
  showIdleButton = false,
  idleButtonLabel = 'Copy my saves now',
  disabled = false,
  autoSaveCopy,
  onRetry
}: SaveCopyStepCardProps) {
  const checkedInSession =
    autoSaveCopy.status === 'done' &&
    autoSaveCopy.result.kind === 'done' &&
    autoSaveCopy.result.copy.status === 'checked'

  return (
    <Card className="gap-3" data-testid={testId}>
      <CardHeader>
        <CardTitle className="flex flex-wrap items-center gap-2 text-base">
          {step !== null && <Badge variant="secondary">{`Step ${step}`}</Badge>}
          <span>{title}</span>
          {badge ?? ((checkedInSession || doneAlready) && <Badge variant="ok">Done</Badge>)}
        </CardTitle>
        <CardDescription>{description}</CardDescription>
      </CardHeader>
      <CardContent className="flex flex-col gap-3">
        {autoSaveCopy.status === 'running' && (
          <div className="flex items-center gap-2 text-sm text-muted-foreground" role="status" aria-live="polite">
            <Loader2 className="size-4 animate-spin text-primary" aria-hidden="true" />
            <span>Making a copy of your saves…</span>
          </div>
        )}
        {(checkedInSession || (autoSaveCopy.status === 'idle' && doneAlready)) && (
          <div className="motion-expand-enter flex items-center gap-2 text-sm text-foreground">
            <SuccessCheck className="size-4 shrink-0 text-primary" />
            <span>
              {doneAt && autoSaveCopy.status === 'idle'
                ? `Your saves and households are backed up (${formatWhen(doneAt)}).`
                : 'Your saves and households are backed up.'}
            </span>
          </div>
        )}
        {autoSaveCopy.status === 'idle' && !doneAlready && showIdleButton && (
          <div>
            <Button size="sm" variant="outline" disabled={disabled} onClick={onRetry}>
              {idleButtonLabel}
            </Button>
          </div>
        )}
        {autoSaveCopy.status === 'done' &&
          autoSaveCopy.result.kind === 'done' &&
          autoSaveCopy.result.copy.status === 'broken' && (
            <div className="flex flex-col gap-2">
              <p className="text-sm text-muted-foreground">{BROKEN_COPY}</p>
              <div>
                <Button size="sm" variant="outline" disabled={disabled} onClick={onRetry}>
                  Save a copy of my saves
                </Button>
              </div>
            </div>
          )}
        {autoSaveCopy.status === 'done' &&
          autoSaveCopy.result.kind === 'refused' &&
          (() => {
            const words = makeRefusalWords(autoSaveCopy.result.why)
            return (
              <Alert variant={words.tone}>
                <div className="flex items-start gap-2.5">
                  <AlertTriangle className="mt-0.5 size-4 shrink-0" aria-hidden="true" />
                  <div className="flex flex-1 flex-col gap-2">
                    <AlertTitle>{words.title}</AlertTitle>
                    <AlertDescription>{words.detail}</AlertDescription>
                    <div>
                      <Button size="sm" variant="outline" disabled={disabled} onClick={onRetry}>
                        Save a copy of my saves
                      </Button>
                    </div>
                  </div>
                </div>
              </Alert>
            )
          })()}
        {autoSaveCopy.status === 'error' && (
          <div className="flex flex-col gap-2">
            <p className="text-sm text-muted-foreground">
              The save copy did not finish. Nothing of yours was changed.
            </p>
            <div>
              <Button size="sm" variant="outline" disabled={disabled} onClick={onRetry}>
                Save a copy of my saves
              </Button>
            </div>
          </div>
        )}
      </CardContent>
    </Card>
  )
}

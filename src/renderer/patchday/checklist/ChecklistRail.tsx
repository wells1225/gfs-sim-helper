import { CheckCircle2, Circle, Clock, MinusCircle, SkipForward } from 'lucide-react'
import { PATCH_DAY_COPY, STEP_STATUS_CHIP, stepSummaryLine, stepTitle } from '../../../shared/copy/patchday.ts'
import type { PatchDayStep, PatchDayStepId, PatchDayStepState } from '../../../shared/patchday.ts'
import { Badge } from '../../components/ui/badge.tsx'
import { Card, CardContent } from '../../components/ui/card.tsx'

function badgeVariant(state: PatchDayStepState): 'ok' | 'secondary' | 'info' | 'warn' {
  switch (state) {
    case 'done':
      return 'ok'
    case 'skipped':
    case 'not-needed':
      return 'secondary'
    case 'blocked':
      return 'warn'
    case 'not-yet':
      return 'info'
  }
}

function StepIcon({ state }: { state: PatchDayStepState }) {
  switch (state) {
    case 'done':
      return <CheckCircle2 className="size-4 shrink-0 text-primary" aria-hidden="true" />
    case 'skipped':
      return <SkipForward className="size-4 shrink-0 text-muted-foreground" aria-hidden="true" />
    case 'not-needed':
      return <MinusCircle className="size-4 shrink-0 text-muted-foreground" aria-hidden="true" />
    case 'blocked':
      return <Clock className="size-4 shrink-0 text-muted-foreground" aria-hidden="true" />
    case 'not-yet':
      return <Circle className="size-4 shrink-0 text-muted-foreground" aria-hidden="true" />
  }
}

export function ChecklistRail({
  steps,
  nextStepId,
  setAsideCount,
  waitingCount
}: {
  steps: PatchDayStep[]
  nextStepId: PatchDayStepId | null
  setAsideCount?: number
  waitingCount?: number
}) {
  return (
    <Card className="gap-0 py-3" data-testid="patch-day-rail">
      <CardContent className="flex flex-col divide-y divide-border px-4">
        {steps.map((step, index) => {
          const isNext = step.id === nextStepId
          const interrupted = step.id === 'put-back' && step.blockedBy === 'set-aside'
          const count = step.id === 'set-aside' ? setAsideCount : step.id === 'put-back' ? waitingCount : undefined
          return (
            <div
              key={step.id}
              data-testid={`patch-day-rail-${step.id}`}
              className="flex flex-wrap items-center justify-between gap-2 py-2.5 first:pt-1 last:pb-1"
            >
              <div className="flex min-w-0 flex-1 items-start gap-2.5">
                <span className="mt-0.5">
                  <StepIcon state={step.state} />
                </span>
                <div className="flex min-w-0 flex-1 flex-col gap-0.5">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="text-sm font-semibold text-foreground">
                      {index + 1}. {step.id === 'saves-copied' && step.state === 'not-needed'
                        ? 'Saves and households'
                        : stepTitle(step.id, step.state)}
                    </span>
                    {isNext && <Badge variant="default">{PATCH_DAY_COPY.nextChip}</Badge>}
                  </div>
                  <span className="text-xs text-muted-foreground">
                    {interrupted ? 'Check History for the unfinished change.' : stepSummaryLine(step.id, step.state, count)}
                  </span>
                </div>
              </div>
              <Badge variant={badgeVariant(step.state)}>{interrupted ? 'Needs attention' : STEP_STATUS_CHIP[step.state]}</Badge>
            </div>
          )
        })}
      </CardContent>
    </Card>
  )
}

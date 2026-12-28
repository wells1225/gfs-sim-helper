import { ArrowDown, CheckCircle2, Circle, Clock, MinusCircle, SkipForward } from 'lucide-react'
import { PATCH_DAY_COPY, STEP_STATUS_CHIP, stepSummaryLine, stepTitle } from '../../../shared/copy/patchday.ts'
import type { PatchDayStep, PatchDayStepId, PatchDayStepState } from '../../../shared/patchday.ts'
import { Badge } from '../../components/ui/badge.tsx'
import { Card, CardContent } from '../../components/ui/card.tsx'
import { jumpProps } from './StepNavigation.tsx'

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
  targetPrefix,
  steps,
  nextStepId,
  setAsideOptional,
  setAsideCount,
  waitingCount
}: {
  targetPrefix?: string
  steps: PatchDayStep[]
  nextStepId: PatchDayStepId | null
  setAsideOptional: boolean
  setAsideCount?: number
  waitingCount?: number
}) {
  const Row = targetPrefix ? 'button' : 'div'
  return (
    <Card className="gap-0 py-3" data-testid="patch-day-rail">
      <CardContent className="flex flex-col divide-y divide-border px-4">
        {steps.map((step, index) => {
          const isNext = step.id === nextStepId
          const optional = step.id === 'set-aside' && setAsideOptional
          const interrupted = step.id === 'put-back' && step.blockedBy === 'set-aside'
          const count = step.id === 'set-aside' ? setAsideCount : step.id === 'put-back' ? waitingCount : undefined
          return (
            <Row
              key={step.id}
              {...(targetPrefix ? { type: 'button' as const, ...jumpProps(targetPrefix, step.id) } : {})}
              data-testid={`patch-day-rail-${step.id}`}
              className="flex w-full flex-wrap items-center justify-between gap-2 py-2.5 text-left first:pt-1 last:pb-1 enabled:cursor-pointer enabled:hover:bg-accent/50 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring"
            >
              <span className="flex min-w-0 flex-1 basis-48 items-start gap-2.5">
                <span className="mt-0.5">
                  <StepIcon state={step.state} />
                </span>
                <span className="flex min-w-0 flex-1 flex-col gap-0.5">
                  <span className="flex flex-wrap items-center gap-2">
                    <span className="text-sm font-semibold text-foreground">
                      {targetPrefix && <span className="sr-only">View step </span>}
                      {index + 1}. {step.id === 'saves-copied' && step.state === 'not-needed'
                        ? 'Saves and households'
                        : stepTitle(step.id, step.state)}
                    </span>
                    {isNext && <Badge variant="default">{PATCH_DAY_COPY.nextChip}</Badge>}
                  </span>
                  <span className="text-xs text-muted-foreground">
                    {optional
                      ? 'You can review your mods again if you like.'
                      : interrupted ? 'Check History for the unfinished change.' : stepSummaryLine(step.id, step.state, count)}
                  </span>
                </span>
              </span>
              <span className="flex shrink-0 items-center gap-2">
                <Badge variant={optional ? 'secondary' : badgeVariant(step.state)}>
                  {optional ? 'Optional' : interrupted ? 'Needs attention' : STEP_STATUS_CHIP[step.state]}
                </Badge>
                {targetPrefix && <ArrowDown className="size-4 text-primary" aria-hidden="true" />}
              </span>
            </Row>
          )
        })}
      </CardContent>
    </Card>
  )
}

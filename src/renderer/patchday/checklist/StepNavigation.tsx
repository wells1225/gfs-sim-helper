import { ArrowDown } from 'lucide-react'
import type { ReactNode } from 'react'
import { PATCH_DAY_STEPS, type PatchDayStepId } from '../../../shared/patchday.ts'
import { Button } from '../../components/ui/button.tsx'

const names: Record<PatchDayStepId, string> = {
  'saves-copied': 'Save copies',
  'set-aside': 'Review mods',
  'caches-cleared': 'Game caches',
  played: 'Play and see',
  'put-back': 'Mods set aside'
}

function stepLabel(step: PatchDayStepId) {
  return `${PATCH_DAY_STEPS.indexOf(step) + 1} · ${names[step]}`
}

// Focus the card, never an action inside it. Tab then reaches its controls in order.
export function jumpProps(prefix: string, step: PatchDayStepId) {
  const id = `${prefix}-${step}`
  return {
    'aria-controls': id,
    onClick() {
      const card = document.getElementById(id)
      card?.focus({ preventScroll: true })
      card?.scrollIntoView?.({ behavior: 'instant', block: 'start' })
    }
  }
}

interface StepTarget {
  prefix: string
  step: PatchDayStepId
}

export function NextStepButton({ prefix, step }: StepTarget) {
  return (
    <Button size="sm" className="py-1.5" {...jumpProps(prefix, step)}>
      <ArrowDown aria-hidden="true" />
      Jump to step {stepLabel(step)}
    </Button>
  )
}

export function StepSection({ prefix, step, children }: StepTarget & { children: ReactNode }) {
  return (
    <section
      id={`${prefix}-${step}`}
      aria-label={`Step ${stepLabel(step)}`}
      tabIndex={-1}
      className="min-w-0 scroll-mt-4 rounded-xl focus:outline-2 focus:outline-offset-2 focus:outline-ring"
    >
      {children}
    </section>
  )
}

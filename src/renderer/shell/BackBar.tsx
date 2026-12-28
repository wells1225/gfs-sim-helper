import { ArrowLeft, ArrowRight } from 'lucide-react'
import { Button } from '../components/ui/button.tsx'
import type { Route } from '../nav.tsx'
import { TITLE_OF } from './hubs.ts'

export interface BackBarProps {
  backTarget: Route | null
  forwardTarget: Route | null
  disabled: boolean
  onBack: () => void
  onForward: () => void
}

export function BackBar({ backTarget, forwardTarget, disabled, onBack, onForward }: BackBarProps) {
  return (
    <>
      {backTarget && (
        <Button variant="ghost" size="sm" disabled={disabled} onClick={onBack}>
          <ArrowLeft className="size-4" aria-hidden="true" />
          Back to {TITLE_OF[backTarget.screen]}
        </Button>
      )}
      {forwardTarget && (
        <Button variant="ghost" size="sm" disabled={disabled} onClick={onForward}>
          Forward to {TITLE_OF[forwardTarget.screen]}
          <ArrowRight className="size-4" aria-hidden="true" />
        </Button>
      )}
    </>
  )
}

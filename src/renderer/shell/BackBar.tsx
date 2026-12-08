import { ArrowLeft } from 'lucide-react'
import { Button } from '../components/ui/button.tsx'
import type { Route } from '../nav.tsx'
import { TITLE_OF } from './hubs.ts'

export interface BackBarProps {
  targetScreen: Route['screen']
  disabled: boolean
  onBack: () => void
}

/** Back button shown left of the Section nav whenever the back stack has a prior route or a parent fallback. */
export function BackBar({ targetScreen, disabled, onBack }: BackBarProps) {
  return (
    <Button variant="ghost" size="sm" disabled={disabled} onClick={onBack}>
      <ArrowLeft className="size-4" aria-hidden="true" />
      Back to {TITLE_OF[targetScreen]}
    </Button>
  )
}

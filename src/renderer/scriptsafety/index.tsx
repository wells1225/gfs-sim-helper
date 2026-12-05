import { SCRIPT_SAFETY_READY, type RiskyScript } from '../../shared/corebundle.ts'
import type { Scan } from '../../shared/model.ts'

/** Pillar 2 Check-up UI stub (PR-2 replaces this). Renders nothing while SCRIPT_SAFETY_READY is false. */
export function ScriptSafetySlot(_props: { scan: Scan }): null {
  if (!SCRIPT_SAFETY_READY) return null
  return null
}

/** Pillar 2 Play stop dialog stub (PR-2 replaces this). Renders nothing while SCRIPT_SAFETY_READY is false. */
export function ScriptRiskStop(_props: {
  risky: RiskyScript[]
  onPlayAnyway: () => void
  onDismiss: () => void
}): null {
  if (!SCRIPT_SAFETY_READY) return null
  return null
}

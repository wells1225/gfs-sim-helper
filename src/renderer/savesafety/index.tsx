import { SAVE_SAFETY_READY } from '../../shared/corebundle.ts'
import type { Scan } from '../../shared/model.ts'

/** Pillar 3 Check-up EA error code box stub (PR-3 replaces this). Renders nothing while SAVE_SAFETY_READY is false. */
export function EaErrorLookup(_props: { scan: Scan }): null {
  if (!SAVE_SAFETY_READY) return null
  return null
}

/** Pillar 3 Save copies controls stub (before-play toggle + .ver note; PR-3 replaces this). */
export function SaveSafetyControls(): null {
  if (!SAVE_SAFETY_READY) return null
  return null
}

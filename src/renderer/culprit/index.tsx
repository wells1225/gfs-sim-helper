import { CULPRIT_READY } from '../../shared/corebundle.ts'
import type { Scan } from '../../shared/model.ts'

/** Pillar 1 UI stub (PR-1 replaces this). Renders nothing while CULPRIT_READY is false. */
export function CulpritSlot(_props: { scan: Scan }): null {
  if (!CULPRIT_READY) return null
  return null
}

import { SCRIPT_SAFETY_READY, type RiskyScript } from '../../shared/corebundle.ts'
import type { AppContext } from '../ports.ts'

/** Pillar 2 Play stop stub (PR-2 replaces this). Never throws and fails open to []. */
export async function riskyNow(_ctx: AppContext): Promise<RiskyScript[]> {
  if (!SCRIPT_SAFETY_READY) return []
  return []
}

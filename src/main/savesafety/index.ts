import { SAVE_SAFETY_READY, type SaveSafetyFacts } from '../../shared/corebundle.ts'
import type { Inventory, LogReport, SimsFolder } from '../../shared/model.ts'

export interface ReadSaveSafetyInput {
  folder: SimsFolder
  inventory: Inventory
  logs: LogReport[]
}

/** Pillar 3 stub (PR-3 replaces this). Returns off: not-ready while SAVE_SAFETY_READY is false. */
export async function readSaveSafety(_input: ReadSaveSafetyInput): Promise<SaveSafetyFacts> {
  if (!SAVE_SAFETY_READY) return { status: 'off', why: 'not-ready' }
  return { status: 'off', why: 'not-ready' }
}

import { CULPRIT_READY, type CulpritReport } from '../../shared/corebundle.ts'
import type { Inventory, LogReport } from '../../shared/model.ts'

export interface FindCulpritsInput {
  folderPath: string
  inventory: Inventory
  logs: LogReport[]
}

/** Pillar 1 stub (PR-1 replaces this). Returns off: not-ready while CULPRIT_READY is false. */
export async function findCulprits(_input: FindCulpritsInput): Promise<CulpritReport> {
  if (!CULPRIT_READY) return { status: 'off', why: 'not-ready' }
  return { status: 'off', why: 'not-ready' }
}

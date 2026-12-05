import { SCRIPT_SAFETY_READY, type ScriptSafetyReport } from '../../shared/corebundle.ts'
import type { Inventory } from '../../shared/model.ts'

export interface CheckScriptsInput {
  folderPath: string
  inventory: Inventory
}

/** Pillar 2 stub (PR-2 replaces this). Returns off: not-ready while SCRIPT_SAFETY_READY is false. */
export async function checkScripts(_input: CheckScriptsInput): Promise<ScriptSafetyReport> {
  if (!SCRIPT_SAFETY_READY) return { status: 'off', why: 'not-ready' }
  return { status: 'off', why: 'not-ready' }
}

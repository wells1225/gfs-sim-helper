import { SCRIPT_SAFETY_READY } from '../../../shared/corebundle.ts'
import type { Finding, Scan } from '../../../shared/model.ts'

/** Pillar 2 rule stub (PR-2 replaces this). Returns [] while SCRIPT_SAFETY_READY is false. */
export function riskyScript(_scan: Omit<Scan, 'findings'>): Finding[] {
  if (!SCRIPT_SAFETY_READY) return []
  return []
}

/** Pillar 2 stray-program rule stub (PR-2 replaces this). Returns [] while SCRIPT_SAFETY_READY is false. */
export function strayProgram(_scan: Omit<Scan, 'findings'>): Finding[] {
  if (!SCRIPT_SAFETY_READY) return []
  return []
}

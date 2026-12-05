import { SAVE_SAFETY_READY } from '../../../shared/corebundle.ts'
import type { Finding, Scan } from '../../../shared/model.ts'

/** Pillar 3 online-only files rule stub (PR-3 replaces this). Returns [] while SAVE_SAFETY_READY is false. */
export function cloudOnlyFiles(_scan: Omit<Scan, 'findings'>): Finding[] {
  if (!SAVE_SAFETY_READY) return []
  return []
}

/** Pillar 3 EA launch error rule stub (PR-3 replaces this). Returns [] while SAVE_SAFETY_READY is false. */
export function eaLaunchError(_scan: Omit<Scan, 'findings'>): Finding[] {
  if (!SAVE_SAFETY_READY) return []
  return []
}

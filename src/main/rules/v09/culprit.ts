import { CULPRIT_READY } from '../../../shared/corebundle.ts'
import type { Finding, Scan } from '../../../shared/model.ts'

/** Pillar 1 rule stub (PR-1 replaces this). Returns [] while CULPRIT_READY is false. */
export function culpritPackage(_scan: Omit<Scan, 'findings'>): Finding[] {
  if (!CULPRIT_READY) return []
  return []
}

import { KNOWN_EA_ERRORS } from '../../shared/corebundle.ts'
import type { Finding, Scan } from '../../shared/model.ts'
import { runAllRules } from './rules.ts'

export { readFolderFacts } from './facts.ts'
export { classifyExceptionVerdict } from './verdict.ts'

const NON_MOD_EA_ERROR_IDS: ReadonlySet<string> = new Set(
  KNOWN_EA_ERRORS.filter((row) => row.modsToBlame === false).map((row) => row.id)
)

/**
 * Pure: the findings for a scan, sorted stop, warn, info, then rule order.
 * When saveSafety holds an EA error sighting whose table row says modsToBlame: false,
 * crash-without-cause is dropped so she is not sent to a 50/50 hunt.
 */
export function runRules(scan: Omit<Scan, 'findings'>): Finding[] {
  const findings = runAllRules(scan)
  const hasNonModEaError =
    scan.saveSafety?.status === 'done' &&
    scan.saveSafety.eaErrors.some((sighting) => NON_MOD_EA_ERROR_IDS.has(sighting.id))
  if (!hasNonModEaError) return findings
  return findings.filter((f) => f.rule !== 'crash-without-cause')
}

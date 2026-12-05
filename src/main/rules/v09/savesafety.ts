import { cloudOnlyFilesWords, eaLaunchErrorWords } from '../../../shared/copy/savesafety.ts'
import { SAVE_SAFETY_READY } from '../../../shared/corebundle.ts'
import type { Finding, Scan } from '../../../shared/model.ts'

export interface SaveSafetyRuleOptions {
  /** Override SAVE_SAFETY_READY for tests; defaults to SAVE_SAFETY_READY. */
  enabled?: boolean
}

/** Pillar 3 online-only files rule (§5.3.2). Returns [] while SAVE_SAFETY_READY is false. */
export function cloudOnlyFiles(scan: Omit<Scan, 'findings'>, options: SaveSafetyRuleOptions = {}): Finding[] {
  if (!(options.enabled ?? SAVE_SAFETY_READY)) return []
  const facts = scan.saveSafety
  if (!facts || facts.status !== 'done') return []
  if (facts.cloud.status !== 'checked' || facts.cloud.onlineOnly <= 0) return []

  const words = cloudOnlyFilesWords({
    onlineOnly: facts.cloud.onlineOnly,
    examples: facts.cloud.examples
  })
  const evidence = [
    `${facts.cloud.onlineOnly} of ${facts.cloud.sampled} checked files are stored only in OneDrive`,
    ...facts.cloud.examples.map((rel) => `Online-only: ${rel}`)
  ]

  return [
    {
      id: 'cloud-only-files',
      rule: 'cloud-only-files',
      severity: 'warn',
      certainty: 'likely',
      title: words.title,
      detail: words.detail,
      evidence,
      files: [],
      groupIds: [],
      fixes: [],
      next: 'none'
    }
  ]
}

/** Pillar 3 EA launch error rule (§5.3.4). Returns [] while SAVE_SAFETY_READY is false. */
export function eaLaunchError(scan: Omit<Scan, 'findings'>, options: SaveSafetyRuleOptions = {}): Finding[] {
  if (!(options.enabled ?? SAVE_SAFETY_READY)) return []
  const facts = scan.saveSafety
  if (!facts || facts.status !== 'done' || facts.eaErrors.length === 0) return []

  const seen = new Set<string>()
  const findings: Finding[] = []
  for (const sighting of facts.eaErrors) {
    if (seen.has(sighting.id)) continue
    seen.add(sighting.id)
    const words = eaLaunchErrorWords({ code: sighting.code, id: sighting.id })
    findings.push({
      id: `ea-launch-error:${sighting.id}`,
      rule: 'ea-launch-error',
      severity: 'info',
      certainty: 'likely',
      title: words.title,
      detail: words.detail,
      evidence: [`${sighting.logFile}: mentions ${sighting.code}`],
      files: [],
      groupIds: [],
      fixes: [],
      next: 'none'
    })
  }
  return findings
}

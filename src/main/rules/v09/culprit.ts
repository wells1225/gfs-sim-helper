// Rule culprit-package (docs/plan/v0.9.0-core-bundle.md §5.1.4): one finding per Crash-to-Culprit hit.
import { CULPRIT_READY, type CulpritHit } from '../../../shared/corebundle.ts'
import { culpritPackageWords } from '../../../shared/copy/culprit.ts'
import type { Certainty, Finding, ModGroup, Scan } from '../../../shared/model.ts'
import { logNamesMod } from '../rules.ts'

const CERTAINTY: Record<CulpritHit['match'], Certainty> = {
  'named-in-log': 'likely',
  'holds-resource': 'worth-testing'
}

const CLUE_NOTE: Record<CulpritHit['clues'][number]['kind'], string> = {
  'file-name': 'names the file',
  'tuning-name': 'names a tuning instance this file holds',
  'instance-id': 'names an instance id this file holds',
  'resource-key': 'names a resource key this file holds'
}

function fileNameOf(relPath: string): string {
  return relPath.slice(relPath.lastIndexOf('/') + 1)
}

/**
 * A function declaration (not a const) on purpose: rules.ts and this file import each other, and RULES reads this
 * name while the cycle is still loading.
 */
export function culpritPackage(scan: Omit<Scan, 'findings'>, options: { enabled?: boolean } = {}): Finding[] {
  if (!(options.enabled ?? CULPRIT_READY)) return []
  const report = scan.culprit
  if (!report || report.status !== 'done' || report.hits.length === 0) return []

  const inScan = new Set(scan.inventory.files.map((f) => f.relPath))
  const groups = new Map<string, ModGroup>(scan.inventory.groups.map((g) => [g.id, g]))
  const named = new Set(logNamesMod(scan).flatMap((f) => f.groupIds)) // one card per mod

  return report.hits
    .filter((hit) => inScan.has(hit.relPath) && !named.has(hit.groupId))
    .map((hit): Finding => {
      const group = groups.get(hit.groupId)
      const text = culpritPackageWords({
        fileName: fileNameOf(hit.relPath),
        mod: group ? { label: group.label, source: group.source } : null,
        match: hit.match
      })
      return {
        id: `culprit-package:${hit.relPath}`,
        rule: 'culprit-package',
        severity: 'warn',
        certainty: CERTAINTY[hit.match],
        title: text.title,
        detail: text.detail,
        evidence: hit.clues.map((clue) => `${clue.logFile}: ${clue.text} (${CLUE_NOTE[clue.kind]})`),
        files: [hit.relPath],
        groupIds: [hit.groupId],
        fixes: [{ fix: 'set-aside-files', files: [hit.relPath] }],
        next: 'none'
      }
    })
}

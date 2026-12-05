import { CORE_CAPS, SCRIPT_SAFETY_READY, STRAY_PROGRAM_EXTENSIONS } from '../../../shared/corebundle.ts'
import { riskyScriptWords, strayProgramWords } from '../../../shared/copy/scriptsafety.ts'
import type { Finding, ModFile, RelPath, Scan } from '../../../shared/model.ts'

export interface ScriptSafetyRuleOptions {
  enabled?: boolean
}

function baseNameNoExt(relPath: RelPath): string {
  const norm = relPath.replaceAll('\\', '/')
  const base = norm.slice(norm.lastIndexOf('/') + 1)
  return base.replace(/\.[^.]+$/, '')
}

function baseName(relPath: RelPath): string {
  const norm = relPath.replaceAll('\\', '/')
  return norm.slice(norm.lastIndexOf('/') + 1)
}

function compareRelPath(a: string, b: string): number {
  const left = a.toLowerCase()
  const right = b.toLowerCase()
  if (left !== right) return left < right ? -1 : 1
  return a < b ? -1 : a > b ? 1 : 0
}

function isStrayProgramFile(file: ModFile): boolean {
  if (file.kind !== 'other') return false
  const lower = file.relPath.toLowerCase()
  return STRAY_PROGRAM_EXTENSIONS.some((ext) => lower.endsWith(ext))
}

/**
 * Pillar 2 rule (§5.2.4): one top-severity finding per risky script file.
 * Gated on `enabled ?? SCRIPT_SAFETY_READY`.
 */
export function riskyScript(scan: Omit<Scan, 'findings'>, options: ScriptSafetyRuleOptions = {}): Finding[] {
  if (!(options.enabled ?? SCRIPT_SAFETY_READY)) return []
  const report = scan.scriptSafety
  if (!report || report.status === 'off' || report.risky.length === 0) return []

  const sorted = [...report.risky]
    .sort((a, b) => compareRelPath(a.relPath, b.relPath))
    .slice(0, CORE_CAPS.maxRiskyShown)

  return sorted.map((item) => {
    const words = riskyScriptWords({ fileName: baseNameNoExt(item.relPath) })
    const entryNote = item.entry ? ` (in ${item.entry})` : ''
    return {
      id: `risky-script:${item.relPath}`,
      rule: 'risky-script',
      severity: 'stop',
      certainty: 'likely',
      title: words.title,
      detail: words.detail,
      evidence: [`${item.relPath}: ${item.indicators.join(', ')}${entryNote}`],
      files: [item.relPath],
      groupIds: [item.groupId],
      fixes: [{ fix: 'set-aside-files', files: [item.relPath] }],
      next: 'none'
    }
  })
}

/**
 * Pillar 2 rule (§5.2.4): flags stray executable/program files already listed as `kind: 'other'`
 * in `inventory.files` (zero extra disk walk).
 * Gated on `enabled ?? SCRIPT_SAFETY_READY`.
 */
export function strayProgram(scan: Omit<Scan, 'findings'>, options: ScriptSafetyRuleOptions = {}): Finding[] {
  if (!(options.enabled ?? SCRIPT_SAFETY_READY)) return []

  const stray = scan.inventory.files
    .filter(isStrayProgramFile)
    .sort((a, b) => compareRelPath(a.relPath, b.relPath))

  return stray.map((file) => {
    const words = strayProgramWords({ fileName: baseName(file.relPath) })
    return {
      id: `stray-program:${file.relPath}`,
      rule: 'stray-program',
      severity: 'warn',
      certainty: 'file-problem',
      title: words.title,
      detail: words.detail,
      evidence: [`Program file in Mods: ${file.relPath}`],
      files: [file.relPath],
      groupIds: [file.groupId],
      fixes: [{ fix: 'set-aside-files', files: [file.relPath] }],
      next: 'none'
    }
  })
}

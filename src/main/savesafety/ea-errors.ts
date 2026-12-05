import { CORE_CAPS, KNOWN_EA_ERRORS, type EaErrorId, type EaErrorSighting } from '../../shared/corebundle.ts'
import type { LogReport } from '../../shared/model.ts'
import { readClueText } from '../logs/clue-text.ts'

export type ReadLogTextFn = (folderPath: string, report: LogReport) => Promise<string | null>

function codePattern(code: string): RegExp {
  const escaped = code.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  return new RegExp(`(?<![0-9a-f])${escaped}(?![0-9a-f])`, 'i')
}

const ERROR_PATTERNS = KNOWN_EA_ERRORS.map((entry) => ({
  ...entry,
  pattern: codePattern(entry.code)
}))

/**
 * Pillar 3 EA launch error log check (§5.3.4).
 * Searches decoded text of the newest logs (up to CORE_CAPS.maxClueLogs) for codes in KNOWN_EA_ERRORS.
 */
export async function findEaErrors(
  folderPath: string,
  logs: readonly LogReport[],
  readText: ReadLogTextFn = readClueText
): Promise<EaErrorSighting[]> {
  if (logs.length === 0) return []

  const newest = [...logs]
    .sort((a, b) => {
      const ta = Date.parse(a.fileModifiedAt)
      const tb = Date.parse(b.fileModifiedAt)
      if (!Number.isNaN(ta) && !Number.isNaN(tb) && ta !== tb) return tb - ta
      return a.file < b.file ? -1 : a.file > b.file ? 1 : 0
    })
    .slice(0, CORE_CAPS.maxClueLogs)

  const seen = new Set<EaErrorId>()
  const sightings: EaErrorSighting[] = []

  for (const report of newest) {
    if (seen.size === ERROR_PATTERNS.length) break
    let text: string | null
    try {
      text = await readText(folderPath, report)
    } catch {
      continue
    }
    if (!text) continue
    for (const entry of ERROR_PATTERNS) {
      if (seen.has(entry.id)) continue
      if (entry.pattern.test(text)) {
        seen.add(entry.id)
        sightings.push({
          id: entry.id,
          code: entry.code,
          logFile: report.file
        })
      }
    }
  }

  return sightings
}

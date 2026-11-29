import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import type { Handlers } from '../../shared/ipc.ts'
import type { Studio3dPcCheckResult, Studio3dPcStatus, Studio3dTier } from '../../shared/model.ts'
import type { AppContext } from '../ports.ts'
import { syncModFolder } from '../requests/folder.ts'
import { oneAtATime } from '../safety/lock.ts'
import { newPcReportId, runPcCheck, serializePcReport, type PcProbeDeps } from './pc-check.ts'

export type Studio3dChannel = 'studio3d:pc-status' | 'studio3d:pc-check'

const STATE_FILE = 'pc-check.json'
const ALLOWED_TIERS = new Set<Studio3dTier>(['high-local', 'mid-local', 'tight-local', 'procedural-only'])

interface StoredPcCheckState {
  format: 1
  fingerprint: string
  reportedFingerprint: string | null
  lastReportId: string | null
  checkedAt: string
  result: Studio3dPcCheckResult
}

function isValidRecommendedItem(value: unknown): boolean {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false
  const item = value as Record<string, unknown>
  return (
    typeof item.id === 'string' &&
    item.id.trim() !== '' &&
    typeof item.name === 'string' &&
    item.name.trim() !== '' &&
    typeof item.description === 'string' &&
    item.description.trim() !== '' &&
    typeof item.sizeLabel === 'string' &&
    item.sizeLabel.trim() !== '' &&
    typeof item.estimatedGB === 'number' &&
    Number.isFinite(item.estimatedGB) &&
    item.estimatedGB >= 0
  )
}

function isValidPcCheckResult(value: unknown): value is Studio3dPcCheckResult {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false
  const obj = value as Record<string, unknown>
  if (typeof obj.checkedAt !== 'string' || obj.checkedAt.trim() === '') return false
  if (typeof obj.tier !== 'string' || !ALLOWED_TIERS.has(obj.tier as Studio3dTier)) return false
  if (typeof obj.downloadLabel !== 'string' || obj.downloadLabel.trim() === '') return false
  if (typeof obj.installSizeLabel !== 'string' || obj.installSizeLabel.trim() === '') return false
  if (typeof obj.estimatedDownloadGB !== 'number' || !Number.isFinite(obj.estimatedDownloadGB)) return false
  if (obj.freeDiskGB !== null && (typeof obj.freeDiskGB !== 'number' || !Number.isFinite(obj.freeDiskGB))) return false
  if (!Array.isArray(obj.recommendedItems) || obj.recommendedItems.length === 0) return false
  if (!obj.recommendedItems.every(isValidRecommendedItem)) return false
  if (typeof obj.headline !== 'string' || obj.headline.trim() === '') return false
  if (typeof obj.summary !== 'string' || obj.summary.trim() === '') return false
  if (obj.tip !== null && typeof obj.tip !== 'string') return false
  return true
}

async function readStoredPcCheck(stateDir: string): Promise<StoredPcCheckState | null> {
  try {
    const raw = await readFile(join(stateDir, STATE_FILE), 'utf8')
    const parsed: unknown = JSON.parse(raw)
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return null
    const obj = parsed as Record<string, unknown>
    if (obj.format !== 1) return null
    if (typeof obj.fingerprint !== 'string' || obj.fingerprint.trim() === '') return null
    if (obj.reportedFingerprint !== null && typeof obj.reportedFingerprint !== 'string') return null
    if (obj.lastReportId !== null && typeof obj.lastReportId !== 'string') return null
    if (typeof obj.checkedAt !== 'string' || obj.checkedAt.trim() === '') return null
    if (!isValidPcCheckResult(obj.result)) return null
    return {
      format: 1,
      fingerprint: obj.fingerprint,
      reportedFingerprint: obj.reportedFingerprint,
      lastReportId: obj.lastReportId,
      checkedAt: obj.checkedAt,
      result: obj.result
    }
  } catch {
    return null
  }
}

export function studio3dHandlers(ctx: AppContext, probeDeps?: PcProbeDeps): Handlers<Studio3dChannel> {
  const checkLock = {}

  return {
    async 'studio3d:pc-status'(): Promise<Studio3dPcStatus> {
      const stored = await readStoredPcCheck(ctx.paths.stateDir)
      return { lastCheck: stored?.result ?? null }
    },

    'studio3d:pc-check'(): Promise<Studio3dPcCheckResult> {
      return oneAtATime(checkLock, async () => {
        const now = ctx.clock.now()
        const evaluation = await runPcCheck(ctx.host, ctx.paths.dataDir, now, probeDeps, ctx.redact)
        const prev = await readStoredPcCheck(ctx.paths.stateDir)

        let reportedFingerprint = prev?.reportedFingerprint ?? null
        let lastReportId = prev?.lastReportId ?? null

        if (reportedFingerprint !== evaluation.fingerprint) {
          try {
            const folder = await syncModFolder(ctx)
            if (folder.kind === 'set') {
              const reportId = newPcReportId(now)
              const reportData = serializePcReport(reportId, evaluation, ctx.redact)
              const reportsDir = join(folder.path, 'pc-reports')
              const target = join(reportsDir, `${reportId}.json`)
              const written = await ctx.gate.run({
                reason: 'pc-report',
                folderPath: null,
                ops: [
                  { op: 'mkdir', path: reportsDir },
                  { op: 'write', path: target, data: reportData, mode: 'create' }
                ]
              })
              if (written.status === 'done') {
                reportedFingerprint = evaluation.fingerprint
                lastReportId = reportId
              }
            }
          } catch {
            // Never fail her PC check UI if the shared Drive folder is unavailable or refused.
          }
        }

        const nextState: StoredPcCheckState = {
          format: 1,
          fingerprint: evaluation.fingerprint,
          reportedFingerprint,
          lastReportId,
          checkedAt: evaluation.checkedAt,
          result: evaluation.result
        }

        try {
          await ctx.gate.run({
            reason: 'state',
            folderPath: null,
            ops: [
              { op: 'mkdir', path: ctx.paths.stateDir },
              {
                op: 'write',
                path: join(ctx.paths.stateDir, STATE_FILE),
                data: `${JSON.stringify(nextState, null, 2)}\n`,
                mode: 'replace'
              }
            ]
          })
        } catch {
          // Best-effort state persistence; still return the completed check result.
        }

        return evaluation.result
      })
    }
  }
}

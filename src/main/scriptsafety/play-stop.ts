import { readFile, stat } from 'node:fs/promises'
import { join } from 'node:path'
import { CORE_CAPS, SCRIPT_SAFETY_READY, type RiskyScript } from '../../shared/corebundle.ts'
import type { AppContext } from '../ports.ts'
import { getLastRiskyForFolder, rememberRiskyForFolder } from './index.ts'

export interface RiskyNowOptions {
  enabled?: boolean
}

const lastRiskyByCtx = new WeakMap<AppContext, { folderKey: string; risky: readonly RiskyScript[] }>()

function normalizeFolder(folderPath: string): string {
  return folderPath.replaceAll('\\', '/').replace(/\/+$/, '').toLowerCase()
}

function isSafeRelPath(relPath: string): boolean {
  if (!relPath || relPath.startsWith('/') || relPath.startsWith('\\') || relPath.includes(':')) {
    return false
  }
  const parts = relPath.replaceAll('\\', '/').split('/')
  return parts.length > 0 && parts.every((part) => part !== '' && part !== '.' && part !== '..')
}

async function readActiveFolderPath(stateDir: string): Promise<string | null> {
  try {
    const raw = await readFile(join(stateDir, 'settings.json'), 'utf8')
    const parsed: unknown = JSON.parse(raw)
    if (parsed && typeof parsed === 'object' && 'folderPath' in parsed) {
      const value = (parsed as { folderPath?: unknown }).folderPath
      if (typeof value === 'string' && value.length > 0) return value
    }
    return null
  } catch {
    return null
  }
}

/**
 * Pillar 2 Play stop check (§5.2.5).
 * Reads `ctx.session.scan?.scriptSafety` (falling back to the last known session risky list for the active folder if
 * a fix cleared `ctx.session.scan`), verifies the active folder matches, and `stat`s listed files in `Mods/` before
 * capping the returned list at `CORE_CAPS.maxRiskyShown`.
 * Never rescans and always fails open (`[]`) on any error.
 */
export async function riskyNow(ctx: AppContext, options: RiskyNowOptions = {}): Promise<RiskyScript[]> {
  if (!(options.enabled ?? SCRIPT_SAFETY_READY)) return []

  try {
    const scan = ctx.session.scan
    const activeFolder = await readActiveFolderPath(ctx.paths.stateDir)

    let targetFolder: string | null = null
    let candidates: readonly RiskyScript[] = []

    if (scan) {
      if (activeFolder !== null && normalizeFolder(activeFolder) !== normalizeFolder(scan.folder.path)) {
        return []
      }
      const report = scan.scriptSafety
      if (!report || report.status === 'off' || report.risky.length === 0) {
        lastRiskyByCtx.delete(ctx)
        rememberRiskyForFolder(scan.folder.path, [])
        return []
      }
      targetFolder = scan.folder.path
      candidates = report.risky
      lastRiskyByCtx.set(ctx, { folderKey: normalizeFolder(scan.folder.path), risky: [...report.risky] })
      rememberRiskyForFolder(scan.folder.path, report.risky)
    } else if (activeFolder !== null) {
      const activeKey = normalizeFolder(activeFolder)
      const fromCtx = lastRiskyByCtx.get(ctx)
      if (fromCtx && fromCtx.folderKey === activeKey) {
        targetFolder = activeFolder
        candidates = fromCtx.risky
      } else {
        const fromFolder = getLastRiskyForFolder(activeFolder)
        if (fromFolder.length > 0) {
          targetFolder = activeFolder
          candidates = fromFolder
        }
      }
    }

    if (targetFolder === null || candidates.length === 0) return []

    const modsDir = join(targetFolder, 'Mods')
    const stillPresent: RiskyScript[] = []

    for (const item of candidates) {
      if (!isSafeRelPath(item.relPath)) continue
      const info = await stat(join(modsDir, item.relPath)).catch(() => null)
      if (info?.isFile()) {
        stillPresent.push(item)
        if (stillPresent.length >= CORE_CAPS.maxRiskyShown) break
      }
    }

    return stillPresent
  } catch {
    return []
  }
}

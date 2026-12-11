import { readFile, stat } from 'node:fs/promises'
import { join } from 'node:path'
import { CORE_CAPS, SCRIPT_SAFETY_READY, type RiskyScript } from '../../shared/corebundle.ts'
import type { AppContext } from '../ports.ts'

export interface RiskyNowOptions {
  enabled?: boolean
}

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
 * Reads `ctx.session.scan?.scriptSafety`, verifies the active folder matches, and `stat`s listed files
 * to keep those still present in `Mods/`, stopping once `CORE_CAPS.maxRiskyShown` present files are found.
 * Never rescans and always fails open (`[]`) on any error.
 */
export async function riskyNow(ctx: AppContext, options: RiskyNowOptions = {}): Promise<RiskyScript[]> {
  if (!(options.enabled ?? SCRIPT_SAFETY_READY)) return []

  try {
    const scan = ctx.session.scan
    if (!scan) return []

    const report = scan.scriptSafety
    if (!report || report.status === 'off' || report.risky.length === 0) return []

    const activeFolder = await readActiveFolderPath(ctx.paths.stateDir)
    if (activeFolder !== null && normalizeFolder(activeFolder) !== normalizeFolder(scan.folder.path)) {
      return []
    }

    const modsDir = join(scan.folder.path, 'Mods')
    const stillPresent: RiskyScript[] = []

    for (const item of report.risky) {
      if (stillPresent.length >= CORE_CAPS.maxRiskyShown) break
      if (!isSafeRelPath(item.relPath)) continue
      const info = await stat(join(modsDir, item.relPath)).catch(() => null)
      if (info?.isFile()) {
        stillPresent.push(item)
      }
    }

    return stillPresent
  } catch {
    return []
  }
}

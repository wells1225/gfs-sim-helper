import type { CurseForgeAddon, CurseForgeRead } from '../../shared/model.ts'
import { openForRead } from '../fs-read.ts'

const SIMS4_CURSEFORGE_GAME_ID = 78062
const MAX_CURSEFORGE_BYTES = 16 * 1024 * 1024

function errorCode(err: unknown): string | undefined {
  if (typeof err === 'object' && err !== null && 'code' in err) {
    const code = (err as { code?: unknown }).code
    return typeof code === 'string' ? code : undefined
  }
  return undefined
}

function formatError(err: unknown): string {
  return err instanceof Error ? err.message : String(err)
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function stemOfDiskPath(diskPath: string): string {
  const normalized = diskPath.replaceAll('\\', '/').replace(/\/+$/, '')
  const slash = normalized.lastIndexOf('/')
  const base = slash === -1 ? normalized : normalized.slice(slash + 1)
  const dot = base.lastIndexOf('.')
  return (dot > 0 ? base.slice(0, dot) : base).trim()
}

function parseAddon(raw: unknown): CurseForgeAddon | null {
  if (!isRecord(raw)) return null
  if (raw.installed === false) return null

  const addonId = raw.addonID
  if (typeof addonId !== 'number' || !Number.isFinite(addonId)) return null

  const installedFile = raw.installedFile
  if (!isRecord(installedFile)) return null

  const fileId = installedFile.id
  if (typeof fileId !== 'number' || !Number.isFinite(fileId)) return null

  const fileNameOnDisk = installedFile.fileNameOnDisk
  if (typeof fileNameOnDisk !== 'string') return null

  const rawDisplayName = typeof installedFile.displayName === 'string' ? installedFile.displayName.trim() : ''
  const name = rawDisplayName !== '' ? rawDisplayName : stemOfDiskPath(fileNameOnDisk)
  if (name === '') return null

  const rawFileDate = installedFile.fileDate
  if (typeof rawFileDate !== 'string') return null
  const parsedDateMs = Date.parse(rawFileDate)
  if (Number.isNaN(parsedDateMs)) return null

  const moduleNames: string[] = []
  if (Array.isArray(installedFile.modules)) {
    for (const mod of installedFile.modules) {
      if (isRecord(mod) && typeof mod.name === 'string') {
        moduleNames.push(mod.name)
      }
    }
  }

  return {
    addonId,
    fileId,
    name,
    fileNameOnDisk,
    fileDate: new Date(parsedDateMs).toISOString(),
    moduleNames
  }
}

async function readBoundedText(
  filePath: string,
  maxBytes: number
): Promise<{ status: 'ok'; text: string } | { status: 'not-found' } | { status: 'unreadable'; detail: string }> {
  let handle
  try {
    handle = await openForRead(filePath)
  } catch (err) {
    const code = errorCode(err)
    if (code === 'ENOENT' || code === 'ENOTDIR') {
      return { status: 'not-found' }
    }
    return { status: 'unreadable', detail: formatError(err) }
  }

  try {
    if (!handle.identity?.isFile) {
      return { status: 'unreadable', detail: 'CurseForge instance path is not a file' }
    }
    if (handle.size > maxBytes) {
      return { status: 'unreadable', detail: `CurseForge instance file is ${handle.size} bytes (limit is 16 MB)` }
    }
    const chunks: Buffer[] = []
    let offset = 0
    let nextChunkSize = Math.min(Math.max(handle.size, 4096), maxBytes + 1)
    while (offset <= maxBytes) {
      const want = Math.min(nextChunkSize, maxBytes + 1 - offset)
      const buf = Buffer.allocUnsafe(want)
      const bytesRead = await handle.read(buf, offset, want)
      if (bytesRead === 0) break
      offset += bytesRead
      if (offset > maxBytes) {
        return { status: 'unreadable', detail: 'CurseForge instance file exceeds 16 MB limit' }
      }
      chunks.push(bytesRead === want ? buf : buf.subarray(0, bytesRead))
      nextChunkSize = 64 * 1024
    }
    const raw = chunks.length === 1 ? chunks[0]! : Buffer.concat(chunks, offset)
    return { status: 'ok', text: raw.toString('utf8') }
  } catch (err) {
    const code = errorCode(err)
    if (code === 'ENOENT' || code === 'ENOTDIR') {
      return { status: 'not-found' }
    }
    return { status: 'unreadable', detail: formatError(err) }
  } finally {
    await handle.close()
  }
}

export async function readCurseForge(instanceFile: string | null): Promise<CurseForgeRead> {
  if (instanceFile === null || instanceFile.trim() === '') {
    return { status: 'not-found' }
  }

  const read = await readBoundedText(instanceFile, MAX_CURSEFORGE_BYTES)
  if (read.status !== 'ok') {
    return read
  }

  const cleanText = read.text.startsWith('\uFEFF') ? read.text.slice(1) : read.text
  let parsed: unknown
  try {
    parsed = JSON.parse(cleanText)
  } catch (err) {
    return { status: 'unreadable', detail: `Invalid JSON: ${formatError(err)}` }
  }

  if (!Array.isArray(parsed)) {
    return { status: 'unreadable', detail: 'Expected top-level JSON array in AddonGameInstance.json' }
  }

  let simsInstance: Record<string, unknown> | null = null
  for (const item of parsed) {
    if (!isRecord(item)) continue
    if (item.gameID === SIMS4_CURSEFORGE_GAME_ID) {
      simsInstance = item
      break
    }
  }

  if (simsInstance === null) {
    return { status: 'not-found' }
  }

  const rawAddons = simsInstance.installedAddons
  if (!Array.isArray(rawAddons)) {
    return { status: 'unreadable', detail: 'Sims 4 instance installedAddons is not an array' }
  }

  const addons: CurseForgeAddon[] = []
  for (const rawAddon of rawAddons) {
    const parsedAddon = parseAddon(rawAddon)
    if (parsedAddon !== null) {
      addons.push(parsedAddon)
    }
  }

  return { status: 'found', file: instanceFile, addons }
}

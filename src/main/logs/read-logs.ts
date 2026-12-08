import { lstat, readdir, realpath } from 'node:fs/promises'
import { join, resolve, sep } from 'node:path'
import type { IsoTime, LogReport } from '../../shared/model.ts'
import { openForRead } from '../fs-read.ts'
import { parseBetterExceptions } from './better-exceptions.ts'
import { parseGameLog } from './game-log.ts'
import { parseMccc } from './mccc.ts'

export const MAX_LOG_BYTES = 8 * 1024 * 1024
export const MAX_LOG_FILES = 64
export const MAX_TOTAL_LOG_BYTES = 32 * 1024 * 1024
const MAX_MCCC_SUBFOLDER_DEPTH = 2
const MAX_DISCOVERED_LOG_CANDIDATES = 1000
const MAX_MCCC_SUBDIRS = 2000

type LogParserKind = 'game' | 'betterExceptions' | 'mccc'

interface DiscoveredLog {
  fullPath: string
  relFile: string
  parser: LogParserKind
}

interface VerifiedLog extends DiscoveredLog {
  realPath: string
  dev: bigint
  ino: bigint
  mtimeMs: number
  fileModifiedAt: IsoTime
}

function normalizePathKey(filePath: string): string {
  const resolved = resolve(filePath)
  return process.platform === 'win32' ? resolved.toLowerCase() : resolved
}

export function isInsideLogRoot(targetPath: string, rootPath: string): boolean {
  const normTarget = normalizePathKey(targetPath)
  const normRoot = normalizePathKey(rootPath).replace(/[\\/]+$/, '')
  return normTarget === normRoot || normTarget.startsWith(normRoot + sep)
}

/** True for archived Better Exceptions reports (`BE-ExceptionReport-OLD.html` and any `*-OLD.html` / `*_OLD.html`). */
export function isArchivedBetterExceptionsFile(name: string): boolean {
  const normalized = name.replaceAll('\\', '/')
  const base = normalized.slice(normalized.lastIndexOf('/') + 1).toLowerCase()
  return base.startsWith('be-exceptionreport') && (base.endsWith('-old.html') || base.endsWith('_old.html'))
}

function classifyTopLevelFile(name: string): LogParserKind | null {
  const lower = name.toLowerCase()
  if (lower.endsWith('.txt')) {
    if (
      lower.startsWith('lastexception') ||
      lower.startsWith('lastuiexception') ||
      lower.startsWith('lastcrash')
    ) {
      return 'game'
    }
    return null
  }
  if (lower.endsWith('.html') && lower.startsWith('be-exceptionreport')) {
    if (isArchivedBetterExceptionsFile(lower)) return null
    return 'betterExceptions'
  }
  return null
}

async function collectMcccLogs(
  dir: string,
  relPrefix: string,
  depth: number,
  realRoot: string,
  visitedDirs: Set<string>,
  out: DiscoveredLog[]
): Promise<void> {
  if (out.length >= MAX_DISCOVERED_LOG_CANDIDATES || visitedDirs.size >= MAX_MCCC_SUBDIRS) return

  let realDir: string
  try {
    realDir = await realpath(dir)
  } catch {
    return
  }
  if (!isInsideLogRoot(realDir, realRoot)) return
  const dirKey = normalizePathKey(realDir)
  if (visitedDirs.has(dirKey)) return
  visitedDirs.add(dirKey)

  let entries
  try {
    entries = await readdir(dir, { withFileTypes: true })
  } catch {
    return
  }

  for (const entry of entries) {
    if (out.length >= MAX_DISCOVERED_LOG_CANDIDATES) return
    const fullPath = join(dir, entry.name)
    const relPath = `${relPrefix}/${entry.name}`
    if (entry.isDirectory()) {
      if (depth < MAX_MCCC_SUBFOLDER_DEPTH) {
        await collectMcccLogs(fullPath, relPath, depth + 1, realRoot, visitedDirs, out)
      }
      continue
    }
    if (entry.isFile() && entry.name.toLowerCase() === 'mc_lastexception.html') {
      out.push({ fullPath, relFile: relPath, parser: 'mccc' })
    }
  }
}

async function verifyLogCandidate(item: DiscoveredLog, realRoot: string): Promise<VerifiedLog | null> {
  let info
  let linfo
  try {
    ;[info, linfo] = await Promise.all([lstat(item.fullPath), lstat(item.fullPath, { bigint: true })])
    if (!info.isFile() || !linfo.isFile()) return null
  } catch {
    return null
  }

  let realPath: string
  try {
    realPath = await realpath(item.fullPath)
  } catch {
    return null
  }
  if (!isInsideLogRoot(realPath, realRoot)) return null

  const mtimeMs = info.mtime.getTime()
  const fileModifiedAt = Number.isNaN(mtimeMs) ? new Date(0).toISOString() : info.mtime.toISOString()
  return {
    ...item,
    realPath,
    dev: linfo.dev,
    ino: linfo.ino,
    mtimeMs: Number.isNaN(mtimeMs) ? 0 : mtimeMs,
    fileModifiedAt
  }
}

async function readBoundedText(
  item: VerifiedLog,
  maxBytes: number
): Promise<{ text: string; fileModifiedAt: IsoTime; truncated: boolean; bytesRead: number } | null> {
  if (maxBytes <= 0) return null

  let handle
  try {
    handle = await openForRead(item.realPath)
  } catch {
    return null
  }

  try {
    if (!handle.identity?.isFile || handle.identity.dev !== item.dev || handle.identity.ino !== item.ino) {
      return null
    }
    const cap = Math.min(MAX_LOG_BYTES, maxBytes)
    const truncated = handle.size > cap
    const toRead = Math.min(handle.size, cap)

    if (toRead === 0) {
      return { text: '', fileModifiedAt: item.fileModifiedAt, truncated: false, bytesRead: 0 }
    }

    const buffer = Buffer.allocUnsafe(toRead)
    const bytesRead = await handle.read(buffer, 0, toRead)
    const text = buffer.subarray(0, bytesRead).toString('utf8')
    return { text, fileModifiedAt: item.fileModifiedAt, truncated, bytesRead }
  } catch {
    return null
  } finally {
    try {
      await handle.close()
    } catch {
      // Ignore close errors on read-only handles.
    }
  }
}

function parseDiscovered(
  parser: LogParserKind,
  text: string,
  relFile: string,
  fileModifiedAt: IsoTime,
  truncated: boolean
): LogReport[] {
  let reports: LogReport[]
  if (parser === 'game') {
    reports = parseGameLog(text, relFile, fileModifiedAt)
  } else if (parser === 'betterExceptions') {
    reports = parseBetterExceptions(text, relFile, fileModifiedAt)
  } else {
    reports = parseMccc(text, relFile, fileModifiedAt)
  }

  if (!truncated) return reports
  return reports.map((report) => ({ ...report, completeness: 'cut-off' }))
}

export async function readLogs(input: { folderPath: string }): Promise<LogReport[]> {
  let realRoot: string
  let topEntries
  try {
    realRoot = await realpath(input.folderPath)
    topEntries = await readdir(input.folderPath, { withFileTypes: true })
  } catch {
    return []
  }

  const discovered: DiscoveredLog[] = []
  let modsEntryName: string | null = null

  for (const entry of topEntries) {
    if (entry.isDirectory()) {
      if (entry.name.toLowerCase() === 'mods') {
        modsEntryName = entry.name
      }
      continue
    }
    if (!entry.isFile()) continue
    if (discovered.length >= MAX_DISCOVERED_LOG_CANDIDATES) continue

    const parser = classifyTopLevelFile(entry.name)
    if (parser !== null) {
      discovered.push({
        fullPath: join(input.folderPath, entry.name),
        relFile: entry.name,
        parser
      })
    }
  }

  if (modsEntryName !== null && discovered.length < MAX_DISCOVERED_LOG_CANDIDATES) {
    const visitedDirs = new Set<string>()
    await collectMcccLogs(join(input.folderPath, modsEntryName), modsEntryName, 0, realRoot, visitedDirs, discovered)
  }

  const verified: VerifiedLog[] = []
  for (const item of discovered) {
    const ok = await verifyLogCandidate(item, realRoot)
    if (ok) verified.push(ok)
  }

  verified.sort((a, b) => {
    const timeDiff = b.mtimeMs - a.mtimeMs
    if (timeDiff !== 0) return timeDiff
    if (a.relFile < b.relFile) return -1
    if (a.relFile > b.relFile) return 1
    return 0
  })

  const selected = verified.slice(0, MAX_LOG_FILES)
  const allReports: LogReport[] = []
  let totalBytesRead = 0
  for (const item of selected) {
    const remaining = MAX_TOTAL_LOG_BYTES - totalBytesRead
    if (remaining <= 0) break
    const read = await readBoundedText(item, remaining)
    if (!read) continue
    totalBytesRead += read.bytesRead
    allReports.push(...parseDiscovered(item.parser, read.text, item.relFile, read.fileModifiedAt, read.truncated))
  }

  allReports.sort((a, b) => {
    const timeDiff = Date.parse(b.fileModifiedAt) - Date.parse(a.fileModifiedAt)
    if (timeDiff !== 0) return timeDiff
    if (a.file < b.file) return -1
    if (a.file > b.file) return 1
    return 0
  })

  return allReports
}

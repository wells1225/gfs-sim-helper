import { lstat, realpath } from 'node:fs/promises'
import { join } from 'node:path'
import { CORE_CAPS } from '../../shared/corebundle.ts'
import type { LogReport } from '../../shared/model.ts'
import { openForRead } from '../fs-read.ts'
import { decodeEntities, stripHtmlTags } from './decode.ts'
import { isInsideLogRoot, MAX_LOG_BYTES } from './read-logs.ts'

function isSafeReportPath(relFile: string): boolean {
  if (!relFile || relFile.startsWith('/') || relFile.startsWith('\\') || relFile.includes(':')) {
    return false
  }
  const parts = relFile.replaceAll('\\', '/').split('/')
  return parts.length > 0 && parts.every((part) => part !== '' && part !== '.' && part !== '..')
}

/**
 * Re-reads a log file on demand and returns its decoded plain text, cut to CORE_CAPS.maxClueTextChars.
 * Returns null when the file is gone, is a link/escapes folderPath, is larger than MAX_LOG_BYTES, or its mtime no longer equals report.fileModifiedAt.
 * Raw text never enters Scan, because it can hold her Windows user name and Scan goes into reports.
 */
export async function readClueText(folderPath: string, report: LogReport): Promise<string | null> {
  if (!folderPath || !isSafeReportPath(report.file)) return null

  let realRoot: string
  try {
    realRoot = await realpath(folderPath)
  } catch {
    return null
  }

  const fullPath = join(folderPath, ...report.file.replaceAll('\\', '/').split('/'))
  let info
  let linfo
  try {
    ;[info, linfo] = await Promise.all([lstat(fullPath), lstat(fullPath, { bigint: true })])
    if (!info.isFile() || !linfo.isFile() || linfo.size > BigInt(MAX_LOG_BYTES)) return null
  } catch {
    return null
  }

  let realFile: string
  try {
    realFile = await realpath(fullPath)
  } catch {
    return null
  }
  if (!isInsideLogRoot(realFile, realRoot)) return null

  const mtimeMs = info.mtime.getTime()
  const fileModifiedAt = Number.isNaN(mtimeMs) ? new Date(0).toISOString() : info.mtime.toISOString()
  if (fileModifiedAt !== report.fileModifiedAt) return null

  let handle
  try {
    handle = await openForRead(realFile)
  } catch {
    return null
  }

  let rawText: string
  try {
    if (!handle.identity?.isFile || handle.identity.dev !== linfo.dev || handle.identity.ino !== linfo.ino) {
      return null
    }
    if (handle.size > MAX_LOG_BYTES) return null
    if (handle.size === 0) return ''
    const buffer = Buffer.allocUnsafe(handle.size)
    const bytesRead = await handle.read(buffer, 0, handle.size)
    rawText = buffer.subarray(0, bytesRead).toString('utf8')
  } catch {
    return null
  } finally {
    try {
      await handle.close()
    } catch {
      // Ignore close errors on read-only handles.
    }
  }

  const isHtml =
    report.kind === 'betterExceptions' ||
    report.kind === 'mccc' ||
    report.file.toLowerCase().endsWith('.html')
  let decoded = isHtml ? decodeEntities(stripHtmlTags(rawText)) : decodeEntities(rawText)
  if (report.kind === 'betterExceptions') {
    // Better Exceptions nests XML-escaped <desyncdata> inside HTML-escaped beRawLEData.
    decoded = decodeEntities(decoded)
  }

  return decoded.length > CORE_CAPS.maxClueTextChars
    ? decoded.slice(0, CORE_CAPS.maxClueTextChars)
    : decoded
}

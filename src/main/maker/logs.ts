// Finds the game's exception log that a Mod Maker mod most likely caused, and reads its traceback for
// "Fix this mod" (docs/plan/v0.4.0-mod-maker.md). Read-only: it lists folders, resolves real paths and
// reads one bounded slice of a file through openForRead. Every line it returns has been scrubbed.

import { lstat, readdir, realpath } from 'node:fs/promises'
import { join, relative } from 'node:path'
import type { IsoTime, LogReport } from '../../shared/model.ts'
import { safeSlice } from '../assist/index.ts'
import { openForRead } from '../fs-read.ts'
import { decodeEntities, stripHtmlTags } from '../logs/decode.ts'
import { LINE_OMITTED, MAX_SCRUB_LINE_CHARS, redactMakerText, redactTracebackLine } from './prompt.ts'

export const MAX_TRACEBACK_READ_BYTES = 512 * 1024
export const MAX_TRACEBACK_LINES = 120
export const MAX_TRACEBACK_CHARS = 8_000
const SUMMARY_CHARS_AT_MOST = 300
const REL_PATH_CHARS_AT_MOST = 400
const ENTITY_PASSES_AT_MOST = 4
const MCCC_SUBFOLDER_DEPTH_AT_MOST = 2
const EARLIER_CUT = '(earlier lines cut)'
const NO_SUMMARY = 'The game logged an exception.'

export interface MakerLogMatch {
  logFile: string
  fileModifiedAt: string
  redactedTraceback: string
  summary: string
}

export interface MakerLogProject {
  slug: string
  installedFolder: string | null
  files: readonly { name: string }[]
}

export interface FindExceptionLogInput {
  simsFolderPath: string
  scanLogs?: readonly LogReport[] | null
  project: MakerLogProject
  requestedLogFile?: string
  redact: (text: string) => string
  userNames?: readonly string[]
}

// The exception logs read-logs.ts finds, minus lastCrash (a crash log holds no Python traceback).
const TOP_LEVEL_LOG = /^(?:lastexception[^/]*\.txt|lastuiexception[^/]*\.txt|be-exceptionreport[^/]*\.html)$/i
const MCCC_LOG = /^mods\/(?:[^/]+\/){0,2}mc_lastexception\.html$/i
const BAD_SEGMENT = /^(?:\.{1,2}|saves|tray)$/i
const BAD_CHARS = /[\u0000-\u001f\u007f:*?"<>|]/

interface Candidate {
  relFile: string
  modifiedAt: IsoTime
  /** What the scan read from this log, and the file's date then: it counts only while the file still has that date. */
  scanHint: { modifiedAt: IsoTime; reportText: string } | null
}

interface ReadLog {
  relFile: string
  fileModifiedAt: IsoTime
  text: string
}

/** A log path relative to the Sims folder in forward slashes, or null when it is not one of the exception logs. */
function safeRelative(relFile: string): string | null {
  if (typeof relFile !== 'string' || relFile === '' || relFile.length > REL_PATH_CHARS_AT_MOST) return null
  const normalized = relFile.replace(/\\/g, '/')
  if (normalized.startsWith('/') || BAD_CHARS.test(normalized)) return null
  const segments = normalized.split('/')
  if (segments.some((segment) => segment === '' || BAD_SEGMENT.test(segment) || segment.trim() !== segment)) return null
  return TOP_LEVEL_LOG.test(normalized) || MCCC_LOG.test(normalized) ? normalized : null
}

interface VerifiedLogTarget {
  real: string
  dev: bigint
  ino: bigint
  mtimeMs: bigint
}

/**
 * Verifies every path segment from rootReal down to relFile with lstat (refusing any symlink or
 * hard-link alias), then confirms realpath still resolves to a valid exception log strictly inside
 * rootReal and outside Saves/Tray.
 */
async function resolveInside(rootReal: string, relFile: string): Promise<VerifiedLogTarget | null> {
  const segments = relFile.split('/')
  let current = rootReal
  let leafDev = 0n
  let leafIno = 0n
  let leafMtimeMs = 0n

  for (let i = 0; i < segments.length; i += 1) {
    current = join(current, segments[i]!)
    let info
    try {
      info = await lstat(current, { bigint: true })
    } catch {
      return null
    }
    if (info.isSymbolicLink()) return null
    const isLast = i === segments.length - 1
    if (!isLast) {
      if (!info.isDirectory()) return null
    } else {
      if (!info.isFile()) return null
      if (info.nlink !== 1n || info.ino === 0n) return null
      leafDev = info.dev
      leafIno = info.ino
      leafMtimeMs = info.mtimeMs
    }
  }

  let real: string
  try {
    real = await realpath(current)
  } catch {
    return null
  }
  const back = relative(rootReal, real)
  if (back === '') return null
  const normalizedBack = back.replace(/\\/g, '/')
  const parts = normalizedBack.split('/')
  if (parts[0] === '..' || /^[A-Za-z]:/.test(normalizedBack) || normalizedBack.startsWith('/')) return null
  if (parts.some((part) => part === '' || BAD_SEGMENT.test(part))) return null
  if (safeRelative(normalizedBack) === null) return null
  return { real, dev: leafDev, ino: leafIno, mtimeMs: leafMtimeMs }
}

/** One bounded slice of the log: the whole file, or its newest end when it is larger than the cap. */
async function readLog(rootReal: string, relFile: string): Promise<ReadLog | null> {
  const target = await resolveInside(rootReal, relFile)
  if (target === null) return null
  let handle
  try {
    handle = await openForRead(target.real)
    const identity = handle.identity
    if (!identity || !identity.isFile || identity.ino === 0n || identity.dev !== target.dev || identity.ino !== target.ino) {
      return null
    }
    const toRead = Math.min(handle.size, MAX_TRACEBACK_READ_BYTES)
    const start = handle.size - toRead
    const buffer = Buffer.alloc(toRead)
    const bytesRead = toRead === 0 ? 0 : await handle.read(buffer, start, toRead)
    let text = buffer.subarray(0, bytesRead).toString('utf8')
    if (start > 0) {
      const firstBreak = text.search(/\r?\n|\r/)
      text = firstBreak === -1 ? '' : text.slice(firstBreak + 1)
    }
    const mtime = new Date(Number(target.mtimeMs))
    const fileModifiedAt = Number.isNaN(mtime.getTime()) ? new Date(0).toISOString() : mtime.toISOString()
    return { relFile, fileModifiedAt, text }
  } catch {
    return null
  } finally {
    try {
      await handle?.close()
    } catch {
      // A read-only handle that fails to close changes nothing.
    }
  }
}

/** Entities decoded until nothing changes: BE reports are encoded twice, and &#92; would hide a backslash. */
function decodeFully(text: string): string {
  let current = text
  for (let pass = 0; pass < ENTITY_PASSES_AT_MOST; pass += 1) {
    const next = decodeEntities(current)
    if (next === current) break
    current = next
  }
  return current
}

function identifiers(project: MakerLogProject): string[] {
  const ids = new Set<string>()
  const slug = project.slug.trim().toLowerCase()
  if (slug.length >= 2) {
    ids.add(slug)
    ids.add(`sims_helper_${slug}`)
  }
  for (const file of project.files) {
    const stem = file.name
      .replace(/\\/g, '/')
      .split('/')
      .pop()!
      .toLowerCase()
      .replace(/\.(?:ts4script|package)$/, '')
      .trim()
    if (stem.length >= 3) ids.add(stem)
  }
  if (project.installedFolder !== null) {
    const folder = project.installedFolder.replace(/\\/g, '/').replace(/\/+$/, '').split('/').pop()!.toLowerCase().trim()
    if (folder.length >= 3) ids.add(folder)
  }
  return [...ids]
}

function mentions(text: string, ids: readonly string[]): boolean {
  if (ids.length === 0 || text === '') return false
  const haystack = text.replace(/\\/g, '/').toLowerCase()
  return ids.some((id) => {
    let from = haystack.indexOf(id)
    while (from !== -1) {
      const before = haystack[from - 1]
      const after = haystack[from + id.length]
      if ((before === undefined || !/[a-z0-9_]/.test(before)) && (after === undefined || !/[a-z0-9_]/.test(after))) {
        return true
      }
      from = haystack.indexOf(id, from + 1)
    }
    return false
  })
}

function rawLeBlock(html: string): string | null {
  const open = /<div\b[^<>]*\bid\s*=\s*["']beRawLEData["'][^<>]*>/i.exec(html)
  if (!open) return null
  const from = open.index + open[0].length
  const close = /<\/div\s*>/i.exec(html.slice(from))
  return close ? html.slice(from, from + close.index) : html.slice(from)
}

function desyncBlocks(xml: string): string[] {
  const blocks: string[] = []
  const open = /<desyncdata>/gi
  // Searched in the text itself: a lowered copy can be longer (İ lowers to two units), and its offsets would drift.
  const close = /<\/desyncdata>/gi
  for (let match = open.exec(xml); match !== null; match = open.exec(xml)) {
    const from = match.index + match[0].length
    close.lastIndex = from
    const closeAt = close.exec(xml)?.index ?? -1
    blocks.push(xml.slice(from, closeAt === -1 ? xml.length : closeAt))
    if (closeAt === -1) break
    open.lastIndex = closeAt
  }
  return blocks
}

/** From the last "Traceback" line to the end, or the whole text when it has none. */
function fromTraceback(plain: string): string {
  const at = plain.lastIndexOf('Traceback (most recent call last)')
  return at === -1 ? plain : plain.slice(at)
}

/** The exception text of one log, decoded and still unscrubbed: never returned as it is. */
function exceptionText(read: ReadLog, ids: readonly string[]): string {
  const lower = read.relFile.toLowerCase()
  const name = lower.split('/').pop()!
  if (name === 'mc_lastexception.html') {
    return fromTraceback(decodeFully(stripHtmlTags(read.text)))
  }
  const xml = name.startsWith('be-exceptionreport') ? decodeFully(rawLeBlock(read.text) ?? '') : read.text
  const blocks = desyncBlocks(xml).map((block) => decodeFully(block))
  if (blocks.length === 0) {
    return fromTraceback(decodeFully(stripHtmlTags(name.endsWith('.html') ? read.text : xml)))
  }
  const named = blocks.filter((block) => mentions(block, ids))
  return (named.length > 0 ? named : blocks)[named.length > 0 ? named.length - 1 : blocks.length - 1]!
}

function scrubbedTraceback(raw: string, redact: (text: string) => string, userNames: readonly string[]): string {
  const all = decodeFully(raw).split(/\r\n|\r|\n/)
  let start = 0
  let end = all.length
  while (start < end && all[start]!.trim() === '') start += 1
  while (end > start && all[end - 1]!.trim() === '') end -= 1
  const lines = all.slice(start, end)
  const cutLines = lines.length > MAX_TRACEBACK_LINES
  const kept = cutLines ? lines.slice(-MAX_TRACEBACK_LINES) : lines
  const scrubbed = kept
    .map((line) => (line.length > MAX_SCRUB_LINE_CHARS ? LINE_OMITTED : redactTracebackLine(line, redact, userNames)))
    .filter((line) => line !== '')

  // The innermost frames and the error are at the end, so the end is what stays.
  const out: string[] = []
  let length = 0
  let cutChars = false
  for (let i = scrubbed.length - 1; i >= 0; i -= 1) {
    const line = scrubbed[i]!
    const next = length + line.length + 1
    if (next > MAX_TRACEBACK_CHARS - EARLIER_CUT.length - 1) {
      if (out.length === 0) out.unshift(safeSlice(line, MAX_TRACEBACK_CHARS - EARLIER_CUT.length - 1))
      cutChars = true
      break
    }
    out.unshift(line)
    length = next
  }
  if (cutLines || cutChars) out.unshift(EARLIER_CUT)
  return out.join('\n')
}

const ERROR_LINE = /^\s*[A-Za-z_][A-Za-z0-9_.]*(?:Error|Exception|Warning|Exit|Interrupt)\b/

function summaryOf(raw: string, redact: (text: string) => string, userNames: readonly string[]): string {
  const lines = decodeFully(raw)
    .split(/\r\n|\r|\n/)
    .filter((line) => line.length <= MAX_SCRUB_LINE_CHARS)
    .map((line) => line.trim())
    .filter((line) => line !== '')
  let pick: string | undefined
  for (let i = lines.length - 1; i >= 0 && pick === undefined; i -= 1) {
    if (ERROR_LINE.test(lines[i]!)) pick = lines[i]
  }
  pick ??= lines.find((line) => !line.startsWith('Traceback'))
  const clean = pick === undefined ? '' : redactMakerText(pick, redact, userNames).replace(/\n/g, ' ').trim()
  if (clean === '') return NO_SUMMARY
  return clean.length <= SUMMARY_CHARS_AT_MOST ? clean : `${safeSlice(clean, SUMMARY_CHARS_AT_MOST - 3)}...`
}

function newestFirst(candidates: Candidate[]): Candidate[] {
  return candidates.sort((a, b) => {
    const diff = Date.parse(b.modifiedAt) - Date.parse(a.modifiedAt)
    if (diff !== 0 && !Number.isNaN(diff)) return diff
    return a.relFile < b.relFile ? -1 : a.relFile > b.relFile ? 1 : 0
  })
}

/** What the scan read from each log, and the file's date then: the newest date it saw for that file. */
function fromScan(scanLogs: readonly LogReport[]): Map<string, { modifiedMs: number; text: string }> {
  const byFile = new Map<string, { modifiedMs: number; text: string }>()
  for (const report of scanLogs) {
    if (report.kind === 'crash') continue
    const relFile = safeRelative(report.file)
    if (relFile === null) continue
    const modifiedMs = Date.parse(report.fileModifiedAt)
    if (!Number.isFinite(modifiedMs)) continue
    const text = [...report.modHints, ...report.frames.map((frame) => frame.path), report.message ?? ''].join('\n')
    const key = relFile.toLowerCase()
    const known = byFile.get(key)
    if (known === undefined || modifiedMs > known.modifiedMs) byFile.set(key, { modifiedMs, text })
    else if (modifiedMs === known.modifiedMs) known.text = `${known.text}\n${text}`
  }
  return byFile
}

// The scan dates a log from a rounded stat and this file from a truncated one, so one file can differ by 1 ms.
const SAME_FILE_DATE_MS = 1

function sameModifiedAt(a: IsoTime, b: IsoTime): boolean {
  const diff = Math.abs(Date.parse(a) - Date.parse(b))
  return Number.isFinite(diff) && diff <= SAME_FILE_DATE_MS
}

async function modifiedAt(path: string): Promise<IsoTime | null> {
  try {
    const info = await lstat(path, { bigint: true })
    if (info.isSymbolicLink() || !info.isFile() || info.nlink !== 1n || info.ino === 0n) return null
    const mtime = new Date(Number(info.mtimeMs))
    return Number.isNaN(mtime.getTime()) ? new Date(0).toISOString() : mtime.toISOString()
  } catch {
    return null
  }
}

async function collectMccc(dir: string, relPrefix: string, depth: number, out: Candidate[]): Promise<void> {
  let entries
  try {
    entries = await readdir(dir, { withFileTypes: true })
  } catch {
    return
  }
  for (const entry of entries) {
    if (entry.isSymbolicLink()) continue
    const relFile = `${relPrefix}/${entry.name}`
    if (entry.isDirectory()) {
      if (depth < MCCC_SUBFOLDER_DEPTH_AT_MOST) await collectMccc(join(dir, entry.name), relFile, depth + 1, out)
      continue
    }
    if (entry.name.toLowerCase() !== 'mc_lastexception.html' || safeRelative(relFile) === null) continue
    const at = await modifiedAt(join(dir, entry.name))
    if (at !== null) out.push({ relFile, modifiedAt: at, scanHint: null })
  }
}

/** The same top-level and MCCC rules as logs/read-logs.ts, without lastCrash. */
async function fromDisk(rootReal: string): Promise<Candidate[]> {
  let entries
  try {
    entries = await readdir(rootReal, { withFileTypes: true })
  } catch {
    return []
  }
  const out: Candidate[] = []
  let modsName: string | null = null
  for (const entry of entries) {
    if (entry.isSymbolicLink()) continue
    if (entry.isDirectory()) {
      if (entry.name.toLowerCase() === 'mods') modsName = entry.name
      continue
    }
    if (!TOP_LEVEL_LOG.test(entry.name)) continue
    const at = await modifiedAt(join(rootReal, entry.name))
    if (at !== null) out.push({ relFile: entry.name, modifiedAt: at, scanHint: null })
  }
  if (modsName !== null) await collectMccc(join(rootReal, modsName), modsName, 0, out)
  return out
}

/**
 * The exception log to send with "Fix this mod": the one she picked, else the newest that names the mod
 * (its slug, its package, its file names or its folder), else the newest exception log there is, since a
 * broken tuning file can break a game call without its name in the traceback. Null when there is none.
 */
export async function findRelevantExceptionLog(input: FindExceptionLogInput): Promise<MakerLogMatch | null> {
  const userNames = input.userNames ?? []
  let rootReal: string
  try {
    rootReal = await realpath(input.simsFolderPath)
  } catch {
    return null
  }
  const ids = identifiers(input.project)

  const finish = (read: ReadLog, raw: string): MakerLogMatch => ({
    logFile: read.relFile,
    fileModifiedAt: read.fileModifiedAt,
    redactedTraceback: scrubbedTraceback(raw, input.redact, userNames),
    summary: summaryOf(raw, input.redact, userNames)
  })

  if (input.requestedLogFile !== undefined) {
    const relFile = safeRelative(input.requestedLogFile)
    if (relFile === null) return null
    const read = await readLog(rootReal, relFile)
    if (read === null) return null
    return finish(read, exceptionText(read, ids))
  }

  const scanHints = input.scanLogs ? fromScan(input.scanLogs) : null
  const onDisk = await fromDisk(rootReal)
  if (scanHints !== null) {
    for (const candidate of onDisk) {
      const hint = scanHints.get(candidate.relFile.toLowerCase())
      if (hint !== undefined) candidate.scanHint = { modifiedAt: new Date(hint.modifiedMs).toISOString(), reportText: hint.text }
    }
  }
  const candidates = newestFirst(onDisk)

  let newest: { read: ReadLog; raw: string } | null = null
  for (const candidate of candidates) {
    const read = await readLog(rootReal, candidate.relFile)
    if (read === null) continue
    const raw = exceptionText(read, ids)
    // A hint is only for the file as the scan read it, judged by the date read with the file: one the game has
    // written again since, even after the folder was listed, says nothing now.
    const hint = candidate.scanHint
    const hinted = hint !== null && sameModifiedAt(hint.modifiedAt, read.fileModifiedAt) && mentions(hint.reportText, ids)
    if (hinted || mentions(raw, ids)) return finish(read, raw)
    newest ??= { read, raw }
  }
  return newest === null ? null : finish(newest.read, newest.raw)
}

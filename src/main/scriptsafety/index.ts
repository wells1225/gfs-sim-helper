import { Unzip, UnzipInflate, UnzipPassThrough, unzipSync } from 'fflate'
import { join } from 'node:path'
import {
  CORE_CAPS,
  SCRIPT_SAFETY_READY,
  type RiskyScript,
  type ScriptIndicatorId,
  type ScriptSafetyReport,
  type ScriptWatchNote
} from '../../shared/corebundle.ts'
import type { Inventory, ModFile } from '../../shared/model.ts'
import { openForRead, type ReadOnlyFile } from '../fs-read.ts'
import {
  KNOWN_BAD,
  MAX_WATCH_TOKENS,
  scanEntryBytes,
  scanEntryName,
  type KnownBadEntry
} from './indicators.ts'

export interface CheckScriptsInput {
  folderPath: string
  inventory: Inventory
}

export interface ScriptSafetyCaps {
  maxScriptBytes: number
  maxScriptEntries: number
  maxEntryBytes: number
  maxInflatedPerFile: number
  maxInflatedPerScan: number
  maxScriptPassMs: number
}

export interface CheckScriptsOptions {
  enabled?: boolean
  now?: () => number
  caps?: Partial<ScriptSafetyCaps>
  knownBad?: readonly KnownBadEntry[]
}

const CENTRAL_ENTRY_MIN_BYTES = 46
const MAX_ENTRY_NAME_CHARS = 120
// Feeding 4 KB slices to fflate's streaming Unzip bounds worst-case single-chunk deflate expansion
// (~1032x theoretical max) to ~4.1 MB even if a zip bomb lies about originalSize in its header.
const STREAM_CHUNK_BYTES = 4096
const MAX_CACHE_ENTRIES = 2_000

interface CachedVerdict {
  risky: RiskyScript | null
  watch: ScriptWatchNote | null
  skipped: boolean
}

const sessionCache = new Map<string, CachedVerdict>()
const lastRiskyByFolder = new Map<string, readonly RiskyScript[]>()
const MAX_FOLDER_RISKY_ENTRIES = 16

function normalizeFolderKey(folderPath: string): string {
  return folderPath.replaceAll('\\', '/').replace(/\/+$/, '').toLowerCase()
}

export function clearScriptSafetyCache(): void {
  sessionCache.clear()
  lastRiskyByFolder.clear()
}

export function rememberRiskyForFolder(folderPath: string, risky: readonly RiskyScript[]): void {
  const key = normalizeFolderKey(folderPath)
  if (risky.length === 0) {
    lastRiskyByFolder.delete(key)
    return
  }
  if (lastRiskyByFolder.size >= MAX_FOLDER_RISKY_ENTRIES && !lastRiskyByFolder.has(key)) {
    const oldest = lastRiskyByFolder.keys().next().value
    if (oldest !== undefined) lastRiskyByFolder.delete(oldest)
  }
  lastRiskyByFolder.set(key, [...risky])
}

export function getLastRiskyForFolder(folderPath: string): readonly RiskyScript[] {
  return lastRiskyByFolder.get(normalizeFolderKey(folderPath)) ?? []
}

function cacheKeyOf(folderPath: string, file: ModFile): string {
  return `${folderPath}\0${file.relPath}\0${file.bytes}\0${file.modifiedAt}`
}

function rememberVerdict(key: string, verdict: CachedVerdict): void {
  if (sessionCache.size >= MAX_CACHE_ENTRIES) {
    const oldest = sessionCache.keys().next().value
    if (oldest !== undefined) sessionCache.delete(oldest)
  }
  sessionCache.set(key, verdict)
}

function defaultCaps(overrides?: Partial<ScriptSafetyCaps>): ScriptSafetyCaps {
  return {
    maxScriptBytes: overrides?.maxScriptBytes ?? CORE_CAPS.maxScriptBytes,
    maxScriptEntries: overrides?.maxScriptEntries ?? CORE_CAPS.maxScriptEntries,
    maxEntryBytes: overrides?.maxEntryBytes ?? CORE_CAPS.maxEntryBytes,
    maxInflatedPerFile: overrides?.maxInflatedPerFile ?? CORE_CAPS.maxInflatedPerFile,
    maxInflatedPerScan: overrides?.maxInflatedPerScan ?? CORE_CAPS.maxInflatedPerScan,
    maxScriptPassMs: overrides?.maxScriptPassMs ?? CORE_CAPS.maxScriptPassMs
  }
}

function concatChunks(chunks: readonly Uint8Array[], totalLength: number): Uint8Array {
  if (chunks.length === 1) return chunks[0]!
  const out = new Uint8Array(totalLength)
  let offset = 0
  for (const chunk of chunks) {
    out.set(chunk, offset)
    offset += chunk.byteLength
  }
  return out
}

function truncateEntryName(name: string): string {
  return name.length <= MAX_ENTRY_NAME_CHARS ? name : name.slice(0, MAX_ENTRY_NAME_CHARS)
}

async function readScriptBytes(fullPath: string, maxScriptBytes: number): Promise<Uint8Array | null> {
  let fh: ReadOnlyFile
  try {
    fh = await openForRead(fullPath)
  } catch {
    return null
  }
  try {
    if (fh.size <= 0 || fh.size > maxScriptBytes) return null
    const data = new Uint8Array(fh.size)
    const bytesRead = await fh.read(data, 0, fh.size)
    if (bytesRead < fh.size) return null
    return data
  } catch {
    return null
  } finally {
    await fh.close()
  }
}

interface ScanOneResult {
  risky: RiskyScript | null
  watch: ScriptWatchNote | null
  skipped: boolean
  fileCapHit: boolean
  scanCapHit: boolean
  inflatedBytes: number
  complete: boolean
}

function scanZipBuffer(
  data: Uint8Array,
  file: ModFile,
  caps: ScriptSafetyCaps,
  scanInflatedSoFar: number,
  passStartMs: number,
  now: () => number,
  knownBad: readonly KnownBadEntry[]
): ScanOneResult {
  const maxPossibleEntries = Math.min(caps.maxScriptEntries, Math.floor(data.length / CENTRAL_ENTRY_MIN_BYTES))
  const eligibleToInflate = new Set<string>()
  const indicators = new Set<ScriptIndicatorId>()
  const watchTokens = new Set<string>()
  let firstMatchedEntry: string | null = null
  let entryCount = 0

  // Pass 1: inspect central directory with zero inflation.
  try {
    unzipSync(data, {
      filter(entry) {
        entryCount += 1
        if (entryCount > maxPossibleEntries) {
          throw new Error('too-many-entries')
        }
        const normName = entry.name.replaceAll('\\', '/')
        if (normName === '' || normName.endsWith('/')) return false

        const nameHit = scanEntryName(normName)
        for (const ind of nameHit.indicators) {
          if (firstMatchedEntry === null) firstMatchedEntry = truncateEntryName(normName)
          indicators.add(ind)
        }
        for (const tok of nameHit.watchTokens) {
          if (watchTokens.size < MAX_WATCH_TOKENS) watchTokens.add(tok)
        }

        if (entry.originalSize <= caps.maxEntryBytes) {
          eligibleToInflate.add(normName)
        }
        return false
      }
    })
  } catch {
    return { risky: null, watch: null, skipped: true, fileCapHit: false, scanCapHit: false, inflatedBytes: 0, complete: false }
  }

  let fileInflated = 0
  let fileCapHit = false
  let scanCapHit = false

  if (eligibleToInflate.size > 0) {
    const unzipper = new Unzip((zipFile) => {
      if (fileCapHit || scanCapHit) return
      if (fileInflated >= caps.maxInflatedPerFile) {
        fileCapHit = true
        return
      }
      if (now() - passStartMs > caps.maxScriptPassMs) {
        scanCapHit = true
        return
      }

      const normName = zipFile.name.replaceAll('\\', '/')
      if (!eligibleToInflate.has(normName)) return
      if (zipFile.originalSize !== undefined && zipFile.originalSize > caps.maxEntryBytes) return

      let entryBytes = 0
      let entryAborted = false
      const chunks: Uint8Array[] = []

      zipFile.ondata = (err, chunk, final) => {
        if (entryAborted || fileCapHit || scanCapHit) return
        if (err) {
          entryAborted = true
          chunks.length = 0
          return
        }
        if (chunk.byteLength > 0) {
          entryBytes += chunk.byteLength
          fileInflated += chunk.byteLength
          if (scanInflatedSoFar + fileInflated > caps.maxInflatedPerScan) {
            scanCapHit = true
            entryAborted = true
            chunks.length = 0
            zipFile.terminate()
            return
          }
          if (entryBytes > caps.maxEntryBytes) {
            entryAborted = true
            chunks.length = 0
            zipFile.terminate()
            return
          }
          if (fileInflated > caps.maxInflatedPerFile) {
            fileCapHit = true
            entryAborted = true
            chunks.length = 0
            zipFile.terminate()
            return
          }
          chunks.push(chunk)
        }
        if (final) {
          if (now() - passStartMs > caps.maxScriptPassMs) {
            scanCapHit = true
            chunks.length = 0
            return
          }
          const combined = concatChunks(chunks, entryBytes)
          chunks.length = 0
          const result = scanEntryBytes(normName, combined, knownBad)
          for (const ind of result.indicators) {
            if (firstMatchedEntry === null) firstMatchedEntry = truncateEntryName(normName)
            indicators.add(ind)
          }
          for (const tok of result.watchTokens) {
            if (watchTokens.size < MAX_WATCH_TOKENS) watchTokens.add(tok)
          }
        }
      }

      try {
        zipFile.start()
      } catch {
        entryAborted = true
        chunks.length = 0
      }
    })
    unzipper.register(UnzipPassThrough)
    unzipper.register(UnzipInflate)

    try {
      for (let offset = 0; offset < data.length; offset += STREAM_CHUNK_BYTES) {
        if (fileCapHit || scanCapHit) break
        if (now() - passStartMs > caps.maxScriptPassMs) {
          scanCapHit = true
          break
        }
        const end = Math.min(offset + STREAM_CHUNK_BYTES, data.length)
        unzipper.push(data.subarray(offset, end), end >= data.length)
      }
    } catch {
      // A corrupt deflate stream or malformed entry never flags the script.
      return {
        risky: null,
        watch: null,
        skipped: true,
        fileCapHit,
        scanCapHit,
        inflatedBytes: fileInflated,
        complete: false
      }
    }
  }

  const risky: RiskyScript | null =
    indicators.size > 0
      ? {
          relPath: file.relPath,
          groupId: file.groupId,
          indicators: [...indicators],
          entry: firstMatchedEntry ?? ''
        }
      : null

  const watch: ScriptWatchNote | null =
    watchTokens.size > 0
      ? {
          relPath: file.relPath,
          tokens: [...watchTokens].slice(0, MAX_WATCH_TOKENS)
        }
      : null

  return {
    risky,
    watch,
    skipped: false,
    fileCapHit,
    scanCapHit,
    inflatedBytes: fileInflated,
    complete: !fileCapHit && !scanCapHit
  }
}

/**
 * Pillar 2 read-only script-mod safety pass (§5.2.1).
 * Scans each `ok` `.ts4script` archive one entry at a time in memory with strict size and time caps.
 */
export async function checkScripts(
  input: CheckScriptsInput,
  options: CheckScriptsOptions = {}
): Promise<ScriptSafetyReport> {
  const enabled = options.enabled ?? SCRIPT_SAFETY_READY
  if (!enabled) return { status: 'off', why: 'not-ready' }

  const now = options.now ?? (() => Date.now())
  const caps = defaultCaps(options.caps)
  const knownBad = options.knownBad ?? KNOWN_BAD
  const useCache = options.caps === undefined && options.knownBad === undefined
  const passStartMs = now()

  const risky: RiskyScript[] = []
  const watch: ScriptWatchNote[] = []
  let scriptsChecked = 0
  let scriptsSkipped = 0
  let scanInflated = 0
  let partial = false

  for (const file of input.inventory.files) {
    if (file.kind !== 'script') continue
    if (file.script.status !== 'ok') continue

    if (now() - passStartMs > caps.maxScriptPassMs || scanInflated >= caps.maxInflatedPerScan) {
      partial = true
      break
    }

    if (file.bytes > caps.maxScriptBytes || file.script.entries.length > caps.maxScriptEntries) {
      scriptsSkipped += 1
      continue
    }

    const key = cacheKeyOf(input.folderPath, file)
    if (useCache) {
      const cached = sessionCache.get(key)
      if (cached) {
        if (cached.skipped) {
          scriptsSkipped += 1
        } else {
          scriptsChecked += 1
          if (cached.risky) risky.push(cached.risky)
          if (cached.watch) watch.push(cached.watch)
        }
        continue
      }
    }

    const fullPath = join(input.folderPath, 'Mods', file.relPath)
    const data = await readScriptBytes(fullPath, caps.maxScriptBytes)
    if (data === null) {
      scriptsSkipped += 1
      continue
    }

    const result = scanZipBuffer(data, file, caps, scanInflated, passStartMs, now, knownBad)
    scanInflated += result.inflatedBytes

    if (result.skipped) {
      scriptsSkipped += 1
      if (useCache && result.complete) {
        rememberVerdict(key, { risky: null, watch: null, skipped: true })
      }
    } else if (result.fileCapHit) {
      // File hit the per-file inflated cap before every entry was scanned: mark the pass partial and count as skipped
      // while preserving any indicators/watch notes already found before the cap.
      partial = true
      scriptsSkipped += 1
      if (result.risky) risky.push(result.risky)
      if (result.watch) watch.push(result.watch)
    } else {
      scriptsChecked += 1
      if (result.risky) risky.push(result.risky)
      if (result.watch) watch.push(result.watch)
      if (useCache && result.complete) {
        rememberVerdict(key, { risky: result.risky, watch: result.watch, skipped: false })
      }
    }

    if (result.scanCapHit) {
      partial = true
      break
    }
  }

  rememberRiskyForFolder(input.folderPath, risky)

  return {
    status: partial ? 'partial' : 'done',
    risky,
    watch,
    scriptsChecked,
    scriptsSkipped,
    tookMs: Math.max(0, Math.round(now() - passStartMs))
  }
}

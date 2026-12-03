// Read-only Library (Tray/) directory scanner and thumbnail reader (docs/plan/v0.8.0-cc-inspector.md §4.5, §4.4).
// Never modifies Tray/, never follows symlinks, never reads files larger than maxTrayFileBytes.
import { lstat, readdir, readFile } from 'node:fs/promises'
import { join } from 'node:path'
import {
  CC_CAPS,
  CC_TRAY_EXTENSIONS,
  CC_TRAY_FILE_PATTERN,
  type CcTrayKind
} from '../../../shared/ccinspector.ts'
import { extractEmbeddedThumbImage } from '../package/image.ts'
import { mapWithReaderLimit } from '../package/reader.ts'
import { walkProtobufWire } from './wire.ts'

export { walkProtobufWire, type WireWalkResult } from './wire.ts'

const TRAY_EXT_SET = new Set<string>(CC_TRAY_EXTENSIONS)

// Sims 4 TrayMetadata protobuf string field numbers (measure: confirm on real 1.130 Tray files in §9 L1).
const TRAYITEM_TITLE_FIELD = 3
const TRAYITEM_CREATOR_FIELDS = [27, 15, 28] as const

export interface ScannedTrayItem {
  instanceHex: string
  kind: CcTrayKind
  title: string | null
  creator: string | null
  modifiedAt: string
  /** Primary thumbnail (.hhi/.bpi/.rmi) first, followed by .sgi files in sorted name order. */
  thumbPaths: string[]
  /** 64-bit candidate IDs (> 0xFFFFFFFF) extracted from .trayitem and the data file. */
  candidates: Set<bigint>
  read: 'ok' | 'partial' | 'unreadable'
}

export interface TrayScanResult {
  status: 'ok' | 'missing' | 'unreadable'
  items: ScannedTrayItem[]
  skipped: number
  truncated: boolean
}

interface TrayGroupFiles {
  instanceHex: string
  trayItemPath: string | null
  householdPath: string | null
  blueprintPath: string | null
  roomPath: string | null
  primaryThumbPath: string | null
  simThumbPaths: Array<{ name: string; path: string }>
  newestMtimeMs: number
}

async function readSafeTrayFile(
  filePath: string,
  maxBytes: number
): Promise<{ ok: true; bytes: Uint8Array } | { ok: false; why: 'symlink' | 'too-big' | 'unreadable' }> {
  let info: { isFile(): boolean; isSymbolicLink(): boolean; size: number }
  try {
    info = await lstat(filePath)
  } catch {
    return { ok: false, why: 'unreadable' }
  }
  if (info.isSymbolicLink() || !info.isFile()) {
    return { ok: false, why: 'symlink' }
  }
  if (info.size > maxBytes) {
    return { ok: false, why: 'too-big' }
  }
  try {
    const buf = await readFile(filePath)
    if (buf.byteLength > maxBytes) return { ok: false, why: 'too-big' }
    return { ok: true, bytes: new Uint8Array(buf.buffer, buf.byteOffset, buf.byteLength) }
  } catch {
    return { ok: false, why: 'unreadable' }
  }
}

/**
 * Reads `<simsFolderPath>/Tray` (top-level entries only, no subfolders, no symlink following).
 * Never throws.
 */
export async function scanTrayFolder(
  simsFolderPath: string,
  options: {
    maxTrayFiles?: number
    maxTrayItems?: number
    maxTrayFileBytes?: number
    signal?: AbortSignal
  } = {}
): Promise<TrayScanResult> {
  const trayDir = join(simsFolderPath, 'Tray')
  const maxTrayFiles = options.maxTrayFiles ?? CC_CAPS.maxTrayFiles
  const maxTrayItems = options.maxTrayItems ?? CC_CAPS.maxTrayItems
  const maxTrayFileBytes = options.maxTrayFileBytes ?? CC_CAPS.maxTrayFileBytes

  let names: string[]
  try {
    const dirInfo = await lstat(trayDir)
    if (dirInfo.isSymbolicLink() || !dirInfo.isDirectory()) {
      return { status: 'unreadable', items: [], skipped: 0, truncated: false }
    }
    names = await readdir(trayDir)
  } catch (err) {
    const code = (err as NodeJS.ErrnoException | null)?.code
    if (code === 'ENOENT') {
      return { status: 'missing', items: [], skipped: 0, truncated: false }
    }
    return { status: 'unreadable', items: [], skipped: 0, truncated: false }
  }

  names.sort((a, b) => (a < b ? -1 : a > b ? 1 : 0))

  let skipped = 0
  let truncated = false
  let processedFiles = 0
  const groups = new Map<string, TrayGroupFiles>()

  for (const name of names) {
    if (options.signal?.aborted) {
      return { status: 'unreadable', items: [], skipped, truncated }
    }
    const match = CC_TRAY_FILE_PATTERN.exec(name)
    if (!match) continue
    const ext = match[3]!.toLowerCase()
    if (!TRAY_EXT_SET.has(ext)) continue

    if (processedFiles >= maxTrayFiles) {
      truncated = true
      skipped += 1
      continue
    }
    processedFiles += 1

    const fullPath = join(trayDir, name)
    let info: { isFile(): boolean; isSymbolicLink(): boolean; mtimeMs: number }
    try {
      info = await lstat(fullPath)
    } catch {
      skipped += 1
      continue
    }
    if (info.isSymbolicLink() || !info.isFile()) {
      skipped += 1
      continue
    }

    const instanceHex = `0x${match[2]!.toUpperCase()}`
    let group = groups.get(instanceHex)
    if (!group) {
      if (groups.size >= maxTrayItems) {
        truncated = true
        skipped += 1
        continue
      }
      group = {
        instanceHex,
        trayItemPath: null,
        householdPath: null,
        blueprintPath: null,
        roomPath: null,
        primaryThumbPath: null,
        simThumbPaths: [],
        newestMtimeMs: info.mtimeMs
      }
      groups.set(instanceHex, group)
    } else if (info.mtimeMs > group.newestMtimeMs) {
      group.newestMtimeMs = info.mtimeMs
    }

    switch (ext) {
      case 'trayitem':
        group.trayItemPath = fullPath
        break
      case 'householdbinary':
        group.householdPath = fullPath
        break
      case 'blueprint':
        group.blueprintPath = fullPath
        break
      case 'room':
        group.roomPath = fullPath
        break
      case 'hhi':
      case 'bpi':
      case 'rmi':
        if (group.primaryThumbPath === null) group.primaryThumbPath = fullPath
        break
      case 'sgi':
        group.simThumbPaths.push({ name, path: fullPath })
        break
    }
  }

  // Filter to sets with a recognized data file (§4.5: sets with no data file are dropped).
  const validGroups: Array<{ group: TrayGroupFiles; kind: CcTrayKind; dataPath: string }> = []
  for (const group of groups.values()) {
    if (group.householdPath) {
      validGroups.push({ group, kind: 'household', dataPath: group.householdPath })
    } else if (group.blueprintPath) {
      validGroups.push({ group, kind: 'lot', dataPath: group.blueprintPath })
    } else if (group.roomPath) {
      validGroups.push({ group, kind: 'room', dataPath: group.roomPath })
    }
  }

  const parsed = await mapWithReaderLimit(
    validGroups,
    async ({ group, kind, dataPath }): Promise<ScannedTrayItem> => {
      const simThumbs = [...group.simThumbPaths]
        .sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0))
        .map((s) => s.path)
      const thumbPaths = group.primaryThumbPath ? [group.primaryThumbPath, ...simThumbs] : simThumbs
      const modifiedAt = new Date(group.newestMtimeMs).toISOString()

      const candidates = new Set<bigint>()
      let title: string | null = null
      let creator: string | null = null
      let readState: 'ok' | 'partial' | 'unreadable' = 'ok'

      // 1. Parse .trayitem if present (title, creator, and any candidate IDs).
      if (group.trayItemPath) {
        const metaRead = await readSafeTrayFile(group.trayItemPath, maxTrayFileBytes)
        if (!metaRead.ok) {
          readState = 'partial'
        } else {
          const walked = walkProtobufWire(metaRead.bytes)
          title = walked.topStrings.get(TRAYITEM_TITLE_FIELD) ?? null
          for (const f of TRAYITEM_CREATOR_FIELDS) {
            const c = walked.topStrings.get(f)
            if (c !== undefined) {
              creator = c
              break
            }
          }
          for (const c of walked.candidates) candidates.add(c)
          if (walked.status !== 'ok') {
            readState = 'partial'
          }
        }
      }

      // 2. Parse the primary data file (.householdbinary / .blueprint / .room).
      // Per §4.5: any data file that does not parse cleanly from byte 0 is unreadable.
      const dataRead = await readSafeTrayFile(dataPath, maxTrayFileBytes)
      if (!dataRead.ok) {
        readState = 'unreadable'
      } else {
        const walked = walkProtobufWire(dataRead.bytes)
        for (const c of walked.candidates) candidates.add(c)
        if (walked.status !== 'ok') {
          readState = 'unreadable'
        }
      }

      return {
        instanceHex: group.instanceHex,
        kind,
        title,
        creator,
        modifiedAt,
        thumbPaths,
        candidates,
        read: readState
      }
    },
    { signal: options.signal }
  )

  if (options.signal?.aborted || parsed.some((x) => x === undefined)) {
    return { status: 'unreadable', items: [], skipped, truncated }
  }
  const items = parsed as ScannedTrayItem[]
  // Deterministic order: newest first, then instanceHex ascending.
  items.sort((a, b) =>
    a.modifiedAt === b.modifiedAt
      ? a.instanceHex < b.instanceHex
        ? -1
        : a.instanceHex > b.instanceHex
          ? 1
          : 0
      : a.modifiedAt < b.modifiedAt
        ? 1
        : -1
  )

  return { status: 'ok', items, skipped, truncated }
}

/**
 * Reads one Library thumbnail (.hhi, .sgi, .bpi, .rmi) strictly read-only, skipping up to 1,024 header bytes
 * before JPEG/PNG validation (§4.4). Never throws.
 */
export async function loadTrayThumbnail(
  filePath: string,
  maxBytes: number = CC_CAPS.maxTrayFileBytes
): Promise<string | null> {
  const read = await readSafeTrayFile(filePath, maxBytes)
  if (!read.ok) return null
  const checked = extractEmbeddedThumbImage(read.bytes, 1024)
  return checked.ok ? checked.image.dataUrl : null
}

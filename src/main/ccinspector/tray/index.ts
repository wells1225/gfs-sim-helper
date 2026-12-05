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
import { extractEaTrayXorThumbImage, extractEmbeddedThumbImage } from '../package/image.ts'
import { mapWithReaderLimit } from '../package/reader.ts'
import { walkProtobufWire } from './wire.ts'

export { walkProtobufWire, type WireWalkResult } from './wire.ts'

const TRAY_EXT_SET = new Set<string>(CC_TRAY_EXTENSIONS)

// Sims 4 1.130 TrayMetadata protobuf string field numbers (measured on live 1.130: title=4, creator=7/29;
// synthetic fixtures may use 3 and 27/15/28 as fallback).
const TRAYITEM_TITLE_FIELDS = [4, 3] as const
const TRAYITEM_CREATOR_FIELDS = [7, 29, 27, 15, 28] as const

export interface ScannedTrayItem {
  instanceHex: string
  kind: CcTrayKind
  title: string | null
  creator: string | null
  modifiedAt: string
  /** Primary thumbnails (.hhi/.bpi/.rmi, highest-res first), followed by .sgi files in sorted name order. */
  thumbPaths: string[]
  /** 64-bit candidate IDs (> 0xFFFFFFFF) extracted from .trayitem and the data file. */
  candidates: Set<bigint>
  /** Nested 32-bit EA asset IDs (0x100..0xFFFFFFFF) extracted from the data file for EA base-game Library verification. */
  eaCandidates?: Set<bigint>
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
  primaryThumbs: Array<{ name: string; path: string; size: number }>
  simThumbPaths: Array<{ name: string; path: string }>
  newestMtimeMs: number
}

/**
 * Unwraps live Sims 4 Tray binary framing headers before protobuf walking, while still accepting
 * unframed raw protobuf (used by synthetic fixtures):
 * - `.trayitem`: 8-byte header `[u32 type<=16, u32 bodyLen]` where `8 + bodyLen === bytes.length`.
 * - `.householdbinary` / data: 16-byte header `[u32 ver 1..16, u32 len-4, u32 0, u32 bodyLen]` (+ optional trailer),
 *   or 8-byte header `[u32 ver<=16, u32 bodyLen]` where `8 + bodyLen === bytes.length`.
 */
function unwrapTrayProtobuf(bytes: Uint8Array, kind: 'trayitem' | 'data'): Uint8Array {
  if (kind === 'data' && bytes.byteLength >= 16) {
    const view = new DataView(bytes.buffer, bytes.byteOffset, 16)
    const ver = view.getUint32(0, true)
    const totalMinus4 = view.getUint32(4, true)
    const pad = view.getUint32(8, true)
    const bodyLen = view.getUint32(12, true)
    if (
      ver >= 1 &&
      ver <= 16 &&
      totalMinus4 === bytes.byteLength - 4 &&
      pad === 0 &&
      bodyLen > 0 &&
      16 + bodyLen <= bytes.byteLength
    ) {
      return bytes.subarray(16, 16 + bodyLen)
    }
  }
  if (bytes.byteLength >= 8) {
    const view = new DataView(bytes.buffer, bytes.byteOffset, 8)
    const ver = view.getUint32(0, true)
    const bodyLen = view.getUint32(4, true)
    if (ver <= 16 && bodyLen > 0 && 8 + bodyLen === bytes.byteLength) {
      return bytes.subarray(8, 8 + bodyLen)
    }
  }
  return bytes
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
    let info: { isFile(): boolean; isSymbolicLink(): boolean; mtimeMs: number; size: number }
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
        primaryThumbs: [],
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
        group.primaryThumbs.push({ name, path: fullPath, size: info.size })
        break
      case 'sgi':
        group.simThumbPaths.push({ name, path: fullPath })
        break
    }
  }

  // Filter to sets with a recognized data file (§4.5: sets with no data file are dropped).
  // Keep standalone `.sgi` files (keyed by Sim ID, e.g. 0x0c2416b81ad4001b.sgi) to link to households after parsing.
  const validGroups: Array<{ group: TrayGroupFiles; kind: CcTrayKind; dataPath: string }> = []
  const standaloneSgis: Array<{ instanceBig: bigint; name: string; path: string }> = []
  for (const group of groups.values()) {
    if (group.householdPath) {
      validGroups.push({ group, kind: 'household', dataPath: group.householdPath })
    } else if (group.blueprintPath) {
      validGroups.push({ group, kind: 'lot', dataPath: group.blueprintPath })
    } else if (group.roomPath) {
      validGroups.push({ group, kind: 'room', dataPath: group.roomPath })
    } else if (group.simThumbPaths.length > 0) {
      try {
        const instanceBig = BigInt(group.instanceHex)
        for (const s of group.simThumbPaths) {
          standaloneSgis.push({ instanceBig, name: s.name, path: s.path })
        }
      } catch {
        // Ignore unparseable hex
      }
    }
  }
  standaloneSgis.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0))

  const parsed = await mapWithReaderLimit(
    validGroups,
    async ({ group, kind, dataPath }): Promise<ScannedTrayItem> => {
      const primaryPaths = [...group.primaryThumbs]
        .sort((a, b) => (b.size !== a.size ? b.size - a.size : a.name < b.name ? -1 : a.name > b.name ? 1 : 0))
        .map((p) => p.path)
      const simThumbs = [...group.simThumbPaths]
        .sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0))
        .map((s) => s.path)
      const thumbPaths = [...primaryPaths, ...simThumbs]
      const modifiedAt = new Date(group.newestMtimeMs).toISOString()

      const candidates = new Set<bigint>()
      const eaCandidates = new Set<bigint>()
      let title: string | null = null
      let creator: string | null = null
      let readState: 'ok' | 'partial' | 'unreadable' = 'ok'

      // 1. Parse .trayitem if present (title, creator, and any candidate IDs).
      if (group.trayItemPath) {
        const metaRead = await readSafeTrayFile(group.trayItemPath, maxTrayFileBytes)
        if (!metaRead.ok) {
          readState = 'partial'
        } else {
          const walked = walkProtobufWire(unwrapTrayProtobuf(metaRead.bytes, 'trayitem'))
          for (const f of TRAYITEM_TITLE_FIELDS) {
            const t = walked.topStrings.get(f)
            if (t !== undefined) {
              title = t
              break
            }
          }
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
      const dataRead = await readSafeTrayFile(dataPath, maxTrayFileBytes)
      if (!dataRead.ok) {
        readState = 'unreadable'
      } else {
        const walked = walkProtobufWire(unwrapTrayProtobuf(dataRead.bytes, 'data'))
        for (const c of walked.candidates) candidates.add(c)
        for (const ec of walked.eaCandidates) eaCandidates.add(ec)
        if (walked.status !== 'ok') {
          readState = 'unreadable'
        }
      }

      // Attach any standalone `.sgi` portraits whose Sim ID appears in this household's candidates.
      if (kind === 'household' && standaloneSgis.length > 0) {
        const seen = new Set(thumbPaths)
        for (const sgi of standaloneSgis) {
          if (candidates.has(sgi.instanceBig) && !seen.has(sgi.path)) {
            thumbPaths.push(sgi.path)
            seen.add(sgi.path)
          }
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
        eaCandidates,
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
  const plain = extractEmbeddedThumbImage(read.bytes, 1024)
  if (plain.ok) return plain.image.dataUrl
  const xorDecoded = extractEaTrayXorThumbImage(read.bytes)
  return xorDecoded.ok ? xorDecoded.image.dataUrl : null
}

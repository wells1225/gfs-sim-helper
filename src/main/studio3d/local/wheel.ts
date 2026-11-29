// Streaming ZIP64-aware Python wheel (.whl) and archive layout validator & extractor (Spike K4 finding #5).
// torch-2.11.0+cu128 is a 2.75 GB ZIP64 wheel unpacking to 4.37 GB: this module NEVER buffers an entire wheel
// into one Uint8Array. It reads the central directory via addon/zip.ts, validates every path and zip-bomb bound
// before unpacking a single byte, and streams each entry in 256 KB chunks to a caller-supplied write sink.
import type { Sha256 } from '../../../shared/model.ts'
import type { ReadOnlyFile } from '../../fs-read.ts'
import { treeSha256, type TreeEntry } from '../addon/verify.ts'
import { readZipListing, unpackEntry, ZipProblem, type ZipEntry } from '../addon/zip.ts'

export interface WheelLimits {
  /** Maximum number of entries in the central directory. */
  maxEntries: number
  /** Maximum unpacked bytes for a single entry. */
  maxEntryBytes: number
  /** Maximum total unpacked bytes across the whole wheel/archive. */
  maxTotalBytes: number
  /** Maximum unpacked/compressed ratio for deflated entries above 1 MiB (zip-bomb guard). */
  maxCompressionRatio: number
  /** Maximum path length in UTF-16 code units. */
  maxPathChars: number
}

/** Generous yet safe bounds sized for torch-2.11.0+cu128 (2.75 GB compressed -> 4.37 GB unpacked). */
export const DEFAULT_WHEEL_LIMITS: WheelLimits = {
  maxEntries: 50_000,
  maxEntryBytes: 2 * 1024 * 1024 * 1024, // 2 GiB single file cap (largest torch CUDA DLL ~600 MB)
  maxTotalBytes: 6 * 1024 * 1024 * 1024, // 6 GiB total unpacked cap
  maxCompressionRatio: 200,
  maxPathChars: 220
}

export type WheelArchiveKind = 'wheel' | 'zip'

export interface WheelPlannedFile {
  entryIndex: number
  /** Raw entry path inside the archive (forward-slash normalized). */
  archivePath: string
  /** Destination relative path under site-packages/ (strips *.data/purelib/ or *.data/platlib/). */
  targetPath: string
  bytes: number
  compressedBytes: number
  isZip64: boolean
}

export interface WheelExtractionPlan {
  files: WheelPlannedFile[]
  dirs: string[]
  totalCompressedBytes: number
  totalUnpackedBytes: number
  distInfoDir: string | null
  usesZip64: boolean
}

export type WheelPlanVerdict =
  | { ok: true; plan: WheelExtractionPlan }
  | { ok: false; why: 'invalid-path' | 'unsafe-entry' | 'zip-bomb' | 'bad-wheel'; detail: string }

export interface WheelWriteSink {
  /** Called once before streaming files, with directories ordered parents-before-children. */
  onDirs(dirs: readonly string[]): Promise<void>
  /** Starts writing one planned file; returns a chunk consumer, finalizer, and optional abort cleanup hook. */
  openFile(file: WheelPlannedFile): Promise<{
    write(chunk: Uint8Array): Promise<void>
    finish(result: { bytes: number; sha256: Sha256 }): Promise<void>
    abort?(err: unknown): Promise<void>
  }>
}

export interface WheelExtractResult {
  files: TreeEntry[]
  treeHash: Sha256
  totalBytes: number
  usesZip64: boolean
}

const FLAG_ENCRYPTED = 0x0001
const FLAG_STRONG_ENCRYPTION = 0x0040
const FLAG_MASKED_LISTING = 0x2000
const METHOD_STORED = 0
const METHOD_DEFLATE = 8
const DOS_DIRECTORY = 0x10
const DOS_REPARSE_POINT = 0x400
const UNIX_TYPE_MASK = 0o170000
const UNIX_REGULAR = 0o100000
const UNIX_DIRECTORY = 0o040000
const RATIO_CHECK_MIN_BYTES = 1024 * 1024 // only check compression ratio on entries > 1 MiB
const ZIP64_THRESHOLD = 0xffffffff

const NAME_BAD_CHARS = /[\u0000-\u001f\u007f<>"|?*]/
const LONE_SURROGATE = /[\ud800-\udbff](?![\udc00-\udfff])|(?<![\ud800-\udbff])[\udc00-\udfff]/
const DEVICE_NAME = /^(?:CON|PRN|AUX|NUL|CONIN\$|CONOUT\$|(?:COM|LPT)[0-9¹²³])$/
const DATA_DIR_RE = /^[^/]+\.data\/(purelib|platlib)\/(.+)$/
const OTHER_DATA_DIR_RE = /^[^/]+\.data\/([^/]+)\//

function foldNtfsKey(path: string): string {
  return path.normalize('NFC').toUpperCase().normalize('NFC')
}

function validateRelativePath(name: string, maxPathChars: number): { path: string; isDir: boolean } | string {
  if (typeof name !== 'string' || name === '') return 'empty entry name'
  if (LONE_SURROGATE.test(name)) return 'invalid Unicode surrogate in entry name'
  if (name.startsWith('/') || name.startsWith('\\')) return 'absolute entry path'
  if (name.includes('\\')) return 'backslash in entry path'
  if (name.includes(':')) return 'colon (drive or ADS) in entry path'
  if (NAME_BAD_CHARS.test(name)) return 'disallowed character in entry path'
  const isDir = name.endsWith('/')
  const path = isDir ? name.slice(0, -1) : name
  if (path === '') return 'empty entry path'
  if (path.length > maxPathChars) return 'entry path too long'
  for (const seg of path.split('/')) {
    if (seg === '') return 'empty path segment'
    if (seg === '.' || seg === '..') return 'dot traversal segment'
    if (seg.endsWith('.') || seg.endsWith(' ')) return 'segment ends in dot or space'
    const base = (seg.split('.')[0] ?? '').trimEnd().toUpperCase()
    if (DEVICE_NAME.test(base)) return 'Windows device name in path'
  }
  return { path, isDir }
}

/**
 * Maps a PEP 427 wheel entry path to its destination relative path inside `Lib/site-packages/`.
 * Returns `{ skip: true }` for non-library `.data/` subtrees (like `headers`/`scripts`) unless allowed,
 * or `{ targetPath }` for installable files.
 */
function mapWheelTargetPath(
  archivePath: string,
  kind: WheelArchiveKind,
  allowOtherDataDirs: boolean
): { skip: true } | { skip: false; targetPath: string } | { error: string } {
  if (kind !== 'wheel') return { skip: false, targetPath: archivePath }
  const libMatch = DATA_DIR_RE.exec(archivePath)
  if (libMatch !== null) {
    return { skip: false, targetPath: libMatch[2]! }
  }
  const otherMatch = OTHER_DATA_DIR_RE.exec(archivePath)
  if (otherMatch !== null) {
    const bucket = otherMatch[1]!
    if (bucket === 'data' || bucket === 'scripts' || bucket === 'headers') {
      return allowOtherDataDirs ? { skip: false, targetPath: archivePath } : { skip: true }
    }
    return { error: `unexpected wheel .data/${bucket}/ directory` }
  }
  return { skip: false, targetPath: archivePath }
}

function checkEntrySafety(entry: ZipEntry, isDir: boolean, limits: WheelLimits): { why: 'unsafe-entry' | 'zip-bomb'; detail: string } | null {
  if ((entry.flags & FLAG_ENCRYPTED) !== 0) return { why: 'unsafe-entry', detail: 'encrypted zip entry' }
  if ((entry.flags & (FLAG_STRONG_ENCRYPTION | FLAG_MASKED_LISTING)) !== 0) {
    return { why: 'unsafe-entry', detail: 'encrypted central directory' }
  }
  if (entry.method !== METHOD_STORED && entry.method !== METHOD_DEFLATE) {
    return { why: 'unsafe-entry', detail: `unsupported compression method ${entry.method}` }
  }
  if (entry.method === METHOD_STORED && entry.compressedSize !== entry.uncompressedSize) {
    return { why: 'unsafe-entry', detail: 'stored entry compressed/uncompressed sizes differ' }
  }
  const unixType = Math.floor(entry.externalAttributes / 0x10000) & UNIX_TYPE_MASK
  if (unixType !== 0 && unixType !== UNIX_REGULAR && unixType !== UNIX_DIRECTORY) {
    return { why: 'unsafe-entry', detail: 'symlink or special file in archive' }
  }
  const dosAttrs = entry.externalAttributes % 0x10000
  if ((dosAttrs & DOS_REPARSE_POINT) !== 0) {
    return { why: 'unsafe-entry', detail: 'Windows reparse point in archive' }
  }
  if (isDir) {
    if (entry.uncompressedSize !== 0) return { why: 'unsafe-entry', detail: 'directory entry has non-zero size' }
  } else if (unixType === UNIX_DIRECTORY || (dosAttrs & DOS_DIRECTORY) !== 0) {
    return { why: 'unsafe-entry', detail: 'file entry carries directory attribute' }
  }
  if (!Number.isSafeInteger(entry.uncompressedSize) || entry.uncompressedSize < 0) {
    return { why: 'zip-bomb', detail: 'invalid entry unpacked size' }
  }
  if (entry.uncompressedSize > limits.maxEntryBytes) {
    return { why: 'zip-bomb', detail: `entry unpacked size ${entry.uncompressedSize} exceeds cap ${limits.maxEntryBytes}` }
  }
  if (entry.method === METHOD_DEFLATE && entry.uncompressedSize >= RATIO_CHECK_MIN_BYTES) {
    if (entry.compressedSize <= 0 || entry.uncompressedSize / entry.compressedSize > limits.maxCompressionRatio) {
      return { why: 'zip-bomb', detail: 'suspicious compression ratio (possible zip bomb)' }
    }
  }
  return null
}

/**
 * Validates every entry in a wheel or Python archive's central directory before any byte is inflated.
 * Rejects path traversal, NTFS case collisions, symlinks, encryption, zip bombs, and malformed PEP 427 wheels.
 */
export function validateWheelListing(
  entries: readonly ZipEntry[],
  options: {
    kind?: WheelArchiveKind
    limits?: Partial<WheelLimits>
    allowOtherDataDirs?: boolean
    archiveSize?: number
  } = {}
): WheelPlanVerdict {
  const kind = options.kind ?? 'wheel'
  const limits: WheelLimits = { ...DEFAULT_WHEEL_LIMITS, ...options.limits }
  const allowOtherDataDirs = options.allowOtherDataDirs ?? false
  const archiveSize = options.archiveSize

  if (entries.length === 0) {
    return { ok: false, why: 'bad-wheel', detail: 'archive contains no entries' }
  }
  if (entries.length > limits.maxEntries) {
    return { ok: false, why: 'zip-bomb', detail: `entry count ${entries.length} exceeds cap ${limits.maxEntries}` }
  }

  const files: WheelPlannedFile[] = []
  const dirs: string[] = []
  const seenTargets = new Map<string, { kind: 'file' | 'dir'; path: string }>()
  const ranges: Array<{ start: number; end: number }> = []
  let totalCompressedBytes = 0
  let totalUnpackedBytes = 0
  let usesZip64 = entries.length >= 0xffff
  let distInfoDir: string | null = null
  let sawWheelMeta = false

  for (let index = 0; index < entries.length; index += 1) {
    const entry = entries[index]!
    const parsed = validateRelativePath(entry.name, limits.maxPathChars)
    if (typeof parsed === 'string') {
      return { ok: false, why: 'invalid-path', detail: `entry ${index}: ${parsed}` }
    }
    const safety = checkEntrySafety(entry, parsed.isDir, limits)
    if (safety !== null) {
      return { ok: false, why: safety.why, detail: `entry ${index}: ${safety.detail}` }
    }

    const entryZip64 =
      entry.uncompressedSize >= ZIP64_THRESHOLD ||
      entry.compressedSize >= ZIP64_THRESHOLD ||
      entry.localHeaderOffset >= ZIP64_THRESHOLD
    if (entryZip64) usesZip64 = true

    const minEntryEnd = entry.localHeaderOffset + 30 + entry.nameBytes.length + entry.compressedSize
    if (archiveSize !== undefined && (!Number.isSafeInteger(minEntryEnd) || minEntryEnd > archiveSize)) {
      return { ok: false, why: 'zip-bomb', detail: `entry ${index}: local record exceeds archive size` }
    }
    ranges.push({ start: entry.localHeaderOffset, end: minEntryEnd })

    totalCompressedBytes += entry.compressedSize
    if (archiveSize !== undefined && totalCompressedBytes > archiveSize) {
      return { ok: false, why: 'zip-bomb', detail: 'total compressed bytes exceed archive size' }
    }
    totalUnpackedBytes += entry.uncompressedSize
    if (!Number.isSafeInteger(totalUnpackedBytes) || totalUnpackedBytes > limits.maxTotalBytes) {
      return {
        ok: false,
        why: 'zip-bomb',
        detail: `total unpacked size exceeds cap ${limits.maxTotalBytes}`
      }
    }
    if (totalCompressedBytes >= ZIP64_THRESHOLD || totalUnpackedBytes >= ZIP64_THRESHOLD) {
      usesZip64 = true
    }

    if (parsed.isDir) {
      const mappedDir = mapWheelTargetPath(parsed.path, kind, allowOtherDataDirs)
      if ('error' in mappedDir) {
        return { ok: false, why: 'bad-wheel', detail: `entry ${index}: ${mappedDir.error}` }
      }
      if (!mappedDir.skip) {
        const dirKey = foldNtfsKey(mappedDir.targetPath)
        const known = seenTargets.get(dirKey)
        if (known === undefined) {
          seenTargets.set(dirKey, { kind: 'dir', path: mappedDir.targetPath })
        } else if (known.kind === 'file' || known.path !== mappedDir.targetPath) {
          return { ok: false, why: 'invalid-path', detail: `entry ${index}: directory collides with existing path` }
        }
      }
      continue
    }

    const mapped = mapWheelTargetPath(parsed.path, kind, allowOtherDataDirs)
    if ('error' in mapped) {
      return { ok: false, why: 'bad-wheel', detail: `entry ${index}: ${mapped.error}` }
    }
    if (mapped.skip) continue

    const targetPath = mapped.targetPath
    if (targetPath.length > limits.maxPathChars) {
      return { ok: false, why: 'invalid-path', detail: `entry ${index}: mapped target path too long` }
    }

    // Track PEP 427 *.dist-info/WHEEL marker.
    const segments = targetPath.split('/')
    if (segments.length === 2 && segments[0]!.endsWith('.dist-info') && segments[1] === 'WHEEL') {
      distInfoDir = segments[0]!
      sawWheelMeta = true
    }

    // Register parent folders outermost-first and reject file/folder or case collisions.
    for (let depth = 1; depth < segments.length; depth += 1) {
      const parent = segments.slice(0, depth).join('/')
      const key = foldNtfsKey(parent)
      const known = seenTargets.get(key)
      if (known === undefined) {
        seenTargets.set(key, { kind: 'dir', path: parent })
        dirs.push(parent)
      } else if (known.kind === 'file') {
        return { ok: false, why: 'invalid-path', detail: `entry ${index}: folder collides with file` }
      } else if (known.path !== parent) {
        return { ok: false, why: 'invalid-path', detail: `entry ${index}: case-colliding directory names` }
      }
    }

    const fileKey = foldNtfsKey(targetPath)
    if (seenTargets.has(fileKey)) {
      return { ok: false, why: 'invalid-path', detail: `entry ${index}: duplicate or case-colliding target path` }
    }
    seenTargets.set(fileKey, { kind: 'file', path: targetPath })

    files.push({
      entryIndex: index,
      archivePath: parsed.path,
      targetPath,
      bytes: entry.uncompressedSize,
      compressedBytes: entry.compressedSize,
      isZip64: entryZip64
    })
  }

  // Reject overlapping local entry ranges (overlapping-entry zip bomb defense) when archiveSize is known.
  if (archiveSize !== undefined && ranges.length > 1) {
    ranges.sort((a, b) => a.start - b.start)
    for (let i = 1; i < ranges.length; i += 1) {
      if (ranges[i]!.start < ranges[i - 1]!.end) {
        return { ok: false, why: 'zip-bomb', detail: 'overlapping local entry byte ranges in archive' }
      }
    }
  }

  if (files.length === 0) {
    return { ok: false, why: 'bad-wheel', detail: 'archive contains no installable files' }
  }
  if (kind === 'wheel' && !sawWheelMeta) {
    return { ok: false, why: 'bad-wheel', detail: 'wheel is missing <dist>.dist-info/WHEEL metadata' }
  }

  return {
    ok: true,
    plan: {
      files,
      dirs,
      totalCompressedBytes,
      totalUnpackedBytes,
      distInfoDir,
      usesZip64
    }
  }
}

/**
 * Streams a validated wheel/archive entry-by-entry through `addon/zip.ts` (`unpackEntry`, 256 KB chunks)
 * to the caller-supplied write sink. Never buffers the whole archive or any multi-GB entry in memory.
 */
export async function streamExtractWheel(
  reader: ReadOnlyFile,
  sink: WheelWriteSink,
  options: {
    kind?: WheelArchiveKind
    limits?: Partial<WheelLimits>
    allowOtherDataDirs?: boolean
    signal?: AbortSignal
    onProgress?: (doneFiles: number, totalFiles: number, doneBytes: number, totalBytes: number) => void
  } = {}
): Promise<WheelExtractResult> {
  const entries = await readZipListing(reader)
  const verdict = validateWheelListing(entries, { ...options, archiveSize: reader.size })
  if (!verdict.ok) {
    throw new ZipProblem(`${verdict.why}: ${verdict.detail}`)
  }
  const { plan } = verdict
  const limits: WheelLimits = { ...DEFAULT_WHEEL_LIMITS, ...options.limits }
  const stopped = (): boolean => options.signal?.aborted === true

  if (stopped()) throw new ZipProblem('stopped')
  await sink.onDirs(plan.dirs)

  const tree: TreeEntry[] = []
  let doneBytes = 0
  options.onProgress?.(0, plan.files.length, 0, plan.totalUnpackedBytes)

  for (let i = 0; i < plan.files.length; i += 1) {
    if (stopped()) throw new ZipProblem('stopped')
    const planned = plan.files[i]!
    const entry = entries[planned.entryIndex]!
    const writer = await sink.openFile(planned)
    let entryBytes = 0

    try {
      const got = await unpackEntry(
        reader,
        entry,
        async (chunk) => {
          entryBytes += chunk.byteLength
          if (entryBytes > planned.bytes || doneBytes + entryBytes > limits.maxTotalBytes) {
            throw new ZipProblem('zip-bomb: entry exceeded declared or total byte cap while streaming')
          }
          await writer.write(chunk)
        },
        stopped
      )

      if (got.bytes !== planned.bytes) {
        throw new ZipProblem('entry unpacked size differed from central directory')
      }
      await writer.finish(got)
      doneBytes += got.bytes
      tree.push({ path: planned.targetPath, bytes: got.bytes, sha256: got.sha256 })
      options.onProgress?.(i + 1, plan.files.length, doneBytes, plan.totalUnpackedBytes)
    } catch (err) {
      await writer.abort?.(err).catch(() => undefined)
      throw err
    }
  }

  return {
    files: tree,
    treeHash: treeSha256(tree),
    totalBytes: doneBytes,
    usesZip64: plan.usesZip64
  }
}

export interface WheelRecordRow {
  path: string
  sha256Base64Url: string | null
  bytes: number | null
}

/** Parses PEP 427 `<dist>.dist-info/RECORD` lines (`path,sha256=<b64url>,size`), handling RFC 4180 `""` quotes. */
export function parseWheelRecord(recordText: string): WheelRecordRow[] {
  const rows: WheelRecordRow[] = []
  for (const rawLine of recordText.split(/\r?\n/)) {
    const line = rawLine.trim()
    if (line === '') continue
    const lastComma = line.lastIndexOf(',')
    if (lastComma < 0) continue
    const prevComma = line.lastIndexOf(',', lastComma - 1)
    if (prevComma < 0) continue
    const rawPath = line.slice(0, prevComma)
    const path =
      rawPath.startsWith('"') && rawPath.endsWith('"') && rawPath.length >= 2
        ? rawPath.slice(1, -1).replaceAll('""', '"')
        : rawPath
    const hashField = line.slice(prevComma + 1, lastComma)
    const sizeField = line.slice(lastComma + 1)
    const sha256Base64Url = hashField.startsWith('sha256=') ? hashField.slice('sha256='.length) : null
    const parsedSize = sizeField === '' ? null : Number.parseInt(sizeField, 10)
    rows.push({
      path,
      sha256Base64Url,
      bytes: parsedSize !== null && Number.isSafeInteger(parsedSize) && parsedSize >= 0 ? parsedSize : null
    })
  }
  return rows
}

// Read-only localthumbcache.package index and bounded in-memory thumbnail LRU (docs/plan/v0.8.0-cc-inspector.md §4.4).
import { stat } from 'node:fs/promises'
import { join } from 'node:path'
import { CC_CAPS, CC_TYPES } from '../../../shared/ccinspector.ts'
import { validateThumbImage } from './image.ts'
import { readPackageIndexFromHandle, readResourceRange, withPackageFile, type DbpfRangeEntry } from './reader.ts'

const THUMB_TYPES = new Set<number>([CC_TYPES.THUM_CAS, CC_TYPES.THUM_BB, CC_TYPES.THUM_GENERIC])
const MAX_32 = 0xffffffffn

function thumbKey(type: number, instance: bigint): string {
  return `${type >>> 0}:${BigInt.asUintN(64, instance).toString(16)}`
}

function sizeRank(group: number): number {
  return group & 0xf
}

function shouldReplaceThumb(existing: DbpfRangeEntry | undefined, candidate: DbpfRangeEntry): boolean {
  return existing === undefined || sizeRank(candidate.group) > sizeRank(existing.group)
}

interface CacheFingerprint {
  path: string
  size: number
  mtimeMs: number
  ok: boolean
}

/**
 * Indexes `<simsFolder>/localthumbcache.package` read-only, dropping the index whenever size or mtime changes.
 * Negative fingerprints (broken/too-big cache) are remembered until the file changes on disk, and concurrent
 * lookups share one in-flight rebuild and read from an atomically swapped map. Never throws.
 */
export class LocalThumbCacheReader {
  private fingerprint: CacheFingerprint | null = null
  private byTypeInstance = new Map<string, DbpfRangeEntry>()
  private byBbLow32 = new Map<bigint, DbpfRangeEntry>()
  private rebuilding: Promise<boolean> | null = null

  async lookup(
    simsFolderPath: string,
    instance: bigint,
    preferredTypes: readonly number[]
  ): Promise<string | null> {
    const cachePath = join(simsFolderPath, 'localthumbcache.package')
    let info: { size: number; mtimeMs: number }
    try {
      const s = await stat(cachePath)
      if (!s.isFile()) return null
      info = { size: s.size, mtimeMs: s.mtimeMs }
    } catch {
      this.clear()
      return null
    }

    const matchesFingerprint =
      this.fingerprint !== null &&
      this.fingerprint.path === cachePath &&
      this.fingerprint.size === info.size &&
      this.fingerprint.mtimeMs === info.mtimeMs

    if (!matchesFingerprint) {
      const rebuilt = await this.ensureRebuilt(cachePath, info)
      if (!rebuilt) return null
    } else if (!this.fingerprint!.ok) {
      return null
    }

    const mapSnapshot = this.byTypeInstance
    const bbLow32Snapshot = this.byBbLow32
    let chosen: DbpfRangeEntry | undefined
    for (const t of preferredTypes) {
      chosen = mapSnapshot.get(thumbKey(t, instance))
      if (chosen) break
    }
    if (!chosen && instance > 0n && instance <= MAX_32 && preferredTypes.includes(CC_TYPES.THUM_BB)) {
      chosen = bbLow32Snapshot.get(instance)
    }
    if (!chosen) return null

    const target = chosen
    const res = await withPackageFile(cachePath, async (fh) => {
      // Guard against the game rewriting the cache between stat and read.
      if (fh.size !== info.size) return null
      const read = await readResourceRange(fh, target, CC_CAPS.maxThumbBytes)
      if (!read.ok) return null
      const checked = validateThumbImage(read.bytes)
      return checked.ok ? checked.image.dataUrl : null
    })
    return res.ok ? res.value : null
  }

  clear(): void {
    this.fingerprint = null
    this.byTypeInstance = new Map()
    this.byBbLow32 = new Map()
  }

  private async ensureRebuilt(cachePath: string, info: { size: number; mtimeMs: number }): Promise<boolean> {
    if (this.rebuilding) {
      await this.rebuilding
      if (
        this.fingerprint !== null &&
        this.fingerprint.path === cachePath &&
        this.fingerprint.size === info.size &&
        this.fingerprint.mtimeMs === info.mtimeMs
      ) {
        return this.fingerprint.ok
      }
    }

    const run = this.rebuildIndex(cachePath, info)
    this.rebuilding = run
    try {
      return await run
    } finally {
      if (this.rebuilding === run) {
        this.rebuilding = null
      }
    }
  }

  private async rebuildIndex(cachePath: string, info: { size: number; mtimeMs: number }): Promise<boolean> {
    const indexed = await withPackageFile(cachePath, (fh) => readPackageIndexFromHandle(fh))
    if (!indexed.ok) {
      // Transient open/read failure: do not pin a negative fingerprint so a later lookup can retry.
      this.clear()
      return false
    }
    if (indexed.value.status !== 'ok') {
      // Persistent invalid/too-big cache for this (path, size, mtime): remember negative fingerprint.
      this.byTypeInstance = new Map()
      this.byBbLow32 = new Map()
      this.fingerprint = { path: cachePath, size: info.size, mtimeMs: info.mtimeMs, ok: false }
      return false
    }
    const nextMap = new Map<string, DbpfRangeEntry>()
    const nextBbLow32 = new Map<bigint, DbpfRangeEntry>()
    for (const entry of indexed.value.entries) {
      if (!THUMB_TYPES.has(entry.type)) continue
      const key = thumbKey(entry.type, entry.instance)
      if (shouldReplaceThumb(nextMap.get(key), entry)) {
        nextMap.set(key, entry)
      }
      if (entry.type === CC_TYPES.THUM_BB) {
        const low32 = entry.instance & MAX_32
        if (low32 !== 0n && shouldReplaceThumb(nextBbLow32.get(low32), entry)) {
          nextBbLow32.set(low32, entry)
        }
      }
    }
    this.byTypeInstance = nextMap
    this.byBbLow32 = nextBbLow32
    this.fingerprint = { path: cachePath, size: info.size, mtimeMs: info.mtimeMs, ok: true }
    return true
  }
}

/**
 * Bounded session LRU holding at most `maxEntries` thumbnails and `maxBytes` total data-URL bytes (§4.4).
 */
export class ThumbLruCache {
  private readonly maxEntries: number
  private readonly maxBytes: number
  private readonly map = new Map<string, { value: string | null; bytes: number }>()
  private totalBytes = 0

  constructor(
    maxEntries: number = CC_CAPS.thumbCacheEntries,
    maxBytes: number = CC_CAPS.thumbCacheBytes
  ) {
    this.maxEntries = Math.max(1, maxEntries)
    this.maxBytes = Math.max(1, maxBytes)
  }

  get(key: string): { hit: true; value: string | null } | { hit: false } {
    const found = this.map.get(key)
    if (!found) return { hit: false }
    this.map.delete(key)
    this.map.set(key, found)
    return { hit: true, value: found.value }
  }

  set(key: string, value: string | null): void {
    const bytes = value === null ? 0 : value.length
    if (bytes > this.maxBytes) return

    const existing = this.map.get(key)
    if (existing) {
      this.totalBytes -= existing.bytes
      this.map.delete(key)
    }

    while (this.map.size >= this.maxEntries || this.totalBytes + bytes > this.maxBytes) {
      const oldest = this.map.keys().next()
      if (oldest.done) break
      const evicted = this.map.get(oldest.value)!
      this.totalBytes -= evicted.bytes
      this.map.delete(oldest.value)
    }

    this.map.set(key, { value, bytes })
    this.totalBytes += bytes
  }

  clear(): void {
    this.map.clear()
    this.totalBytes = 0
  }

  get size(): number {
    return this.map.size
  }

  get bytesUsed(): number {
    return this.totalBytes
  }
}

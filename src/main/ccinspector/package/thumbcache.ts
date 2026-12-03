// Read-only localthumbcache.package index and bounded in-memory thumbnail LRU (docs/plan/v0.8.0-cc-inspector.md §4.4).
import { stat } from 'node:fs/promises'
import { join } from 'node:path'
import { CC_CAPS, CC_TYPES } from '../../../shared/ccinspector.ts'
import { validateThumbImage } from './image.ts'
import { readPackageIndexFromHandle, readResourceRange, withPackageFile, type DbpfRangeEntry } from './reader.ts'

const THUMB_TYPES = new Set<number>([CC_TYPES.THUM_CAS, CC_TYPES.THUM_BB, CC_TYPES.THUM_GENERIC])

function thumbKey(type: number, instance: bigint): string {
  return `${type >>> 0}:${BigInt.asUintN(64, instance).toString(16)}`
}

interface CacheFingerprint {
  path: string
  size: number
  mtimeMs: number
}

/**
 * Indexes `<simsFolder>/localthumbcache.package` read-only, dropping the index whenever size or mtime changes.
 * Any open/read failure (for example while the game rewrites the cache) yields null without throwing.
 */
export class LocalThumbCacheReader {
  private fingerprint: CacheFingerprint | null = null
  private byTypeInstance = new Map<string, DbpfRangeEntry>()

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

    if (
      !this.fingerprint ||
      this.fingerprint.path !== cachePath ||
      this.fingerprint.size !== info.size ||
      this.fingerprint.mtimeMs !== info.mtimeMs
    ) {
      const rebuilt = await this.rebuildIndex(cachePath, info)
      if (!rebuilt) return null
    }

    let chosen: DbpfRangeEntry | undefined
    for (const t of preferredTypes) {
      chosen = this.byTypeInstance.get(thumbKey(t, instance))
      if (chosen) break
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
    this.byTypeInstance.clear()
  }

  private async rebuildIndex(cachePath: string, info: { size: number; mtimeMs: number }): Promise<boolean> {
    this.clear()
    const indexed = await withPackageFile(cachePath, (fh) => readPackageIndexFromHandle(fh))
    if (!indexed.ok || indexed.value.status !== 'ok') {
      return false
    }
    for (const entry of indexed.value.entries) {
      if (!THUMB_TYPES.has(entry.type)) continue
      const key = thumbKey(entry.type, entry.instance)
      if (!this.byTypeInstance.has(key)) {
        this.byTypeInstance.set(key, entry)
      }
    }
    this.fingerprint = { path: cachePath, size: info.size, mtimeMs: info.mtimeMs }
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

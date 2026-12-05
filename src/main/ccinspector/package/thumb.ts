// On-demand CC item thumbnail lookup: package embedded THUM first, then localthumbcache.package (§4.4).
import { CC_CAPS, CC_TYPES, type CcItemKind } from '../../../shared/ccinspector.ts'
import { validateThumbImage } from './image.ts'
import { readResourceRange, withPackageFile, type DbpfRangeEntry } from './reader.ts'
import type { LocalThumbCacheReader } from './thumbcache.ts'

export function preferredThumbTypes(kind: CcItemKind): readonly number[] {
  return kind === 'cas'
    ? [CC_TYPES.THUM_CAS, CC_TYPES.THUM_GENERIC]
    : [CC_TYPES.THUM_BB, CC_TYPES.THUM_GENERIC]
}

export function findEmbeddedThumbEntry(
  entries: readonly DbpfRangeEntry[],
  kind: CcItemKind,
  instance: bigint
): DbpfRangeEntry | null {
  for (const type of preferredThumbTypes(kind)) {
    let best: DbpfRangeEntry | null = null
    for (const e of entries) {
      if (e.type === type && e.instance === instance) {
        if (best === null || (e.group & 0xf) > (best.group & 0xf)) {
          best = e
        }
      }
    }
    if (best) return best
  }
  return null
}

/**
 * Resolves a data URL for one CC item thumbnail:
 * 1. Embedded THUM resource in the item's own package.
 * 2. Fallback read-only lookup in `<simsFolder>/localthumbcache.package`.
 * 3. `null` when absent, oversized, malformed, or unreadable.
 */
export async function loadItemThumbnail(opts: {
  packagePath: string
  embeddedEntry: DbpfRangeEntry | null
  kind: CcItemKind
  instance: bigint
  simsFolderPath: string
  thumbCache?: LocalThumbCacheReader
}): Promise<string | null> {
  if (opts.embeddedEntry) {
    const embedded = opts.embeddedEntry
    const fromPkg = await withPackageFile(opts.packagePath, async (fh) => {
      const read = await readResourceRange(fh, embedded, CC_CAPS.maxThumbBytes)
      if (!read.ok) return null
      const checked = validateThumbImage(read.bytes)
      return checked.ok ? checked.image.dataUrl : null
    })
    if (fromPkg.ok && fromPkg.value !== null) {
      return fromPkg.value
    }
  }

  if (opts.thumbCache) {
    return await opts.thumbCache.lookup(opts.simsFolderPath, opts.instance, preferredThumbTypes(opts.kind))
  }
  return null
}

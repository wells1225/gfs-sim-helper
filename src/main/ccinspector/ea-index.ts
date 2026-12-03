// Read-only EA game-install key index using sorted BigUint64Arrays (docs/plan/v0.8.0-cc-inspector.md §4.6).
// Index-only: never reads EA resource payloads, never follows symlinks, caches per (installPath, version).
import { lstat, readdir, stat } from 'node:fs/promises'
import { join, relative } from 'node:path'
import { CC_CAPS, CC_TYPES } from '../../shared/ccinspector.ts'
import { mapWithReaderLimit, readPackageIndexFromHandle, withPackageFile } from './package/reader.ts'

const EA_CLIENT_PATTERN = /^client.*build.*\.package$/i
const BASE_CLIENT_REL = 'data/client/clientfullbuild0.package'
const MAX_WALK_DEPTH = 4

export const EA_INDEXED_TYPES = [
  CC_TYPES.CASP,
  CC_TYPES.COBJ,
  CC_TYPES.OBJD,
  CC_TYPES.GEOM,
  CC_TYPES.MODL,
  CC_TYPES.MLOD
] as const

export type EaIndexedType = (typeof EA_INDEXED_TYPES)[number]

const EA_TYPE_SET = new Set<number>(EA_INDEXED_TYPES)

export interface EaKeyTables {
  readonly casp: BigUint64Array
  readonly cobj: BigUint64Array
  readonly objd: BigUint64Array
  readonly geom: BigUint64Array
  readonly modl: BigUint64Array
  readonly mlod: BigUint64Array
}

export type EaIndexResult =
  | {
      status: 'complete'
      installPath: string
      gameVersion: string
      packageCount: number
      totalKeys: number
      tables: EaKeyTables
    }
  | {
      status: 'unavailable'
      why: 'no-game-files' | 'game-files-unreadable' | 'too-many'
    }

function sortUniqueBigUint64(values: readonly bigint[]): BigUint64Array {
  if (values.length === 0) return new BigUint64Array(0)
  const arr = new BigUint64Array(values.length)
  for (let i = 0; i < values.length; i += 1) {
    arr[i] = BigInt.asUintN(64, values[i]!)
  }
  arr.sort()
  let unique = 1
  for (let i = 1; i < arr.length; i += 1) {
    if (arr[i] !== arr[unique - 1]) {
      arr[unique] = arr[i]!
      unique += 1
    }
  }
  return unique === arr.length ? arr : arr.slice(0, unique)
}

function binarySearchBigUint64(sorted: BigUint64Array, target: bigint): boolean {
  const needle = BigInt.asUintN(64, target)
  let lo = 0
  let hi = sorted.length - 1
  while (lo <= hi) {
    const mid = (lo + hi) >>> 1
    const v = sorted[mid]!
    if (v === needle) return true
    if (v < needle) lo = mid + 1
    else hi = mid - 1
  }
  return false
}

export function hasEaKey(tables: EaKeyTables, type: number, instance: bigint): boolean {
  switch (type >>> 0) {
    case CC_TYPES.CASP:
      return binarySearchBigUint64(tables.casp, instance)
    case CC_TYPES.COBJ:
      return binarySearchBigUint64(tables.cobj, instance)
    case CC_TYPES.OBJD:
      return binarySearchBigUint64(tables.objd, instance)
    case CC_TYPES.GEOM:
      return binarySearchBigUint64(tables.geom, instance)
    case CC_TYPES.MODL:
      return binarySearchBigUint64(tables.modl, instance)
    case CC_TYPES.MLOD:
      return binarySearchBigUint64(tables.mlod, instance)
    default:
      return false
  }
}

interface DiscoveredPackages {
  files: string[]
  hasBaseClientFullBuild0: boolean
  hitPackageCap: boolean
  unreadable: boolean
}

async function discoverEaPackages(
  installRoot: string,
  maxPackages: number,
  signal?: AbortSignal
): Promise<DiscoveredPackages> {
  const files: string[] = []
  let hasBaseClientFullBuild0 = false
  let hitPackageCap = false
  let unreadable = false

  async function walk(dir: string, depth: number): Promise<void> {
    if (signal?.aborted || hitPackageCap) return
    let names: string[]
    try {
      names = await readdir(dir)
    } catch {
      unreadable = true
      return
    }
    names.sort((a, b) => (a < b ? -1 : a > b ? 1 : 0))

    for (const name of names) {
      if (signal?.aborted || hitPackageCap) return
      const full = join(dir, name)
      let info: { isFile(): boolean; isDirectory(): boolean; isSymbolicLink(): boolean }
      try {
        info = await lstat(full)
      } catch {
        unreadable = true
        continue
      }
      if (info.isSymbolicLink()) {
        // Never follow links, and never report complete if a link could hide a client package or pack folder.
        if (EA_CLIENT_PATTERN.test(name)) {
          unreadable = true
        } else {
          try {
            const target = await stat(full)
            if (target.isDirectory()) unreadable = true
          } catch {
            unreadable = true
          }
        }
        continue
      }

      if (info.isDirectory()) {
        if (depth < MAX_WALK_DEPTH) {
          await walk(full, depth + 1)
        }
      } else if (info.isFile() && EA_CLIENT_PATTERN.test(name)) {
        if (files.length >= maxPackages) {
          hitPackageCap = true
          return
        }
        const rel = relative(installRoot, full).replaceAll('\\', '/').toLowerCase()
        if (rel === BASE_CLIENT_REL) {
          hasBaseClientFullBuild0 = true
        }
        files.push(full)
      }
    }
  }

  try {
    const rootInfo = await lstat(installRoot)
    if (rootInfo.isSymbolicLink() || !rootInfo.isDirectory()) {
      return { files: [], hasBaseClientFullBuild0: false, hitPackageCap: false, unreadable: true }
    }
  } catch {
    return { files: [], hasBaseClientFullBuild0: false, hitPackageCap: false, unreadable: true }
  }

  await walk(installRoot, 0)
  return { files, hasBaseClientFullBuild0, hitPackageCap, unreadable }
}

/**
 * Builds an index-only EA key lookup across `Client*Build*.package` files under `installPath` (§4.6).
 * Never throws.
 */
export async function buildEaKeyIndex(
  installPath: string | null | undefined,
  gameVersion: string,
  options: {
    maxEaPackages?: number
    maxEaIndexEntriesPerPackage?: number
    maxEaKeys?: number
    minEaGeomKeys?: number
    signal?: AbortSignal
  } = {}
): Promise<EaIndexResult> {
  if (!installPath) {
    return { status: 'unavailable', why: 'no-game-files' }
  }

  const maxEaPackages = options.maxEaPackages ?? CC_CAPS.maxEaPackages
  const maxEntries = options.maxEaIndexEntriesPerPackage ?? CC_CAPS.maxEaIndexEntriesPerPackage
  const maxEaKeys = options.maxEaKeys ?? CC_CAPS.maxEaKeys
  const minEaGeomKeys = options.minEaGeomKeys ?? CC_CAPS.minEaGeomKeys

  const discovered = await discoverEaPackages(installPath, maxEaPackages, options.signal)
  if (options.signal?.aborted) {
    return { status: 'unavailable', why: 'game-files-unreadable' }
  }
  if (discovered.hitPackageCap) {
    return { status: 'unavailable', why: 'too-many' }
  }
  if (discovered.unreadable || !discovered.hasBaseClientFullBuild0) {
    return { status: 'unavailable', why: 'game-files-unreadable' }
  }

  const buckets: Record<EaIndexedType, bigint[]> = {
    [CC_TYPES.CASP]: [],
    [CC_TYPES.COBJ]: [],
    [CC_TYPES.OBJD]: [],
    [CC_TYPES.GEOM]: [],
    [CC_TYPES.MODL]: [],
    [CC_TYPES.MLOD]: []
  }

  let totalKept = 0
  let hitKeyCap = false
  let hitEntryCap = false
  let readFailed = false

  const ac = new AbortController()
  const onParentAbort = (): void => ac.abort()
  options.signal?.addEventListener('abort', onParentAbort, { once: true })

  try {
    await mapWithReaderLimit(
      discovered.files,
      async (filePath) => {
        if (ac.signal.aborted) return
        const res = await withPackageFile(filePath, (fh) => readPackageIndexFromHandle(fh, maxEntries))
        if (!res.ok) {
          readFailed = true
          ac.abort()
          return
        }
        const idx = res.value
        if (idx.status === 'too-big') {
          hitEntryCap = true
          ac.abort()
          return
        }
        if (idx.status !== 'ok') {
          readFailed = true
          ac.abort()
          return
        }
        for (const entry of idx.entries) {
          if (!EA_TYPE_SET.has(entry.type)) continue
          totalKept += 1
          if (totalKept > maxEaKeys) {
            hitKeyCap = true
            ac.abort()
            return
          }
          buckets[entry.type as EaIndexedType].push(entry.instance)
        }
      },
      { signal: ac.signal }
    )
  } finally {
    options.signal?.removeEventListener('abort', onParentAbort)
  }

  if (hitEntryCap || hitKeyCap) {
    return { status: 'unavailable', why: 'too-many' }
  }
  if (readFailed || options.signal?.aborted) {
    return { status: 'unavailable', why: 'game-files-unreadable' }
  }

  const tables: EaKeyTables = {
    casp: sortUniqueBigUint64(buckets[CC_TYPES.CASP]),
    cobj: sortUniqueBigUint64(buckets[CC_TYPES.COBJ]),
    objd: sortUniqueBigUint64(buckets[CC_TYPES.OBJD]),
    geom: sortUniqueBigUint64(buckets[CC_TYPES.GEOM]),
    modl: sortUniqueBigUint64(buckets[CC_TYPES.MODL]),
    mlod: sortUniqueBigUint64(buckets[CC_TYPES.MLOD])
  }

  if (tables.geom.length < minEaGeomKeys) {
    return { status: 'unavailable', why: 'game-files-unreadable' }
  }

  const totalKeys =
    tables.casp.length +
    tables.cobj.length +
    tables.objd.length +
    tables.geom.length +
    tables.modl.length +
    tables.mlod.length

  return {
    status: 'complete',
    installPath,
    gameVersion,
    packageCount: discovered.files.length,
    totalKeys,
    tables
  }
}

/** In-memory cache of the EA key index keyed by (installPath, gameVersion) (§4.6). */
export class EaKeyIndexCache {
  private cached: { key: string; result: EaIndexResult } | null = null

  async getOrBuild(
    installPath: string | null | undefined,
    gameVersion: string,
    options: Parameters<typeof buildEaKeyIndex>[2] = {}
  ): Promise<EaIndexResult> {
    if (!installPath) return { status: 'unavailable', why: 'no-game-files' }
    const key = `${installPath}\0${gameVersion}`
    if (this.cached && this.cached.key === key && this.cached.result.status === 'complete') {
      return this.cached.result
    }
    const result = await buildEaKeyIndex(installPath, gameVersion, options)
    if (result.status === 'complete') {
      this.cached = { key, result }
    }
    return result
  }

  clear(): void {
    this.cached = null
  }
}

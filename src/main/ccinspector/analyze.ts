// Pure health and Library-usage analyzer (docs/plan/v0.8.0-cc-inspector.md §6).
// Zero I/O, fail-closed against false alarms: every uncertain check stays silent and sets CcCheckState.
import {
  CC_CAPS,
  CC_TYPES,
  type CcCheckState,
  type CcHealthKind,
  type CcTrayUse
} from '../../shared/ccinspector.ts'
import type { FileHash, RelPath } from '../../shared/model.ts'
import { hasEaKey, type EaIndexResult } from './ea-index.ts'
import type { InspectedPackage } from './package/index.ts'
import type { ScannedTrayItem, TrayScanResult } from './tray/index.ts'

/**
 * Resource types allowed inside a package for the "Not used in your saved Library (Tray)" filter (§6.4).
 * Includes CC_TYPES plus measured pure visual/mesh/texture asset types only (no tuning XML, SimData, scripts, or animations).
 */
export const CC_ASSET_TYPES: ReadonlySet<number> = new Set<number>([
  ...Object.values(CC_TYPES),
  0x00b2d882, // DST texture (measured in studio3d/package/types.ts and live 1.130 Mods/)
  0x2bc04edf, // LRLE CAS diffuse texture (measured in 1.130 ClientFullBuild* / v080-opus-feasibility.md)
  0x3453cf95, // RLE2 CAS diffuse/shadow texture (v080-opus-feasibility.md)
  0xba856c78, // RLES CAS specular texture (v080-opus-feasibility.md)
  0x01d0e75d, // MATD standalone material definition (studio3d/package/types.ts)
  0x03b4c61d, // LITE lamp lighting (studio3d/package/types.ts)
  0xac16fbec, // RMAP CAS region map (pure CAS texture metadata)
  0xd382bf57, // FTPT object footprint (studio3d/package/types.ts)
  0xd3044521, // RSLT object placement slots (studio3d/package/types.ts)
  0x8eaf13de // RIG mesh skeleton rig (studio3d/package/types.ts)
])

const MAX_32 = 0xffffffffn

export interface PackageAnalysisInput {
  relPath: RelPath
  groupId: string
  groupLabel: string
  groupFileCount: number
  groupHasScript: boolean
  bytes: number
  hash: FileHash
  inspected: InspectedPackage
}

export interface AnalyzedItem {
  packageIndex: number
  itemIndexInPackage: number
  health: CcHealthKind[]
  trayUse: CcTrayUse
  usedByTrayIndices: number[]
}

export interface AnalyzedPackage {
  health: CcHealthKind[]
  trayUse: CcTrayUse
}

export interface AnalysisOutput {
  packages: AnalyzedPackage[]
  items: AnalyzedItem[]
  meshCheck: CcCheckState
  notInTray: CcCheckState
  trayMatchedItemIndices: number[][]
}

function meshKey(type: number, instance: bigint): string {
  return `${type >>> 0}:${BigInt.asUintN(64, instance).toString(16)}`
}

function fullTgiKey(type: number, group: number, instance: bigint): string {
  return `${type >>> 0}:${group >>> 0}:${BigInt.asUintN(64, instance).toString(16)}`
}

/**
 * Runs all four §6 analyses purely over inspected packages, Tray items, and the EA key index.
 */
export function analyzeCcCollection(input: {
  packages: readonly PackageAnalysisInput[]
  tray: TrayScanResult
  eaIndex: EaIndexResult
  /** True when any package or item count cap was hit before analysis. */
  truncated: boolean
  maxItems?: number
  minMeshCheckedItems?: number
  maxMissingMeshShare?: number
}): AnalysisOutput {
  const { packages, tray, eaIndex, truncated } = input
  const maxItems = input.maxItems ?? CC_CAPS.maxItems
  const minMeshCheckedItems = input.minMeshCheckedItems ?? CC_CAPS.minMeshCheckedItems
  const maxMissingMeshShare = input.maxMissingMeshShare ?? CC_CAPS.maxMissingMeshShare

  const pkgHealthSets: Set<CcHealthKind>[] = packages.map(() => new Set<CcHealthKind>())
  const flatItems: Array<{
    flatIdx: number
    pkgIdx: number
    itemIdx: number
    health: Set<CcHealthKind>
    trayUse: CcTrayUse
    usedByTrayIndices: number[]
  }> = []

  // Indexes across Mods/ packages.
  const modsSuppliedMeshes = new Set<string>()
  const modsCaspInstances = new Set<bigint>()
  const modsObjectInstances = new Set<bigint>()
  const itemIndicesByInstance = new Map<bigint, number[]>()
  const tgiToPackages = new Map<string, Set<number>>()
  // Track which Mods packages reference a mesh (GEOM/MODL/MLOD) supplied by another package.
  const referencedMeshesByOtherPkg = new Map<string, Set<number>>()

  let anyPackageTooBigOrSkipped = false

  for (let p = 0; p < packages.length; p += 1) {
    const pkg = packages[p]!
    const ins = pkg.inspected
    if (ins.read === 'too-big' || ins.read === 'skipped' || ins.itemsTruncated) {
      anyPackageTooBigOrSkipped = true
    }

    // §6.1 broken-package: raised ONLY when read === 'broken' (proven DBPF/NONE/ZLIB damage).
    if (ins.read === 'broken' && ins.damaged) {
      pkgHealthSets[p]!.add('broken-package')
    }

    for (const m of ins.suppliedMeshes) {
      modsSuppliedMeshes.add(meshKey(m.type, m.instance))
    }

    for (const k of ins.definedItemKeys) {
      const keyStr = fullTgiKey(k.type, k.group, k.instance)
      let set = tgiToPackages.get(keyStr)
      if (!set) {
        set = new Set<number>()
        tgiToPackages.set(keyStr, set)
      }
      set.add(p)

      if (k.type === CC_TYPES.CASP) {
        modsCaspInstances.add(k.instance)
      } else if (k.type === CC_TYPES.COBJ || k.type === CC_TYPES.OBJD) {
        modsObjectInstances.add(k.instance)
      }
    }

    for (let i = 0; i < ins.items.length; i += 1) {
      if (flatItems.length >= maxItems) {
        anyPackageTooBigOrSkipped = true
        break
      }
      const item = ins.items[i]!
      const flatIdx = flatItems.length
      const h = new Set<CcHealthKind>()
      if (pkgHealthSets[p]!.has('broken-package')) {
        h.add('broken-package')
      }
      flatItems.push({
        flatIdx,
        pkgIdx: p,
        itemIdx: i,
        health: h,
        trayUse: 'unknown',
        usedByTrayIndices: []
      })

      if (item.instance > MAX_32) {
        let list = itemIndicesByInstance.get(item.instance)
        if (!list) {
          list = []
          itemIndicesByInstance.set(item.instance, list)
        }
        list.push(flatIdx)
      }

      for (const ref of item.meshRefs) {
        const mk = meshKey(ref.type, ref.instance)
        let callers = referencedMeshesByOtherPkg.get(mk)
        if (!callers) {
          callers = new Set<number>()
          referencedMeshesByOtherPkg.set(mk, callers)
        }
        callers.add(p)
      }
    }
  }

  // §6.3 shared-key: same (type, group, instance) of CASP/COBJ/OBJD in >= 2 different packages,
  // excluding byte-identical duplicates (all sharing packages hashed with the exact same SHA-256).
  const sharedKeyPackages = new Set<number>()
  for (const pkgIndices of tgiToPackages.values()) {
    if (pkgIndices.size < 2) continue
    const hashes = new Set<string>()
    let allHashed = true
    for (const p of pkgIndices) {
      const h = packages[p]!.hash
      if (h.status === 'hashed') {
        hashes.add(h.sha256)
      } else {
        allHashed = false
      }
    }
    if (allHashed && hashes.size === 1) {
      // Byte-identical copies belong to the existing duplicate-files rule, not shared-key.
      continue
    }
    for (const p of pkgIndices) {
      sharedKeyPackages.add(p)
      pkgHealthSets[p]!.add('shared-key')
    }
  }
  for (const item of flatItems) {
    if (sharedKeyPackages.has(item.pkgIdx)) {
      item.health.add('shared-key')
    }
  }

  // §6.2 missing-mesh: strict 6-clause guard.
  let meshCheck: CcCheckState
  if (eaIndex.status !== 'complete') {
    meshCheck = {
      state: 'off',
      why: eaIndex.why === 'no-game-files' ? 'no-game-files' : 'game-files-unreadable'
    }
  } else if (truncated || anyPackageTooBigOrSkipped) {
    meshCheck = { state: 'off', why: 'too-many' }
  } else {
    meshCheck = { state: 'on' }
    let checkedCount = 0
    const flaggedFlatIndices: number[] = []

    for (const entry of flatItems) {
      const item = packages[entry.pkgIdx]!.inspected.items[entry.itemIdx]!
      if (!item.fullDecode) continue
      const refs = item.meshRefs.filter((r) => r.instance !== 0n)
      if (refs.length === 0) continue

      checkedCount += 1
      let anyFound = false
      for (const r of refs) {
        if (modsSuppliedMeshes.has(meshKey(r.type, r.instance)) || hasEaKey(eaIndex.tables, r.type, r.instance)) {
          anyFound = true
          break
        }
      }
      if (!anyFound) {
        flaggedFlatIndices.push(entry.flatIdx)
      }
    }

    // Rule 6: keep flags only when fewer than maxMissingMeshShare (strictly < 25%) were flagged.
    if (checkedCount >= minMeshCheckedItems && flaggedFlatIndices.length / checkedCount >= maxMissingMeshShare) {
      meshCheck = { state: 'off', why: 'decoder-unsure' }
    } else {
      for (const idx of flaggedFlatIndices) {
        const entry = flatItems[idx]!
        entry.health.add('missing-mesh')
        pkgHealthSets[entry.pkgIdx]!.add('missing-mesh')
      }
    }
  }

  // Match Library (Tray/) candidates to Mods items (§6.4).
  const trayMatchedItemIndices: number[][] = tray.items.map(() => [])
  const usedPackages = new Set<number>()

  for (let t = 0; t < tray.items.length; t += 1) {
    const trayItem = tray.items[t]!
    const matchedForTray = new Set<number>()
    for (const cand of trayItem.candidates) {
      const list = itemIndicesByInstance.get(cand)
      if (!list) continue
      for (const flatIdx of list) {
        if (!matchedForTray.has(flatIdx)) {
          matchedForTray.add(flatIdx)
          const item = flatItems[flatIdx]!
          item.trayUse = 'used'
          item.usedByTrayIndices.push(t)
          usedPackages.add(item.pkgIdx)
        }
      }
    }
    trayMatchedItemIndices[t] = [...matchedForTray].sort((a, b) => a - b)
  }

  // §6.4 notInTray gate check.
  const notInTray = evaluateNotInTrayState(eaIndex, tray, modsCaspInstances, modsObjectInstances)

  // Clause 6 safety: a mesh-supplying package can only be proven unused by other Mods if every Mods package's
  // mesh references were decoded in full (otherwise a partial/broken/capped recolor could depend on it).
  const refsComplete =
    !truncated &&
    packages.every(
      (p) =>
        p.inspected.read === 'ok' &&
        !p.inspected.itemsTruncated &&
        p.inspected.items.every((i) => i.fullDecode)
    )

  // Determine per-package trayUse.
  const pkgTrayUse: CcTrayUse[] = packages.map((pkg, p) => {
    if (usedPackages.has(p)) return 'used'
    if (notInTray.state !== 'on' || eaIndex.status !== 'complete') return 'unknown'

    const ins = pkg.inspected
    // Clause 1: ok, at least one item, every item decoded.
    if (ins.read !== 'ok' || ins.items.length === 0 || !ins.allItemsDecoded) return 'unknown'
    // Clause 2: no script in group, and every resource type on CC_ASSET_TYPES.
    if (pkg.groupHasScript) return 'unknown'
    for (const t of ins.resourceTypes) {
      if (!CC_ASSET_TYPES.has(t)) return 'unknown'
    }
    // Clause 3: no CASP/COBJ/OBJD instance in EA index (excludes default replacements).
    for (const k of ins.definedItemKeys) {
      if (hasEaKey(eaIndex.tables, k.type, k.instance)) return 'unknown'
    }
    // Clause 4: every item's instance > 0xFFFFFFFF.
    for (const item of ins.items) {
      if (item.instance <= MAX_32) return 'unknown'
    }
    // Clause 5: no Library candidate equals any item instance (already guaranteed because !usedPackages.has(p)).
    // Clause 6: no OTHER Mods package refers to any GEOM/MODL/MLOD supplied by this package.
    if (ins.suppliedMeshes.length > 0 && !refsComplete) return 'unknown'
    for (const m of ins.suppliedMeshes) {
      const callers = referencedMeshesByOtherPkg.get(meshKey(m.type, m.instance))
      if (callers) {
        for (const callerPkg of callers) {
          if (callerPkg !== p) return 'unknown'
        }
      }
    }
    // Clause 7: not flagged shared-key.
    if (sharedKeyPackages.has(p)) return 'unknown'

    return 'not-used'
  })

  // Propagate package 'not-used' to items that are not 'used'.
  for (const item of flatItems) {
    if (item.trayUse !== 'used' && pkgTrayUse[item.pkgIdx] === 'not-used') {
      item.trayUse = 'not-used'
    }
  }

  return {
    packages: packages.map((_, p) => ({
      health: sortHealth(pkgHealthSets[p]!),
      trayUse: pkgTrayUse[p]!
    })),
    items: flatItems.map((entry) => ({
      packageIndex: entry.pkgIdx,
      itemIndexInPackage: entry.itemIdx,
      health: sortHealth(entry.health),
      trayUse: entry.trayUse,
      usedByTrayIndices: entry.usedByTrayIndices
    })),
    meshCheck,
    notInTray,
    trayMatchedItemIndices
  }
}

function evaluateNotInTrayState(
  eaIndex: EaIndexResult,
  tray: TrayScanResult,
  modsCaspInstances: ReadonlySet<bigint>,
  modsObjectInstances: ReadonlySet<bigint>
): CcCheckState {
  if (eaIndex.status !== 'complete') {
    return {
      state: 'off',
      why: eaIndex.why === 'no-game-files' ? 'no-game-files' : 'game-files-unreadable'
    }
  }
  if (tray.status !== 'ok') {
    return { state: 'off', why: 'library-unreadable' }
  }
  if (tray.truncated) {
    return { state: 'off', why: 'too-many' }
  }
  for (const item of tray.items) {
    if (item.read !== 'ok') {
      return { state: 'off', why: 'library-unreadable' }
    }
  }
  // Every household must match >= 1 CASP and every lot >= 1 COBJ/OBJD (in EA or Mods).
  for (const item of tray.items) {
    if (!trayItemMatchesKnownAsset(item, eaIndex, modsCaspInstances, modsObjectInstances)) {
      return { state: 'off', why: 'library-unreadable' }
    }
  }
  return { state: 'on' }
}

const MIN_EA_HOUSEHOLD_CASP_MATCHES = 3

function trayItemMatchesKnownAsset(
  item: ScannedTrayItem,
  eaIndex: Extract<EaIndexResult, { status: 'complete' }>,
  modsCaspInstances: ReadonlySet<bigint>,
  modsObjectInstances: ReadonlySet<bigint>
): boolean {
  if (item.kind === 'household') {
    for (const c of item.candidates) {
      if (modsCaspInstances.has(c) || hasEaKey(eaIndex.tables, CC_TYPES.CASP, c)) {
        return true
      }
    }
    // Base-game EA CASP IDs are <= 0xFFFFFFFF and come only from measured 1.130 outfit/base paths.
    // Need at least MIN_EA_HOUSEHOLD_CASP_MATCHES distinct hits AND >= 50% hit rate so stray 32-bit
    // numbers can never pass by chance.
    if (item.eaCandidates && item.eaCandidates.size >= MIN_EA_HOUSEHOLD_CASP_MATCHES) {
      let hits = 0
      for (const c of item.eaCandidates) {
        if (hasEaKey(eaIndex.tables, CC_TYPES.CASP, c)) {
          hits += 1
        }
      }
      if (hits >= MIN_EA_HOUSEHOLD_CASP_MATCHES && hits * 2 >= item.eaCandidates.size) {
        return true
      }
    }
    return false
  }
  if (item.kind === 'lot') {
    for (const c of item.candidates) {
      if (
        modsObjectInstances.has(c) ||
        hasEaKey(eaIndex.tables, CC_TYPES.COBJ, c) ||
        hasEaKey(eaIndex.tables, CC_TYPES.OBJD, c)
      ) {
        return true
      }
    }
    return false
  }
  // Room items do not need a household/lot asset match per §6.4.
  return true
}

const HEALTH_ORDER: readonly CcHealthKind[] = ['broken-package', 'missing-mesh', 'shared-key']

function sortHealth(set: ReadonlySet<CcHealthKind>): CcHealthKind[] {
  return HEALTH_ORDER.filter((h) => set.has(h))
}

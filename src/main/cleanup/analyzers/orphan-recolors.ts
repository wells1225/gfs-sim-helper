// Pure fail-closed orphan-recolor grouper and batch-eligibility guard (Opus #4 §3 & §4.6).
// Zero I/O. Never relies on Library usage to mark any file batch-eligible or pre-selected.
import type { CcCheckState } from '../../../shared/ccinspector.ts'
import type { RelPath } from '../../../shared/model.ts'
import type { AnalysisOutput, PackageAnalysisInput } from '../../ccinspector/analyze.ts'
import { hasEaKey, type EaIndexResult } from '../../ccinspector/ea-index.ts'
import type { InspectedPackage } from '../../ccinspector/package/index.ts'
import { formatInstanceHex } from '../../ccinspector/package/reader.ts'

export type CleanupVerdictKind =
  | 'exact-copy'
  | 'same-content'
  | 'inside-merged'
  | 'conflict'
  | 'replaces-game-item'
  | 'same-pieces'
  | 'missing-mesh'
  | 'broken'
  | 'could-not-compare'
  | 'not-checked'

export interface CleanupEligibilityInput {
  readonly verdict: CleanupVerdictKind | null
  readonly possibleOverlay: boolean
  readonly partOfScriptMod: boolean
  readonly suggestedKeep?: boolean
  readonly isMergedContainer?: boolean
}

export type EligibilityBlockReason =
  | 'none'
  | 'no-cleanup-verdict'
  | 'conflict'
  | 'replaces-game-item'
  | 'unverified'
  | 'possible-overlay'
  | 'merged-container'
  | 'suggested-keep'

export interface CleanupEligibility {
  readonly batchEligible: boolean
  readonly preselected: boolean
  readonly requiresConfirmation: boolean
  readonly blockedReason: EligibilityBlockReason
}

export interface OrphanRecolorPackage {
  readonly packageIndex: number
  readonly packageId: string | null
  readonly relPath: RelPath
  readonly itemCount: number
  readonly possibleOverlay: boolean
  readonly partOfScriptMod: boolean
  readonly batchEligible: boolean
  readonly preselected: boolean
}

export interface OrphanRecolorGroup {
  readonly meshKey: string
  readonly meshType: number
  readonly meshInstance: bigint
  readonly meshInstanceHex: string
  readonly packages: readonly OrphanRecolorPackage[]
  readonly recolorPackageIndices: readonly number[]
  readonly recolorRelPaths: readonly RelPath[]
  readonly itemCount: number
  readonly sameCreatorFolder: string | null
  readonly hasPossibleOverlayPackage: boolean
  readonly hasScriptModPackage: boolean
  readonly batchEligiblePackageCount: number
}

export interface OrphanRecolorAnalysis {
  readonly meshCheck: CcCheckState
  readonly groups: readonly OrphanRecolorGroup[]
  readonly totalOrphanItems: number
  readonly totalOrphanPackages: number
  readonly skippedEaHitCount: number
  readonly mayNeedSetAsideMesh: boolean
}

function hex8(value: number): string {
  return `0x${(value >>> 0).toString(16).toUpperCase().padStart(8, '0')}`
}

function meshLookupKey(type: number, instance: bigint): string {
  return `${type >>> 0}:${BigInt.asUintN(64, instance).toString(16)}`
}

function displayMeshKey(type: number, instance: bigint): string {
  return `${hex8(type)}:${formatInstanceHex(instance)}`
}

function topCreatorFolder(relPath: RelPath): string | null {
  const parts = relPath.split('/')
  return parts.length >= 2 && parts[0] ? parts[0] : null
}

/**
 * Opus #4 §4.6 rule 3 (overlay proxy): any package holding a fully decoded CAS item with zero mesh refs
 * is treated as a possible skin detail, makeup, tattoo, or skintone overlay.
 */
export function isPossibleOverlayPackage(inspected: InspectedPackage): boolean {
  for (const item of inspected.items) {
    if (item.kind === 'cas' && item.fullDecode && item.meshRefs.length === 0) {
      return true
    }
  }
  return false
}

/**
 * Pure structural eligibility guard (Opus #4 §2.4, §3.3, §4.6).
 * - Only proven cleanup verdicts can ever be batch-eligible.
 * - Library usage flags are never accepted and never grant eligibility.
 * - Possible skin-detail / overlay packages are never batch-eligible and never pre-selected.
 * - Script-mod packages are never pre-selected.
 * - Missing-mesh items are never pre-selected and always need explicit confirmation.
 */
export function evaluateCleanupEligibility(input: CleanupEligibilityInput): CleanupEligibility {
  if (input.suggestedKeep) {
    return {
      batchEligible: false,
      preselected: false,
      requiresConfirmation: false,
      blockedReason: 'suggested-keep'
    }
  }
  if (input.isMergedContainer) {
    return {
      batchEligible: false,
      preselected: false,
      requiresConfirmation: false,
      blockedReason: 'merged-container'
    }
  }
  if (input.possibleOverlay) {
    return {
      batchEligible: false,
      preselected: false,
      requiresConfirmation: false,
      blockedReason: 'possible-overlay'
    }
  }
  if (input.verdict === null) {
    return {
      batchEligible: false,
      preselected: false,
      requiresConfirmation: false,
      blockedReason: 'no-cleanup-verdict'
    }
  }

  switch (input.verdict) {
    case 'conflict':
      return {
        batchEligible: false,
        preselected: false,
        requiresConfirmation: false,
        blockedReason: 'conflict'
      }
    case 'replaces-game-item':
      return {
        batchEligible: false,
        preselected: false,
        requiresConfirmation: false,
        blockedReason: 'replaces-game-item'
      }
    case 'same-pieces':
    case 'could-not-compare':
    case 'not-checked':
      return {
        batchEligible: false,
        preselected: false,
        requiresConfirmation: false,
        blockedReason: 'unverified'
      }
    case 'missing-mesh':
      return {
        batchEligible: true,
        preselected: false,
        requiresConfirmation: true,
        blockedReason: 'none'
      }
    case 'exact-copy':
    case 'same-content':
    case 'inside-merged':
    case 'broken':
      return {
        batchEligible: true,
        preselected: !input.partOfScriptMod,
        requiresConfirmation: false,
        blockedReason: 'none'
      }
  }
}

function offResult(why: Extract<CcCheckState, { state: 'off' }>['why'], mayNeedSetAsideMesh: boolean): OrphanRecolorAnalysis {
  return {
    meshCheck: { state: 'off', why },
    groups: [],
    totalOrphanItems: 0,
    totalOrphanPackages: 0,
    skippedEaHitCount: 0,
    mayNeedSetAsideMesh
  }
}

/**
 * Groups `missing-mesh` items by their first missing mesh key under strict fail-closed guards (Opus #4 §3.2):
 * - Requires `analysis.meshCheck.state === 'on'`
 * - Requires `eaIndex.status === 'complete'`
 * - G7: Requires non-empty matching `eaIndex.gameVersion === gameVersion`
 * - Requires a complete scan in which every package was read successfully
 * - Defense-in-depth: skips any item whose non-zero mesh ref matches `eaIndex.tables` or a Mods mesh
 * - Only fully decoded packages with every item orphaned and no supplied meshes can be batch-eligible
 * - Never marks possible skin-detail / overlay packages batch-eligible or pre-selected
 */
export function analyzeOrphanRecolors(input: {
  packages: readonly PackageAnalysisInput[]
  analysis: AnalysisOutput
  eaIndex: EaIndexResult
  gameVersion: string | null | undefined
  truncated?: boolean
  hasActiveSetAsideHistory?: boolean
  packageIdByIndex?: readonly (string | null)[]
}): OrphanRecolorAnalysis {
  const mayNeedSetAsideMesh = Boolean(input.hasActiveSetAsideHistory)

  if (input.analysis.meshCheck.state !== 'on') {
    return offResult(input.analysis.meshCheck.why, mayNeedSetAsideMesh)
  }

  if (input.eaIndex.status !== 'complete') {
    return offResult(input.eaIndex.why === 'no-game-files' ? 'no-game-files' : 'game-files-unreadable', mayNeedSetAsideMesh)
  }

  // G7: explicit version match between EA index and current game install.
  const scanVersion = (input.gameVersion ?? '').trim()
  const indexVersion = input.eaIndex.gameVersion.trim()
  if (scanVersion === '' || indexVersion === '' || scanVersion !== indexVersion) {
    return offResult('game-files-unreadable', mayNeedSetAsideMesh)
  }

  if (input.truncated) {
    return offResult('too-many', mayNeedSetAsideMesh)
  }

  const modsSuppliedMeshes = new Set<string>()
  for (const pkg of input.packages) {
    const ins = pkg.inspected
    if (ins.read === 'too-big' || ins.read === 'skipped' || ins.itemsTruncated) {
      return offResult('too-many', mayNeedSetAsideMesh)
    }
    // An unreadable or broken package could supply a mesh that appears to be missing.
    if (ins.read !== 'ok') return offResult('decoder-unsure', mayNeedSetAsideMesh)
    for (const mesh of ins.suppliedMeshes) {
      modsSuppliedMeshes.add(meshLookupKey(mesh.type, mesh.instance))
    }
  }

  const overlayByPkg = input.packages.map((pkg) => isPossibleOverlayPackage(pkg.inspected))

  const groupBuckets = new Map<
    string,
    {
      meshKey: string
      meshType: number
      meshInstance: bigint
      meshInstanceHex: string
      itemCount: number
      pkgItemCounts: Map<number, number>
    }
  >()

  let totalOrphanItems = 0
  let skippedEaHitCount = 0
  const orphanItemsByPkg = new Map<number, Set<number>>()

  for (const analyzedItem of input.analysis.items) {
    if (!analyzedItem.health.includes('missing-mesh')) continue
    const pkg = input.packages[analyzedItem.packageIndex]
    const decoded = pkg?.inspected.items[analyzedItem.itemIndexInPackage]
    if (!pkg || !decoded || !decoded.fullDecode) continue

    const nonZeroRefs = decoded.meshRefs.filter((ref) => ref.instance !== 0n)
    if (nonZeroRefs.length === 0) continue

    // Defense-in-depth fail-closed check against EA index and Mods-supplied meshes.
    let foundInEa = false
    let foundInMods = false
    for (const ref of nonZeroRefs) {
      if (hasEaKey(input.eaIndex.tables, ref.type, ref.instance)) {
        foundInEa = true
        break
      }
      if (modsSuppliedMeshes.has(meshLookupKey(ref.type, ref.instance))) {
        foundInMods = true
        break
      }
    }
    if (foundInEa) {
      skippedEaHitCount += 1
      continue
    }
    if (foundInMods) {
      continue
    }

    // Batch cleanup moves a whole file. Count distinct verified items across all mesh groups.
    let orphanItems = orphanItemsByPkg.get(analyzedItem.packageIndex)
    if (!orphanItems) {
      orphanItems = new Set<number>()
      orphanItemsByPkg.set(analyzedItem.packageIndex, orphanItems)
    }
    if (orphanItems.has(analyzedItem.itemIndexInPackage)) continue
    orphanItems.add(analyzedItem.itemIndexInPackage)

    const firstMissing = nonZeroRefs[0]!
    const key = displayMeshKey(firstMissing.type, firstMissing.instance)
    let bucket = groupBuckets.get(key)
    if (!bucket) {
      bucket = {
        meshKey: key,
        meshType: firstMissing.type >>> 0,
        meshInstance: BigInt.asUintN(64, firstMissing.instance),
        meshInstanceHex: formatInstanceHex(firstMissing.instance),
        itemCount: 0,
        pkgItemCounts: new Map<number, number>()
      }
      groupBuckets.set(key, bucket)
    }

    bucket.itemCount += 1
    bucket.pkgItemCounts.set(
      analyzedItem.packageIndex,
      (bucket.pkgItemCounts.get(analyzedItem.packageIndex) ?? 0) + 1
    )
    totalOrphanItems += 1
  }

  const groups: OrphanRecolorGroup[] = []
  for (const bucket of groupBuckets.values()) {
    const pkgIndices = [...bucket.pkgItemCounts.keys()].sort((a, b) => a - b)
    const packages: OrphanRecolorPackage[] = pkgIndices.map((pkgIdx) => {
      const pkg = input.packages[pkgIdx]!
      const possibleOverlay = overlayByPkg[pkgIdx] ?? false
      const partOfScriptMod = pkg.groupHasScript
      // Moving the file also moves its meshes. Item references miss unjoined OBJDs and
      // external MLODs referenced by a MODL, so absence of a visible consumer proves nothing.
      const onlyOrphans =
        pkg.inspected.suppliedMeshes.length === 0 &&
        pkg.inspected.allItemsDecoded &&
        orphanItemsByPkg.get(pkgIdx)?.size === pkg.inspected.items.length
      const elig = evaluateCleanupEligibility({
        verdict: onlyOrphans ? 'missing-mesh' : null,
        possibleOverlay,
        partOfScriptMod
      })
      return {
        packageIndex: pkgIdx,
        packageId: input.packageIdByIndex?.[pkgIdx] ?? null,
        relPath: pkg.relPath,
        itemCount: bucket.pkgItemCounts.get(pkgIdx) ?? 0,
        possibleOverlay,
        partOfScriptMod,
        batchEligible: elig.batchEligible,
        preselected: elig.preselected
      }
    })

    const folders = new Set(packages.map((p) => topCreatorFolder(p.relPath)))
    const onlyFolder = folders.size === 1 ? [...folders][0]! : null

    groups.push({
      meshKey: bucket.meshKey,
      meshType: bucket.meshType,
      meshInstance: bucket.meshInstance,
      meshInstanceHex: bucket.meshInstanceHex,
      packages,
      recolorPackageIndices: pkgIndices,
      recolorRelPaths: packages.map((p) => p.relPath),
      itemCount: bucket.itemCount,
      sameCreatorFolder: onlyFolder,
      hasPossibleOverlayPackage: packages.some((p) => p.possibleOverlay),
      hasScriptModPackage: packages.some((p) => p.partOfScriptMod),
      batchEligiblePackageCount: packages.filter((p) => p.batchEligible).length
    })
  }

  groups.sort((a, b) => b.itemCount - a.itemCount || (a.meshKey < b.meshKey ? -1 : a.meshKey > b.meshKey ? 1 : 0))

  return {
    meshCheck: { state: 'on' },
    groups,
    totalOrphanItems,
    totalOrphanPackages: orphanItemsByPkg.size,
    skippedEaHitCount,
    mayNeedSetAsideMesh
  }
}

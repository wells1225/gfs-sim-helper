// @vitest-environment node
// Unit tests for fail-closed orphan-recolor grouping and skin-detail / trayUse eligibility guards (Opus #4 §3, §4.6).
import { describe, expect, it } from 'vitest'
import { CC_TYPES } from '../../../shared/ccinspector.ts'
import { analyzeCcCollection, type AnalysisOutput, type PackageAnalysisInput } from '../../ccinspector/analyze.ts'
import type { EaIndexResult } from '../../ccinspector/ea-index.ts'
import type { DecodedPackageItem, InspectedPackage } from '../../ccinspector/package/index.ts'
import { formatInstanceHex } from '../../ccinspector/package/reader.ts'
import type { TrayScanResult } from '../../ccinspector/tray/index.ts'
import {
  analyzeOrphanRecolors,
  evaluateCleanupEligibility,
  isPossibleOverlayPackage
} from './orphan-recolors.ts'

const EMPTY_TRAY: TrayScanResult = {
  status: 'ok',
  items: [],
  skipped: 0,
  truncated: false
}

function makeEaIndex(geomInstances: readonly bigint[], gameVersion = '1.130.0.1000'): EaIndexResult {
  const geom = new BigUint64Array(geomInstances.length)
  for (let i = 0; i < geomInstances.length; i += 1) geom[i] = geomInstances[i]!
  geom.sort()
  return {
    status: 'complete',
    installPath: '/fake/install',
    gameVersion,
    packageCount: 1,
    totalKeys: geom.length,
    tables: {
      casp: new BigUint64Array(0),
      cobj: new BigUint64Array(0),
      objd: new BigUint64Array(0),
      geom,
      modl: new BigUint64Array(0),
      mlod: new BigUint64Array(0)
    }
  }
}

function makeCasItem(instance: bigint, meshInstances: readonly bigint[], fullDecode = true): DecodedPackageItem {
  return {
    kind: 'cas',
    name: `Item ${instance.toString(16)}`,
    group: 0,
    instance,
    instanceHex: formatInstanceHex(instance),
    fullDecode,
    meshRefs: meshInstances.map((m) => ({
      type: CC_TYPES.GEOM,
      group: 0,
      instance: m,
      instanceHex: formatInstanceHex(m)
    })),
    embeddedThumb: null
  }
}

function makePkg(
  relPath: string,
  items: DecodedPackageItem[],
  opts: {
    suppliedMeshes?: Array<{ type: number; instance: bigint }>
    groupHasScript?: boolean
    read?: InspectedPackage['read']
  } = {}
): PackageAnalysisInput {
  const inspected: InspectedPackage = {
    read: opts.read ?? 'ok',
    damaged: false,
    itemsTruncated: false,
    allItemsDecoded: items.length > 0 && items.every((i) => i.fullDecode),
    resourceTypes: [CC_TYPES.CASP],
    definedItemKeys: items.map((i) => ({
      type: CC_TYPES.CASP,
      group: i.group,
      instance: i.instance,
      instanceHex: i.instanceHex
    })),
    suppliedMeshes: opts.suppliedMeshes ?? [],
    items,
    perf: null
  }
  return {
    relPath,
    groupId: 'dir:' + relPath.split('/')[0]!.toLowerCase(),
    groupLabel: relPath.split('/')[0]!,
    groupFileCount: 1,
    groupHasScript: opts.groupHasScript ?? false,
    bytes: 4096,
    hash: { status: 'not-needed' },
    inspected
  }
}

function analyzePackages(packages: PackageAnalysisInput[], eaMeshes: bigint[] = []) {
  const eaIndex = makeEaIndex(eaMeshes)
  const analysis = analyzeCcCollection({ packages, tray: EMPTY_TRAY, eaIndex, truncated: false })
  return analyzeOrphanRecolors({ packages, analysis, eaIndex, gameVersion: '1.130.0.1000' })
}

describe('analyzeOrphanRecolors & evaluateCleanupEligibility', () => {
  it('groups missing-mesh recolors by missing mesh key and skips EA-index & Mods mesh hits', () => {
    const eaMesh = 0x000000010000aaaan
    const modsMesh = 0x000000010000bbbbn
    const missingMesh = 0x000000010000ccccn
    const eaIndex = makeEaIndex([eaMesh])

    const packages: PackageAnalysisInput[] = [
      makePkg('CreatorA/mesh-provider.package', [], {
        suppliedMeshes: [{ type: CC_TYPES.GEOM, instance: modsMesh }]
      }),
      makePkg('CreatorA/recolor-ea.package', [makeCasItem(0x0000000200000001n, [eaMesh])]),
      makePkg('CreatorA/recolor-mods.package', [makeCasItem(0x0000000200000002n, [modsMesh])]),
      makePkg('CreatorA/orphan-1.package', [makeCasItem(0x0000000200000003n, [missingMesh])]),
      makePkg('CreatorA/orphan-2.package', [makeCasItem(0x0000000200000004n, [missingMesh])])
    ]

    const analysis = analyzeCcCollection({
      packages,
      tray: EMPTY_TRAY,
      eaIndex,
      truncated: false
    })

    const res = analyzeOrphanRecolors({
      packages,
      analysis,
      eaIndex,
      gameVersion: '1.130.0.1000',
      hasActiveSetAsideHistory: true,
      packageIdByIndex: ['p0', 'p1', 'p2', 'p3', 'p4']
    })

    expect(res.meshCheck).toEqual({ state: 'on' })
    expect(res.mayNeedSetAsideMesh).toBe(true)
    expect(res.groups).toHaveLength(1)
    expect(res.totalOrphanItems).toBe(2)
    expect(res.totalOrphanPackages).toBe(2)

    const group = res.groups[0]!
    expect(group.meshInstance).toBe(missingMesh)
    expect(group.sameCreatorFolder).toBe('CreatorA')
    expect(group.recolorRelPaths).toEqual(['CreatorA/orphan-1.package', 'CreatorA/orphan-2.package'])
    // Missing-mesh packages are never pre-selected.
    expect(group.packages.every((p) => p.preselected === false && p.batchEligible === true)).toBe(true)
  })

  it('reports an orphan but keeps its nine working siblings out of batch cleanup', () => {
    const workingMesh = 0x10000aaaan
    const pkg = makePkg('CreatorA/mixed.package', [
      makeCasItem(1n, [0x10000ccccn]),
      ...Array.from({ length: 9 }, (_, i) => makeCasItem(BigInt(i + 2), [workingMesh]))
    ])
    const res = analyzePackages([pkg], [workingMesh])

    expect(res.totalOrphanItems).toBe(1)
    expect(res.groups[0]!.packages[0]).toMatchObject({ itemCount: 1, batchEligible: false, preselected: false })
    expect(res.groups[0]!.batchEligiblePackageCount).toBe(0)
  })

  it('keeps an orphan in the report but protects its mesh when another package uses it', () => {
    const missing = 0x10000ccccn
    const supplied = 0x10000bbben
    const provider = makePkg('A/provider.package', [makeCasItem(1n, [missing])], {
      suppliedMeshes: [{ type: CC_TYPES.GEOM, instance: supplied }]
    })
    const working = makePkg('B/working.package', [makeCasItem(2n, [supplied])])
    const independent = makePkg('A/plain.package', [makeCasItem(3n, [missing])])
    for (const packages of [[provider, working, independent], [working, provider, independent]]) {
      const result = analyzePackages(packages)
      expect(result.totalOrphanItems).toBe(2)
      expect(result.groups).toHaveLength(1)
      expect(result.groups[0]!.packages).toMatchObject([
        { relPath: provider.relPath, batchEligible: false, preselected: false },
        { relPath: independent.relPath, batchEligible: true, preselected: false }
      ])
      expect(result.groups[0]!.batchEligiblePackageCount).toBe(1)
    }
  })

  it('protects a mesh provider when an incomplete item could hide a dependency', () => {
    const provider = makePkg('A/provider.package', [makeCasItem(1n, [0x10000ccccn])], {
      suppliedMeshes: [{ type: CC_TYPES.GEOM, instance: 0x10000bbben }]
    })
    const partial = makePkg('B/partial.package', [makeCasItem(2n, [], false)])
    const result = analyzePackages([provider, partial])
    expect(result.groups[0]!.packages[0]).toMatchObject({ batchEligible: false, preselected: false })
  })

  it('does not assume a mesh is unused just because no decoded item refers to it', () => {
    const provider = makePkg('A/provider.package', [makeCasItem(1n, [0x10000ccccn])], {
      suppliedMeshes: [{ type: CC_TYPES.GEOM, instance: 0x10000bbben }]
    })
    const other = makePkg('B/other.package', [makeCasItem(2n, [0x10000aaaan])])
    const packages = [provider, other]
    const eaMeshes = [0x10000aaaan]
    expect(analyzePackages(packages, eaMeshes).groups[0]!.batchEligiblePackageCount).toBe(0)
    // A defined item may be missing from the decoded list altogether.
    other.inspected.allItemsDecoded = false
    other.inspected.items = []
    expect(analyzePackages(packages, eaMeshes).groups[0]!.batchEligiblePackageCount).toBe(0)
  })

  it('protects a MODL referenced by an OBJD without a matching COBJ alongside a decoded CAS item', () => {
    const provider = makePkg('A/model.package', [makeCasItem(1n, [0x10000ccccn])], {
      suppliedMeshes: [{ type: CC_TYPES.MODL, instance: 0x10000bbben }]
    })
    // Only joined objects appear in items. A separate OBJD's model reference is not visible.
    const other = makePkg('B/mixed.package', [makeCasItem(2n, [0x10000aaaan])])
    other.inspected.definedItemKeys.push({ type: CC_TYPES.OBJD, group: 0, instance: 3n, instanceHex: formatInstanceHex(3n) })
    other.inspected.resourceTypes.push(CC_TYPES.OBJD)
    expect(other.inspected.allItemsDecoded).toBe(true)
    for (const packages of [[provider, other], [other, provider]]) {
      const result = analyzePackages(packages, [0x10000aaaan])
      expect(result.groups[0]!.packages[0]).toMatchObject({ relPath: provider.relPath, batchEligible: false })
    }
  })

  it('protects an external MLOD even when the inspected object only lists a direct MODL reference', () => {
    const model = 0x10000bbben
    const provider = makePkg('A/lod.package', [makeCasItem(1n, [0x10000ccccn])], {
      suppliedMeshes: [{ type: CC_TYPES.MLOD, instance: model }]
    })
    const object = makeCasItem(2n, [model])
    object.kind = 'object'
    object.meshRefs[0]!.type = CC_TYPES.MODL
    const other = makePkg('B/object.package', [object], {
      suppliedMeshes: [{ type: CC_TYPES.MODL, instance: model }]
    })
    other.inspected.resourceTypes = [CC_TYPES.COBJ, CC_TYPES.OBJD, CC_TYPES.MODL]
    other.inspected.definedItemKeys = [CC_TYPES.COBJ, CC_TYPES.OBJD].map((type) => ({
      type, group: 0, instance: object.instance, instanceHex: object.instanceHex
    }))
    for (const packages of [[provider, other], [other, provider]]) {
      const result = analyzePackages(packages)
      expect(result.groups[0]!.packages[0]).toMatchObject({ relPath: provider.relPath, batchEligible: false })
      expect(result.groups[0]!.batchEligiblePackageCount).toBe(0)
    }
  })

  it('cannot count the same orphan twice to qualify a mixed package', () => {
    const eaIndex = makeEaIndex([0x10000aaaan])
    const packages = [
      makePkg('CreatorA/mixed.package', [makeCasItem(1n, [0x10000ccccn]), makeCasItem(2n, [0x10000aaaan])])
    ]
    const analysis = analyzeCcCollection({ packages, tray: EMPTY_TRAY, eaIndex, truncated: false })
    analysis.items.push(analysis.items[0]!)
    const res = analyzeOrphanRecolors({ packages, analysis, eaIndex, gameVersion: '1.130.0.1000' })

    expect(res.groups[0]!.packages[0]).toMatchObject({ itemCount: 1, batchEligible: false })
    expect(res.totalOrphanItems).toBe(1)
  })

  it('blocks an orphan packaged with an undecoded CAS item without blocking other packages', () => {
    const missingMesh = 0x10000ccccn
    const res = analyzePackages([
      makePkg('CreatorA/partial.package', [makeCasItem(1n, [missingMesh]), makeCasItem(2n, [], false)]),
      makePkg('CreatorA/orphan.package', [makeCasItem(3n, [missingMesh])])
    ])

    expect(res.groups[0]!.packages.map((pkg) => pkg.batchEligible)).toEqual([false, true])
    expect(res.groups[0]!.batchEligiblePackageCount).toBe(1)
  })

  it('requires a complete package decode even when every listed item has decoded mesh refs', () => {
    const pkg = makePkg('CreatorA/partial-object.package', [
      { ...makeCasItem(1n, [0x10000ccccn]), kind: 'object' }
    ])
    // The object definition decoded, but the catalog resource did not.
    pkg.inspected.allItemsDecoded = false
    const res = analyzePackages([pkg])

    expect(res.groups[0]!.packages[0]!.batchEligible).toBe(false)
  })

  it('allows a fully orphaned package across different missing mesh groups', () => {
    const res = analyzePackages([
      makePkg('CreatorA/orphans.package', [makeCasItem(1n, [0x10000ccccn]), makeCasItem(2n, [0x10000ddddn])])
    ])

    expect(res.totalOrphanPackages).toBe(1)
    expect(res.groups).toHaveLength(2)
    for (const group of res.groups) {
      expect(group.packages[0]).toMatchObject({ itemCount: 1, batchEligible: true, preselected: false })
    }
  })

  it.each(['unreadable', 'broken'] as const)('turns off missing-mesh results when a provider is %s', (read) => {
    const res = analyzePackages([
      makePkg('CreatorA/recolor.package', [makeCasItem(1n, [0x10000ccccn])]),
      makePkg('CreatorA/provider.package', [], { read })
    ])

    expect(res.meshCheck).toEqual({ state: 'off', why: 'decoder-unsure' })
    expect(res.groups).toEqual([])
    expect(res.totalOrphanItems).toBe(0)
    expect(res.totalOrphanPackages).toBe(0)
  })

  it('fails closed on incomplete EA index, G7 game-version mismatch, and defense-in-depth EA-index hit', () => {
    const eaMesh = 0x000000010000aaaan
    const missingMesh = 0x000000010000ccccn
    const eaIndex = makeEaIndex([eaMesh], '1.130.0.1000')
    const packages = [makePkg('CreatorA/orphan.package', [makeCasItem(0x0000000200000001n, [missingMesh])])]
    const analysis = analyzeCcCollection({ packages, tray: EMPTY_TRAY, eaIndex, truncated: false })

    // Unavailable EA index -> off
    const unavail = analyzeOrphanRecolors({
      packages,
      analysis,
      eaIndex: { status: 'unavailable', why: 'no-game-files' },
      gameVersion: '1.130.0.1000'
    })
    expect(unavail.meshCheck).toEqual({ state: 'off', why: 'no-game-files' })
    expect(unavail.groups).toEqual([])

    // G7 version mismatch -> off (game-files-unreadable)
    const mismatch = analyzeOrphanRecolors({
      packages,
      analysis,
      eaIndex,
      gameVersion: '1.131.0.1000'
    })
    expect(mismatch.meshCheck).toEqual({ state: 'off', why: 'game-files-unreadable' })
    expect(mismatch.groups).toEqual([])

    // Empty gameVersion -> off
    const emptyVer = analyzeOrphanRecolors({
      packages,
      analysis,
      eaIndex,
      gameVersion: ''
    })
    expect(emptyVer.meshCheck).toEqual({ state: 'off', why: 'game-files-unreadable' })

    // Defense-in-depth: even if a synthetic AnalysisOutput wrongly flagged an EA mesh item as missing-mesh,
    // analyzeOrphanRecolors re-checks eaIndex.tables and skips it!
    const eaPkg = [makePkg('CreatorA/ea-recolor.package', [makeCasItem(0x0000000200000099n, [eaMesh])])]
    const forgedAnalysis: AnalysisOutput = {
      packages: [{ health: ['missing-mesh'], trayUse: 'unknown' }],
      items: [{ packageIndex: 0, itemIndexInPackage: 0, health: ['missing-mesh'], trayUse: 'unknown', usedByTrayIndices: [] }],
      meshCheck: { state: 'on' },
      notInTray: { state: 'off', why: 'library-unreadable' },
      trayMatchedItemIndices: []
    }
    const skipped = analyzeOrphanRecolors({
      packages: eaPkg,
      analysis: forgedAnalysis,
      eaIndex,
      gameVersion: '1.130.0.1000'
    })
    expect(skipped.groups).toEqual([])
    expect(skipped.skippedEaHitCount).toBe(1)
  })

  it('never marks skin-detail / overlay packages or trayUse=not-used items batch-eligible', () => {
    const missingMesh = 0x000000010000ddddn
    const eaIndex = makeEaIndex([0x000000010000aaaan])

    // Package holds both a missing-mesh CAS item AND a skin-detail/overlay CASP (meshRefs.length === 0).
    const overlayPkg = makePkg('CreatorB/skin-detail-combo.package', [
      makeCasItem(0x0000000200000010n, [missingMesh]),
      makeCasItem(0x0000000200000011n, []) // skin-detail / tattoo / makeup overlay proxy
    ])
    expect(isPossibleOverlayPackage(overlayPkg.inspected)).toBe(true)

    const analysis = analyzeCcCollection({
      packages: [overlayPkg],
      tray: EMPTY_TRAY,
      eaIndex,
      truncated: false
    })

    const res = analyzeOrphanRecolors({
      packages: [overlayPkg],
      analysis,
      eaIndex,
      gameVersion: '1.130.0.1000'
    })
    expect(res.groups).toHaveLength(1)
    expect(res.groups[0]!.hasPossibleOverlayPackage).toBe(true)
    expect(res.groups[0]!.batchEligiblePackageCount).toBe(0)
    expect(res.groups[0]!.packages[0]!.batchEligible).toBe(false)
    expect(res.groups[0]!.packages[0]!.preselected).toBe(false)

    // §4.6 rule 1: trayUse: 'not-used' alone (with no cleanup verdict) is NEVER batch-eligible or pre-selected.
    const trayNotUsedOnly = {
      trayUse: 'not-used' as const,
      verdict: null,
      possibleOverlay: false,
      partOfScriptMod: false
    }
    const trayElig = evaluateCleanupEligibility(trayNotUsedOnly)
    expect(trayElig.batchEligible).toBe(false)
    expect(trayElig.preselected).toBe(false)
    expect(trayElig.blockedReason).toBe('no-cleanup-verdict')

    // Even a same-content extra that is a possible skin-detail overlay is never batch-eligible or pre-selected.
    const overlaySameContent = evaluateCleanupEligibility({
      verdict: 'same-content',
      possibleOverlay: true,
      partOfScriptMod: false
    })
    expect(overlaySameContent.batchEligible).toBe(false)
    expect(overlaySameContent.preselected).toBe(false)
    expect(overlaySameContent.blockedReason).toBe('possible-overlay')

    // A script-mod package is never pre-selected even for same-content.
    const scriptSameContent = evaluateCleanupEligibility({
      verdict: 'same-content',
      possibleOverlay: false,
      partOfScriptMod: true
    })
    expect(scriptSameContent.batchEligible).toBe(true)
    expect(scriptSameContent.preselected).toBe(false)
  })
})

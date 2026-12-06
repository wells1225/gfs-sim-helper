// @vitest-environment node
// PR 3 tests for §6 health/Tray analysis, snapshot assembly, and the v08-cc-inspector fixture.
import { mkdtemp, rm, unlink } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { generateFixture, loadSpec } from '../../../scripts/fixtures/make-fixture.ts'
import { CC_TYPES } from '../../shared/ccinspector.ts'
import { buildInventory } from '../inventory/index.ts'
import { analyzeCcCollection, type PackageAnalysisInput } from './analyze.ts'
import { buildEaKeyIndex, type EaIndexResult } from './ea-index.ts'
import { formatInstanceHex, inspectPackageFile, type DecodedPackageItem, type InspectedPackage } from './package/index.ts'
import { assembleSnapshot, querySnapshotItems, querySnapshotTrayDetail, querySnapshotTrayList } from './snapshot.ts'
import { scanTrayFolder, type TrayScanResult } from './tray/index.ts'

const tempDirs: string[] = []

async function makeTempDir(prefix: string): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), prefix))
  tempDirs.push(dir)
  return dir
}

afterEach(async () => {
  while (tempDirs.length > 0) {
    await rm(tempDirs.pop()!, { recursive: true, force: true })
  }
})

function makeEaComplete(opts: {
  geom?: bigint[]
  casp?: bigint[]
  objd?: bigint[]
  cobj?: bigint[]
  modl?: bigint[]
  mlod?: bigint[]
} = {}): EaIndexResult {
  const toArr = (xs: bigint[] = []): BigUint64Array => {
    const a = new BigUint64Array(xs)
    a.sort()
    return a
  }
  return {
    status: 'complete',
    installPath: 'C:/Sims4',
    gameVersion: '1.130.60.1030',
    packageCount: 1,
    totalKeys: 1000,
    tables: {
      casp: toArr(opts.casp ?? [0x0000000500000001n]),
      cobj: toArr(opts.cobj ?? []),
      objd: toArr(opts.objd ?? [0x0000000600000001n]),
      geom: toArr(opts.geom ?? [0x0000000400000001n]),
      modl: toArr(opts.modl ?? [0x0000000700000001n]),
      mlod: toArr(opts.mlod ?? [])
    }
  }
}

function makeItem(inst: bigint, opts: Partial<DecodedPackageItem> = {}): DecodedPackageItem {
  return {
    kind: opts.kind ?? 'cas',
    name: opts.name ?? `Item ${inst.toString(16)}`,
    group: opts.group ?? 0,
    instance: inst,
    instanceHex: formatInstanceHex(inst),
    fullDecode: opts.fullDecode ?? true,
    meshRefs: opts.meshRefs ?? [],
    embeddedThumb: opts.embeddedThumb ?? null
  }
}

function makePkgInput(
  relPath: string,
  items: DecodedPackageItem[],
  overrides: Partial<PackageAnalysisInput> & { inspectedOverrides?: Partial<InspectedPackage> } = {}
): PackageAnalysisInput {
  const definedItemKeys = items.map((i) => ({
    type: i.kind === 'cas' ? CC_TYPES.CASP : CC_TYPES.COBJ,
    group: i.group,
    instance: i.instance,
    instanceHex: i.instanceHex
  }))
  const inspected: InspectedPackage = {
    read: 'ok',
    damaged: false,
    itemsTruncated: false,
    allItemsDecoded: items.length > 0 && items.every((i) => i.fullDecode),
    resourceTypes: [items[0]?.kind === 'object' ? CC_TYPES.COBJ : CC_TYPES.CASP],
    definedItemKeys,
    suppliedMeshes: [],
    items,
    perf: null,
    ...overrides.inspectedOverrides
  }
  return {
    relPath,
    groupId: overrides.groupId ?? `file:${relPath.toLowerCase()}`,
    groupLabel: overrides.groupLabel ?? relPath,
    groupFileCount: overrides.groupFileCount ?? 1,
    groupHasScript: overrides.groupHasScript ?? false,
    bytes: overrides.bytes ?? 1024,
    hash: overrides.hash ?? { status: 'not-needed' },
    inspected
  }
}

function cleanTray(candidates: bigint[] = [0x0000000500000001n]): TrayScanResult {
  return {
    status: 'ok',
    skipped: 0,
    truncated: false,
    items: [
      {
        instanceHex: '0x0001020304050001',
        kind: 'household',
        title: 'Test Family',
        creator: 'Tester',
        modifiedAt: '2026-12-03T12:00:00.000Z',
        thumbPaths: [],
        candidates: new Set(candidates),
        read: 'ok'
      }
    ]
  }
}

describe('analyzeCcCollection §6 health & Library rules', () => {
  it('§6.1 broken-package: raises only for proven broken packages and stays silent for unreadable/too-big/partial', () => {
    const broken = makePkgInput('bad.package', [], { inspectedOverrides: { read: 'broken', damaged: true } })
    const unreadable = makePkgInput('locked.package', [], { inspectedOverrides: { read: 'unreadable', damaged: false } })
    const tooBig = makePkgInput('huge.package', [], { inspectedOverrides: { read: 'too-big', damaged: false } })
    const partial = makePkgInput('refpack_partial.package', [makeItem(0x1000000100000001n, { fullDecode: false })])

    const out = analyzeCcCollection({
      packages: [broken, unreadable, tooBig, partial],
      tray: cleanTray(),
      eaIndex: makeEaComplete(),
      truncated: false
    })
    expect(out.packages[0]!.health).toEqual(['broken-package'])
    expect(out.packages[1]!.health).toEqual([])
    expect(out.packages[2]!.health).toEqual([])
    expect(out.packages[3]!.health).toEqual([])
  })

  it('§6.2 missing-mesh: checks every raise and stay-silent clause, including missing EA index, too-many, partial CASP, and 25% cut-off', () => {
    const missingRef = [{ type: CC_TYPES.GEOM, group: 0, instance: 0x9999999900000001n, instanceHex: formatInstanceHex(0x9999999900000001n) }]
    const eaRef = [{ type: CC_TYPES.GEOM, group: 0, instance: 0x0000000400000001n, instanceHex: formatInstanceHex(0x0000000400000001n) }]
    const modsRef = [{ type: CC_TYPES.GEOM, group: 0, instance: 0x2000000100000001n, instanceHex: formatInstanceHex(0x2000000100000001n) }]

    const pkgMissing = makePkgInput('missing.package', [makeItem(0x1000000100000001n, { meshRefs: missingRef })])
    const pkgEaOk = makePkgInput('ea-ok.package', [makeItem(0x1000000100000002n, { meshRefs: eaRef })])
    const pkgModsOk = makePkgInput('mods-ok.package', [makeItem(0x1000000100000003n, { meshRefs: modsRef })])
    const pkgMeshHost = makePkgInput('mesh-host.package', [makeItem(0x1000000100000004n)], {
      inspectedOverrides: { suppliedMeshes: [{ type: CC_TYPES.GEOM, instance: 0x2000000100000001n }] }
    })
    const pkgPartial = makePkgInput('partial.package', [makeItem(0x1000000100000005n, { fullDecode: false, meshRefs: missingRef })])

    // 1. Raises when EA index is complete and no cap hit
    const raised = analyzeCcCollection({
      packages: [pkgMissing, pkgEaOk, pkgModsOk, pkgMeshHost, pkgPartial],
      tray: cleanTray(),
      eaIndex: makeEaComplete(),
      truncated: false
    })
    expect(raised.meshCheck).toEqual({ state: 'on' })
    expect(raised.packages[0]!.health).toEqual(['missing-mesh'])
    expect(raised.packages[1]!.health).toEqual([])
    expect(raised.packages[2]!.health).toEqual([])
    expect(raised.packages[4]!.health).toEqual([]) // partial CASP never mesh-checked

    // 2. Stays silent when EA index is missing
    const noEa = analyzeCcCollection({
      packages: [pkgMissing],
      tray: cleanTray(),
      eaIndex: { status: 'unavailable', why: 'no-game-files' },
      truncated: false
    })
    expect(noEa.meshCheck).toEqual({ state: 'off', why: 'no-game-files' })
    expect(noEa.packages[0]!.health).toEqual([])

    // 3. Stays silent when truncated or a package is too-big
    const withTooBig = analyzeCcCollection({
      packages: [pkgMissing, makePkgInput('big.package', [], { inspectedOverrides: { read: 'too-big' } })],
      tray: cleanTray(),
      eaIndex: makeEaComplete(),
      truncated: false
    })
    expect(withTooBig.meshCheck).toEqual({ state: 'off', why: 'too-many' })
    expect(withTooBig.packages[0]!.health).toEqual([])

    // 4. 25% cut-off fuse: exact 5/20 (25% >= 25%) drops ALL flags and reports decoder-unsure (§6.2 rule 6)
    const twentyExact: PackageAnalysisInput[] = []
    for (let i = 0; i < 20; i += 1) {
      twentyExact.push(
        makePkgInput(`item_${i}.package`, [
          makeItem(0x1000000200000000n + BigInt(i), { meshRefs: i < 5 ? missingRef : eaRef })
        ])
      )
    }
    const fused = analyzeCcCollection({
      packages: twentyExact,
      tray: cleanTray(),
      eaIndex: makeEaComplete(),
      truncated: false
    })
    expect(fused.meshCheck).toEqual({ state: 'off', why: 'decoder-unsure' })
    expect(fused.packages.every((p) => !p.health.includes('missing-mesh'))).toBe(true)

    // 4/20 (20% < 25%) stays on and flags the 4 items
    const twentyBelow = twentyExact.map((p, i) =>
      i === 4 ? makePkgInput(`item_${i}.package`, [makeItem(0x1000000200000000n + BigInt(i), { meshRefs: eaRef })]) : p
    )
    const below = analyzeCcCollection({
      packages: twentyBelow,
      tray: cleanTray(),
      eaIndex: makeEaComplete(),
      truncated: false
    })
    expect(below.meshCheck).toEqual({ state: 'on' })
    expect(below.packages.filter((p) => p.health.includes('missing-mesh'))).toHaveLength(4)

    // 5. EA too-many maps to game-files-unreadable per §6.2 rule 1
    const eaTooMany = analyzeCcCollection({
      packages: [pkgMissing],
      tray: cleanTray(),
      eaIndex: { status: 'unavailable', why: 'too-many' },
      truncated: false
    })
    expect(eaTooMany.meshCheck).toEqual({ state: 'off', why: 'game-files-unreadable' })
    expect(eaTooMany.notInTray).toEqual({ state: 'off', why: 'game-files-unreadable' })
  })

  it('§6.3 shared-key: flags distinct packages sharing a key, stays silent for byte-identical duplicates', () => {
    const keyInst = 0x1000000500000001n
    const diffA = makePkgInput('a.package', [makeItem(keyInst)], { hash: { status: 'hashed', sha256: 'a'.repeat(64) } })
    const diffB = makePkgInput('b.package', [makeItem(keyInst)], { hash: { status: 'hashed', sha256: 'b'.repeat(64) } })
    const raised = analyzeCcCollection({
      packages: [diffA, diffB],
      tray: cleanTray(),
      eaIndex: makeEaComplete(),
      truncated: false
    })
    expect(raised.packages[0]!.health).toEqual(['shared-key'])
    expect(raised.packages[1]!.health).toEqual(['shared-key'])

    // Same SHA-256 -> left to existing duplicate-files rule
    const dupA = makePkgInput('c.package', [makeItem(keyInst)], { hash: { status: 'hashed', sha256: 'f'.repeat(64) } })
    const dupB = makePkgInput('d.package', [makeItem(keyInst)], { hash: { status: 'hashed', sha256: 'f'.repeat(64) } })
    const silent = analyzeCcCollection({
      packages: [dupA, dupB],
      tray: cleanTray(),
      eaIndex: makeEaComplete(),
      truncated: false
    })
    expect(silent.packages[0]!.health).toEqual([])
    expect(silent.packages[1]!.health).toEqual([])
  })

  it('§6.4 not-in-tray: enforces every gate and all 7 package exclusion clauses', () => {
    const usedInst = 0x1000000100000001n
    const unusedInst = 0x1000000100000002n
    const eaOverrideInst = 0x0000000500000001n
    const meshInst = 0x2000000100000001n

    const pUsed = makePkgInput('used.package', [makeItem(usedInst)])
    const pUnused = makePkgInput('unused.package', [makeItem(unusedInst)])
    const pScriptGroup = makePkgInput('script-group.package', [makeItem(0x1000000100000003n)], { groupHasScript: true })
    const pTuning = makePkgInput('tuning.package', [makeItem(0x1000000100000004n)], {
      inspectedOverrides: { resourceTypes: [CC_TYPES.CASP, 0x03b33ddf] } // tuning type not in CC_ASSET_TYPES
    })
    const pDefaultReplace = makePkgInput('override.package', [makeItem(eaOverrideInst)])
    const pSmallInst = makePkgInput('small-id.package', [makeItem(0x0000000000001234n)])
    const pMeshHost = makePkgInput('mesh-host.package', [makeItem(0x1000000100000005n)], {
      inspectedOverrides: { suppliedMeshes: [{ type: CC_TYPES.GEOM, instance: meshInst }] }
    })
    const pRecolorUsingHost = makePkgInput('recolor.package', [
      makeItem(0x1000000100000006n, {
        meshRefs: [{ type: CC_TYPES.GEOM, group: 0, instance: meshInst, instanceHex: formatInstanceHex(meshInst) }]
      })
    ])

    const out = analyzeCcCollection({
      packages: [pUsed, pUnused, pScriptGroup, pTuning, pDefaultReplace, pSmallInst, pMeshHost, pRecolorUsingHost],
      tray: cleanTray([eaOverrideInst, usedInst]),
      eaIndex: makeEaComplete(),
      truncated: false
    })
    expect(out.notInTray).toEqual({ state: 'on' })
    expect(out.packages[0]!.trayUse).toBe('used')
    expect(out.packages[1]!.trayUse).toBe('not-used')
    expect(out.packages[2]!.trayUse).toBe('unknown') // script group
    expect(out.packages[3]!.trayUse).toBe('unknown') // unlisted resource type (tuning)
    expect(out.packages[4]!.trayUse).toBe('used') // matched by eaOverrideInst; check without Tray ref below
    expect(out.packages[5]!.trayUse).toBe('unknown') // <= 32-bit instance
    expect(out.packages[6]!.trayUse).toBe('unknown') // mesh needed by pRecolorUsingHost
    expect(out.packages[7]!.trayUse).toBe('not-used')

    // Default replacement NOT in Tray is still 'unknown' (clause 3)
    const outOverrideNotInTray = analyzeCcCollection({
      packages: [pDefaultReplace],
      tray: cleanTray([0x0000000500000099n]),
      eaIndex: makeEaComplete({ casp: [eaOverrideInst, 0x0000000500000099n] }),
      truncated: false
    })
    expect(outOverrideNotInTray.notInTray).toEqual({ state: 'on' })
    expect(outOverrideNotInTray.packages[0]!.trayUse).toBe('unknown')

    // Household matching zero known CASP disables notInTray -> library-unreadable
    const badHousehold = analyzeCcCollection({
      packages: [pUnused],
      tray: cleanTray([0x7777777777777777n]),
      eaIndex: makeEaComplete(),
      truncated: false
    })
    expect(badHousehold.notInTray).toEqual({ state: 'off', why: 'library-unreadable' })
    expect(badHousehold.packages[0]!.trayUse).toBe('unknown')

    // Clause 6 hidden-refs safety: when another package has a partial CASP (meshRefs unknown),
    // a mesh-supplying package MUST stay 'unknown' (never 'not-used').
    const pPartialRecolor = makePkgInput('partial-recolor.package', [
      makeItem(0x1000000100000099n, { fullDecode: false, meshRefs: [] })
    ])
    const hiddenRefsOut = analyzeCcCollection({
      packages: [pMeshHost, pPartialRecolor, pUnused],
      tray: cleanTray(),
      eaIndex: makeEaComplete(),
      truncated: false
    })
    expect(hiddenRefsOut.notInTray).toEqual({ state: 'on' })
    expect(hiddenRefsOut.packages[0]!.trayUse).toBe('unknown') // mesh-host protected!
    expect(hiddenRefsOut.packages[2]!.trayUse).toBe('not-used') // non-mesh package unaffected
  })

  it('end-to-end integration on the generated v08-cc-inspector fixture and snapshot pagination/filtering', async () => {
    const dir = await makeTempDir('cc-e2e-fix-')
    const specPath = join(import.meta.dirname, '../../../scripts/fixtures/specs/v08-cc-inspector.json')
    await generateFixture(await loadSpec(specPath), dir)

    const simsFolder = join(dir, 'Users', 'Player', 'Documents', 'Electronic Arts', 'The Sims 4')
    const gameInstall = join(dir, 'Program Files', 'EA Games', 'The Sims 4')

    const inv = await buildInventory({ modsDir: join(simsFolder, 'Mods'), curseForgeInstanceFile: null })
    const groupById = new Map(inv.groups.map((g) => [g.id, g]))
    const pkgFiles = inv.files.filter((f) => f.kind === 'package')

    const pkgFullPaths: string[] = []
    const pkgInputs: PackageAnalysisInput[] = []
    for (const f of pkgFiles) {
      const full = join(simsFolder, 'Mods', f.relPath)
      const g = groupById.get(f.groupId)!
      pkgFullPaths.push(full)
      pkgInputs.push({
        relPath: f.relPath,
        groupId: f.groupId,
        groupLabel: g.label,
        groupFileCount: g.files.length,
        groupHasScript: g.hasScript,
        bytes: f.bytes,
        hash: f.hash,
        inspected: await inspectPackageFile(full)
      })
    }

    const eaIndex = await buildEaKeyIndex(gameInstall, '1.130.60.1030')
    expect(eaIndex.status).toBe('complete')

    // 1. With the truncated Library file present: notInTray is off (library-unreadable), missing-mesh & shared-key still work!
    const trayWithTruncated = await scanTrayFolder(simsFolder)
    expect(trayWithTruncated.items.some((t) => t.read !== 'ok')).toBe(true)
    const analysis1 = analyzeCcCollection({
      packages: pkgInputs,
      tray: trayWithTruncated,
      eaIndex,
      truncated: false
    })
    expect(analysis1.meshCheck).toEqual({ state: 'on' })
    expect(analysis1.notInTray).toEqual({ state: 'off', why: 'library-unreadable' })

    const snap1 = assembleSnapshot({
      snapshotId: '20261203-120000-0001',
      scanId: 'scan-1',
      builtAt: '2026-12-03T12:00:00.000Z',
      simsFolderPath: simsFolder,
      packageFullPaths: pkgFullPaths,
      packageInputs: pkgInputs,
      tray: trayWithTruncated,
      analysis: analysis1,
      skippedCount: trayWithTruncated.skipped,
      truncated: false
    })
    // not-in-tray filter refused when notInTray is off
    expect(querySnapshotItems(snap1, 0, 20, { tray: 'not-in-tray' })).toBeNull()
    expect(snap1.summary.health['missing-mesh']).toBe(1)
    expect(snap1.summary.health['shared-key']).toBe(2)

    // 2. Remove the truncated Library file -> notInTray turns ON and classifies every package accurately
    await unlink(join(simsFolder, 'Tray', '0x00000001!0x0001020304050004.householdbinary'))
    const trayClean = await scanTrayFolder(simsFolder)
    const analysis2 = analyzeCcCollection({
      packages: pkgInputs,
      tray: trayClean,
      eaIndex,
      truncated: false
    })
    expect(analysis2.notInTray).toEqual({ state: 'on' })

    const snap2 = assembleSnapshot({
      snapshotId: '20261203-120001-0002',
      scanId: 'scan-1',
      builtAt: '2026-12-03T12:00:01.000Z',
      simsFolderPath: simsFolder,
      packageFullPaths: pkgFullPaths,
      packageInputs: pkgInputs,
      tray: trayClean,
      analysis: analysis2,
      skippedCount: trayClean.skipped,
      truncated: false
    })

    const byRel = new Map(snap2.packages.map((p) => [p.relPath, p]))
    expect(byRel.get('Hair/♡_WavyMesh.package')?.trayUse).toBe('used')
    expect(byRel.get('Hair/WavyRecolor_NeedsMesh.package')?.trayUse).toBe('used')
    expect(byRel.get('Hair/WavyRecolor_NeedsMesh.package')?.health).toEqual([])
    expect(byRel.get('Tops/EaMeshRecolor_Unused.package')?.trayUse).toBe('not-used')
    expect(byRel.get('Tops/EaMeshRecolor_Unused.package')?.health).toEqual([])
    expect(byRel.get('Tops/BrokenRecolor_MissingMesh.package')?.health).toEqual(['missing-mesh'])
    expect(byRel.get('Overrides/DefaultReplacementEyes.package')?.trayUse).toBe('unknown')
    expect(byRel.get('Shared/SharedHat_A.package')?.trayUse).toBe('unknown')
    expect(byRel.get('Gameplay/TuningOnly.package')?.trayUse).toBe('unknown')
    expect(byRel.get('ScriptMod/HelperAddon.package')?.trayUse).toBe('unknown')

    // Querying Tray detail for Sunny Family shows Wavy Hair Mesh
    const sunny = snap2.trayItems.find((t) => t.title === 'Sunny Family')!
    const detail = querySnapshotTrayDetail(snap2, sunny.id)!
    expect(detail.items.map((i) => i.name)).toEqual(['Wavy Hair Mesh'])

    // Setting aside EaMeshRecolor_Unused hides it from querySnapshotItems, and text filter matches fileName (not folder)
    const unusedPkg = byRel.get('Tops/EaMeshRecolor_Unused.package')!
    const beforeSetAside = querySnapshotItems(snap2, 0, 50, { text: 'Cozy EA Recolor' })!
    expect(beforeSetAside.total).toBe(1)
    // Folder segment 'Tops' does not match fileName ('EaMeshRecolor_Unused.package') unless groupLabel is 'Tops'
    expect(querySnapshotItems(snap2, 0, 50, { text: 'eameshrecolor_unused' })!.total).toBe(1)
    unusedPkg.setAside = true
    const afterSetAside = querySnapshotItems(snap2, 0, 50, { text: 'Cozy EA Recolor' })!
    expect(afterSetAside.total).toBe(0)

    // querySnapshotTrayList ccItemCount agrees with querySnapshotTrayDetail after set-aside
    const wavyPkg = byRel.get('Hair/♡_WavyMesh.package')!
    wavyPkg.setAside = true
    const listAfter = querySnapshotTrayList(snap2).find((t) => t.id === sunny.id)!
    const detailAfter = querySnapshotTrayDetail(snap2, sunny.id)!
    expect(listAfter.ccItemCount).toBe(0)
    expect(detailAfter.trayItem.ccItemCount).toBe(0)
  })

  it('keeps notInTray ON for a base-game-only household with >=3 high-confidence EA CASP hits and OFF on stray 32-bit hits', () => {
    const eaCasps = [0x0001f416n, 0x00024237n, 0x00069ca3n]
    const customCasp = 0x8000000100000001n
    const eaIndex = makeEaComplete({ casp: eaCasps })
    const customPkg = makePkgInput('Tops/UnusedTop.package', [makeItem(customCasp, { name: 'Unused Top' })], {
      inspectedOverrides: { resourceTypes: [CC_TYPES.CASP, 0x00b2d882, 0x2bc04edf] }
    })
    const tuningPkg = makePkgInput('Mods/TuningPlusItem.package', [makeItem(0x8000000100000002n, { name: 'Tuned' })], {
      inspectedOverrides: { resourceTypes: [CC_TYPES.CASP, 0x03b33ddf] } // XML tuning -> must stay unknown
    })

    // 1. Valid base-game household: 3/3 EA CASPs from measured outfit path -> notInTray ON
    const validTray: TrayScanResult = {
      status: 'ok',
      skipped: 0,
      truncated: false,
      items: [
        {
          instanceHex: '0x002416B81AD4001A',
          kind: 'household',
          title: 'Brenner',
          creator: 'firehot44s',
          modifiedAt: '2026-12-05T00:00:00.000Z',
          thumbPaths: [],
          candidates: new Set([0x0c2416b81ad4001bn]),
          eaCandidates: new Set(eaCasps),
          read: 'ok'
        }
      ]
    }
    const validOut = analyzeCcCollection({
      packages: [customPkg, tuningPkg],
      tray: validTray,
      eaIndex,
      truncated: false
    })
    expect(validOut.notInTray).toEqual({ state: 'on' })
    expect(validOut.packages[0]!.trayUse).toBe('not-used')
    expect(validOut.packages[1]!.trayUse).toBe('unknown')

    // 2. Stray single EA hit or low hit-rate noise (3 hits out of 10 random IDs) -> stays OFF
    const noisyTray: TrayScanResult = {
      status: 'ok',
      skipped: 0,
      truncated: false,
      items: [
        {
          instanceHex: '0x002416B81AD4001B',
          kind: 'household',
          title: 'Noisy',
          creator: null,
          modifiedAt: '2026-12-05T00:00:00.000Z',
          thumbPaths: [],
          candidates: new Set([0x0c2416b81ad4001cn]),
          eaCandidates: new Set([...eaCasps, 0x1001n, 0x1002n, 0x1003n, 0x1004n, 0x1005n, 0x1006n, 0x1007n]),
          read: 'ok'
        }
      ]
    }
    const noisyOut = analyzeCcCollection({ packages: [customPkg], tray: noisyTray, eaIndex, truncated: false })
    expect(noisyOut.notInTray).toEqual({ state: 'off', why: 'library-unreadable' })
    expect(noisyOut.packages[0]!.trayUse).toBe('unknown')

    // 3. Only 2 EA hits (below threshold of 3) -> stays OFF
    const twoHitTray: TrayScanResult = {
      ...validTray,
      items: [{ ...validTray.items[0]!, eaCandidates: new Set([0x0001f416n, 0x00024237n]) }]
    }
    const twoHitOut = analyzeCcCollection({ packages: [customPkg], tray: twoHitTray, eaIndex, truncated: false })
    expect(twoHitOut.notInTray).toEqual({ state: 'off', why: 'library-unreadable' })
  })
})

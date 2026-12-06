// @vitest-environment node
// v0.10.0 snapshot seams (docs/plan/v0.10.0-cc-perf-and-townie-fixer.md §3.5): the weight filter, the heaviest sort,
// and the heavy counts. The measuring itself is PR-1's; here perf is set by hand on a small snapshot.
import { describe, expect, it } from 'vitest'
import type { CcItem, CcPackage, CcSnapshotSummary } from '../../shared/ccinspector.ts'
import type { CcPerfFacts, CcPerfState, CcWeight } from '../../shared/ccv2.ts'
import { heavyCounts, PERF_OFF, querySnapshotItems, type CcSnapshot } from './snapshot.ts'

function facts(weight: CcWeight | null): CcPerfFacts {
  return { weight, why: weight === 'heavy' || weight === 'very-heavy' ? ['mesh'] : [], meshPoints: 1, triangles: null, pictureSide: null, pictureBytes: null }
}

function pkg(id: string, bytes: number, weight: CcWeight | null | 'unmeasured', setAside = false): CcPackage {
  return {
    id,
    relPath: `CC/${id}.package`,
    groupId: `file:${id}`,
    groupLabel: id,
    groupFileCount: 1,
    bytes,
    read: 'ok',
    itemCount: 1,
    health: [],
    trayUse: 'unknown',
    setAside,
    perf: weight === 'unmeasured' ? null : facts(weight)
  }
}

function item(id: string, packageId: string): CcItem {
  return { id, kind: 'cas', name: id, instance: '0x1', packageId, health: [], trayUse: 'unknown', hasThumb: false, perf: null }
}

function snapshot(packages: CcPackage[], perf: CcPerfState): CcSnapshot {
  const items = packages.map((p, n) => item(`i${n}`, p.id))
  const summary: CcSnapshotSummary = {
    snapshotId: '20261206-100000-0001',
    scanId: 'scan-1',
    builtAt: '2026-12-06T10:00:00.000Z',
    packages: packages.length,
    items: items.length,
    trayItems: 0,
    skipped: 0,
    truncated: false,
    health: { 'broken-package': 0, 'missing-mesh': 0, 'shared-key': 0 },
    meshCheck: { state: 'on' },
    notInTray: { state: 'on' },
    notInTrayPackages: 0,
    perf,
    ...heavyCounts(packages)
  }
  return {
    summary,
    simsFolderPath: 'C:\\Sims',
    packages,
    items,
    trayItems: [],
    packageById: new Map(packages.map((p) => [p.id, p])),
    packageRelPathById: new Map(packages.map((p) => [p.id, p.relPath])),
    itemThumbById: new Map(),
    trayThumbPathsById: new Map(),
    trayItemIdsById: new Map(),
    eaIndex: null
  }
}

// Snapshot order p0..p6; sizes chosen so bytes alone would order them differently from the bands.
const PACKAGES = (): CcPackage[] => [
  pkg('p0', 500, 'normal'),
  pkg('p1', 100, 'very-heavy'),
  pkg('p2', 900, 'unmeasured'),
  pkg('p3', 300, 'heavy'),
  pkg('p4', 800, 'very-heavy'),
  pkg('p5', 300, 'heavy'),
  pkg('p6', 999, null)
]
const ON: CcPerfState = { state: 'on', partial: false }

const ids = (page: ReturnType<typeof querySnapshotItems>): string[] => page!.items.map((i) => i.packageId)

describe('querySnapshotItems weight and sort (v0.10.0)', () => {
  it('refuses a weight filter or the heaviest sort unless perf is on, and answers the default sort as before', () => {
    for (const perf of [PERF_OFF, { state: 'off', why: 'cancelled' }, { state: 'off', why: 'error' }] as CcPerfState[]) {
      const snap = snapshot(PACKAGES(), perf)
      expect(querySnapshotItems(snap, 0, 50, { weight: 'heavy' })).toBeNull()
      expect(querySnapshotItems(snap, 0, 50, { weight: 'very-heavy' })).toBeNull()
      expect(querySnapshotItems(snap, 0, 50, undefined, 'heaviest')).toBeNull()
      expect(ids(querySnapshotItems(snap, 0, 50))).toEqual(['p0', 'p1', 'p2', 'p3', 'p4', 'p5', 'p6'])
      expect(querySnapshotItems(snap, 0, 50, undefined, 'default')).toEqual(querySnapshotItems(snap, 0, 50))
    }
    // A partial run is still on.
    expect(querySnapshotItems(snapshot(PACKAGES(), { state: 'on', partial: true }), 0, 50, { weight: 'heavy' })).not.toBeNull()
  })

  it('filters on the file band: heavy holds both bands, very heavy only its own', () => {
    const snap = snapshot(PACKAGES(), ON)
    expect(ids(querySnapshotItems(snap, 0, 50, { weight: 'heavy' }))).toEqual(['p1', 'p3', 'p4', 'p5'])
    expect(ids(querySnapshotItems(snap, 0, 50, { weight: 'very-heavy' }))).toEqual(['p1', 'p4'])
    expect(querySnapshotItems(snap, 0, 50, { weight: 'heavy' })!.total).toBe(4)
  })

  it('heaviest orders very heavy, heavy, normal, then not measured; then bytes, largest first; then the existing order', () => {
    const snap = snapshot(PACKAGES(), ON)
    // p5 and p3 tie on band and bytes, so they keep snapshot order (p3 before p5). A null weight is not measured.
    expect(ids(querySnapshotItems(snap, 0, 50, undefined, 'heaviest'))).toEqual(['p4', 'p1', 'p3', 'p5', 'p0', 'p6', 'p2'])
    // Pages cut the sorted list, and the filter and sort combine.
    expect(ids(querySnapshotItems(snap, 1, 2, undefined, 'heaviest'))).toEqual(['p3', 'p5'])
    expect(ids(querySnapshotItems(snap, 0, 50, { weight: 'heavy' }, 'heaviest'))).toEqual(['p4', 'p1', 'p3', 'p5'])
    // The snapshot itself is not reordered.
    expect(snap.items.map((i) => i.packageId)).toEqual(['p0', 'p1', 'p2', 'p3', 'p4', 'p5', 'p6'])
  })

  it('leaves set-aside files out of the filter, the sort and the counts', () => {
    const packages = PACKAGES()
    packages[4] = pkg('p4', 800, 'very-heavy', true)
    const snap = snapshot(packages, ON)
    expect(ids(querySnapshotItems(snap, 0, 50, { weight: 'very-heavy' }))).toEqual(['p1'])
    expect(ids(querySnapshotItems(snap, 0, 50, undefined, 'heaviest'))[0]).toBe('p1')
    expect(heavyCounts(packages)).toEqual({ heavyPackages: 3, veryHeavyPackages: 1 })
  })
})

describe('heavyCounts', () => {
  it('counts heavy as both bands and very heavy as its own, and nothing when nothing was measured', () => {
    expect(heavyCounts(PACKAGES())).toEqual({ heavyPackages: 4, veryHeavyPackages: 2 })
    expect(heavyCounts([pkg('p0', 1, 'unmeasured'), pkg('p1', 1, null), pkg('p2', 1, 'normal')])).toEqual({
      heavyPackages: 0,
      veryHeavyPackages: 0
    })
    expect(heavyCounts([])).toEqual({ heavyPackages: 0, veryHeavyPackages: 0 })
  })
})

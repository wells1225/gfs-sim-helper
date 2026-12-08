import { describe, expect, it } from 'vitest'
import type { CcItem, CcPackage, CcSnapshotSummary, CcTrayItem } from '../../shared/ccinspector.ts'
import { PAGE_SIZE, thumbRequestsFor, type TrayDetail } from './thumb-plan.ts'

const SUMMARY: CcSnapshotSummary = {
  snapshotId: '20261208-120000-aa01',
  scanId: 'scan-1',
  builtAt: '2026-12-08T12:00:00.000Z',
  packages: 2,
  items: 2,
  trayItems: 1,
  skipped: 0,
  truncated: false,
  health: { 'broken-package': 0, 'missing-mesh': 0, 'shared-key': 0 },
  meshCheck: { state: 'on' },
  notInTray: { state: 'on' },
  notInTrayPackages: 0,
  perf: { state: 'off', why: 'not-ready' },
  heavyPackages: 0,
  veryHeavyPackages: 0
}

function makeItem(id: string): CcItem {
  return {
    id,
    kind: 'cas',
    name: `Item ${id}`,
    instance: '0x1',
    packageId: 'p0',
    health: [],
    trayUse: 'unknown',
    hasThumb: true,
    perf: null
  }
}

function makeTray(id: string, thumbCount = 2): CcTrayItem {
  return {
    id,
    kind: 'household',
    title: `Tray ${id}`,
    creator: null,
    modifiedAt: '2026-12-08T12:00:00.000Z',
    thumbCount,
    ccItemCount: 1,
    read: 'ok'
  }
}

const PKG: CcPackage = {
  id: 'p0',
  relPath: 'Hair/test.package',
  groupId: 'dir:hair',
  groupLabel: 'Hair',
  groupFileCount: 1,
  bytes: 1024,
  read: 'ok',
  itemCount: 1,
  health: [],
  trayUse: 'unknown',
  setAside: false,
  perf: null
}

describe('thumbRequestsFor', () => {
  it('returns empty list when summary is null', () => {
    expect(
      thumbRequestsFor({
        summary: null,
        tab: 'items',
        items: [makeItem('i0')],
        trayItems: [],
        trayDetail: null,
        visibleKeys: new Set(['item:i0']),
        selectedItem: null
      })
    ).toEqual([])
  })

  it('includes visible items and selected item on the items tab', () => {
    const i0 = makeItem('i0')
    const i1 = makeItem('i1')
    const i2 = makeItem('i2')
    const reqs = thumbRequestsFor({
      summary: SUMMARY,
      tab: 'items',
      items: [i0, i1, i2],
      trayItems: [],
      trayDetail: null,
      visibleKeys: new Set(['item:i0']),
      selectedItem: i2
    })
    expect(reqs).toEqual([
      { key: 'item:i0', target: { of: 'item', itemId: 'i0' } },
      { key: 'item:i2', target: { of: 'item', itemId: 'i2' } }
    ])
  })

  it('caps tray list requests to PAGE_SIZE and filters by visibleKeys', () => {
    const trays = Array.from({ length: PAGE_SIZE + 5 }, (_, i) => makeTray(`t${i}`))
    const visible = new Set(['tray:t0:0', `tray:t${PAGE_SIZE - 1}:0`, `tray:t${PAGE_SIZE}:0`])
    const reqs = thumbRequestsFor({
      summary: SUMMARY,
      tab: 'library',
      items: [],
      trayItems: trays,
      trayDetail: null,
      visibleKeys: visible,
      selectedItem: null
    })
    expect(reqs).toEqual([
      { key: 'tray:t0:0', target: { of: 'tray', trayId: 't0', index: 0 } },
      { key: `tray:t${PAGE_SIZE - 1}:0`, target: { of: 'tray', trayId: `t${PAGE_SIZE - 1}`, index: 0 } }
    ])
  })

  it('caps tray detail thumbnails to 8 and detail items to PAGE_SIZE', () => {
    const detailItems = Array.from({ length: PAGE_SIZE + 2 }, (_, i) => makeItem(`i${i}`))
    const trayDetail: TrayDetail = {
      trayItem: makeTray('t9', 12),
      items: detailItems,
      packages: { p0: PKG },
      truncated: false
    }
    const visible = new Set([
      'tray:t9:0',
      'tray:t9:7',
      'tray:t9:8',
      'item:i0',
      `item:i${PAGE_SIZE}`
    ])
    const reqs = thumbRequestsFor({
      summary: SUMMARY,
      tab: 'library',
      items: [],
      trayItems: [],
      trayDetail,
      visibleKeys: visible,
      selectedItem: null
    })
    expect(reqs).toEqual([
      { key: 'tray:t9:0', target: { of: 'tray', trayId: 't9', index: 0 } },
      { key: 'tray:t9:7', target: { of: 'tray', trayId: 't9', index: 7 } },
      { key: 'item:i0', target: { of: 'item', itemId: 'i0' } }
    ])
  })
})

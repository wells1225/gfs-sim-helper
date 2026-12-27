// Pure thumbnail-request planning for CcInspector (string-free so future views can reuse it).
import type { CcItem, CcPackage, CcSnapshotSummary, CcTrayItem } from '../../shared/ccinspector.ts'
import type { ThumbRequest } from './thumb-queue.ts'

export const PAGE_SIZE = 24

export type ActiveTab = 'items' | 'library'

export interface TrayDetail {
  trayItem: CcTrayItem
  items: CcItem[]
  packages: Record<string, CcPackage>
  truncated: boolean
}

export interface ThumbPlanInput {
  summary: CcSnapshotSummary | null
  tab: ActiveTab
  items: readonly CcItem[]
  trayItems: readonly CcTrayItem[]
  trayDetail: TrayDetail | null
  visibleKeys: ReadonlySet<string>
  selectedItem: CcItem | null
}

/** Builds visible-only thumbnail requests for the concurrency-2 queue (only tiles on screen + selected item). */
export function thumbRequestsFor({
  summary,
  tab,
  items,
  trayItems,
  trayDetail,
  visibleKeys,
  selectedItem
}: ThumbPlanInput): ThumbRequest[] {
  if (!summary) return []
  const candidates: ThumbRequest[] = []
  if (tab === 'items') {
    for (const it of items) {
      candidates.push({ key: `item:${it.id}`, target: { of: 'item', itemId: it.id } })
    }
  } else if (trayDetail) {
    const thumbCap = Math.min(trayDetail.trayItem.thumbCount, 8)
    for (let idx = 0; idx < thumbCap; idx += 1) {
      candidates.push({
        key: `tray:${trayDetail.trayItem.id}:${idx}`,
        target: { of: 'tray', trayId: trayDetail.trayItem.id, index: idx }
      })
    }
    for (const it of trayDetail.items.slice(0, PAGE_SIZE)) {
      candidates.push({ key: `item:${it.id}`, target: { of: 'item', itemId: it.id } })
    }
  } else {
    for (const t of trayItems.slice(0, PAGE_SIZE)) {
      candidates.push({
        key: `tray:${t.id}:0`,
        target: { of: 'tray', trayId: t.id, index: 0 }
      })
    }
  }
  return candidates.filter((c) => visibleKeys.has(c.key) || (selectedItem !== null && c.key === `item:${selectedItem.id}`))
}

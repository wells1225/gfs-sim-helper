// v0.10.0 CC performance check, the screen parts (docs/plan/v0.10.0-cc-perf-and-townie-fixer.md §5.1.6). Contract
// stubs: each renders nothing. PR-1 owns src/renderer/ccinspector/perf/** and builds them here; CcInspectorScreen.tsx
// mounts them and is not edited again, so these props are the whole seam.
import type { CcItem, CcItemFilter, CcPackage, CcSnapshotSummary } from '../../../shared/ccinspector.ts'
import type { CcItemSort } from '../../../shared/ccv2.ts'

export type CcWeightFilter = NonNullable<CcItemFilter['weight']>

export interface PerfControlsProps {
  summary: CcSnapshotSummary
  weight: CcWeightFilter | undefined
  sort: CcItemSort
  /** Each change also sends the list back to page one. */
  onWeight(weight: CcWeightFilter | undefined): void
  onSort(sort: CcItemSort): void
}

/** "Heavy files" and "Very heavy files" chips and a "Heaviest first" toggle, shown only while summary.perf is on. */
export function PerfControls(_props: PerfControlsProps): null {
  return null
}

export interface PerfBadgeProps {
  item: CcItem
  /** The file the item is in, when the page sent it. */
  pkg: CcPackage | undefined
}

/** "Heavy" or "Very heavy" on an item tile; normal and not measured show nothing. */
export function PerfBadge(_props: PerfBadgeProps): null {
  return null
}

export interface PerfDetailProps {
  item: CcItem
  pkg: CcPackage
}

/** The numbers on the item card. */
export function PerfDetail(_props: PerfDetailProps): null {
  return null
}

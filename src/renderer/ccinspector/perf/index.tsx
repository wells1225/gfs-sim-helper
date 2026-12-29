// v0.10.0 CC performance check screen components (docs/plan/v0.10.0-cc-perf-and-townie-fixer.md §5.1.6, §6).
// Mounted by CcInspectorScreen.tsx; renders nothing while summary.perf is off.
import { ArrowDownWideNarrow } from 'lucide-react'
import type { CcItem, CcItemFilter, CcPackage, CcSnapshotSummary } from '../../../shared/ccinspector.ts'
import type { CcItemSort } from '../../../shared/ccv2.ts'
import {
  fileShapePointsLine,
  fileShapeTrianglesLine,
  itemShapePointsLine,
  itemShapeTrianglesLine,
  largestPictureLine,
  PERF_HEAVY_FILTER_LABEL,
  PERF_PARTIAL_NOTICE,
  PERF_SORT_HEAVIEST_LABEL,
  PERF_UNMEASURED_TEXT,
  PERF_VERY_HEAVY_FILTER_LABEL,
  pictureStorageLine,
  weightBadgeLabel,
  weightSummary
} from '../../../shared/copy/ccperf.ts'
import { Badge } from '../../components/ui/badge.tsx'
import { Button } from '../../components/ui/button.tsx'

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
export function PerfControls({ summary, weight, sort, onWeight, onSort }: PerfControlsProps) {
  if (summary.perf.state !== 'on') return null

  const heavySelected = weight === 'heavy'
  const veryHeavySelected = weight === 'very-heavy'
  const heaviestSort = sort === 'heaviest'

  return (
    <div className="flex flex-col gap-1.5">
      <div className="flex flex-wrap items-center gap-1.5">
        <Button
          size="sm"
          variant={heavySelected ? 'secondary' : 'ghost'}
          aria-pressed={heavySelected}
          onClick={() => onWeight(heavySelected ? undefined : 'heavy')}
        >
          {PERF_HEAVY_FILTER_LABEL} ({summary.heavyPackages.toLocaleString()})
        </Button>
        <Button
          size="sm"
          variant={veryHeavySelected ? 'secondary' : 'ghost'}
          aria-pressed={veryHeavySelected}
          onClick={() => onWeight(veryHeavySelected ? undefined : 'very-heavy')}
        >
          {PERF_VERY_HEAVY_FILTER_LABEL} ({summary.veryHeavyPackages.toLocaleString()})
        </Button>

        <span aria-hidden="true" className="hidden h-4 w-px shrink-0 bg-border sm:inline-block" />

        <Button
          size="sm"
          variant={heaviestSort ? 'secondary' : 'outline'}
          aria-pressed={heaviestSort}
          onClick={() => onSort(heaviestSort ? 'default' : 'heaviest')}
        >
          <ArrowDownWideNarrow className="mr-1 size-3.5" />
          {PERF_SORT_HEAVIEST_LABEL}
        </Button>
      </div>

      {summary.perf.partial && (
        <p className="text-xs text-muted-foreground">{PERF_PARTIAL_NOTICE}</p>
      )}
    </div>
  )
}

export interface PerfBadgeProps {
  item: CcItem
  /** The file the item is in, when the page sent it. */
  pkg: CcPackage | undefined
}

/** "Heavy" or "Very heavy" on an item tile; normal and not measured show nothing. */
export function PerfBadge({ pkg }: PerfBadgeProps) {
  const weight = pkg?.perf?.weight ?? null
  const label = weightBadgeLabel(weight)
  if (!label) return null

  return (
    <Badge variant={weight === 'very-heavy' ? 'warn' : 'secondary'} className="text-[10px]">
      {label}
    </Badge>
  )
}

export interface PerfDetailProps {
  item: CcItem
  pkg: CcPackage
}

/** Plain-language size details on the item card. Renders nothing while the performance check is off. */
export function PerfDetail({ item, pkg }: PerfDetailProps) {
  const filePerf = pkg.perf
  const ownPerf = item.perf

  if (filePerf === null && ownPerf === null) return null

  if (filePerf !== null && filePerf.weight === null) {
    return (
      <div className="rounded-lg bg-muted/40 p-3 text-xs text-muted-foreground">
        {PERF_UNMEASURED_TEXT}
      </div>
    )
  }

  const effective = filePerf ?? ownPerf!
  const weight = effective.weight
  if (weight === null) {
    return (
      <div className="rounded-lg bg-muted/40 p-3 text-xs text-muted-foreground">
        {PERF_UNMEASURED_TEXT}
      </div>
    )
  }

  const lines: string[] = []
  const itemPoints = ownPerf?.meshPoints ?? null
  const filePoints = filePerf?.meshPoints ?? null
  if (itemPoints !== null) {
    lines.push(itemShapePointsLine(itemPoints))
  }
  if (filePoints !== null && filePoints !== itemPoints) {
    lines.push(fileShapePointsLine(filePoints))
  }

  const itemTris = ownPerf?.triangles ?? null
  const fileTris = filePerf?.triangles ?? null
  if (itemTris !== null) {
    lines.push(itemShapeTrianglesLine(itemTris))
  }
  if (fileTris !== null && fileTris !== itemTris) {
    lines.push(fileShapeTrianglesLine(fileTris))
  }

  if (filePerf?.pictureSide !== null && filePerf?.pictureSide !== undefined) {
    lines.push(largestPictureLine(filePerf.pictureSide))
  }
  if (filePerf?.pictureBytes !== null && filePerf?.pictureBytes !== undefined && filePerf.pictureBytes > 0) {
    lines.push(pictureStorageLine(filePerf.pictureBytes))
  }

  const isHeavy = weight === 'heavy' || weight === 'very-heavy'

  return (
    <div
      className={
        isHeavy
          ? 'rounded-lg border border-severity-warn-border bg-severity-warn-bg/40 p-3 text-xs'
          : 'rounded-lg bg-muted/40 p-3 text-xs'
      }
    >
      <div className="flex flex-wrap items-center gap-1.5">
        <PerfBadge item={item} pkg={pkg} />
        <p className="font-medium text-foreground">{weightSummary(weight, effective.why)}</p>
      </div>
      {isHeavy && (
        <p className="mt-2">
          This rating estimates drawing work. It cannot tell what caused a slowdown.
          {effective.why.includes('mesh') && ' Look for a simpler version from the creator, sometimes called low poly.'}
          {effective.why.includes('picture') && ' Look for a smaller texture option from the creator.'}
          {' '}To compare, test one change in a copy of your save and put the file back from History afterward.
        </p>
      )}
      {lines.length > 0 && (
        <ul className="mt-1.5 flex flex-col gap-0.5 text-muted-foreground">
          {lines.map((line) => (
            <li key={line}>{line}</li>
          ))}
        </ul>
      )}
    </div>
  )
}

import { ChevronLeft, ChevronRight, Search, Shirt, Sofa } from 'lucide-react'
import {
  CC_CAPS,
  type CcHealthKind,
  type CcItem,
  type CcItemKind,
  type CcPackage,
  type CcSnapshotSummary
} from '../../../shared/ccinspector.ts'
import type { CcItemSort } from '../../../shared/ccv2.ts'
import { Skeleton } from '../../components/motion/MotionPrimitives.tsx'
import { Alert, AlertDescription, AlertTitle } from '../../components/ui/alert.tsx'
import { Badge } from '../../components/ui/badge.tsx'
import { Button } from '../../components/ui/button.tsx'
import { Card, CardContent } from '../../components/ui/card.tsx'
import { Input } from '../../components/ui/input.tsx'
import { CollectionShelf, type Collections } from '../Collections.tsx'
import { fileNameOf, healthLabel, NOT_IN_TRAY_LABEL, NOT_IN_TRAY_NOTICE } from '../copy.ts'
import { PerfBadge, PerfControls, type CcWeightFilter } from '../perf/index.tsx'
import { rememberPicture, SimilarPictures } from '../SimilarPictures.tsx'
import { PAGE_SIZE } from '../thumb-plan.ts'
import { ItemDetailCard } from './ItemDetailCard.tsx'

export interface ItemTileProps {
  item: CcItem
  pkg: CcPackage | undefined
  saved: Collections
  thumbUrl: string | null
  loading: boolean
  isSelected: boolean
  onSelect: (item: CcItem) => void
}

export function ItemTile({ item, pkg, saved, thumbUrl, loading, isSelected, onSelect }: ItemTileProps) {
  const label = item.name ?? (pkg ? fileNameOf(pkg.relPath) : 'Custom item')
  return (
    <button
      data-thumb-key={`item:${item.id}`}
      type="button"
      onClick={() => onSelect(item)}
      className={`flex flex-col overflow-hidden rounded-xl border text-left transition-colors cursor-pointer ${
        isSelected ? 'border-primary ring-2 ring-primary/30' : 'border-border bg-card hover:bg-accent/40'
      }`}
    >
      <div className="motion-thumb-slot relative flex aspect-square w-full items-center justify-center bg-muted/40">
        {loading && <Skeleton className="absolute inset-0 z-10 rounded-none" />}
        {thumbUrl ? (
          <img
            src={thumbUrl}
            alt={label}
            onLoad={(e) => rememberPicture(item, e.currentTarget)}
            className="size-full object-cover"
          />
        ) : item.kind === 'cas' ? (
          <Shirt className="size-8 text-muted-foreground/60" />
        ) : (
          <Sofa className="size-8 text-muted-foreground/60" />
        )}
      </div>
      <div className="flex flex-col gap-1 p-2.5">
        <span className="line-clamp-2 text-xs font-medium leading-snug">{label}</span>
        <div className="flex flex-wrap gap-1">
          {pkg && saved.listsFor(item, pkg).map((name) => (
            <Badge key={name} variant="secondary" className="max-w-full truncate text-[10px]">
              {name === 'Favorites' ? '♥ Favorites' : name}
            </Badge>
          ))}
          {item.health.map((h) => (
            <Badge key={h} variant={h === 'shared-key' ? 'secondary' : 'destructive'} className="text-[10px]">
              {healthLabel(h)}
            </Badge>
          ))}
          {item.trayUse === 'used' && (
            <Badge variant="outline" className="text-[10px]">
              In Library
            </Badge>
          )}
          <PerfBadge item={item} pkg={pkg} />
        </div>
      </div>
    </button>
  )
}

export interface ItemsTabProps {
  summary: CcSnapshotSummary
  saved: Collections
  onFind: (file: string) => void
  searchText: string
  kindFilter: CcItemKind | undefined
  healthFilter: CcHealthKind | undefined
  notInTrayOnly: boolean
  weightFilter: CcWeightFilter | undefined
  sort: CcItemSort
  onSearch: (text: string) => void
  onKind: (kind: CcItemKind | undefined) => void
  onToggleHealth: (health: CcHealthKind) => void
  onToggleNotInTray: () => void
  onWeight: (weight: CcWeightFilter | undefined) => void
  onSort: (sort: CcItemSort) => void
  items: CcItem[]
  itemsTotal: number
  page: number
  totalPages: number
  onPrev: () => void
  onNext: () => void
  packagesById: Readonly<Record<string, CcPackage>>
  thumbs: Readonly<Record<string, string | null>>
  isThumbLoading: (key: string) => boolean
  selectedItem: CcItem | null
  onSelect: (item: CcItem) => void
  onCloseDetail: () => void
  onSetAside: (pkg: CcPackage) => void
}

export function ItemsTab({
  summary,
  saved,
  onFind,
  searchText,
  kindFilter,
  healthFilter,
  notInTrayOnly,
  weightFilter,
  sort,
  onSearch,
  onKind,
  onToggleHealth,
  onToggleNotInTray,
  onWeight,
  onSort,
  items,
  itemsTotal,
  page,
  totalPages,
  onPrev,
  onNext,
  packagesById,
  thumbs,
  isThumbLoading,
  selectedItem,
  onSelect,
  onCloseDetail,
  onSetAside
}: ItemsTabProps) {
  return (
    <div className="flex flex-col gap-4">
      <div className="flex flex-col gap-2">
        <CollectionShelf saved={saved} onFind={onFind} />
        <div className="relative">
          <Search className="pointer-events-none absolute top-2.5 left-3 size-4 text-muted-foreground" />
          <Input
            aria-label="Search custom content"
            placeholder="Search by item name, file name, or folder..."
            className="pl-9"
            maxLength={CC_CAPS.maxFilterTextChars}
            value={searchText}
            onChange={(e) => onSearch(e.target.value)}
          />
        </div>

        <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
          <div role="group" aria-label="Item type" className="flex flex-wrap items-center gap-1.5">
            <Button size="sm" variant={kindFilter === undefined ? 'secondary' : 'ghost'} onClick={() => onKind(undefined)}>
              All types
            </Button>
            <Button size="sm" variant={kindFilter === 'cas' ? 'secondary' : 'ghost'} onClick={() => onKind('cas')}>
              <Shirt className="mr-1 size-3.5" />
              Create-a-Sim
            </Button>
            <Button size="sm" variant={kindFilter === 'object' ? 'secondary' : 'ghost'} onClick={() => onKind('object')}>
              <Sofa className="mr-1 size-3.5" />
              Build &amp; Buy
            </Button>
          </div>

          <span aria-hidden="true" className="hidden h-4 w-px shrink-0 bg-border md:inline-block" />

          <div role="group" aria-label="File health" className="flex min-w-0 flex-wrap items-center gap-1.5">
            <Button
              size="sm"
              variant={healthFilter === 'broken-package' ? 'secondary' : 'ghost'}
              onClick={() => onToggleHealth('broken-package')}
            >
              Broken file ({summary.health['broken-package']})
            </Button>
            <Button
              size="sm"
              variant={healthFilter === 'missing-mesh' ? 'secondary' : 'ghost'}
              onClick={() => onToggleHealth('missing-mesh')}
            >
              Missing base shape ({summary.health['missing-mesh']})
            </Button>
            <Button
              size="sm"
              variant={healthFilter === 'shared-key' ? 'secondary' : 'ghost'}
              onClick={() => onToggleHealth('shared-key')}
            >
              Shared item ({summary.health['shared-key']})
            </Button>
          </div>

          {summary.notInTray.state === 'on' && (
            <Button size="sm" variant={notInTrayOnly ? 'default' : 'outline'} onClick={onToggleNotInTray}>
              {NOT_IN_TRAY_LABEL} ({summary.notInTrayPackages})
            </Button>
          )}
        </div>

        {summary.notInTray.state === 'on' && (
          <Alert variant={notInTrayOnly ? 'warn' : 'info'}>
            <AlertTitle>{NOT_IN_TRAY_LABEL}</AlertTitle>
            <AlertDescription>{NOT_IN_TRAY_NOTICE}</AlertDescription>
          </Alert>
        )}

        <PerfControls summary={summary} weight={weightFilter} sort={sort} onWeight={onWeight} onSort={onSort} />
      </div>

      {items.length === 0 ? (
        <Card>
          <CardContent className="py-8 text-center text-sm text-muted-foreground">
            No custom content matched your filters.
          </CardContent>
        </Card>
      ) : (
        <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 md:grid-cols-4">
          {items.map((item) => (
            <ItemTile
              key={item.id}
              item={item}
              pkg={packagesById[item.packageId]}
              saved={saved}
              thumbUrl={thumbs[`item:${item.id}`] ?? null}
              loading={isThumbLoading(`item:${item.id}`)}
              isSelected={selectedItem?.id === item.id}
              onSelect={onSelect}
            />
          ))}
        </div>
      )}

      {itemsTotal > PAGE_SIZE && (
        <div className="flex items-center justify-between pt-1">
          <Button size="sm" variant="outline" disabled={page <= 0} onClick={onPrev}>
            <ChevronLeft className="mr-1 size-4" />
            Previous
          </Button>
          <span className="text-xs text-muted-foreground">
            Page {page + 1} of {totalPages}
          </span>
          <Button size="sm" variant="outline" disabled={page + 1 >= totalPages} onClick={onNext}>
            Next
            <ChevronRight className="ml-1 size-4" />
          </Button>
        </div>
      )}

      {selectedItem && items.includes(selectedItem) && packagesById[selectedItem.packageId] && (
        <ItemDetailCard
          key={summary.snapshotId + ':' + selectedItem.id}
          saved={saved}
          related={<SimilarPictures item={selectedItem} page={items} packages={packagesById} onPick={onSelect} />}
          summary={summary}
          item={selectedItem}
          pkg={packagesById[selectedItem.packageId]!}
          thumbUrl={thumbs[`item:${selectedItem.id}`] ?? null}
          onClose={onCloseDetail}
          onSetAside={onSetAside}
        />
      )}
    </div>
  )
}

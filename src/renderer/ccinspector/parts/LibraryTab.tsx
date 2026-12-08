import { ChevronLeft, Home, Layers, Shirt, Sofa, Users } from 'lucide-react'
import type { CcItem, CcPackage, CcTrayItem } from '../../../shared/ccinspector.ts'
import { Skeleton } from '../../components/motion/MotionPrimitives.tsx'
import { Alert, AlertDescription } from '../../components/ui/alert.tsx'
import { Button } from '../../components/ui/button.tsx'
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '../../components/ui/card.tsx'
import { fileNameOf, trayFallbackTitle, trayKindLabel } from '../copy.ts'
import { PerfBadge } from '../perf/index.tsx'
import type { TrayDetail } from '../thumb-plan.ts'

export interface TrayItemRowProps {
  item: CcItem
  pkg: CcPackage | undefined
  thumbUrl: string | null
  loading: boolean
  onSetAside: (pkg: CcPackage) => void
}

export function TrayItemRow({ item, pkg, thumbUrl, loading, onSetAside }: TrayItemRowProps) {
  const title = item.name ?? (pkg ? fileNameOf(pkg.relPath) : 'Custom item')
  return (
    <div
      data-thumb-key={`item:${item.id}`}
      className="flex items-center justify-between gap-3 rounded-lg border border-border p-2.5"
    >
      <div className="flex min-w-0 items-center gap-3">
        <div className="flex size-12 shrink-0 items-center justify-center overflow-hidden rounded-md bg-muted/50">
          {thumbUrl ? (
            <img src={thumbUrl} alt={title} className="motion-image-reveal size-full object-cover" />
          ) : loading ? (
            <Skeleton className="size-full rounded-none" />
          ) : item.kind === 'cas' ? (
            <Shirt className="size-5 text-muted-foreground" />
          ) : (
            <Sofa className="size-5 text-muted-foreground" />
          )}
        </div>
        <div className="min-w-0">
          <p className="truncate text-sm font-medium">{title}</p>
          {pkg && <p className="truncate text-xs text-muted-foreground">Mods/{pkg.relPath}</p>}
          <PerfBadge item={item} pkg={pkg} />
        </div>
      </div>
      {pkg && (
        <Button size="sm" variant="outline" onClick={() => onSetAside(pkg)}>
          Set this file aside
        </Button>
      )}
    </div>
  )
}

interface ThumbnailProps {
  thumbs: Readonly<Record<string, string | null>>
  isThumbLoading: (key: string) => boolean
}

export interface TrayDetailViewProps extends ThumbnailProps {
  trayDetail: TrayDetail
  onBack: () => void
  onSetAside: (pkg: CcPackage) => void
}

export function TrayDetailView({ trayDetail, thumbs, isThumbLoading, onBack, onSetAside }: TrayDetailViewProps) {
  return (
    <div className="flex flex-col gap-3">
      <div>
        <Button size="sm" variant="ghost" onClick={onBack}>
          <ChevronLeft className="mr-1 size-4" />
          Back to My Library
        </Button>
      </div>

      <Card>
        <CardHeader>
          <CardTitle>
            {trayDetail.trayItem.title ??
              trayFallbackTitle(trayDetail.trayItem.kind, trayDetail.trayItem.modifiedAt)}
          </CardTitle>
          <CardDescription>
            {trayKindLabel(trayDetail.trayItem.kind)}
            {trayDetail.trayItem.creator ? ` · By ${trayDetail.trayItem.creator}` : ''} ·{' '}
            {trayDetail.items.length.toLocaleString()} custom content item
            {trayDetail.items.length === 1 ? '' : 's'} found
          </CardDescription>
        </CardHeader>
        <CardContent className="flex flex-col gap-4">
          {trayDetail.trayItem.thumbCount > 0 && (
            <div className="flex flex-wrap gap-2">
              {Array.from({ length: Math.min(trayDetail.trayItem.thumbCount, 8) }, (_, idx) => {
                const key = `tray:${trayDetail.trayItem.id}:${idx}`
                const url = thumbs[key] ?? null
                return (
                  <div
                    key={idx}
                    data-thumb-key={key}
                    className="flex size-20 items-center justify-center overflow-hidden rounded-lg border border-border bg-muted/40"
                  >
                    {url ? <img src={url} alt="" className="size-full object-cover" /> : null}
                  </div>
                )
              })}
            </div>
          )}

          {trayDetail.truncated && (
            <Alert variant="info">
              <AlertDescription>
                Showing the first {trayDetail.items.length.toLocaleString()} custom content items used here.
              </AlertDescription>
            </Alert>
          )}

          {trayDetail.items.length === 0 ? (
            <p className="text-sm text-muted-foreground">
              No custom content from your Mods folder matched this Library item.
            </p>
          ) : (
            <div className="flex flex-col gap-2">
              {trayDetail.items.map((it) => (
                <TrayItemRow
                  key={it.id}
                  item={it}
                  pkg={trayDetail.packages[it.packageId]}
                  thumbUrl={thumbs[`item:${it.id}`] ?? null}
                  loading={isThumbLoading(`item:${it.id}`)}
                  onSetAside={onSetAside}
                />
              ))}
            </div>
          )}
        </CardContent>
      </Card>
    </div>
  )
}

export interface TrayListProps extends ThumbnailProps {
  trayItems: readonly CcTrayItem[]
  onOpenTray: (trayId: string) => void
}

export function TrayList({ trayItems, thumbs, isThumbLoading, onOpenTray }: TrayListProps) {
  return (
    <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
      {trayItems.map((t) => {
        const thumbUrl = thumbs[`tray:${t.id}:0`] ?? null
        const label = t.title ?? trayFallbackTitle(t.kind, t.modifiedAt)
        return (
          <button
            key={t.id}
            data-thumb-key={`tray:${t.id}:0`}
            type="button"
            onClick={() => onOpenTray(t.id)}
            className="flex items-center gap-3 rounded-xl border border-border bg-card p-3 text-left transition-colors hover:bg-accent/40 cursor-pointer"
          >
            <div className="flex size-16 shrink-0 items-center justify-center overflow-hidden rounded-lg bg-muted/50">
              {thumbUrl ? (
                <img src={thumbUrl} alt={label} className="motion-image-reveal size-full object-cover" />
              ) : isThumbLoading(`tray:${t.id}:0`) ? (
                <Skeleton className="size-full rounded-none" />
              ) : t.kind === 'household' ? (
                <Users className="size-6 text-muted-foreground" />
              ) : t.kind === 'lot' ? (
                <Home className="size-6 text-muted-foreground" />
              ) : (
                <Layers className="size-6 text-muted-foreground" />
              )}
            </div>
            <div className="min-w-0 flex-1">
              <p className="truncate font-medium">{label}</p>
              <p className="text-xs text-muted-foreground">
                {trayKindLabel(t.kind)}
                {t.creator ? ` · By ${t.creator}` : ''}
              </p>
              <p className="mt-1 text-xs text-muted-foreground">
                {t.ccItemCount.toLocaleString()} custom content item{t.ccItemCount === 1 ? '' : 's'}
              </p>
            </div>
          </button>
        )
      })}
    </div>
  )
}

export interface LibraryTabProps extends ThumbnailProps {
  trayItems: readonly CcTrayItem[]
  selectedTrayId: string | null
  trayDetail: TrayDetail | null
  onOpenTray: (trayId: string) => void
  onBack: () => void
  onSetAside: (pkg: CcPackage) => void
}

export function LibraryTab({
  trayItems,
  selectedTrayId,
  trayDetail,
  thumbs,
  isThumbLoading,
  onOpenTray,
  onBack,
  onSetAside
}: LibraryTabProps) {
  return (
    <div className="flex flex-col gap-4">
      {selectedTrayId && trayDetail ? (
        <TrayDetailView
          trayDetail={trayDetail}
          thumbs={thumbs}
          isThumbLoading={isThumbLoading}
          onBack={onBack}
          onSetAside={onSetAside}
        />
      ) : trayItems.length === 0 ? (
        <Card>
          <CardContent className="py-8 text-center text-sm text-muted-foreground">
            No saved households, lots, or rooms were found in your Library folder.
          </CardContent>
        </Card>
      ) : (
        <TrayList trayItems={trayItems} thumbs={thumbs} isThumbLoading={isThumbLoading} onOpenTray={onOpenTray} />
      )}
    </div>
  )
}

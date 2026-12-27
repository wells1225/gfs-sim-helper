import { AlertTriangle, Shirt, Sofa } from 'lucide-react'
import type { CcItem, CcPackage, CcSnapshotSummary } from '../../../shared/ccinspector.ts'
import { Alert, AlertDescription, AlertTitle } from '../../components/ui/alert.tsx'
import { Button } from '../../components/ui/button.tsx'
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '../../components/ui/card.tsx'
import { CollectionEditor, type Collections } from '../Collections.tsx'
import { fileNameOf, formatBytes, healthExplanation, healthLabel } from '../copy.ts'
import { FileImpact } from '../FileImpact.tsx'
import { PerfDetail } from '../perf/index.tsx'

export interface ItemDetailCardProps {
  related: React.ReactNode
  saved: Collections
  summary: CcSnapshotSummary
  item: CcItem
  pkg: CcPackage
  thumbUrl: string | null
  onClose: () => void
  onSetAside: (pkg: CcPackage) => void
}

export function ItemDetailCard({
  related,
  saved,
  summary,
  item,
  pkg,
  thumbUrl,
  onClose,
  onSetAside
}: ItemDetailCardProps) {
  const title = item.name ?? fileNameOf(pkg.relPath)
  const otherItems = Math.max(0, pkg.itemCount - 1)

  return (
    <Card>
      <CardHeader className="flex flex-row items-start justify-between gap-4">
        <div className="flex items-start gap-3">
          <div className="flex size-16 shrink-0 items-center justify-center overflow-hidden rounded-lg bg-muted/50">
            {thumbUrl ? (
              <img src={thumbUrl} alt={title} className="size-full object-cover" />
            ) : item.kind === 'cas' ? (
              <Shirt className="size-6 text-muted-foreground" />
            ) : (
              <Sofa className="size-6 text-muted-foreground" />
            )}
          </div>
          <div>
            <CardTitle className="text-base">{title}</CardTitle>
            <CardDescription>
              {item.kind === 'cas' ? 'Create-a-Sim' : 'Build & Buy'} · {formatBytes(pkg.bytes)}
              {otherItems > 0 ? ` · ${otherItems.toLocaleString()} other item${otherItems === 1 ? '' : 's'} in this file` : ''}
            </CardDescription>
          </div>
        </div>
        <Button size="sm" variant="ghost" onClick={onClose}>
          Close
        </Button>
      </CardHeader>
      <CardContent className="flex flex-col gap-3">
        {item.health.length > 0 && (
          <div className="flex flex-col gap-1.5">
            {item.health.map((h) => (
              <Alert key={h} variant={h === 'shared-key' ? 'info' : 'warn'}>
                <AlertTitle className="flex items-center gap-1.5 text-sm">
                  <AlertTriangle className="size-3.5" />
                  {healthLabel(h)}
                </AlertTitle>
                <AlertDescription>{healthExplanation(h)}</AlertDescription>
              </Alert>
            ))}
          </div>
        )}

        <div className="rounded-lg bg-muted/40 p-3 text-xs">
          <p className="font-medium text-foreground">File in your Mods folder</p>
          <p className="mt-0.5 break-all select-all text-muted-foreground">Mods/{pkg.relPath}</p>
          <p className="mt-1 text-muted-foreground">
            Folder: {pkg.groupLabel} ({pkg.groupFileCount.toLocaleString()} file{pkg.groupFileCount === 1 ? '' : 's'})
          </p>
        </div>

        <CollectionEditor item={item} pkg={pkg} saved={saved} />
        {related}
        <PerfDetail item={item} pkg={pkg} />
        <FileImpact pkg={pkg} summary={summary} />

        <div className="flex flex-wrap gap-2">
          <Button size="sm" onClick={() => onSetAside(pkg)}>
            Set this file aside
          </Button>
        </div>
      </CardContent>
    </Card>
  )
}

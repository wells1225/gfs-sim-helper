import { Clock, Download, Hammer, History as HistoryIcon, Package, Trash2 } from 'lucide-react'
import type { ThemePackView } from '../../shared/model.ts'
import { Badge } from '../components/ui/badge.tsx'
import { Button } from '../components/ui/button.tsx'
import { Card } from '../components/ui/card.tsx'
import { formatEntryTimestamp } from '../fixes/words.ts'
import { DRAFT_NOTE, INSTALLED_NOTE, OLDER_IN_GAME_NOTE, PACK_STATUS_META, packContents, packCounts } from './words.ts'

export interface PackListProps {
  packs: readonly ThemePackView[]
  busy: boolean
  installingId: string | null
  deletingId: string | null
  buildingId: string | null
  confirmDeleteId: string | null
  onInstall(pack: ThemePackView): void
  onBuild(pack: ThemePackView): void
  onAskDelete(pack: ThemePackView): void
  onConfirmDelete(pack: ThemePackView): void
  onKeep(): void
  onOpenHistory(): void
}

export function PackList({
  packs,
  busy,
  installingId,
  deletingId,
  buildingId,
  confirmDeleteId,
  onInstall,
  onBuild,
  onAskDelete,
  onConfirmDelete,
  onKeep,
  onOpenHistory
}: PackListProps) {
  return (
    <section aria-label="Your theme packs" className="flex flex-col gap-3">
      <h2 className="text-base font-semibold text-foreground">Your theme packs</h2>

      {packs.length === 0 ? (
        <Card className="p-5">
          <div className="flex items-center gap-3 text-muted-foreground">
            <Package className="size-5 shrink-0" strokeWidth={1.75} aria-hidden="true" />
            <p className="text-sm">No theme packs yet. Describe one above and click Check my idea to make your first.</p>
          </div>
        </Card>
      ) : (
        packs.map((pack) => {
          const meta = PACK_STATUS_META[pack.status]
          const inGame = pack.installedFolder !== null
          const contents = packContents(pack.items)
          const confirming = confirmDeleteId === pack.packId
          return (
            <Card key={pack.packId} className="gap-3 px-4 py-4" data-testid={`themepack-${pack.packId}`}>
              <div className="flex flex-col gap-1">
                <div className="flex flex-wrap items-center gap-2">
                  <span className="text-[0.9375rem] font-semibold text-foreground">{pack.title}</span>
                  <Badge variant={meta.variant}>{meta.label}</Badge>
                </div>
                <p className="text-sm text-foreground/90">
                  {packCounts(pack)}
                  {contents && <span className="text-muted-foreground"> · {contents}</span>}
                </p>
                <span className="inline-flex items-center gap-1 text-xs text-muted-foreground tabular-nums">
                  <Clock className="size-3.5" aria-hidden="true" />
                  {formatEntryTimestamp(pack.updatedAt)}
                </span>
              </div>

              {pack.status === 'draft' && <p className="text-xs text-muted-foreground">{DRAFT_NOTE}</p>}
              {pack.status === 'installed' && <p className="text-sm text-foreground/90">{INSTALLED_NOTE}</p>}
              {pack.status === 'ready' && inGame && <p className="text-xs text-muted-foreground">{OLDER_IN_GAME_NOTE}</p>}

              {confirming ? (
                <div role="group" aria-label={`Delete ${pack.title}?`} className="flex flex-col gap-2 rounded-lg bg-muted/45 px-3 py-2.5">
                  <p className="text-sm text-foreground">
                    Delete {pack.title} from Sims Helper? Your game and saves aren’t touched, but the pack can’t be brought back.
                  </p>
                  <div className="flex flex-wrap gap-2">
                    <Button variant="destructive" size="sm" disabled={busy} onClick={() => onConfirmDelete(pack)}>
                      {deletingId === pack.packId ? 'Deleting…' : 'Yes, delete it'}
                    </Button>
                    <Button variant="ghost" size="sm" disabled={busy} onClick={onKeep}>
                      Keep it
                    </Button>
                  </div>
                </div>
              ) : (
                <div className="flex flex-wrap items-center gap-2">
                  {pack.status === 'draft' && (
                    <Button size="sm" disabled={busy} onClick={() => onBuild(pack)}>
                      <Hammer className="size-4" strokeWidth={1.75} aria-hidden="true" />
                      {buildingId === pack.packId ? 'Building…' : 'Finish building'}
                    </Button>
                  )}
                  {pack.status === 'ready' && (
                    <Button size="sm" disabled={busy} onClick={() => onInstall(pack)}>
                      <Download className="size-4" strokeWidth={1.75} aria-hidden="true" />
                      {installingId === pack.packId ? 'Adding…' : 'Add to my game'}
                    </Button>
                  )}
                  {inGame && (
                    <Button variant="outline" size="sm" onClick={onOpenHistory}>
                      <HistoryIcon className="size-4" strokeWidth={1.75} aria-hidden="true" />
                      Open History
                    </Button>
                  )}
                  {!inGame && pack.status !== 'installed' && (
                    <Button variant="ghost" size="sm" disabled={busy} onClick={() => onAskDelete(pack)}>
                      <Trash2 className="size-4" strokeWidth={1.75} aria-hidden="true" />
                      Delete
                    </Button>
                  )}
                </div>
              )}
            </Card>
          )
        })
      )}
    </section>
  )
}

import { Clock, Loader2, RotateCcw, Trash2 } from 'lucide-react'
import type { ReactNode } from 'react'
import type { WaitingOnMod } from '../../../shared/model.ts'
import { Badge } from '../../components/ui/badge.tsx'
import { Button } from '../../components/ui/button.tsx'
import { Card } from '../../components/ui/card.tsx'
import { formatWhen } from '../../savecopies/words.ts'
import { WaitingNoticeAlert } from './WaitingNoticeAlert.tsx'
import type { WaitingNotice } from './script-items.ts'

export interface WaitingOnSectionProps {
  waiting: WaitingOnMod[]
  notice: WaitingNotice | null
  busyId: string | null
  isBusy: boolean
  onTurnBackOn: (mod: WaitingOnMod) => void
  onAskClear: (mod: WaitingOnMod) => void
  heading?: string
  intro?: string
  emptyText?: string | null
  headerAction?: ReactNode
  extraNotice?: ReactNode
}

export function WaitingOnRow({
  mod,
  rowBusy,
  isBusy,
  onTurnBackOn,
  onAskClear
}: {
  mod: WaitingOnMod
  rowBusy: boolean
  isBusy: boolean
  onTurnBackOn: (mod: WaitingOnMod) => void
  onAskClear: (mod: WaitingOnMod) => void
}) {
  return (
    <Card className="gap-0 px-4 py-3.5" data-testid="waiting-on-item">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex min-w-0 flex-1 flex-col gap-1">
          <div className="flex flex-wrap items-center gap-2">
            <span className="truncate text-[0.9375rem] font-semibold text-foreground">{mod.label}</span>
            {mod.state === 'waiting' && (
              <Badge variant="secondary">
                <Clock className="size-3.5" aria-hidden="true" />
                Waiting on update
              </Badge>
            )}
            {mod.state === 'updated' && <Badge variant="ok">Update found</Badge>}
            {mod.state === 'back-in-mods' && <Badge variant="info">New copy in Mods</Badge>}
            {mod.state === 'not-curseforge' && <Badge variant="secondary">Not from CurseForge</Badge>}
          </div>
          <p className="text-sm text-muted-foreground">
            {mod.state === 'waiting' && 'Waiting for the creator to post an update on CurseForge.'}
            {mod.state === 'updated' &&
              (mod.updatedAt
                ? `CurseForge shows a newer version from ${formatWhen(mod.updatedAt)}.`
                : 'CurseForge shows a newer version.')}
            {mod.state === 'back-in-mods' &&
              'CurseForge already put a new copy in your Mods folder. The older set-aside copy is no longer needed.'}
            {mod.state === 'not-curseforge' && "Check the creator's page."}
          </p>
        </div>

        {mod.state === 'updated' && (
          <Button size="sm" disabled={isBusy} onClick={() => onTurnBackOn(mod)}>
            {rowBusy ? (
              <Loader2 className="size-4 animate-spin" aria-hidden="true" />
            ) : (
              <RotateCcw className="size-4" aria-hidden="true" />
            )}
            Turn it back on
          </Button>
        )}

        {mod.state === 'back-in-mods' && (
          <Button size="sm" variant="outline" disabled={isBusy} onClick={() => onAskClear(mod)}>
            {rowBusy ? (
              <Loader2 className="size-4 animate-spin" aria-hidden="true" />
            ) : (
              <Trash2 className="size-4" aria-hidden="true" />
            )}
            Clear the old copy
          </Button>
        )}
      </div>
    </Card>
  )
}

export function WaitingOnSection({
  waiting,
  notice,
  busyId,
  isBusy,
  onTurnBackOn,
  onAskClear,
  heading = 'Waiting on',
  intro = 'Script mods you set aside after the game update. When CurseForge has a newer version, turn it back on here.',
  emptyText = null,
  headerAction,
  extraNotice
}: WaitingOnSectionProps) {
  return (
    <section aria-label={heading} className="flex flex-col gap-3">
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div className="flex flex-col gap-1">
          <h2 className="text-lg font-semibold tracking-tight text-foreground">{heading}</h2>
          <p className="text-sm text-muted-foreground">{intro}</p>
        </div>
        {headerAction}
      </div>

      {extraNotice}

      {notice && <WaitingNoticeAlert notice={notice} />}

      {waiting.length === 0 && emptyText ? (
        <p className="text-sm text-muted-foreground">{emptyText}</p>
      ) : (
        waiting.map((mod) => (
          <WaitingOnRow
            key={mod.entryId}
            mod={mod}
            rowBusy={busyId === mod.entryId}
            isBusy={isBusy}
            onTurnBackOn={onTurnBackOn}
            onAskClear={onAskClear}
          />
        ))
      )}
    </section>
  )
}

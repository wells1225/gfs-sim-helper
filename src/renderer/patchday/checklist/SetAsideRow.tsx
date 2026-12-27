import { AlertTriangle, ExternalLink } from 'lucide-react'
import { PAGE_LINK_LABEL, ROW_REASON_CHIP, rowReasonDetail } from '../../../shared/copy/patchday.ts'
import type { PatchDayPageKind, PatchDayRowReason, PatchDaySetAsideRow } from '../../../shared/patchday.ts'
import { Badge } from '../../components/ui/badge.tsx'
import { Button } from '../../components/ui/button.tsx'
import { Card } from '../../components/ui/card.tsx'

function reasonVariant(reason: PatchDayRowReason): 'warn' | 'info' | 'secondary' {
  switch (reason) {
    case 'broken-for-this-version':
      return 'warn'
    case 'usually-needs-update':
      return 'info'
    case 'no-note':
      return 'secondary'
  }
}

export function SetAsideRow({
  row,
  checked,
  disabled,
  gameVersion,
  onToggle,
  onOpenPage
}: {
  row: PatchDaySetAsideRow
  checked: boolean
  disabled: boolean
  gameVersion: string | null
  onToggle: (stepId: string) => void
  onOpenPage: (groupId: string, which: PatchDayPageKind) => void
}) {
  const detail = rowReasonDetail(row.reason, gameVersion)
  const linkKinds = row.canOpen.filter((kind) => kind !== 'removal-source')
  const hasRemovalSource = row.removalRisk?.hasSource === true || row.canOpen.includes('removal-source')

  return (
    <Card className="gap-2 px-4 py-3.5" data-testid={`patch-day-row-${row.groupId}`}>
      <div className="flex items-start justify-between gap-3">
        <label className="flex min-w-0 flex-1 cursor-pointer items-start gap-3">
          <input
            type="checkbox"
            checked={checked}
            disabled={disabled}
            aria-label={`Set aside ${row.label}`}
            onChange={() => onToggle(row.stepId)}
            className="mt-1 size-4 shrink-0 cursor-pointer accent-primary disabled:cursor-not-allowed"
          />
          <span className="flex min-w-0 flex-1 flex-col gap-1">
            <span className="flex flex-wrap items-center gap-2">
              <span className="truncate text-[0.9375rem] font-semibold text-foreground">{row.label}</span>
              <Badge variant={reasonVariant(row.reason)}>{ROW_REASON_CHIP[row.reason]}</Badge>
            </span>
            {detail && <span className="text-sm text-muted-foreground">{detail}</span>}
          </span>
        </label>

        {linkKinds.length > 0 && (
          <div className="flex shrink-0 flex-wrap gap-1.5">
            {linkKinds.map((which) => (
              <Button
                key={which}
                size="sm"
                variant="outline"
                disabled={disabled}
                onClick={() => onOpenPage(row.groupId, which)}
              >
                <ExternalLink className="size-3.5" aria-hidden="true" />
                {PAGE_LINK_LABEL[which]}
              </Button>
            ))}
          </div>
        )}
      </div>

      {row.removalRisk && (
        <div
          className="ml-7 flex flex-wrap items-center justify-between gap-2 rounded-lg border border-severity-warn-border bg-severity-warn-bg px-3 py-2 text-sm text-severity-warn"
          data-testid={`patch-day-removal-risk-${row.groupId}`}
        >
          <span className="flex items-start gap-2">
            <AlertTriangle className="mt-0.5 size-4 shrink-0" aria-hidden="true" />
            <span>{row.removalRisk.note}</span>
          </span>
          {hasRemovalSource && (
            <Button
              size="sm"
              variant="outline"
              disabled={disabled}
              onClick={() => onOpenPage(row.groupId, 'removal-source')}
            >
              <ExternalLink className="size-3.5" aria-hidden="true" />
              {PAGE_LINK_LABEL['removal-source']}
            </Button>
          )}
        </div>
      )}
    </Card>
  )
}

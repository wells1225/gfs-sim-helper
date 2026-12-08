import { AlertTriangle, ExternalLink } from 'lucide-react'
import {
  PAGE_LINK_LABEL,
  PATCH_DAY_COPY,
  removalNoteLine,
  setAsideConfirmTitle
} from '../../../shared/copy/patchday.ts'
import type { PatchDaySetAsideRow } from '../../../shared/patchday.ts'
import { Alert, AlertDescription, AlertTitle } from '../../components/ui/alert.tsx'
import { Button } from '../../components/ui/button.tsx'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle
} from '../../components/ui/dialog.tsx'

export function SetAsideConfirmDialog({
  open,
  rows,
  savesCopied,
  busy,
  onOpenRemovalSource,
  onCancel,
  onConfirm
}: {
  open: boolean
  rows: PatchDaySetAsideRow[]
  savesCopied: boolean
  busy: boolean
  onOpenRemovalSource: (groupId: string) => void
  onCancel: () => void
  onConfirm: () => void
}) {
  const riskyRows = rows.filter((r) => r.removalRisk !== null)

  return (
    <Dialog open={open} onOpenChange={(next) => !next && !busy && onCancel()}>
      <DialogContent data-testid="patch-day-set-aside-confirm">
        <DialogHeader>
          <DialogTitle>{setAsideConfirmTitle(rows.length)}</DialogTitle>
          <DialogDescription>{PATCH_DAY_COPY.setAsideGeneral}</DialogDescription>
        </DialogHeader>

        <div className="flex flex-col gap-3">
          {riskyRows.length > 0 && (
            <Alert variant="warn" data-testid="patch-day-confirm-removal-notes">
              <div className="flex items-start gap-2.5">
                <AlertTriangle className="mt-0.5 size-4 shrink-0" aria-hidden="true" />
                <div className="flex flex-1 flex-col gap-2">
                  <AlertTitle>{PATCH_DAY_COPY.removalNotesHeading}</AlertTitle>
                  {riskyRows.map((row) => (
                    <div key={row.groupId} className="flex flex-wrap items-center justify-between gap-2">
                      <AlertDescription>{removalNoteLine(row.label, row.removalRisk!.note)}</AlertDescription>
                      {row.removalRisk!.hasSource && (
                        <Button
                          size="sm"
                          variant="outline"
                          disabled={busy}
                          onClick={() => onOpenRemovalSource(row.groupId)}
                        >
                          <ExternalLink className="size-3.5" aria-hidden="true" />
                          {PAGE_LINK_LABEL['removal-source']}
                        </Button>
                      )}
                    </div>
                  ))}
                </div>
              </div>
            </Alert>
          )}

          {!savesCopied && (
            <p className="text-sm text-muted-foreground">{PATCH_DAY_COPY.setAsideSaveCopyTip}</p>
          )}
        </div>

        <DialogFooter>
          <Button variant="ghost" disabled={busy} onClick={onCancel}>
            {PATCH_DAY_COPY.cancelButton}
          </Button>
          <Button disabled={busy || rows.length === 0} onClick={onConfirm}>
            {PATCH_DAY_COPY.setAsideConfirmYes}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}

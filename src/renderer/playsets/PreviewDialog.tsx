import type { PlaySetPlan } from '../../shared/corebundle.ts'
import { PLAY_SETS_COPY, PREVIEW_SECTIONS, previewCountWords } from '../../shared/copy/playsets.ts'
import { Button } from '../components/ui/button.tsx'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle
} from '../components/ui/dialog.tsx'

export interface PlaySetPreviewDialogProps {
  open: boolean
  setName: string
  plan: PlaySetPlan | null
  busy?: boolean
  onConfirm(): void
  onSaveAgain?(): void
  onOpenChange(open: boolean): void
}

export function PlaySetPreviewDialog({
  open,
  setName,
  plan,
  busy = false,
  onConfirm,
  onSaveAgain,
  onOpenChange
}: PlaySetPreviewDialogProps) {
  const hasMoves = plan !== null && (plan.toSetAside.length > 0 || plan.toPutBack.length > 0)
  const hasDrift = plan !== null && (plan.missing.length > 0 || plan.newSince.length > 0)

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-h-[85vh] max-w-lg overflow-y-auto">
        <DialogHeader>
          <DialogTitle>
            {PLAY_SETS_COPY.previewTitle}: {setName}
          </DialogTitle>
          <DialogDescription>{plan ? previewCountWords(plan) : ''}</DialogDescription>
        </DialogHeader>

        {plan && (
          <div className="flex flex-col gap-3">
            {PREVIEW_SECTIONS.map((section) => {
              const items = plan[section.key]
              if (items.length === 0) return null
              return (
                <div key={section.key} className="rounded-lg border border-border bg-muted/40 p-3">
                  <div className="flex items-center justify-between gap-2">
                    <h4 className="text-sm font-medium text-foreground">{section.title}</h4>
                    <span className="text-xs text-muted-foreground">{items.length}</span>
                  </div>
                  <p className="mt-0.5 text-xs text-muted-foreground">{section.description}</p>
                  <ul className="mt-2 flex flex-col gap-1 text-sm">
                    {items.map((item) => (
                      <li key={item.groupId} className="truncate text-foreground">
                        {item.label}
                      </li>
                    ))}
                  </ul>
                </div>
              )
            })}
          </div>
        )}

        <DialogFooter>
          {hasDrift && onSaveAgain && (
            <Button variant="outline" size="sm" disabled={busy} onClick={onSaveAgain}>
              {PLAY_SETS_COPY.saveSetAgainButton}
            </Button>
          )}
          <Button variant="ghost" size="sm" disabled={busy} onClick={() => onOpenChange(false)}>
            {PLAY_SETS_COPY.previewCancelButton}
          </Button>
          <Button size="sm" disabled={busy || !hasMoves} onClick={onConfirm}>
            {PLAY_SETS_COPY.previewConfirmButton}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}

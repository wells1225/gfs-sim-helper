import type { WaitingOnMod } from '../../../shared/model.ts'
import { Button } from '../../components/ui/button.tsx'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle
} from '../../components/ui/dialog.tsx'

export function ClearOldCopyDialog({
  mod,
  onCancel,
  onConfirm
}: {
  mod: WaitingOnMod | null
  onCancel: () => void
  onConfirm: (mod: WaitingOnMod) => void
}) {
  return (
    <Dialog open={mod !== null} onOpenChange={(open) => !open && onCancel()}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>Clear the old copy of {mod?.label}?</DialogTitle>
          <DialogDescription>
            A newer copy of {mod?.label} is already in your Mods folder. Clearing the old copy removes only the
            set-aside copy stored by Sims Helper and leaves your Mods folder untouched.
          </DialogDescription>
        </DialogHeader>
        <DialogFooter>
          <Button variant="ghost" onClick={onCancel}>
            Cancel
          </Button>
          <Button onClick={() => mod && onConfirm(mod)}>Yes, clear old copy</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}

import type { CcPackage } from '../../../shared/ccinspector.ts'
import { Button } from '../../components/ui/button.tsx'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle
} from '../../components/ui/dialog.tsx'
import { fileNameOf } from '../copy.ts'
import { impactMessage } from '../FileImpact.tsx'

export interface SetAsideDialogProps {
  pkg: CcPackage | null
  busy: boolean
  onCancel: () => void
  onConfirm: () => void
}

export function SetAsideDialog({ pkg, busy, onCancel, onConfirm }: SetAsideDialogProps) {
  return (
    <Dialog open={pkg !== null} onOpenChange={(open) => !open && !busy && onCancel()}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>Set this file aside?</DialogTitle>
          <DialogDescription>
            {pkg && (
              <>
                Sims Helper will move <strong>{fileNameOf(pkg.relPath)}</strong> out of your Mods folder.{' '}
                {pkg.itemCount > 1
                  ? `This file also holds ${(pkg.itemCount - 1).toLocaleString()} other custom content item${
                      pkg.itemCount - 1 === 1 ? '' : 's'
                    }. `
                  : 'This is the only item in this file. '}
                {impactMessage(pkg)}{' '}
                A safety copy is made first, and you can put it back anytime from History.
              </>
            )}
          </DialogDescription>
        </DialogHeader>
        <DialogFooter>
          <Button variant="outline" disabled={busy} onClick={onCancel}>
            Cancel
          </Button>
          <Button disabled={busy} onClick={onConfirm}>
            {busy ? 'Setting aside...' : 'Set file aside'}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}

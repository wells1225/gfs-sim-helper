import { Cpu, Download, KeyRound, Sparkles } from 'lucide-react'
import { useState } from 'react'
import type { Studio3dAddonStatus } from '../../shared/model.ts'
import { Badge } from '../components/ui/badge.tsx'
import { Button } from '../components/ui/button.tsx'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle
} from '../components/ui/dialog.tsx'
import { QUALITY_DISCLAIMER, tailoredPopupTools, type LocalGpuTier } from './routing.ts'

export interface Local3dPromptDialogProps {
  open: boolean
  tier: LocalGpuTier
  addon: Studio3dAddonStatus | null
  onAccept(): void
  onDecline(): void
  onClose(): void
  onOpenChatGpt(): void
  onOpenKeySetup(): void
}

export function Local3dPromptDialog({
  open,
  tier,
  addon,
  onAccept,
  onDecline,
  onClose,
  onOpenChatGpt,
  onOpenKeySetup
}: Local3dPromptDialogProps) {
  const [step, setStep] = useState<'confirm' | 'declined'>('confirm')
  const { items, totalSizeLabel } = tailoredPopupTools(tier, addon)
  const enoughDisk = addon ? addon.enoughDisk : true

  const handleOpenChange = (nextOpen: boolean) => {
    if (!nextOpen) {
      if (step === 'confirm') {
        onDecline()
      }
      setStep('confirm')
      onClose()
    }
  }

  return (
    <Dialog open={open} onOpenChange={handleOpenChange}>
      <DialogContent className="max-w-lg" data-testid="create-local3d-dialog">
        {step === 'confirm' ? (
          <>
            <DialogHeader>
              <div className="flex items-center gap-2">
                <span className="flex size-8 shrink-0 items-center justify-center rounded-lg bg-accent text-accent-foreground">
                  <Cpu className="size-4" strokeWidth={1.75} aria-hidden="true" />
                </span>
                <DialogTitle>Your PC can render 3D items right on your PC</DialogTitle>
              </div>
              <DialogDescription>
                Download these free tailored tools ({totalSizeLabel}) to render 3D items right here without an online
                subscription. Would you like to start now?
              </DialogDescription>
            </DialogHeader>

            <ul
              data-testid="create-local3d-tool-list"
              className="flex flex-col divide-y divide-border/70 rounded-lg border border-border/70 bg-muted/35"
            >
              {items.map((item) => (
                <li key={item.id} className="flex items-center justify-between gap-3 px-3 py-2 text-sm">
                  <span className="min-w-0 flex-1 font-medium text-foreground">{item.name}</span>
                  <Badge variant="outline" className="shrink-0 tabular-nums">
                    {item.sizeLabel}
                  </Badge>
                </li>
              ))}
            </ul>

            {!enoughDisk && (
              <p className="text-xs text-severity-warn">
                This PC may not have enough free space right now. You can free up space first or click No to use an
                online helper instead.
              </p>
            )}

            <p className="rounded-lg bg-muted/50 px-3 py-2 text-xs leading-relaxed text-muted-foreground">
              {QUALITY_DISCLAIMER}
            </p>

            <DialogFooter>
              <Button
                type="button"
                variant="outline"
                onClick={() => {
                  onDecline()
                  setStep('declined')
                }}
              >
                No
              </Button>
              <Button
                type="button"
                disabled={!enoughDisk}
                onClick={() => {
                  setStep('confirm')
                  onAccept()
                }}
              >
                <Download className="size-4" strokeWidth={1.75} aria-hidden="true" />
                Yes, download ({totalSizeLabel})
              </Button>
            </DialogFooter>
          </>
        ) : (
          <>
            <DialogHeader>
              <div className="flex items-center gap-2">
                <span className="flex size-8 shrink-0 items-center justify-center rounded-lg bg-accent text-accent-foreground">
                  <Sparkles className="size-4" strokeWidth={1.75} aria-hidden="true" />
                </span>
                <DialogTitle>Use an online AI helper instead</DialogTitle>
              </div>
              <DialogDescription>
                No problem. You can use a ChatGPT subscription or a Claude API key for gameplay mods right away with no
                download. Making 3D items from words in Describe it still needs the small Portable Blender download
                (~406 MB), and you can download the full free 3D tools anytime inside Make furniture.
              </DialogDescription>
            </DialogHeader>

            <div className="flex flex-col gap-2 rounded-lg border border-border/70 bg-muted/35 p-3 text-sm text-muted-foreground">
              <p>
                <strong className="text-foreground">ChatGPT subscription:</strong> Sign in with ChatGPT in AI helpers.
                No API key or separate dollar estimate needed.
              </p>
              <p>
                <strong className="text-foreground">API key:</strong> Add a Claude API key in API key setup (metered
                billing with built-in spending caps).
              </p>
            </div>

            <DialogFooter className="flex-wrap justify-between">
              <div className="flex flex-wrap gap-2">
                <Button
                  type="button"
                  size="sm"
                  onClick={() => {
                    setStep('confirm')
                    onOpenChatGpt()
                  }}
                >
                  <Sparkles className="size-4" strokeWidth={1.75} aria-hidden="true" />
                  Sign in with ChatGPT
                </Button>
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  onClick={() => {
                    setStep('confirm')
                    onOpenKeySetup()
                  }}
                >
                  <KeyRound className="size-4" strokeWidth={1.75} aria-hidden="true" />
                  Set up API key
                </Button>
              </div>
              <Button
                type="button"
                size="sm"
                variant="ghost"
                onClick={() => {
                  setStep('confirm')
                  onClose()
                }}
              >
                Continue
              </Button>
            </DialogFooter>
          </>
        )}
      </DialogContent>
    </Dialog>
  )
}

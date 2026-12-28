import { useId, useLayoutEffect, useRef, useState, type Ref } from 'react'
import type { FixRefusal } from '../../shared/model.ts'
import { Alert, AlertDescription, AlertTitle } from '../components/ui/alert.tsx'
import { Button } from '../components/ui/button.tsx'
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle, DialogTrigger } from '../components/ui/dialog.tsx'
import { FolderChoices } from './PickFolder.tsx'

export function needsGameFolder(refusal: FixRefusal | 'unexpected'): boolean {
  return refusal !== 'unexpected' && refusal.why === 'backup' && refusal.reason === 'sims-folder-missing'
}

/** Keep the project and any draft mounted. The picker saves a preference only. */
export function InstallFolderPrompt({ action, onSaved, ref }: {
  action: 'Add to my game' | 'Install'
  onSaved?: () => void
  ref?: Ref<HTMLDivElement>
}) {
  const [open, setOpen] = useState(false)
  const [saving, setSaving] = useState(false)
  const [saved, setSaved] = useState(false)
  const title = useId()
  const detail = useId()
  const prompt = useRef<HTMLDivElement>(null)
  const trigger = useRef<HTMLButtonElement>(null)

  useLayoutEffect(() => {
    // The furniture card manages its own keyboard focus. On longer lists the notice can be above the button.
    if (!ref && document.activeElement === document.body) prompt.current?.focus()
  }, [ref])

  return (
    <Alert
      ref={ref ?? prompt}
      tabIndex={-1}
      aria-labelledby={title}
      aria-describedby={detail}
      variant={saved ? 'info' : 'warn'}
      className="scroll-mt-3 scroll-mb-28"
    >
      <AlertTitle id={title}>{saved ? 'Folder saved' : 'Which Sims 4 folder should we use?'}</AlertTitle>
      <AlertDescription id={detail}>
        {saved
          ? <>Nothing was added. Click <strong>{action}</strong> when you’re ready.</>
          : 'Nothing was added. Choose the folder with your current saves and mods.'}
      </AlertDescription>
      <Dialog open={open} onOpenChange={next => { if (!saving) setOpen(next) }}>
        <DialogTrigger asChild>
          <Button ref={trigger} variant="outline" size="sm" className="mt-1 self-start">
            {saved ? 'Change folder' : 'Choose your game folder'}
          </Button>
        </DialogTrigger>
        <DialogContent
          className="w-[calc(100%-2rem)] max-w-xl"
          showCloseButton={!saving}
          onCloseAutoFocus={() => {
            // Keep focus on the picker button and leave room for Add just below it.
            if (saved) trigger.current?.scrollIntoView?.({ block: 'center', behavior: 'instant' })
          }}
        >
          <DialogHeader className="shrink-0 pr-6">
            <DialogTitle>Choose your game folder</DialogTitle>
            <DialogDescription>
              Pick the folder with your current saves and mods. If it’s missing, check OneDrive and open this list again.
            </DialogDescription>
          </DialogHeader>
          <div className="min-h-0 overflow-y-auto p-1">
            <FolderChoices
              inDialog
              onSavingChange={setSaving}
              onChosen={() => {
                setOpen(false)
                setSaved(true)
                onSaved?.()
              }}
            />
          </div>
        </DialogContent>
      </Dialog>
    </Alert>
  )
}

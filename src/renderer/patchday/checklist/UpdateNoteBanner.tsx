import { AlertTriangle, ExternalLink, Info } from 'lucide-react'
import { PATCH_DAY_COPY, updateNoteMeta } from '../../../shared/copy/patchday.ts'
import type { PatchDayUpdateNote } from '../../../shared/patchday.ts'
import { Alert, AlertDescription, AlertTitle } from '../../components/ui/alert.tsx'
import { Badge } from '../../components/ui/badge.tsx'
import { Button } from '../../components/ui/button.tsx'

export function UpdateNoteBanner({
  note,
  disabled,
  linkFailed,
  onOpenSource
}: {
  note: PatchDayUpdateNote
  disabled: boolean
  linkFailed: boolean
  onOpenSource: () => void
}) {
  const meta = updateNoteMeta(note)
  const Icon = meta.tone === 'warn' ? AlertTriangle : Info

  return (
    <Alert variant={meta.tone} data-testid="patch-day-update-note">
      <div className="flex items-start gap-2.5">
        <Icon className="mt-0.5 size-4 shrink-0" aria-hidden="true" />
        <div className="flex flex-1 flex-col gap-2">
          <div className="flex flex-wrap items-center gap-2">
            <AlertTitle>{note.title}</AlertTitle>
            <Badge variant={meta.tone === 'warn' ? 'warn' : 'info'}>{meta.badge}</Badge>
          </div>
          {/* Rendered strictly as plain text, never as HTML. */}
          <AlertDescription>{note.body}</AlertDescription>
          {meta.tail && <AlertDescription className="font-medium text-foreground">{meta.tail}</AlertDescription>}
          {note.hasSource && (
            <div>
              <Button size="sm" variant="outline" disabled={disabled} onClick={onOpenSource}>
                <ExternalLink className="size-3.5" aria-hidden="true" />
                {PATCH_DAY_COPY.updateNoteSourceButton}
              </Button>
            </div>
          )}
          {linkFailed && <p role="status" className="text-sm">{PATCH_DAY_COPY.openPageRefused}</p>}
        </div>
      </div>
    </Alert>
  )
}

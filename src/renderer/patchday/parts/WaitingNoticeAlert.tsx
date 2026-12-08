import { AlertTriangle, CheckCircle2 } from 'lucide-react'
import { Alert, AlertDescription, AlertTitle } from '../../components/ui/alert.tsx'
import { UNEXPECTED_COPY, refusalMessage } from '../../fixes/words.ts'
import type { WaitingNotice } from './script-items.ts'

export function WaitingNoticeAlert({ notice }: { notice: WaitingNotice }) {
  if (notice.kind === 'enabled') {
    return (
      <Alert variant="ok">
        <div className="flex items-start gap-2.5">
          <CheckCircle2 className="mt-0.5 size-4 shrink-0" aria-hidden="true" />
          <div className="flex flex-1 flex-col gap-1">
            <AlertTitle>Turned {notice.label} back on</AlertTitle>
            <AlertDescription>It is back in your Mods folder.</AlertDescription>
          </div>
        </div>
      </Alert>
    )
  }
  if (notice.kind === 'cleared') {
    return (
      <Alert variant="ok">
        <div className="flex items-start gap-2.5">
          <CheckCircle2 className="mt-0.5 size-4 shrink-0" aria-hidden="true" />
          <div className="flex flex-1 flex-col gap-1">
            <AlertTitle>Cleared the old copy of {notice.label}</AlertTitle>
            <AlertDescription>The newer copy in your Mods folder was left untouched.</AlertDescription>
          </div>
        </div>
      </Alert>
    )
  }
  if (notice.kind === 'refused') {
    return (
      <Alert variant={notice.copy.tone}>
        <div className="flex items-start gap-2.5">
          <AlertTriangle className="mt-0.5 size-4 shrink-0" aria-hidden="true" />
          <div className="flex flex-1 flex-col gap-1">
            <AlertTitle>{notice.copy.title}</AlertTitle>
            <AlertDescription>{notice.copy.detail}</AlertDescription>
          </div>
        </div>
      </Alert>
    )
  }
  if (notice.kind === 'fix-refused') {
    const copy = refusalMessage(notice.refusal)
    return (
      <Alert variant={copy.tone === 'destructive' ? 'destructive' : copy.tone === 'info' ? 'info' : 'warn'}>
        <div className="flex items-start gap-2.5">
          <AlertTriangle className="mt-0.5 size-4 shrink-0" aria-hidden="true" />
          <div className="flex flex-1 flex-col gap-1">
            <AlertTitle>{copy.title}</AlertTitle>
            <AlertDescription>{copy.detail}</AlertDescription>
          </div>
        </div>
      </Alert>
    )
  }
  if (notice.kind === 'stopped') {
    return (
      <Alert variant="warn">
        <div className="flex items-start gap-2.5">
          <AlertTriangle className="mt-0.5 size-4 shrink-0" aria-hidden="true" />
          <div className="flex flex-1 flex-col gap-1">
            <AlertTitle>Stopped partway through</AlertTitle>
            <AlertDescription>{notice.detail}</AlertDescription>
          </div>
        </div>
      </Alert>
    )
  }
  return (
    <Alert variant="warn">
      <div className="flex items-start gap-2.5">
        <AlertTriangle className="mt-0.5 size-4 shrink-0" aria-hidden="true" />
        <div className="flex flex-1 flex-col gap-1">
          <AlertTitle>{UNEXPECTED_COPY.title}</AlertTitle>
          <AlertDescription>{UNEXPECTED_COPY.detail}</AlertDescription>
        </div>
      </div>
    </Alert>
  )
}

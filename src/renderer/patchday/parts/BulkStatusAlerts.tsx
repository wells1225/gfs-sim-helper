import { AlertTriangle, CheckCircle2, Info, ShieldAlert } from 'lucide-react'
import type { Progress } from '../../../shared/model.ts'
import { Alert, AlertDescription, AlertTitle } from '../../components/ui/alert.tsx'
import { Button } from '../../components/ui/button.tsx'
import { Progress as ProgressBar } from '../../components/ui/progress.tsx'
import { LOAD_FAILED_COPY, progressCopy } from '../../fixes/words.ts'
import { useNav } from '../../nav.tsx'
import {
  alreadyDoneNote,
  plural,
  problemCopyOf,
  type BulkMode,
  type BusyState,
  type Problem
} from './script-items.ts'

export function LoadFailedAlert({ disabled, onRetry }: { disabled: boolean; onRetry: () => void }) {
  return (
    <Alert variant="warn">
      <div className="flex items-start gap-2.5">
        <AlertTriangle className="mt-0.5 size-4 shrink-0" aria-hidden="true" />
        <div className="flex flex-1 flex-col gap-2">
          <AlertTitle>{LOAD_FAILED_COPY.title}</AlertTitle>
          <AlertDescription>
            We could not check which script mods are set aside. {LOAD_FAILED_COPY.detail}
          </AlertDescription>
          <div>
            <Button variant="outline" size="sm" disabled={disabled} onClick={onRetry}>
              Try again
            </Button>
          </div>
        </div>
      </div>
    </Alert>
  )
}

export function ProblemAlert({ problem }: { problem: Problem }) {
  const { go } = useNav()
  const problemCopy = problemCopyOf(problem)
  if (!problemCopy) return null

  return (
    <Alert variant={problemCopy.tone === 'destructive' ? 'destructive' : problemCopy.tone === 'info' ? 'info' : 'warn'}>
      <div className="flex items-start gap-2.5">
        {problemCopy.tone === 'destructive' ? (
          <ShieldAlert className="mt-0.5 size-4 shrink-0" aria-hidden="true" />
        ) : problemCopy.tone === 'info' ? (
          <Info className="mt-0.5 size-4 shrink-0" aria-hidden="true" />
        ) : (
          <AlertTriangle className="mt-0.5 size-4 shrink-0" aria-hidden="true" />
        )}
        <div className="flex flex-1 flex-col gap-2">
          <AlertTitle>{problemCopy.title}</AlertTitle>
          <AlertDescription>{problemCopy.detail}</AlertDescription>
          {alreadyDoneNote(problem.mode, problem.doneCount) && (
            <AlertDescription>{alreadyDoneNote(problem.mode, problem.doneCount)}</AlertDescription>
          )}
          {(problem.kind === 'stopped' || problem.doneCount > 0) && (
            <div>
              <Button variant="outline" size="sm" onClick={() => go({ screen: 'history' })}>
                Go to History
              </Button>
            </div>
          )}
        </div>
      </div>
    </Alert>
  )
}

export function SuccessAlert({ success }: { success: { mode: BulkMode; count: number } }) {
  return (
    <Alert variant="ok">
      <div className="flex items-start gap-2.5">
        <CheckCircle2 className="mt-0.5 size-4 shrink-0" aria-hidden="true" />
        <div className="flex flex-1 flex-col gap-1">
          <AlertTitle>
            {success.mode === 'set-aside'
              ? `Set aside ${plural(success.count, 'script mod', 'script mods')}`
              : `Put ${plural(success.count, 'script mod', 'script mods')} back in Mods`}
          </AlertTitle>
          <AlertDescription>
            {success.mode === 'set-aside'
              ? 'You can open the game to test in a new save without saving over your main household, or update these mods in CurseForge first.'
              : 'Your script mods are back in Mods. If the game acts up, you can set them aside again from here.'}
          </AlertDescription>
        </div>
      </div>
    </Alert>
  )
}

export function BulkProgress({ busy, progress }: { busy: BusyState; progress: Progress | null }) {
  const progressText = progressCopy(progress)
  return (
    <div
      aria-live="polite"
      className="flex flex-col gap-2 rounded-xl border border-border bg-card px-4 py-3.5 shadow-xs"
    >
      <p className="text-sm font-semibold text-foreground">
        {busy.mode === 'set-aside'
          ? `Setting aside script mod ${busy.index} of ${busy.total}: ${busy.label}`
          : `Putting script mod ${busy.index} of ${busy.total} back: ${busy.label}`}
      </p>
      <div className="flex items-center justify-between gap-2 text-sm text-muted-foreground">
        <span>{progressText.heading}</span>
        {progressText.detail && <span className="tabular-nums">{progressText.detail}</span>}
      </div>
      <ProgressBar value={progressText.percent} aria-label={progressText.heading} />
    </div>
  )
}

import { FileText, Info, Loader2, ShieldAlert } from 'lucide-react'
import { useEffect, useRef, useState } from 'react'
import { CORE_CAPS, SCRIPT_SAFETY_READY, type RiskyScript } from '../../shared/corebundle.ts'
import { scriptRiskStopWords, scriptSafetyPartialWords } from '../../shared/copy/scriptsafety.ts'
import type { FixOutcome, Scan } from '../../shared/model.ts'
import { Alert, AlertDescription, AlertTitle } from '../components/ui/alert.tsx'
import { Button } from '../components/ui/button.tsx'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle
} from '../components/ui/dialog.tsx'
import { useOptionalApi } from '../fixes/optional-api.ts'
import { refusalMessage } from '../fixes/words.ts'

export interface ScriptSafetySlotProps {
  scan: Scan
  enabled?: boolean
}

/**
 * Pillar 2 Check-up UI slot (§5.2).
 * Renders nothing while `enabled` (`SCRIPT_SAFETY_READY`) is false, or when the pass finished cleanly
 * (individual `risky-script` and `stray-program` findings render in the main findings list).
 * Shows a calm notice when the pass stopped early (`status === 'partial'`).
 */
export function ScriptSafetySlot({ scan, enabled = SCRIPT_SAFETY_READY }: ScriptSafetySlotProps) {
  if (!enabled) return null
  const report = scan.scriptSafety
  if (!report || report.status !== 'partial') return null

  const words = scriptSafetyPartialWords({ skipped: Math.max(1, report.scriptsSkipped) })

  return (
    <Alert variant="info" data-testid="script-safety-partial">
      <Info className="size-4" strokeWidth={1.75} aria-hidden="true" />
      <AlertTitle>{words.title}</AlertTitle>
      <AlertDescription>{words.detail}</AlertDescription>
    </Alert>
  )
}

export interface ScriptRiskStopProps {
  risky: RiskyScript[]
  onPlayAnyway: () => void
  onDismiss: () => void
  enabled?: boolean
}

/**
 * Pillar 2 Play stop dialog (§5.2.5).
 * Offers "Set these aside" (via the existing `fix:apply` finding path) and "Play anyway".
 * Renders nothing while `enabled` (`SCRIPT_SAFETY_READY`) is false.
 */
export function ScriptRiskStop({
  risky,
  onPlayAnyway,
  onDismiss,
  enabled = SCRIPT_SAFETY_READY
}: ScriptRiskStopProps) {
  const api = useOptionalApi()
  const [busy, setBusy] = useState(false)
  const [errorText, setErrorText] = useState<string | null>(null)
  const busyRef = useRef(false)
  const mountedRef = useRef(true)

  useEffect(() => {
    mountedRef.current = true
    return () => {
      mountedRef.current = false
    }
  }, [])

  if (!enabled || risky.length === 0) return null

  const shown = risky.slice(0, CORE_CAPS.maxRiskyShown)
  const words = scriptRiskStopWords({ count: risky.length })

  const handleSetAside = async () => {
    if (!api || busyRef.current || busy) return
    busyRef.current = true
    setBusy(true)
    setErrorText(null)
    try {
      for (const item of risky) {
        const outcome: FixOutcome = await api.invoke('fix:apply', {
          via: 'finding',
          findingId: `risky-script:${item.relPath}`,
          fix: 'set-aside-files'
        })
        if (!mountedRef.current) return
        if (outcome.status === 'refused') {
          const msg = refusalMessage(outcome.refusal)
          setErrorText(msg.detail || msg.title)
          return
        }
        if (outcome.status === 'stopped-part-way') {
          setErrorText(outcome.detail)
          return
        }
      }
      onDismiss()
    } catch {
      if (mountedRef.current) {
        setErrorText('We could not set these script mods aside right now. Close The Sims 4 and try again.')
      }
    } finally {
      busyRef.current = false
      if (mountedRef.current) setBusy(false)
    }
  }

  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open && !busy) onDismiss()
      }}
    >
      <DialogContent data-testid="script-risk-stop-dialog">
        <DialogHeader>
          <div className="flex items-start gap-2.5">
            <ShieldAlert className="mt-0.5 size-5 shrink-0 text-severity-stop" strokeWidth={1.75} aria-hidden="true" />
            <DialogTitle>{words.title}</DialogTitle>
          </div>
          <DialogDescription>{words.detail}</DialogDescription>
        </DialogHeader>

        <div className="rounded-lg border border-border bg-muted/40 px-3.5 py-2.5">
          <p className="mb-1.5 flex items-center gap-1.5 text-xs font-semibold uppercase tracking-wide text-muted-foreground tabular-nums">
            <FileText className="size-3.5" strokeWidth={1.75} aria-hidden="true" />
            Script mods ({risky.length})
          </p>
          <ul className="max-h-40 space-y-1 overflow-y-auto text-sm text-foreground/90">
            {shown.map((item) => (
              <li key={item.relPath} className="break-all">
                {item.relPath}
              </li>
            ))}
          </ul>
          {risky.length > shown.length && (
            <p className="mt-1.5 text-xs text-muted-foreground tabular-nums">
              Showing first {shown.length} of {risky.length}. Setting aside will move all {risky.length}.
            </p>
          )}
        </div>

        {errorText && (
          <Alert variant="destructive" role="alert">
            <AlertDescription>{errorText}</AlertDescription>
          </Alert>
        )}

        <DialogFooter>
          <Button variant="outline" disabled={busy} onClick={onPlayAnyway}>
            {words.playAnywayLabel}
          </Button>
          <Button disabled={busy || !api} onClick={() => void handleSetAside()}>
            {busy && <Loader2 className="size-3.5 animate-spin" aria-hidden="true" />}
            {busy ? 'Setting aside…' : words.setAsideLabel}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}

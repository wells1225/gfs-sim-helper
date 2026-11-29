import { AlertTriangle, CheckCircle2, Info, ShieldAlert, Sparkles } from 'lucide-react'
import type { ExceptionVerdict } from '../../shared/model.ts'
import { Alert, AlertDescription, AlertTitle } from '../components/ui/alert.tsx'
import { Badge } from '../components/ui/badge.tsx'

const VERDICT_META = {
  'safe-to-ignore': {
    variant: 'ok' as const,
    badge: 'Safe to ignore',
    icon: CheckCircle2
  },
  'update-mod': {
    variant: 'warn' as const,
    badge: 'Needs an update',
    icon: AlertTriangle
  },
  'set-aside': {
    variant: 'destructive' as const,
    badge: 'Set aside to test',
    icon: ShieldAlert
  },
  'likely-game-bug': {
    variant: 'info' as const,
    badge: 'Likely a Sims 4 bug',
    icon: Info
  },
  'run-fifty-fifty': {
    variant: 'warn' as const,
    badge: 'Worth testing with 50/50',
    icon: Sparkles
  }
}

export function ExceptionVerdictCard({ verdict }: { verdict: ExceptionVerdict | null | undefined }) {
  if (!verdict) return null
  const meta = VERDICT_META[verdict.kind]
  const Icon = meta.icon

  return (
    <Alert variant={meta.variant} className="p-4" data-testid="exception-verdict-card">
      <div className="flex items-start gap-3">
        <Icon className="mt-0.5 size-5 shrink-0" strokeWidth={1.75} aria-hidden="true" />
        <div className="flex min-w-0 flex-1 flex-col gap-1.5">
          <div className="flex flex-wrap items-center gap-2">
            <AlertTitle className="text-base font-semibold">{verdict.headline}</AlertTitle>
            <Badge variant="secondary">{meta.badge}</Badge>
          </div>
          <AlertDescription className="text-sm">{verdict.summary}</AlertDescription>
          {verdict.suspectLabels.length > 0 && (
            <p className="text-xs opacity-90">
              {verdict.kind === 'update-mod' ? 'Worth checking for updates: ' : 'Mentioned in logs: '}
              <span className="font-medium">{verdict.suspectLabels.join(', ')}</span>
            </p>
          )}
        </div>
      </div>
    </Alert>
  )
}

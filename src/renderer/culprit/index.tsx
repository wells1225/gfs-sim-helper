import { SearchCheck } from 'lucide-react'
import { CULPRIT_READY } from '../../shared/corebundle.ts'
import { culpritSummaryWords } from '../../shared/copy/culprit.ts'
import type { Scan } from '../../shared/model.ts'
import { Alert, AlertDescription, AlertTitle } from '../components/ui/alert.tsx'

/**
 * The short note above the culprit cards on the Check-up screen. The cards themselves are ordinary findings
 * (rule culprit-package), so this only says what they are. Renders nothing until CULPRIT_READY, unless `enabled`
 * is passed (tests and screenshots).
 */
export function CulpritSlot({ scan, enabled }: { scan: Scan; enabled?: boolean }) {
  if (!(enabled ?? CULPRIT_READY)) return null
  const report = scan.culprit
  if (!report || report.status !== 'done') return null
  const shown = scan.findings.filter((f) => f.rule === 'culprit-package').length
  if (shown === 0) return null
  const words = culpritSummaryWords({ hitCount: shown })
  return (
    <Alert variant="info" className="p-4" data-testid="culprit-slot">
      <div className="flex items-start gap-3">
        <SearchCheck className="mt-0.5 size-5 shrink-0" strokeWidth={1.75} aria-hidden="true" />
        <div className="flex min-w-0 flex-1 flex-col gap-1">
          <AlertTitle className="text-base font-semibold">{words.title}</AlertTitle>
          <AlertDescription className="text-sm">{words.detail}</AlertDescription>
        </div>
      </div>
    </Alert>
  )
}

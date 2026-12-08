// Pure display helpers for CcInspectorScreen (refusal copy and build progress labels).
import { measuringLabel } from '../../shared/copy/ccperf.ts'
import type { FixOutcome, Progress } from '../../shared/model.ts'

export function refusalMessage(outcome: Extract<FixOutcome, { status: 'refused' }>): string {
  const { refusal } = outcome
  if (refusal.why === 'fifty-fifty-running') {
    return 'Finish or stop your 50/50 mod check first before setting files aside.'
  }
  if (refusal.why === 'gate' && refusal.refusal.reason === 'game-running') {
    return 'Close The Sims 4 first before setting custom content aside.'
  }
  if (refusal.why === 'out-of-date') {
    return 'Your folder changed since your last check-up. Refresh the list and try again.'
  }
  return 'Sims Helper could not set that file aside right now. Nothing was changed.'
}

export function progressLabel(p: Progress | null): { label: string; pct: number | null } {
  if (!p || p.task !== 'cc-inspector') return { label: 'Getting ready...', pct: null }
  if (p.stage === 'counting') return { label: 'Counting your custom content files...', pct: null }
  if (p.stage === 'mods') {
    const pct = p.total && p.total > 0 ? Math.min(100, Math.round((p.done / p.total) * 100)) : null
    return {
      label:
        p.total !== null
          ? `Reading custom content (${p.done.toLocaleString()} of ${p.total.toLocaleString()} files)...`
          : 'Reading custom content...',
      pct
    }
  }
  if (p.stage === 'measuring') {
    const pct = p.total && p.total > 0 ? Math.min(100, Math.round((p.done / p.total) * 100)) : null
    return { label: measuringLabel(p.done, p.total), pct }
  }
  return { label: 'Checking your saved Library...', pct: 95 }
}

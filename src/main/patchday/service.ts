// v0.11.0 Patch Day service (docs/plan/v0.11.0-patch-day.md). Contract stub: signatures only. PR-2 builds it.
import type { ModStatusReport, Scan } from '../../shared/model.ts'
import type { StoredAutoFixPlan } from '../autofix/index.ts'

/**
 * The deterministic step-2 plan: one 'disable-group' step per listed group, issue 'after-update', aiConsent null,
 * and approvedGroupFiles set to the group's files at preview time (never null), so the run's group check bites.
 * It is run through runHeldAutoFixPlan (autofix/handlers.ts) after narrowAutoFixPlan cuts it to her ticks.
 */
export function buildAfterUpdatePlan(_scan: Scan, _report: ModStatusReport, _planId: string): StoredAutoFixPlan {
  throw new Error('not built')
}

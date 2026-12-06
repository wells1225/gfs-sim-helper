// v0.10.0 townie fixer service (docs/plan/v0.10.0-cc-perf-and-townie-fixer.md §5.2.5 to §5.2.7). Contract stub: PR-3
// owns src/main/towniefixer/{service,handlers,store,files}.ts and builds preview, staging and apply here. It is the
// only file under towniefixer/ that may name ctx.safety.runAction (ccv2.contract.test.ts checks that).
import type { TownieState } from '../../shared/ccv2.ts'
import type { TownieHeldPreview } from './guard.ts'

/** What towniefix:state answers while the fixer is not ready (TOWNIE_FIXER_READY false, or an empty flag table). */
export const NOT_READY_STATE: TownieState = { ready: false, busy: false, lastEntryId: null }

/** What main holds for the stale check. The stub holds nothing, so a request that got past not-ready is stale. */
export interface TownieHeld {
  /** The CC Inspector snapshot current for this scan, or null. */
  snapshotId: string | null
  preview: TownieHeldPreview | null
}

export function heldForGuard(): TownieHeld {
  return { snapshotId: null, preview: null }
}

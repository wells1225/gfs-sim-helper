// v0.10.0 townie fixer channels (docs/plan/v0.10.0-cc-perf-and-townie-fixer.md §3.3, §5.2). Contract stub: every
// channel answers not-ready. PR-3 builds preview, apply and cancel behind the same guard calls.
import { TOWNIE_FIXER_READY, type TownieAnswer, type TownieOutcome, type TowniePreview, type TownieState } from '../../shared/ccv2.ts'
import type { Handlers } from '../../shared/ipc.ts'
import { isFiftyFiftyRunning, readSavedFolderPath } from '../fixes/handlers.ts'
import type { AppContext } from '../ports.ts'
import { oneAtATime } from '../safety/lock.ts'
import { SHIPPED_TOWNIE_FLAGS } from './casp-flags.ts'
import { isTownieRequest, refusalBeforeChange, type TownieGuardDeps } from './guard.ts'
import { heldForGuard, NOT_READY_STATE } from './service.ts'

export type TownieFixerChannel = 'towniefix:state' | 'towniefix:preview' | 'towniefix:apply' | 'towniefix:cancel'

export interface TownieFixerHandlerOptions {
  /** Defaults to TOWNIE_FIXER_READY; unit tests switch the fixer on without flipping the shipped flag. */
  enabled?: boolean
}

const NOT_READY = { ok: false, refusal: { why: 'not-ready' } } as const

/**
 * The guard's facts for towniefix:apply. The two ports are asked lazily by the guard, in its own order; the saved
 * folder is read only while the fixer is switched on, so a not-ready answer touches nothing.
 */
async function townieGuardDeps(ctx: AppContext, request: unknown, enabled: boolean): Promise<TownieGuardDeps> {
  const savedFolderPath = enabled ? await readSavedFolderPath(ctx.paths.stateDir) : null
  const held = heldForGuard()
  return {
    ready: enabled,
    table: SHIPPED_TOWNIE_FLAGS,
    request,
    isRecovering: async () => (await ctx.startupRecovery()).status !== 'finished',
    isFiftyFiftyRunning: () => isFiftyFiftyRunning(ctx.paths.stateDir),
    get scan() {
      return ctx.session.scan
    },
    savedFolderPath,
    snapshotId: held.snapshotId,
    preview: held.preview,
    now: () => ctx.clock.now().getTime()
  }
}

export function townieFixerHandlers(ctx: AppContext, options: TownieFixerHandlerOptions = {}): Handlers<TownieFixerChannel> {
  const enabled = options.enabled ?? TOWNIE_FIXER_READY
  return {
    async 'towniefix:state'(): Promise<TownieState> {
      return NOT_READY_STATE
    },

    async 'towniefix:preview'(req): Promise<TownieAnswer<TowniePreview>> {
      if (!enabled) return NOT_READY
      if (!isTownieRequest('towniefix:preview', req)) return { ok: false, refusal: { why: 'bad-request' } }
      return NOT_READY // PR-3: the read-only preview
    },

    'towniefix:apply'(req): Promise<TownieOutcome> {
      return oneAtATime(ctx, async () => {
        const refusal = await refusalBeforeChange(await townieGuardDeps(ctx, req, enabled))
        if (refusal) return { ok: false, refusal }
        return NOT_READY // PR-3: staging, the check and the swap
      })
    },

    async 'towniefix:cancel'(): Promise<{ status: 'not-ready' | 'cancelled' | 'nothing-running' }> {
      return { status: 'not-ready' }
    }
  }
}

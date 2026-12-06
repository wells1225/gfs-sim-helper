// v0.10.0 townie fixer channels (docs/plan/v0.10.0-cc-perf-and-townie-fixer.md §3.3, §5.2).
import { TOWNIE_FIXER_READY, type TownieAnswer, type TownieOutcome, type TowniePreview, type TownieState } from '../../shared/ccv2.ts'
import type { Handlers } from '../../shared/ipc.ts'
import { isFiftyFiftyRunning, readSavedFolderPath } from '../fixes/handlers.ts'
import type { AppContext } from '../ports.ts'
import { oneAtATime } from '../safety/lock.ts'
import { SHIPPED_TOWNIE_FLAGS } from './casp-flags.ts'
import type { TownieEngine, TownieFlagTable } from './engine-api.ts'
import { isTownieRequest, refusalBeforeChange, type TownieGuardDeps, type TownieRequests } from './guard.ts'
import { TownieFixerService, type TownieFixerCaps } from './service.ts'

export type TownieFixerChannel = 'towniefix:state' | 'towniefix:preview' | 'towniefix:apply' | 'towniefix:cancel'

export interface TownieFixerHandlerOptions {
  /** Defaults to TOWNIE_FIXER_READY; unit tests switch the fixer on without flipping the shipped flag. */
  enabled?: boolean
  /** Defaults to townieEngine; unit tests inject a test engine while PR-2 runs in parallel. */
  engine?: TownieEngine
  /** Defaults to SHIPPED_TOWNIE_FLAGS; unit tests inject a non-empty test table. */
  table?: TownieFlagTable
  /** Optional free-space override for deterministic unit tests. */
  freeBytes?: (dir: string) => Promise<number | null>
  /** Optional cap overrides for fast unit tests. */
  caps?: Partial<TownieFixerCaps>
}

const NOT_READY = { ok: false, refusal: { why: 'not-ready' } } as const

/**
 * The guard's facts for towniefix:apply. The ports are asked lazily by the guard, in its own order; the saved
 * folder is read only while the fixer is switched on, so a not-ready answer touches nothing.
 */
async function townieGuardDeps(
  ctx: AppContext,
  request: unknown,
  enabled: boolean,
  table: TownieFlagTable,
  service: TownieFixerService
): Promise<TownieGuardDeps> {
  const savedFolderPath = enabled ? await readSavedFolderPath(ctx.paths.stateDir) : null
  return {
    ready: enabled,
    table,
    request,
    isRecovering: async () => (await ctx.startupRecovery()).status !== 'finished',
    isFiftyFiftyRunning: () => isFiftyFiftyRunning(ctx.paths.stateDir),
    get scan() {
      return ctx.session.scan
    },
    savedFolderPath,
    get snapshotId() {
      return service.currentSnapshotId(request)
    },
    preview: service.heldPreview(),
    now: () => ctx.clock.now().getTime()
  }
}

export function townieFixerHandlers(ctx: AppContext, options: TownieFixerHandlerOptions = {}): Handlers<TownieFixerChannel> {
  const enabled = options.enabled ?? TOWNIE_FIXER_READY
  const table = options.table ?? SHIPPED_TOWNIE_FLAGS
  const ready = enabled && table.length > 0
  const service = new TownieFixerService(ctx, {
    enabled,
    table,
    engine: options.engine,
    freeBytes: options.freeBytes,
    caps: options.caps
  })

  return {
    async 'towniefix:state'(): Promise<TownieState> {
      return service.state()
    },

    async 'towniefix:preview'(req): Promise<TownieAnswer<TowniePreview>> {
      if (!enabled) return NOT_READY
      // The frozen contract (ccv2.contract.test.ts) answers bad-request before the empty-table not-ready.
      if (!isTownieRequest('towniefix:preview', req)) return { ok: false, refusal: { why: 'bad-request' } }
      if (!ready) return NOT_READY
      return service.preview(req)
    },

    'towniefix:apply'(req): Promise<TownieOutcome> {
      return oneAtATime(ctx, async () => {
        const refusal = await refusalBeforeChange(await townieGuardDeps(ctx, req, enabled, table, service))
        if (refusal) return { ok: false, refusal }
        return service.apply(req as TownieRequests['towniefix:apply'])
      })
    },

    async 'towniefix:cancel'(): Promise<{ status: 'not-ready' | 'cancelled' | 'nothing-running' }> {
      if (!ready) return { status: 'not-ready' }
      return service.cancel()
    }
  }
}

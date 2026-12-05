import { PLAY_SETS_READY, type PlaySetOutcome, type PlaySetsState } from '../../shared/corebundle.ts'
import type { Handlers } from '../../shared/ipc.ts'
import { isFiftyFiftyRunning, readSavedFolderPath } from '../fixes/handlers.ts'
import type { AppContext } from '../ports.ts'
import { oneAtATime } from '../safety/lock.ts'
import { refusalBeforeChange, type PlaySetGuardDeps, type PlaySetsChannel, type PlaySetsMovingChannel } from './guard.ts'

const NOT_READY_STATE: PlaySetsState = {
  ready: false,
  folderPath: null,
  sets: [],
  activeSetId: null,
  matchesActive: false,
  modsOff: null,
  interrupted: null,
  heldByPlaySets: 0
}

const NOT_READY_REFUSAL = { ok: false, refusal: { why: 'not-ready' } } as const

function guardDeps(ctx: AppContext, channel: PlaySetsMovingChannel, savedFolderPath: string | null): PlaySetGuardDeps {
  return {
    channel,
    isRecovering: async () => (await ctx.startupRecovery()).status !== 'finished',
    isFiftyFiftyRunning: () => isFiftyFiftyRunning(ctx.paths.stateDir),
    get scan() {
      return ctx.session.scan
    },
    savedFolderPath
  }
}

/** Pillar 4 IPC handlers stub (PR-4 replaces everything here except the refusalBeforeChange gate). */
export function playSetsHandlers(ctx: AppContext): Handlers<PlaySetsChannel> {
  return {
    async 'playsets:state'() {
      if (!PLAY_SETS_READY) return NOT_READY_STATE
      return NOT_READY_STATE
    },

    async 'playsets:preview'() {
      if (!PLAY_SETS_READY) return NOT_READY_REFUSAL
      return NOT_READY_REFUSAL
    },

    'playsets:save'() {
      return oneAtATime(ctx, async () => {
        if (!PLAY_SETS_READY) return NOT_READY_REFUSAL
        return NOT_READY_REFUSAL
      })
    },

    'playsets:rename'() {
      return oneAtATime(ctx, async () => {
        if (!PLAY_SETS_READY) return NOT_READY_REFUSAL
        return NOT_READY_REFUSAL
      })
    },

    'playsets:delete'() {
      return oneAtATime(ctx, async () => {
        if (!PLAY_SETS_READY) return NOT_READY_REFUSAL
        return NOT_READY_REFUSAL
      })
    },

    'playsets:switch'(req): Promise<PlaySetOutcome> {
      return oneAtATime(ctx, async () => {
        const refusal = await refusalBeforeChange(
          guardDeps(ctx, 'playsets:switch', PLAY_SETS_READY ? await readSavedFolderPath(ctx.paths.stateDir) : null),
          req
        )
        if (refusal) return { ok: false, refusal }
        return NOT_READY_REFUSAL
      })
    },

    'playsets:restore-all'(req): Promise<PlaySetOutcome> {
      return oneAtATime(ctx, async () => {
        const refusal = await refusalBeforeChange(
          guardDeps(ctx, 'playsets:restore-all', PLAY_SETS_READY ? await readSavedFolderPath(ctx.paths.stateDir) : null),
          req
        )
        if (refusal) return { ok: false, refusal }
        return NOT_READY_REFUSAL
      })
    },

    'playsets:mods-off'(req): Promise<PlaySetOutcome> {
      return oneAtATime(ctx, async () => {
        const refusal = await refusalBeforeChange(
          guardDeps(ctx, 'playsets:mods-off', PLAY_SETS_READY ? await readSavedFolderPath(ctx.paths.stateDir) : null),
          req
        )
        if (refusal) return { ok: false, refusal }
        return NOT_READY_REFUSAL
      })
    },

    'playsets:mods-on'(req): Promise<PlaySetOutcome> {
      return oneAtATime(ctx, async () => {
        const refusal = await refusalBeforeChange(
          guardDeps(ctx, 'playsets:mods-on', PLAY_SETS_READY ? await readSavedFolderPath(ctx.paths.stateDir) : null),
          req
        )
        if (refusal) return { ok: false, refusal }
        return NOT_READY_REFUSAL
      })
    }
  }
}

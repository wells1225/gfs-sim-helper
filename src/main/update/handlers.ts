import { join } from 'node:path'
import type { Handlers } from '../../shared/ipc.ts'
import type { AppContext } from '../ports.ts'

export type UpdateChannel = 'update:get' | 'update:check' | 'update:download' | 'update:install'

/**
 * Every app open checks once on its first `by: 'start'`. While the app stays open, later `by: 'start'` checks happen at
 * most this often. A click always checks and starts the wait over.
 */
export const CHECK_ON_START_EVERY_MS = 24 * 60 * 60 * 1000

/**
 * The time of the last check, written to <dataDir>\\state\\ through the gate. It is a record only: nothing reads it back,
 * so every app open checks again.
 */
export const LAST_CHECK_FILE = 'update.json'

/** Saves the time through the gate's app-data zone. A refused, failed or thrown write only loses the saved copy. */
async function saveLastCheck(ctx: AppContext, time: number): Promise<void> {
  try {
    await ctx.gate.run({
      reason: 'state',
      folderPath: null,
      ops: [
        {
          op: 'write',
          path: join(ctx.paths.stateDir, LAST_CHECK_FILE),
          data: JSON.stringify({ lastCheckAt: new Date(time).toISOString() }),
          mode: 'replace'
        }
      ]
    })
  } catch {
    // the in-memory time still holds while the app is open
  }
}

/** The window is not trusted: only `{ by: 'start' }` and `{ by: 'click' }` get through, with nothing else. */
function checkedBy(req: unknown): 'start' | 'click' | null {
  if (!req || typeof req !== 'object' || Array.isArray(req)) return null
  const keys = Object.keys(req)
  const by = (req as { by?: unknown }).by
  return keys.length === 1 && (by === 'start' || by === 'click') ? by : null
}

/** Anything but a plain "no" counts as busy: a restart in the middle of a change is a power cut. */
function isBusy(ctx: AppContext): boolean {
  try {
    return ctx.busy() !== false
  } catch {
    return true
  }
}

// Every handler answers from the updater alone and logs nothing. update:check keeps the time of the last check in
// memory for this app open only, and also writes it to the app data folder.
export function updateHandlers(ctx: AppContext): Handlers<UpdateChannel> {
  let lastCheckAt: number | null = null

  return {
    async 'update:get'() {
      return ctx.updater.state()
    },

    async 'update:check'(req) {
      const by = checkedBy(req)
      if (by === null) return ctx.updater.state()
      const now = ctx.clock.now().getTime()
      if (by === 'start' && lastCheckAt !== null && now - lastCheckAt < CHECK_ON_START_EVERY_MS) {
        return ctx.updater.state()
      }
      lastCheckAt = now // set before the check, so a check that fails or hangs is not repeated by the next timed start check
      await saveLastCheck(ctx, now)
      return await ctx.updater.check()
    },

    async 'update:download'(req) {
      if (req !== undefined) return ctx.updater.state()
      return await ctx.updater.download()
    },

    async 'update:install'(req) {
      if (req !== undefined) return { status: 'refused', why: 'not-ready' }
      if (isBusy(ctx)) return { status: 'refused', why: 'busy' }
      return ctx.updater.install()
    }
  }
}

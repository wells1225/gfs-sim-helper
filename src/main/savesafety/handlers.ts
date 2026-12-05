import { SAVE_SAFETY_READY, type SaveSafetySettings } from '../../shared/corebundle.ts'
import type { Handlers } from '../../shared/ipc.ts'
import type { AppContext } from '../ports.ts'
import { setBeforePlayCopySetting } from './before-play.ts'
import { readSaveSafetySettings } from './settings.ts'

export type SaveSafetyChannel = 'savesafety:settings' | 'savesafety:set-before-play'

const NOT_READY_SETTINGS: SaveSafetySettings = {
  beforePlayCopy: 'off',
  last: null
}

export interface SaveSafetyHandlerOptions {
  /** Override SAVE_SAFETY_READY for tests; defaults to SAVE_SAFETY_READY. */
  enabled?: boolean
}

function parseBeforePlayToggle(req: unknown): boolean | null {
  try {
    if (req === null || typeof req !== 'object') return null
    if (Array.isArray(req) || Object.getPrototypeOf(req) !== Object.prototype) return null
    const keys = Reflect.ownKeys(req)
    if (keys.length !== 1 || keys[0] !== 'on') return null
    const own = Object.getOwnPropertyDescriptor(req, 'on')
    if (!own || !('value' in own) || own.enumerable !== true) return null
    return typeof own.value === 'boolean' ? own.value : null
  } catch {
    return null
  }
}

/** Pillar 3 IPC handlers (§5.3). Answers default off/not-ready while SAVE_SAFETY_READY is false. */
export function saveSafetyHandlers(
  ctx: AppContext,
  options: SaveSafetyHandlerOptions = {}
): Handlers<SaveSafetyChannel> {
  const isEnabled = (): boolean => options.enabled ?? SAVE_SAFETY_READY

  return {
    async 'savesafety:settings'() {
      if (!isEnabled()) return { ...NOT_READY_SETTINGS }
      return readSaveSafetySettings(ctx.paths.stateDir)
    },
    async 'savesafety:set-before-play'(req) {
      if (!isEnabled()) return { ...NOT_READY_SETTINGS }
      const on = parseBeforePlayToggle(req)
      if (on === null) return readSaveSafetySettings(ctx.paths.stateDir)
      return setBeforePlayCopySetting(ctx, on)
    }
  }
}

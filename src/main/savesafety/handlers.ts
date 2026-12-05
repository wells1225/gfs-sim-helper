import { SAVE_SAFETY_READY, type SaveSafetySettings } from '../../shared/corebundle.ts'
import type { Handlers } from '../../shared/ipc.ts'
import type { AppContext } from '../ports.ts'

export type SaveSafetyChannel = 'savesafety:settings' | 'savesafety:set-before-play'

const NOT_READY_SETTINGS: SaveSafetySettings = {
  beforePlayCopy: 'off',
  last: null
}

/** Pillar 3 IPC handlers stub (PR-3 replaces this). Answers not-ready while SAVE_SAFETY_READY is false. */
export function saveSafetyHandlers(_ctx: AppContext): Handlers<SaveSafetyChannel> {
  return {
    async 'savesafety:settings'() {
      if (!SAVE_SAFETY_READY) return NOT_READY_SETTINGS
      return NOT_READY_SETTINGS
    },
    async 'savesafety:set-before-play'() {
      if (!SAVE_SAFETY_READY) return NOT_READY_SETTINGS
      return NOT_READY_SETTINGS
    }
  }
}

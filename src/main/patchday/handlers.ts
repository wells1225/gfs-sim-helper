// v0.11.0 Patch Day channels (docs/plan/v0.11.0-patch-day.md). Contract stub: PR-2 (feat/v0110-patchday-main) owns
// this file after the Contract PR and builds the real handlers. While PATCH_DAY_READY is false every channel answers
// not-ready and touches no port (contract test C10).
import type { Handlers } from '../../shared/ipc.ts'
import { notReadyPatchDayState } from '../../shared/patchday.ts'
import type { AppContext } from '../ports.ts'

export type PatchDayChannel =
  | 'patchday:state'
  | 'patchday:ack'
  | 'patchday:set-aside-preview'
  | 'patchday:set-aside'
  | 'patchday:open-page'

const NOT_READY = { ok: false, refusal: { why: 'not-ready' } } as const

export function patchDayHandlers(_ctx: AppContext): Handlers<PatchDayChannel> {
  return {
    async 'patchday:state'() {
      return notReadyPatchDayState()
    },
    async 'patchday:ack'() {
      return NOT_READY
    },
    async 'patchday:set-aside-preview'() {
      return NOT_READY
    },
    async 'patchday:set-aside'() {
      return NOT_READY
    },
    async 'patchday:open-page'() {
      return 'not-ready'
    }
  }
}

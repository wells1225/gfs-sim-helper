import type { Handlers } from '../../../shared/ipc.ts'
import type { Studio3dAddonResult, Studio3dAddonStatus } from '../../../shared/model.ts'
import type { AppContext } from '../../ports.ts'

export type Studio3dAddonChannel =
  | 'studio3d:addon-status'
  | 'studio3d:addon-install'
  | 'studio3d:addon-cancel'
  | 'studio3d:addon-remove'

const NOT_READY_MESSAGE = 'The 3D tools are not available in this version yet.'

/** What every add-on channel answers until PR 3D-5 builds the installer. Nothing is read or written. */
export function notReadyAddonStatus(): Studio3dAddonStatus {
  return {
    ready: false,
    tier: null,
    components: [],
    totalDownloadBytes: 0,
    freeDiskBytes: null,
    enoughDisk: false,
    interrupted: false,
    busy: false
  }
}

function notReady(): Studio3dAddonResult {
  return { status: 'refused', why: 'not-ready', message: NOT_READY_MESSAGE, addon: notReadyAddonStatus() }
}

// PR 3D-5 owns this file and replaces these stubs.
export function studio3dAddonHandlers(_ctx: AppContext): Handlers<Studio3dAddonChannel> {
  return {
    async 'studio3d:addon-status'() {
      return notReadyAddonStatus()
    },
    async 'studio3d:addon-install'() {
      return notReady()
    },
    async 'studio3d:addon-cancel'() {
      return { status: 'nothing-running', addon: notReadyAddonStatus() }
    },
    async 'studio3d:addon-remove'() {
      return notReady()
    }
  }
}

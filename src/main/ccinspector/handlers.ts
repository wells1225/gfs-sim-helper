// v0.8.0 CC Inspector IPC handlers (docs/plan/v0.8.0-cc-inspector.md §5).
// Every channel answers { status: 'not-ready' } and touches no port while CC_INSPECTOR_READY is false.
import type { Handlers } from '../../shared/ipc.ts'
import { CC_INSPECTOR_READY } from '../../shared/model.ts'
import type { AppContext } from '../ports.ts'
import { attachCcInspector, type CcInspectorService, type CcInspectorServiceOptions } from './service.ts'

export type CcInspectorChannel =
  | 'ccinspector:status'
  | 'ccinspector:build'
  | 'ccinspector:cancel'
  | 'ccinspector:items'
  | 'ccinspector:tray'
  | 'ccinspector:thumbnail'

export interface CcInspectorHandlerOptions extends CcInspectorServiceOptions {
  /** Defaults to CC_INSPECTOR_READY; unit tests enable it without flipping the shipped flag. */
  enabled?: boolean
}

export function ccInspectorHandlers(
  ctx: AppContext,
  options: CcInspectorHandlerOptions = {}
): Handlers<CcInspectorChannel> {
  const enabled = options.enabled ?? CC_INSPECTOR_READY
  let service: CcInspectorService | null = null
  const getService = (): CcInspectorService => (service ??= attachCcInspector(ctx, options))

  return {
    async 'ccinspector:status'() {
      if (!enabled) return { status: 'not-ready' }
      return getService().status()
    },

    async 'ccinspector:build'(req) {
      if (!enabled) return { status: 'not-ready' }
      const refresh = typeof req === 'object' && req !== null && (req as { refresh?: unknown }).refresh === true
      return await getService().build(refresh)
    },

    async 'ccinspector:cancel'() {
      if (!enabled) return { status: 'not-ready' }
      return getService().cancel()
    },

    async 'ccinspector:items'(req) {
      if (!enabled) return { status: 'not-ready' }
      return getService().items(req)
    },

    async 'ccinspector:tray'(req) {
      if (!enabled) return { status: 'not-ready' }
      return getService().tray(req)
    },

    async 'ccinspector:thumbnail'(req) {
      if (!enabled) return { status: 'not-ready' }
      return await getService().thumbnail(req)
    }
  }
}

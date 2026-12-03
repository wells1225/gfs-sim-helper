// v0.8.0 CC Inspector IPC stubs (PR 1). Every channel answers { status: 'not-ready' } and touches no port while
// CC_INSPECTOR_READY is false (docs/plan/v0.8.0-cc-inspector.md §5). PR 4 replaces the bodies with the service.
import type { Handlers } from '../../shared/ipc.ts'
import type { AppContext } from '../ports.ts'

export type CcInspectorChannel =
  | 'ccinspector:status'
  | 'ccinspector:build'
  | 'ccinspector:cancel'
  | 'ccinspector:items'
  | 'ccinspector:tray'
  | 'ccinspector:thumbnail'

export function ccInspectorHandlers(_ctx: AppContext): Handlers<CcInspectorChannel> {
  const notReady = async () => ({ status: 'not-ready' as const })
  return {
    'ccinspector:status': notReady,
    'ccinspector:build': notReady,
    'ccinspector:cancel': notReady,
    'ccinspector:items': notReady,
    'ccinspector:tray': notReady,
    'ccinspector:thumbnail': notReady
  }
}

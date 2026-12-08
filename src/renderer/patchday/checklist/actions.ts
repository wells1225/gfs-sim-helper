import type { PlaySetOutcome } from '../../../shared/corebundle.ts'
import type { SimsHelperApi } from '../../../shared/ipc.ts'
import type {
  AutoFixUndoOutcome,
  ClearHoldingResult,
  FixOutcome,
  WaitingOnMod
} from '../../../shared/model.ts'
import type {
  PatchDayAck,
  PatchDayAnswer,
  PatchDayOpenPage,
  PatchDayOpenResult,
  PatchDaySetAsideOutcome,
  PatchDaySetAsidePreview,
  PatchDayState
} from '../../../shared/patchday.ts'

export interface PatchDayActions {
  getState(): Promise<PatchDayState>
  ack(ack: PatchDayAck): Promise<PatchDayAnswer<PatchDayState>>
  previewSetAside(scanId: string): Promise<PatchDayAnswer<PatchDaySetAsidePreview>>
  applySetAside(scanId: string, planId: string, stepIds: string[]): Promise<PatchDaySetAsideOutcome>
  openPage(req: PatchDayOpenPage): Promise<PatchDayOpenResult>
  undoSetAside(runId: string): Promise<AutoFixUndoOutcome>
  clearCaches(findingId: string): Promise<FixOutcome>
  getWaiting(): Promise<WaitingOnMod[]>
  enableGroup(groupId: string): Promise<FixOutcome>
  undoEntry(entryId: string): Promise<FixOutcome>
  clearHolding(entryId: string): Promise<ClearHoldingResult>
  playWithoutMods(scanId: string): Promise<PlaySetOutcome>
}

/**
 * Frozen v0.11.0 channel seam for Patch Day. Uses ONLY the 5 frozen patchday:* channels plus
 * existing fix/autofix/patchguard/playsets channels. Never builds or sends a URL or file path.
 */
export function createPatchDayActions(api: SimsHelperApi): PatchDayActions {
  return {
    getState: () => api.invoke('patchday:state'),
    ack: (ack) => api.invoke('patchday:ack', { ack }),
    previewSetAside: (scanId) => api.invoke('patchday:set-aside-preview', { scanId }),
    applySetAside: (scanId, planId, stepIds) => api.invoke('patchday:set-aside', { scanId, planId, stepIds }),
    openPage: (req) => api.invoke('patchday:open-page', req),
    undoSetAside: (runId) => api.invoke('autofix:undo-run', { runId }),
    clearCaches: (findingId) => api.invoke('fix:apply', { via: 'finding', findingId, fix: 'clear-caches' }),
    getWaiting: () => api.invoke('patchguard:waiting'),
    enableGroup: (groupId) => api.invoke('fix:apply', { via: 'group', fix: 'enable-group', groupId }),
    undoEntry: (entryId) => api.invoke('journal:undo', { entryId }),
    clearHolding: (entryId) => api.invoke('patchguard:clear-holding', { entryId }),
    playWithoutMods: (scanId) => api.invoke('playsets:mods-off', { scanId })
  }
}

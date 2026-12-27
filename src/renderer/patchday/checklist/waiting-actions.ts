import type { FixOutcome, WaitingOnMod } from '../../../shared/model.ts'
import { clearHoldingRefusalCopy } from '../../patchguard/words.ts'
import type { WaitingNotice } from '../parts/script-items.ts'
import type { PatchDayActions } from './actions.ts'

async function enableOne(actions: PatchDayActions, mod: WaitingOnMod, hasScan: boolean): Promise<FixOutcome> {
  const outcome = await actions.enableGroup(mod.groupId)
  if (
    !hasScan &&
    outcome.status === 'refused' &&
    outcome.refusal.why === 'out-of-date' &&
    outcome.refusal.detail === 'no-scan'
  ) {
    const fallback = await actions.undoEntry(mod.entryId).catch(() => null)
    if (fallback !== null) return fallback
  }
  return outcome
}

export async function runEnableWaitingMod(
  actions: PatchDayActions,
  mod: WaitingOnMod,
  hasScan: boolean
): Promise<WaitingNotice> {
  try {
    const outcome = await enableOne(actions, mod, hasScan)
    if (outcome.status === 'done') return { kind: 'enabled', label: mod.label }
    if (outcome.status === 'refused') return { kind: 'fix-refused', refusal: outcome.refusal }
    return { kind: 'stopped', detail: outcome.detail || 'Open History to check what moved.' }
  } catch {
    return { kind: 'unexpected' }
  }
}

export async function runPutBackAllWaiting(
  actions: PatchDayActions,
  mods: WaitingOnMod[],
  hasScan: boolean,
  onStartMod: (entryId: string) => void,
  isMounted: () => boolean
): Promise<WaitingNotice | null> {
  let doneCount = 0
  try {
    for (const mod of mods) {
      if (!isMounted()) return null
      onStartMod(mod.entryId)
      const outcome = await enableOne(actions, mod, hasScan)
      if (!isMounted()) return null
      if (outcome.status === 'done') {
        doneCount++
        continue
      }
      if (outcome.status === 'refused') return { kind: 'fix-refused', refusal: outcome.refusal }
      return { kind: 'stopped', detail: outcome.detail || 'Open History to check what moved.' }
    }
    return { kind: 'enabled', label: doneCount === 1 ? mods[0]!.label : `${doneCount} mods` }
  } catch {
    return { kind: 'unexpected' }
  }
}

export async function runClearWaitingHolding(
  actions: PatchDayActions,
  mod: WaitingOnMod
): Promise<WaitingNotice> {
  try {
    const result = await actions.clearHolding(mod.entryId)
    if (result.kind === 'done') return { kind: 'cleared', label: mod.label }
    return { kind: 'refused', copy: clearHoldingRefusalCopy(result.why) }
  } catch {
    return { kind: 'unexpected' }
  }
}

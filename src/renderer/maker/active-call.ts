import { toast } from 'sonner'
import type { SimsHelperApi } from '../../shared/ipc.ts'
import type { AssistProvider, MakerBuildResult, MakerProject } from '../../shared/model.ts'

/**
 * The one paid Mod Maker call (a build or a fix) running for an api. It lives outside the screen, so leaving
 * Make a mod and coming back still knows a paid call is running, and the screen that is open when it finishes
 * gets the result. Keyed by the api object, so separate test apis never share a call.
 */
export type ActivePaidCall =
  | { kind: 'build'; projectId: string; projectTitle: null; prompt: string; previewId: string; provider?: AssistProvider }
  | { kind: 'fix'; projectId: string; projectTitle: string; project: MakerProject; previewId: string; provider?: AssistProvider }

export type PaidCallOutcome = { ok: true; result: MakerBuildResult } | { ok: false }

export interface PaidCallDone {
  call: ActivePaidCall
  outcome: PaidCallOutcome
}

type Listener = (done: PaidCallDone) => void

export interface FileOpState {
  installingId: string | null
  undoBusy: boolean
}

interface Slot {
  active: ActivePaidCall | null
  listeners: Set<Listener>
  /** Screens to tell when the made-mods list changed (an install or an undo), even from a screen now closed. */
  changeListeners: Set<() => void>
  /** Screens to tell when an install or undo starts or finishes on this api. */
  fileOpListeners: Set<(state: FileOpState) => void>
  /** One install or undo at a time per api, shared across mounts and toasts. */
  installingId: string | null
  undoBusy: boolean
  /** The last paid call that finished with no screen listening, kept so a screen that saw it running can still take it. */
  lastDone: PaidCallDone | null
}

const slots = new WeakMap<SimsHelperApi, Slot>()

function slotFor(api: SimsHelperApi): Slot {
  let slot = slots.get(api)
  if (!slot) {
    slot = {
      active: null,
      listeners: new Set(),
      changeListeners: new Set(),
      fileOpListeners: new Set(),
      installingId: null,
      undoBusy: false,
      lastDone: null
    }
    slots.set(api, slot)
  }
  return slot
}

function emitFileOp(slot: Slot): void {
  const snapshot: FileOpState = { installingId: slot.installingId, undoBusy: slot.undoBusy }
  for (const listener of [...slot.fileOpListeners]) listener(snapshot)
}

export function activePaidCall(api: SimsHelperApi | null): ActivePaidCall | null {
  return api ? (slots.get(api)?.active ?? null) : null
}

/** Listens for the end of a paid call. Returns the function that stops listening. */
export function onPaidCallDone(api: SimsHelperApi, listener: Listener): () => void {
  const slot = slotFor(api)
  slot.listeners.add(listener)
  return () => {
    slot.listeners.delete(listener)
  }
}

/** Listens for changes to the made-mods list. Returns the function that stops listening. */
export function onProjectsChanged(api: SimsHelperApi, listener: () => void): () => void {
  const slot = slotFor(api)
  slot.changeListeners.add(listener)
  return () => {
    slot.changeListeners.delete(listener)
  }
}

/** Tells every open Make a mod screen for this api to read the made-mods list again. */
export function notifyProjectsChanged(api: SimsHelperApi): void {
  for (const listener of [...slotFor(api).changeListeners]) listener()
}

export function fileOpState(api: SimsHelperApi | null): FileOpState {
  const slot = api ? slots.get(api) : undefined
  return { installingId: slot?.installingId ?? null, undoBusy: slot?.undoBusy ?? false }
}

export function onFileOpChange(api: SimsHelperApi, listener: (state: FileOpState) => void): () => void {
  const slot = slotFor(api)
  slot.fileOpListeners.add(listener)
  return () => {
    slot.fileOpListeners.delete(listener)
  }
}

export function isFileOpBusy(api: SimsHelperApi | null): boolean {
  const slot = api ? slots.get(api) : undefined
  return Boolean(slot && (slot.undoBusy || slot.installingId !== null))
}

/** Claims the one install for this api. Returns false when an install, undo, or paid call is running. */
export function claimInstall(api: SimsHelperApi, projectId: string): boolean {
  const slot = slotFor(api)
  if (slot.installingId !== null || slot.undoBusy || slot.active !== null) return false
  slot.installingId = projectId
  emitFileOp(slot)
  return true
}

export function releaseInstall(api: SimsHelperApi): void {
  const slot = slotFor(api)
  if (slot.installingId === null) return
  slot.installingId = null
  emitFileOp(slot)
}

/** Claims the one undo for this api. Returns false when an install or undo is already running. */
export function claimUndo(api: SimsHelperApi): boolean {
  const slot = slotFor(api)
  if (slot.undoBusy || slot.installingId !== null) return false
  slot.undoBusy = true
  emitFileOp(slot)
  return true
}

export function releaseUndo(api: SimsHelperApi): void {
  const slot = slotFor(api)
  if (!slot.undoBusy) return
  slot.undoBusy = false
  emitFileOp(slot)
}

/**
 * Takes the result of a paid call that finished while no screen listened, if it is the call this screen saw
 * running. A screen that read the running call on its first render but subscribed only after it finished
 * gets its result this way. Returns null otherwise.
 */
export function takePaidCallDone(api: SimsHelperApi, previewId: string): PaidCallDone | null {
  const slot = slots.get(api)
  const done = slot?.lastDone ?? null
  if (!slot || !done || done.call.previewId !== previewId) return null
  slot.lastDone = null
  return done
}

function toastWhenNoScreen({ call, outcome }: PaidCallDone): void {
  if (outcome.ok && outcome.result.status === 'ready') {
    const title = outcome.result.project.title
    toast(call.kind === 'fix' ? `Updated version ready: ${title}` : `Your mod is ready: ${title}`, {
      description: 'Open Make a mod to install it.'
    })
    return
  }
  toast.warning(call.kind === 'fix' ? 'The fix did not finish' : 'Your mod did not finish', {
    description: 'Nothing in your game was changed. Open Make a mod to see what happened.'
  })
}

/**
 * Starts a paid call unless one is already running for this api. The result goes to every listening screen,
 * or to a toast when no screen is open. Returns false when another paid call is still running.
 */
export function startPaidCall(api: SimsHelperApi, call: ActivePaidCall, run: () => Promise<MakerBuildResult>): boolean {
  const slot = slotFor(api)
  if (slot.active) return false
  slot.active = call
  slot.lastDone = null
  void run()
    .then(
      (result): PaidCallOutcome => ({ ok: true, result }),
      (): PaidCallOutcome => ({ ok: false })
    )
    .then((outcome) => {
      slot.active = null
      const done: PaidCallDone = { call, outcome }
      if (slot.listeners.size === 0) {
        slot.lastDone = done
        toastWhenNoScreen(done)
        return
      }
      for (const listener of [...slot.listeners]) listener(done)
    })
  return true
}

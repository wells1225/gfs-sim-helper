import { toast } from 'sonner'
import type { SimsHelperApi } from '../../shared/ipc.ts'
import type { ThemePackPlanOutcome, ThemePackPreview } from '../../shared/model.ts'

/**
 * The one paid Theme Pack plan running for an api. It lives outside the screen, so leaving Theme Packs and coming
 * back still shows the plan running with its Cancel button, and the screen that is open when it finishes gets the
 * result. Keyed by the api object, so separate test apis never share a plan. Modeled on maker/active-call.ts.
 */
export interface ActiveThemePackPlan {
  previewId: string
  packId: string
  idea: string
  preview: ThemePackPreview
}

export type ThemePackPlanRun = { ok: true; result: ThemePackPlanOutcome } | { ok: false }

export interface ThemePackPlanDone {
  plan: ActiveThemePackPlan
  outcome: ThemePackPlanRun
}

type Listener = (done: ThemePackPlanDone) => void

interface Slot {
  active: ActiveThemePackPlan | null
  listeners: Set<Listener>
  /** The last plan that finished with no screen listening, kept so the next Theme Packs screen can show it. */
  lastDone: ThemePackPlanDone | null
  /** A Cancel was sent for the running plan and has not answered yet, so a second click sends nothing. */
  cancelling: boolean
}

const slots = new WeakMap<SimsHelperApi, Slot>()

function slotFor(api: SimsHelperApi): Slot {
  let slot = slots.get(api)
  if (!slot) {
    slot = { active: null, listeners: new Set(), lastDone: null, cancelling: false }
    slots.set(api, slot)
  }
  return slot
}

export function activeThemePackPlan(api: SimsHelperApi | null): ActiveThemePackPlan | null {
  return api ? (slots.get(api)?.active ?? null) : null
}

/** Listens for the end of a plan. Returns the function that stops listening. */
export function onThemePackPlanDone(api: SimsHelperApi, listener: Listener): () => void {
  const slot = slotFor(api)
  slot.listeners.add(listener)
  return () => {
    slot.listeners.delete(listener)
  }
}

/**
 * Takes the result of a plan that finished while no screen listened. With a previewId, only that plan's result: a
 * screen that saw it running on its first render but listened only after it ended. Without one, whichever plan
 * finished while she was away. Returns null when there is none.
 */
export function takeThemePackPlanDone(api: SimsHelperApi, previewId?: string): ThemePackPlanDone | null {
  const slot = slots.get(api)
  const done = slot?.lastDone ?? null
  if (!slot || !done || (previewId !== undefined && done.plan.previewId !== previewId)) return null
  slot.lastDone = null
  return done
}

/** Forgets a finished plan nobody took, so it never shows up later over newer work. */
export function clearThemePackPlanDone(api: SimsHelperApi): void {
  const slot = slots.get(api)
  if (slot) slot.lastDone = null
}

/**
 * Asks main to stop the running plan, once: a second click while the first is on its way sends nothing. Returns
 * false when no plan is running or a Cancel is already on its way.
 */
export function cancelThemePackPlan(api: SimsHelperApi): boolean {
  const slot = slots.get(api)
  const plan = slot?.active ?? null
  if (!slot || !plan || slot.cancelling) return false
  slot.cancelling = true
  void api.invoke('themepack:cancel', { packId: plan.packId }).then(
    (answer) => {
      // Nothing was running in main: let a later click try again.
      if (answer.status !== 'cancelled' && slot.active === plan) slot.cancelling = false
    },
    () => {
      if (slot.active === plan) slot.cancelling = false
    }
  )
  return true
}

function toastWhenNoScreen({ outcome }: ThemePackPlanDone): void {
  const result = outcome.ok ? outcome.result : null
  if (result?.status === 'ready') {
    toast(`Your theme pack is ready: ${result.pack.title}`, { description: 'Open Theme Packs to add it to your game.' })
    return
  }
  if (result?.status === 'draft') {
    toast(`Your pack plan is saved: ${result.pack.title}`, { description: 'Open Theme Packs to see it.' })
    return
  }
  if (result?.status === 'cancelled') {
    toast.warning('Planning stopped', { description: 'Nothing in your game was changed.' })
    return
  }
  toast.warning('Your theme pack did not finish', {
    description: 'Nothing in your game was changed. Open Theme Packs to see what happened.'
  })
}

/**
 * Starts a plan unless one is already running for this api. The result goes to every listening screen, or to a
 * toast when no screen is open. Returns false when another plan is still running.
 */
export function startThemePackPlan(api: SimsHelperApi, plan: ActiveThemePackPlan, run: () => Promise<ThemePackPlanOutcome>): boolean {
  const slot = slotFor(api)
  if (slot.active) return false
  slot.active = plan
  slot.cancelling = false
  slot.lastDone = null
  // An async wrapper, so an invoke that throws before it returns a promise still ends the plan.
  void (async () => await run())()
    .then(
      (result): ThemePackPlanRun => ({ ok: true, result }),
      (): ThemePackPlanRun => ({ ok: false })
    )
    .then((outcome) => {
      slot.active = null
      slot.cancelling = false
      const done: ThemePackPlanDone = { plan, outcome }
      if (slot.listeners.size === 0) {
        slot.lastDone = done
        toastWhenNoScreen(done)
        return
      }
      for (const listener of [...slot.listeners]) listener(done)
    })
  return true
}

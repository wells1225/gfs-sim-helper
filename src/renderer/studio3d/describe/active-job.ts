// The one Describe it creation running for an api (PR 3D-8). It lives outside the screen, like the Mod Maker's
// active-call.ts, so leaving Make furniture and coming back still shows the progress and Stop, and the look-over
// keeps being answered. Keyed by the api object, so separate test apis never share a job.
import type { SimsHelperApi } from '../../../shared/ipc.ts'
import type { Studio3dCreateResult } from '../../../shared/model.ts'
import { renderContactSheet } from '../viewer/scene.ts'
import { CANT_DRAW_NOTE, DID_NOT_GO_THROUGH, LOOK_OVER_CUT_NOTE, SHEET_HEIGHT, SHEET_WIDTH, STEP_WRITING, STOPPED_KEPT_NOTE, stepChecking } from './words.ts'

export interface DescribeJobRunning {
  jobId: string
  step: string
}

/** How a job ended: the creation to open (if any) and what to tell her. */
interface DescribeResult {
  projectId: string | null
  note: string | null
  problem: string | null
  /** True when it finished cleanly, so her words can be cleared for the next one. */
  finished: boolean
}

export interface DescribeJobDone extends DescribeResult {
  jobId: string
}

interface Slot {
  active: (DescribeJobRunning & { stopAsked: boolean }) | null
  done: DescribeJobDone | null
  listeners: Set<() => void>
}

const slots = new WeakMap<SimsHelperApi, Slot>()

function slotFor(api: SimsHelperApi): Slot {
  let slot = slots.get(api)
  if (slot === undefined) {
    slot = { active: null, done: null, listeners: new Set() }
    slots.set(api, slot)
  }
  return slot
}

function tell(slot: Slot): void {
  for (const listener of [...slot.listeners]) listener()
}

export function runningDescribeJob(api: SimsHelperApi): DescribeJobRunning | null {
  const active = slotFor(api).active
  return active === null ? null : { jobId: active.jobId, step: active.step }
}

/** Calls `listener` whenever the job moves on or ends. Returns the way to stop listening. */
export function watchDescribeJob(api: SimsHelperApi, listener: () => void): () => void {
  const slot = slotFor(api)
  slot.listeners.add(listener)
  return () => slot.listeners.delete(listener)
}

/** The ending not yet shown on a screen, taken once. */
export function takeDescribeDone(api: SimsHelperApi): DescribeJobDone | null {
  const slot = slotFor(api)
  const done = slot.done
  slot.done = null
  return done
}

/** Asks main to stop. The job itself ends when main answers. */
export async function stopDescribeJob(api: SimsHelperApi): Promise<void> {
  const active = slotFor(api).active
  if (active === null) return
  active.stopAsked = true
  try {
    await api.invoke('studio3d:job-cancel', { jobId: active.jobId })
  } catch {
    // the create or look-over call still answers
  }
}

/**
 * Makes the creation for `jobId` (a create preview's id) and answers each look-over with the four-view picture.
 * Answers false when a job is already running.
 */
export function startDescribeJob(api: SimsHelperApi, jobId: string): boolean {
  const slot = slotFor(api)
  if (slot.active !== null) return false
  const active = { jobId, step: STEP_WRITING, stopAsked: false }
  slot.active = active
  slot.done = null
  tell(slot)

  const step = (text: string): void => {
    active.step = text
    tell(slot)
  }

  /** Built, but the look-over ended early: main keeps it as it is (job-cancel lets main end the session now). */
  async function kept(projectId: string, note: string): Promise<DescribeResult> {
    try {
      await api.invoke('studio3d:job-cancel', { jobId })
    } catch {
      // main still ends it on its own timer
    }
    return { projectId, note, problem: null, finished: false }
  }

  async function run(): Promise<DescribeResult> {
    let projectId: string | null = null // set once something was built
    try {
      let result: Studio3dCreateResult = await api.invoke('studio3d:create', { previewId: jobId })
      while (result.status === 'needs-qa') {
        const { round } = result
        projectId = result.projectId
        step(stepChecking(round))
        const mesh = await api.invoke('studio3d:preview-mesh', { projectId, lod: 0 })
        const png = mesh === null ? null : await renderContactSheet(mesh, SHEET_WIDTH, SHEET_HEIGHT)
        if (png === null) return await kept(projectId, CANT_DRAW_NOTE)
        result = await api.invoke('studio3d:qa-sheet', { jobId, round, png })
      }
      if (result.status === 'ready') {
        return { projectId: result.project.id, note: active.stopAsked ? STOPPED_KEPT_NOTE : null, problem: null, finished: true }
      }
      if (projectId !== null) return await kept(projectId, active.stopAsked ? STOPPED_KEPT_NOTE : LOOK_OVER_CUT_NOTE)
      if (result.status === 'failed' || result.status === 'ask-tyler') return { projectId: null, note: null, problem: result.message, finished: false }
      return { projectId: null, note: null, problem: DID_NOT_GO_THROUGH, finished: false }
    } catch {
      if (projectId !== null) return await kept(projectId, LOOK_OVER_CUT_NOTE)
      return { projectId: null, note: null, problem: DID_NOT_GO_THROUGH, finished: false }
    }
  }

  void run().then((done) => {
    slot.active = null
    slot.done = { ...done, jobId }
    tell(slot)
  })
  return true
}

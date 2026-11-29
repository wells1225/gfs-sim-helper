import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import type { Handlers } from '../../shared/ipc.ts'
import type { AutoFixIssue, AutoFixPlanPreview, AutoFixRunOutcome, AutoFixUndoOutcome } from '../../shared/model.ts'
import type { AppContext } from '../ports.ts'
import { oneAtATime } from '../safety/lock.ts'
import {
  AI_PREVIEW_EXPIRED,
  createAutoFixPlan,
  executeAutoFixPlan,
  expiredAiPreviewPlan,
  sendReviewedAiPreview,
  undoAutoFixRun,
  type AiConsentRecord,
  type StoredAutoFixPlan
} from './index.ts'

export type AutoFixChannel = 'autofix:preview' | 'autofix:run' | 'autofix:undo-run'

const VALID_ISSUES = new Set<AutoFixIssue>([
  'crashing',
  'broken-ui',
  'mods-not-showing',
  'world-select-loop',
  'other'
])

const MAX_STORED_PLANS = 8

/** Fails closed: matches fixHandlers' 50/50 check so auto-fix never overlaps a 50/50 test. */
async function isFiftyFiftyRunning(stateDir: string): Promise<boolean> {
  let raw: string
  try {
    raw = await readFile(join(stateDir, 'fiftyfifty.json'), 'utf8')
  } catch (err) {
    return (err as NodeJS.ErrnoException | null)?.code !== 'ENOENT'
  }
  try {
    const parsed: unknown = JSON.parse(raw)
    if (!parsed || typeof parsed !== 'object') return true
    const phase = (parsed as { phase?: unknown }).phase
    return phase !== 'found' && phase !== 'stopped'
  } catch {
    return true
  }
}

function emptyPreview(issue: AutoFixIssue): AutoFixPlanPreview {
  return {
    planId: '',
    issue,
    headline: 'Run a check-up first',
    summary: 'We need a quick read-only check-up of your Mods folder before building a fix plan.',
    steps: [],
    advisories: [],
    canOfferAi: false,
    aiUsed: false,
    aiVerdict: null,
    aiExplanation: null,
    recommendSmartFiftyFifty: false,
    prioritizedFiftyGroupIds: []
  }
}

/** The check-up on her screen is not the one held here: nothing is planned, so nothing can run on another folder. */
function outOfDatePreview(issue: AutoFixIssue): AutoFixPlanPreview {
  return {
    ...emptyPreview(issue),
    headline: 'Run a fresh check-up first',
    summary: 'Your check-up changed since this screen opened. Run a fresh check-up before building a fix plan.'
  }
}

/** The check-up id her screen shows, or null when the caller named none. */
function requestedScanIdOf(req: unknown): string | null {
  if (!req || typeof req !== 'object') return null
  const scanId = (req as { scanId?: unknown }).scanId
  return typeof scanId === 'string' && scanId.length > 0 ? scanId : null
}

/** No check-up to plan from, and Send was clicked: nothing is sent and nothing is offered. */
function expiredWithNoScan(issue: AutoFixIssue): AutoFixPlanPreview {
  return { ...emptyPreview(issue), aiPreviewText: null, aiUsed: true, aiExplanation: AI_PREVIEW_EXPIRED }
}

export function autoFixHandlers(ctx: AppContext): Handlers<AutoFixChannel> {
  const plans = new Map<string, StoredAutoFixPlan>()

  function rememberPlan(plan: StoredAutoFixPlan): void {
    plans.set(plan.planId, plan)
    while (plans.size > MAX_STORED_PLANS) {
      const oldest = plans.keys().next().value
      if (oldest === undefined) break
      plans.delete(oldest)
    }
  }

  /**
   * Takes the consent out of the stored plan `aiPreviewId` names and hands it back, or null. No await in here:
   * the look-up and the taking are one step, so two clicks on Send cannot both get it. It is taken on every
   * try, also one that is then turned down, so a preview is good for one click and no more.
   */
  function takeAiConsent(aiPreviewId: unknown): AiConsentRecord | null {
    if (typeof aiPreviewId !== 'string' || aiPreviewId === '') return null
    const held = plans.get(aiPreviewId)
    if (held === undefined) return null
    const consent = held.aiConsent
    held.aiConsent = null
    return consent
  }

  return {
    async 'autofix:preview'(req): Promise<AutoFixPlanPreview> {
      await ctx.startupRecovery()
      const issueRaw = req && typeof req === 'object' ? (req as { issue?: unknown }).issue : undefined
      const issue: AutoFixIssue = VALID_ISSUES.has(issueRaw as AutoFixIssue) ? (issueRaw as AutoFixIssue) : 'other'
      const useAi = Boolean(req && typeof req === 'object' && (req as { useAi?: unknown }).useAi === true)
      const requestedScanId = requestedScanIdOf(req)
      if (useAi) {
        // The allow or deny for sending anything to AI. From here to the verdict there is no await.
        const consent = takeAiConsent((req as { aiPreviewId?: unknown }).aiPreviewId)
        const current = ctx.session.scan
        const sameScanShown = current !== null && (requestedScanId === null || current.id === requestedScanId)
        const allowed =
          consent !== null && current !== null && sameScanShown && consent.scanId === current.id && consent.issue === issue
        if (!allowed) {
          // Her screen shows another check-up: no plan is kept for the one held here.
          if (!current || !sameScanShown) return expiredWithNoScan(issue)
          const expired = expiredAiPreviewPlan(ctx, current, issue)
          rememberPlan(expired)
          return expired.preview
        }
        const answered = await sendReviewedAiPreview(ctx, consent)
        rememberPlan(answered)
        return answered.preview
      }
      const scan = ctx.session.scan
      if (!scan) {
        return emptyPreview(issue)
      }
      if (requestedScanId !== null && scan.id !== requestedScanId) {
        return outOfDatePreview(issue)
      }
      const stored = await createAutoFixPlan(ctx, scan, issue)
      rememberPlan(stored)
      return stored.preview
    },

    'autofix:run'(req): Promise<AutoFixRunOutcome> {
      return oneAtATime(ctx, async () => {
        await ctx.startupRecovery()
        if (await isFiftyFiftyRunning(ctx.paths.stateDir)) {
          return { status: 'refused', refusal: { why: 'fifty-fifty-running' } }
        }
        const planId = req && typeof req === 'object' ? (req as { planId?: unknown }).planId : undefined
        if (typeof planId !== 'string' || planId.length === 0) {
          return { status: 'refused', refusal: { why: 'out-of-date', detail: 'unknown-finding' } }
        }
        const stored = plans.get(planId)
        if (!stored) {
          return { status: 'refused', refusal: { why: 'out-of-date', detail: 'file-changed' } }
        }
        try {
          const outcome = await executeAutoFixPlan(ctx, stored, (progress) => ctx.emit(progress))
          // Keep the stored plan on retryable refusals (e.g. game-running) so she can close the game and click again.
          if (outcome.status !== 'refused') {
            plans.delete(planId)
          }
          return outcome
        } catch {
          return { status: 'refused', refusal: { why: 'not-started' } }
        }
      })
    },

    'autofix:undo-run'(req): Promise<AutoFixUndoOutcome> {
      return oneAtATime(ctx, async () => {
        await ctx.startupRecovery()
        if (await isFiftyFiftyRunning(ctx.paths.stateDir)) {
          return { status: 'refused', refusal: { why: 'fifty-fifty-running' } }
        }
        const runId = req && typeof req === 'object' ? (req as { runId?: unknown }).runId : undefined
        if (typeof runId !== 'string' || runId.length === 0) {
          return { status: 'refused', refusal: { why: 'out-of-date', detail: 'nothing-to-do' } }
        }
        try {
          return await undoAutoFixRun(ctx, runId, (progress) => ctx.emit(progress))
        } catch {
          return { status: 'refused', refusal: { why: 'not-started' } }
        }
      })
    }
  }
}

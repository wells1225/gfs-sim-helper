// The Theme Pack planner (TP-4, plan §2): her idea in, a checked manifest, tuning XML, an optional script and the
// object specs out. Every paid call is reserved against the budget before it is sent and settled exactly once
// after, whatever happens. The whole pack, outline and items alike, spends under one per-pack cap: the budget's
// per-mod cap (G4, Tyler 2026-11-30), keyed by the pack's id, and under the monthly cap. It never throws to a
// caller for anything a model or the budget does, and nothing here writes anything but the budget file.
import { randomBytes } from 'node:crypto'
import type { MakerBudgetSummary } from '../../../shared/model.ts'
import { THEMEPACK_ID_PATTERN } from '../../../shared/themepack.ts'
import {
  MAKER_MONTHLY_CAP_CENTS,
  MAKER_PER_MOD_CAP_CENTS,
  calculateUsageCostCents,
  estimateMaxCostCents,
  readBudgetSummary,
  reserveBudget,
  settleBudget,
  type BudgetDeps,
  type BudgetReservation,
  type MakerAllowedModel
} from '../../maker/budget.ts'
import { boundMakerRequest, redactMakerText } from '../../maker/prompt.ts'
import type { AppPaths, Clock, Gate, MakerMessage, MakerReply, MakerUsage } from '../../ports.ts'
import { compileThemePackTunings, type ThemePackTuningError, type ThemePackTuningInput } from '../tuning/compile.ts'
import { THEMEPACK_IDEA_CHARS_AT_MOST, THEMEPACK_REFUSAL_MESSAGES, classifyThemePackIdea } from './classify.ts'
import {
  SCRIPT_USER_PROMPT_CHARS_AT_MOST,
  TUNING_USER_PROMPT_CHARS_AT_MOST,
  buildOutlineSystemPrompt,
  buildOutlineUserPrompt,
  buildScriptSystemPrompt,
  buildScriptUserPrompt,
  buildTuningSystemPrompt,
  buildTuningUserPrompt,
  manifestOf,
  parseOutlineResponse,
  parseScriptResponse,
  parseTuningResponse
} from './prompts.ts'
import type {
  ThemePackAskTylerReason,
  ThemePackEligibility,
  ThemePackPlanFailure,
  ThemePackPlanPreview,
  ThemePackPlanResult,
  ThemePackPlanStage,
  ThemePackPlanWarning,
  ThemePackPlannedScript,
  ThemePackRefusal
} from './types.ts'

export const THEMEPACK_PLANNER_MODEL: MakerAllowedModel = 'claude-sonnet-5-5'
export const OUTLINE_MAX_OUTPUT_TOKENS = 8_192
export const TUNING_MAX_OUTPUT_TOKENS = 4_096
export const SCRIPT_MAX_OUTPUT_TOKENS = 8_192
/** The one cap the whole pack spends under (G4): the budget's per-mod cap, keyed by the pack id. */
export const THEMEPACK_PACK_CAP_CENTS = MAKER_PER_MOD_CAP_CENTS
const ISSUES_IN_DETAIL = 5
const ID_ALPHABET = 'abcdefghijklmnopqrstuvwxyz0123456789'

export interface ThemePackPlannerDeps {
  gate: Gate
  paths: AppPaths
  clock: Clock
  /** ctx.redact: her Windows user name and paths come out of anything sent. */
  redact: (text: string) => string
  /** Her Windows user names, scrubbed from her idea as well. */
  userNames?: readonly string[]
  /** The paid call: KeyStore.generate in the app, a fake in tests. */
  callModel: (message: MakerMessage) => Promise<MakerReply>
}

export interface ThemePackPlanRequest {
  packId: string
  idea: string
  /** Checked before every paid call; a call already sent is still settled before the plan stops. */
  signal?: AbortSignal
}

export interface ThemePackPlanner {
  preview(req: { packId: string; idea: string }): Promise<ThemePackPlanPreview>
  plan(req: ThemePackPlanRequest): Promise<ThemePackPlanResult>
}

const ASK_TYLER_MESSAGES: Readonly<Record<ThemePackAskTylerReason, string>> = {
  'monthly-cap-reached': "This month's mod-making budget is used up. You can send this idea to Tyler instead.",
  'per-pack-cap-reached': 'This pack has used all the building money one pack may use. You can send it to Tyler instead.',
  'no-key': 'Tyler has not set up mod making on this PC yet. You can send this idea to Tyler instead.'
}

const FAILURE_MESSAGES: Readonly<Record<ThemePackPlanFailure, string>> = {
  'invalid-output': 'Claude did not send back a pack Sims Helper could read, so nothing was made.',
  'safety-blocked': 'Part of the pack Claude wrote did something Sims Helper does not allow, so the pack was not made.',
  'cut-off': 'The pack was too big to plan in one go. Try asking for fewer things.',
  'key-rejected': 'The mod-making key no longer works. Ask Tyler to check it.',
  declined: 'Claude would not make this pack.',
  offline: 'Sims Helper could not reach Claude. Check the internet connection and try again.',
  'budget-damaged': 'Sims Helper cannot read its budget file, so it will not spend anything. Ask Tyler.',
  error: 'Something went wrong while planning the pack. Try again later.'
}

function pad2(n: number): string {
  return String(n).padStart(2, '0')
}

/** tp-<yyyymmdd>-<hhmmss>-<4 random a-z0-9>, in UTC: a THEMEPACK_ID_PATTERN slug and a budget project id. */
export function newThemePackId(now: Date): string {
  const date = `${now.getUTCFullYear()}${pad2(now.getUTCMonth() + 1)}${pad2(now.getUTCDate())}`
  const time = `${pad2(now.getUTCHours())}${pad2(now.getUTCMinutes())}${pad2(now.getUTCSeconds())}`
  let suffix = ''
  while (suffix.length < 4) {
    for (const byte of randomBytes(8)) {
      if (byte < 252 && suffix.length < 4) suffix += ID_ALPHABET[byte % 36]! // 252 = 36 * 7: no character likelier
    }
  }
  return `tp-${date}-${time}-${suffix}`
}

const promptCharsOf = (message: MakerMessage): number =>
  message.system.length + message.messages.reduce((sum, turn) => sum + turn.content.length, 0)

function messageOf(system: string, userText: string, maxTokens: number): MakerMessage {
  return { model: THEMEPACK_PLANNER_MODEL, system, messages: [{ role: 'user', content: userText }], maxTokens, effort: 'medium' }
}

type Settle = { billed: false } | { billed: true; usage?: MakerUsage }

/** As the Mod Maker settles: only a call that surely never reached Anthropic is free. */
function settleOutcome(reply: MakerReply): Settle {
  if (reply.status === 'failed' && (reply.why === 'no-key' || reply.why === 'key-rejected')) return { billed: false }
  return reply.usage === undefined ? { billed: true } : { billed: true, usage: reply.usage }
}

/** What settleBudget charges for this outcome, worked out the same way. */
function chargeOf(reservation: BudgetReservation, outcome: Settle): number {
  if (!outcome.billed) return 0
  if (outcome.usage === undefined) return reservation.reservedCents
  try {
    return calculateUsageCostCents(reservation.model, outcome.usage)
  } catch {
    return reservation.reservedCents
  }
}

/** A reply as the key store gives one, or a billed error for anything else. */
function asReply(value: unknown): MakerReply {
  if (typeof value === 'object' && value !== null) {
    const reply = value as Partial<MakerReply> & { text?: unknown }
    if (reply.status === 'text' && typeof reply.text === 'string') return value as MakerReply
    if (reply.status === 'failed' && typeof reply.why === 'string') return value as MakerReply
  }
  return { status: 'failed', why: 'error' }
}

type Checked = { ok: true; request: string } | { ok: false; why: ThemePackRefusal }

export function createThemePackPlanner(deps: ThemePackPlannerDeps): ThemePackPlanner {
  const budgetDeps: BudgetDeps = { gate: deps.gate, paths: deps.paths, clock: deps.clock }
  const outlineSystem = buildOutlineSystemPrompt()
  const tuningSystem = buildTuningSystemPrompt()
  const scriptSystem = buildScriptSystemPrompt()
  const tuningMaxCents = estimateMaxCostCents(THEMEPACK_PLANNER_MODEL, tuningSystem.length + TUNING_USER_PROMPT_CHARS_AT_MOST, TUNING_MAX_OUTPUT_TOKENS)
  const scriptMaxCents = estimateMaxCostCents(THEMEPACK_PLANNER_MODEL, scriptSystem.length + SCRIPT_USER_PROMPT_CHARS_AT_MOST, SCRIPT_MAX_OUTPUT_TOKENS)

  /** Her idea redacted and bounded, or why it is refused. Nothing is sent for a refused idea. */
  function checkIdea(idea: unknown): Checked {
    if (typeof idea !== 'string' || idea.trim() === '') return { ok: false, why: 'empty' }
    // Checked before redaction too: redaction drops a line too long to scrub, which would turn a long idea into a
    // short, wrong one.
    if (idea.length > THEMEPACK_IDEA_CHARS_AT_MOST) return { ok: false, why: 'too-long' }
    const redacted = redactMakerText(idea, deps.redact, deps.userNames ?? []).trim()
    if (redacted.length > THEMEPACK_IDEA_CHARS_AT_MOST) return { ok: false, why: 'too-long' }
    const request = boundMakerRequest(redacted)
    const classified = classifyThemePackIdea(request)
    return classified.supported ? { ok: true, request } : { ok: false, why: classified.why }
  }

  return {
    async preview({ packId, idea }) {
      if (typeof packId !== 'string' || !THEMEPACK_ID_PATTERN.test(packId)) throw new Error('packId is not a Theme Pack id')
      const checked = checkIdea(idea)
      const request = checked.ok ? checked.request : ''
      const outlineMaxCents = estimateMaxCostCents(
        THEMEPACK_PLANNER_MODEL,
        promptCharsOf(messageOf(outlineSystem, buildOutlineUserPrompt(request), OUTLINE_MAX_OUTPUT_TOKENS)),
        OUTLINE_MAX_OUTPUT_TOKENS
      )
      const { summary, projectSpentCents } = await readBudgetSummary(budgetDeps, packId)
      const packLeft = THEMEPACK_PACK_CAP_CENTS - projectSpentCents
      const monthLeft = summary.monthlyRemainingCents
      let eligibility: ThemePackEligibility = { kind: 'ok' }
      if (!checked.ok) {
        eligibility = { kind: 'refused', why: checked.why, message: THEMEPACK_REFUSAL_MESSAGES[checked.why] }
      } else if (!summary.damaged) {
        // A damaged budget is answered by the plan step, which spends nothing.
        if (summary.monthlyCapReached || summary.monthlySpentCents + outlineMaxCents > MAKER_MONTHLY_CAP_CENTS) {
          eligibility = { kind: 'ask-tyler', why: 'monthly-cap-reached', message: ASK_TYLER_MESSAGES['monthly-cap-reached'] }
        } else if (outlineMaxCents > packLeft) {
          eligibility = { kind: 'ask-tyler', why: 'per-pack-cap-reached', message: ASK_TYLER_MESSAGES['per-pack-cap-reached'] }
        }
      }
      const left = Math.min(packLeft, monthLeft) - outlineMaxCents
      return {
        packId,
        request,
        eligibility,
        outlineMaxCents,
        tuningMaxCents,
        scriptMaxCents,
        packCapCents: THEMEPACK_PACK_CAP_CENTS,
        packSpentCents: projectSpentCents,
        monthlyRemainingCents: monthLeft,
        tuningCallsAffordable: left > 0 ? Math.floor(left / tuningMaxCents) : 0
      }
    },

    async plan({ packId, idea, signal }) {
      let spentCents = 0
      let budget: MakerBudgetSummary | null = null
      const failed = (why: ThemePackPlanFailure, stage: ThemePackPlanStage, detail: string): ThemePackPlanResult => ({
        status: 'failed',
        why,
        message: FAILURE_MESSAGES[why],
        detail,
        stage,
        spentCents,
        budget
      })
      const askTyler = (why: ThemePackAskTylerReason, stage: ThemePackPlanStage): ThemePackPlanResult => ({
        status: 'ask-tyler',
        why,
        message: ASK_TYLER_MESSAGES[why],
        stage,
        spentCents,
        budget
      })
      const cancelled = (stage: ThemePackPlanStage): ThemePackPlanResult => ({ status: 'cancelled', stage, spentCents, budget })
      const aborted = (): boolean => signal?.aborted === true
      const compileFailure = (errors: readonly ThemePackTuningError[], stage: ThemePackPlanStage): ThemePackPlanResult => {
        const shown = errors.slice(0, ISSUES_IN_DETAIL).map((e) => `${e.at} ${e.code}: ${e.detail}`)
        return failed(errors.some((e) => e.code === 'xml-unsafe') ? 'safety-blocked' : 'invalid-output', stage, shown.join('; '))
      }

      /** One paid call: reserve, send, and settle once in `finally`, so no outcome leaves a reservation held. */
      async function paid(message: MakerMessage, stage: ThemePackPlanStage): Promise<{ text: string } | { stop: ThemePackPlanResult }> {
        if (aborted()) return { stop: cancelled(stage) }
        const beforeBudget = await readBudgetSummary(budgetDeps, packId)
        const reserved = await reserveBudget(budgetDeps, {
          projectId: packId,
          model: THEMEPACK_PLANNER_MODEL,
          promptChars: promptCharsOf(message),
          maxOutputTokens: message.maxTokens
        })
        budget = reserved.summary
        if (!reserved.ok) {
          if (reserved.why === 'monthly-cap-reached') return { stop: askTyler('monthly-cap-reached', stage) }
          if (reserved.why === 'per-mod-cap-reached') return { stop: askTyler('per-pack-cap-reached', stage) }
          if (reserved.why === 'budget-damaged') return { stop: failed('budget-damaged', stage, 'the budget file cannot be trusted') }
          return { stop: failed('error', stage, `the budget refused the reservation: ${reserved.why}`) }
        }
        // Billed in full unless the reply says otherwise: a throw may have come after the request went out.
        let outcome: Settle = { billed: true }
        let reply: MakerReply = { status: 'failed', why: 'error' }
        try {
          try {
            reply = asReply(await deps.callModel(message))
          } catch {
            reply = { status: 'failed', why: 'error' }
          }
          outcome = settleOutcome(reply)
        } finally {
          budget = await settleBudget(budgetDeps, reserved.reservation, outcome)
          const afterBudget = await readBudgetSummary(budgetDeps, packId)
          if (!beforeBudget.summary.damaged && !afterBudget.summary.damaged) {
            spentCents += Math.max(0, afterBudget.projectSpentCents - beforeBudget.projectSpentCents)
          } else {
            spentCents += chargeOf(reserved.reservation, outcome)
          }
        }
        if (reply.status === 'failed') {
          if (reply.why === 'no-key') return { stop: askTyler('no-key', stage) }
          // The account itself is out of money: billed as a call, and the idea goes to Tyler.
          if (reply.why === 'limit-reached') return { stop: askTyler('monthly-cap-reached', stage) }
          return { stop: failed(reply.why, stage, `the call failed: ${reply.why}`) }
        }
        if (aborted()) return { stop: cancelled(stage) }
        return { text: reply.text }
      }

      try {
        if (typeof packId !== 'string' || !THEMEPACK_ID_PATTERN.test(packId)) return failed('error', 'outline', 'packId is not a Theme Pack id')
        const checked = checkIdea(idea)
        if (!checked.ok) return { status: 'refused', why: checked.why, message: THEMEPACK_REFUSAL_MESSAGES[checked.why] }

        // Stage 1: the outline.
        const outlineSent = await paid(messageOf(outlineSystem, buildOutlineUserPrompt(checked.request), OUTLINE_MAX_OUTPUT_TOKENS), 'outline')
        if ('stop' in outlineSent) return outlineSent.stop
        const parsed = parseOutlineResponse(outlineSent.text, packId)
        if (!parsed.ok) {
          const shown = parsed.issues.slice(0, ISSUES_IN_DETAIL).map((issue) => `${issue.at} ${issue.code}: ${issue.detail}`)
          const more = parsed.issues.length > ISSUES_IN_DETAIL ? `; and ${parsed.issues.length - ISSUES_IN_DETAIL} more` : ''
          return failed('invalid-output', 'outline', `${shown.join('; ')}${more}`)
        }
        const { outline } = parsed

        // Stage 2: one call for each tuning, then the script.
        const tunings: ThemePackTuningInput[] = []
        for (const tuning of outline.tunings) {
          const stage = `tuning:${tuning.id}`
          const sent = await paid(messageOf(tuningSystem, buildTuningUserPrompt(packId, outline, tuning), TUNING_MAX_OUTPUT_TOKENS), stage)
          if ('stop' in sent) return sent.stop
          const read = parseTuningResponse(sent.text, tuning)
          if (!read.ok) return failed(read.why, stage, read.detail)
          // Compiled alone at once, so a tuning the compiler refuses stops the pack before the next call is paid.
          const alone = compileThemePackTunings({ packId, tunings: [read.value] })
          if (!alone.ok) return compileFailure(alone.errors, stage)
          tunings.push(read.value)
        }

        let script: ThemePackPlannedScript | undefined
        if (outline.scriptSummary !== undefined) {
          const sent = await paid(
            messageOf(scriptSystem, buildScriptUserPrompt(packId, outline, outline.scriptSummary), SCRIPT_MAX_OUTPUT_TOKENS),
            'script'
          )
          if ('stop' in sent) return sent.stop
          const read = parseScriptResponse(sent.text, packId)
          if (!read.ok) return failed(read.why, 'script', read.detail)
          script = read.value
        }

        // The tunings together must compile as TP-5 will compile them. SimData tunables the row leaves empty are
        // told to her as warnings and do not stop the pack (Tyler, 2026-11-30).
        const warnings: ThemePackPlanWarning[] = []
        if (tunings.length > 0) {
          const compiled = compileThemePackTunings({ packId, tunings })
          if (!compiled.ok) return compileFailure(compiled.errors, 'check')
          for (const d of compiled.dropped) {
            warnings.push({ code: 'simdata-dropped', tuningId: d.tuningId, column: d.column, detail: d.reason })
          }
          for (const s of compiled.skipped) warnings.push({ code: 'simdata-skipped', tuningId: s.tuningId, detail: s.reason })
        }

        const plan = {
          manifest: manifestOf(packId, outline, script?.file),
          tunings,
          objectSpecs: outline.objects,
          spentCents,
          warnings,
          ...(script === undefined ? {} : { script })
        }
        return { status: 'planned', plan, budget }
      } catch (err) {
        return failed('error', 'check', err instanceof Error ? err.message : String(err))
      }
    }
  }
}

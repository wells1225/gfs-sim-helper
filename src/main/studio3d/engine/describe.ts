// Describe it (Mode B, PR 3D-8): her words -> Claude writes a bpy script -> bpy/verdict.ts checks it -> our CC0
// prelude goes in front -> sandboxed Blender (3D-7's pipeline, with bpy/guard.ts loaded first) -> the app's own
// Three.js contact sheet -> Claude checks the picture (at most 2 rounds) -> ready.
//
// Money: every POST reserves first and settles once (maker/budget.ts), under the same $4 per creation (keyed by the
// project id) and $100 a month as the Mod Maker. Busy: from the first needs-qa answer to the last round this file
// holds ctx.holdBusy?.(), so an update can never restart the app between rounds (registerIpc lets go of its own
// hold when studio3d:create answers). Fail closed: when the OS sandbox cannot start, Describe it stays off.
import { gameEligibility, SAVE_AND_CLOSE } from '../run/guard.ts'
import type {
  AssistProvider,
  MakerAskTylerReason,
  Studio3dCreateFailure,
  Studio3dCreatePreview,
  Studio3dCreateRequest,
  Studio3dCreateResult,
  Studio3dEligibility,
  Studio3dJobCancel,
  Studio3dProject
} from '../../../shared/model.ts'
import { planState, type PlanSource } from '../../assist/plan.ts'
import { generateWithPlan } from '../../assist/plan-generate.ts'
import {
  estimateMaxCostCents,
  readBudgetSummary,
  reserveBudget,
  settleBudget,
  type BudgetDeps,
  type BudgetReservation
} from '../../maker/budget.ts'
import { MAKER_DEFAULT_MODEL } from '../../maker/engine.ts'
import { MAKER_IMAGE_BYTES_AT_MOST } from '../../assist/key-store.ts'
import { boundMakerRequest, hasPrivacyLeak, redactMakerText } from '../../maker/prompt.ts'
import { userNamesOf } from '../../maker/sims.ts'
import type { AppContext, MakerImageBlock, MakerReply, MakerVisionMessage } from '../../ports.ts'
import { truncateCodePoints } from '../../requests/names.ts'
import { oneAtATime } from '../../safety/lock.ts'
import type { BlenderGuardModule, BlenderPipelineRequest, BlenderPipelineResult, ValidatedBlenderOutput } from '../blender/types.ts'
import type { BpyVerdict } from '../bpy/verdict.ts'
import { decodePng, encodePng } from '../package/png.ts'
import type { DonorProfile } from '../package/types.ts'
import { STUDIO3D_PROJECT_ID } from '../projects/store.ts'
import { averageArgb } from '../projects/templates.ts'
import { withPrelude } from './materials.ts'
import {
  buildDescribeRepairPrompt,
  buildDescribeRevisePrompt,
  buildDescribeSystemPrompt,
  buildDescribeUserPrompt,
  buildQaSystemPrompt,
  buildQaUserText,
  DESCRIBE_QA_TOKENS_AT_MOST,
  DESCRIBE_SCRIPT_TOKENS_AT_MOST,
  extractScript,
  parseQaVerdict,
  type QaVerdict
} from './prompts.ts'
import { fileRecord, type DescribeStore, type StoredDescribeProject } from './store.ts'
import { DESCRIBE_TEMPLATES, describeDonorProfile, isDescribeArchetype, type DescribeArchetype, type DescribeTemplate } from './templates.ts'

/** The contact sheet the renderer draws: four views in a 2 x 2 grid, always this size. */
export const QA_SHEET_WIDTH = 1024
export const QA_SHEET_HEIGHT = 768
export const QA_ROUNDS_AT_MOST = 2
const QA_PNG_BYTES_AT_MOST = 4 * 1024 * 1024
/** How long a creation waits for the renderer's contact sheet before it is kept as it is and busy lets go. */
export const QA_WAIT_MS = 10 * 60 * 1000
const PREVIEW_LIFE_MS = 15 * 60 * 1000
const PREVIEWS_AT_MOST = 4
const RAW_PROMPT_CHARS_AT_MOST = 20_000
const TITLE_CODE_POINTS_AT_MOST = 60
const CONTROL = /[\u0000-\u001f\u007f-\u009f\u2028\u2029\u202a-\u202e\u2066-\u2069]/g
/** Claude calls that write a script, per creation: the first, one repair, one change after the visual check. */
const SCRIPT_CALLS_AT_MOST = 3

export type SandboxState = { kind: 'ok' } | { kind: 'sandbox-off' } | { kind: 'needs-blender' }

export interface DescribeEngineDeps {
  ctx: AppContext
  store: DescribeStore
  plan?: PlanSource
  judge(source: unknown): BpyVerdict
  guardModule: BlenderGuardModule
  sandboxState(): Promise<SandboxState>
  runPipeline(request: BlenderPipelineRequest): Promise<BlenderPipelineResult>
  cancelPipeline(): boolean
  /** Tests make the wait short or never fire it. */
  qaWaitMs?: number
  /** The donor each kind compiles with; tests swap in a placeholder. */
  donorFor?: (archetype: DescribeArchetype) => DonorProfile
}

export interface DescribeEngine {
  preview(req: Studio3dCreateRequest): Promise<Studio3dCreatePreview>
  create(previewId: string): Promise<Studio3dCreateResult>
  qaSheet(req: { jobId?: unknown; round?: unknown; png?: unknown } | undefined): Promise<Studio3dCreateResult>
  cancel(jobId: unknown): Promise<Studio3dJobCancel>
  /** True while this creation is being made or checked (the list shows it as building). */
  isActive(projectId: string): boolean
}

function providerLabel(provider: AssistProvider): string {
  return provider === 'chatgpt' ? 'ChatGPT' : 'Claude'
}

function noScriptMessage(provider: AssistProvider): string {
  return `${providerLabel(provider)} didn’t send back something Sims Helper could build. Try describing it a little differently.`
}

function blockedMessage(provider: AssistProvider): string {
  return `${providerLabel(provider)}’s plan used something Sims Helper doesn’t allow, so nothing was built. Try describing it a little differently.`
}
const MESSAGES = {
  sandboxOff: 'Making things from your words can’t run safely on this PC, so it’s turned off. Pictures still work.',
  noScript: 'Claude didn’t send back something Sims Helper could build. Try describing it a little differently.',
  blocked: 'Claude’s plan used something Sims Helper doesn’t allow, so nothing was built. Try describing it a little differently.',
  busy: 'Sims Helper is still making your last creation. Wait for it to finish, then try again.',
  notSaved: 'Sims Helper could not save your creation. Try again in a moment.',
  stopped: 'Stopped. Nothing more was made or spent.',
  privacy: 'Your words looked like they had something private in them, so nothing was sent. Try describing it another way.',
  empty: 'Describe what you’d like to make first.',
  budgetDamaged: 'Sims Helper cannot read its budget file, so it will not spend anything. Ask Tyler.',
  failed: {
    'cut-off': 'That was too big to make in one go. Try something a little simpler.',
    'key-rejected': 'The making key no longer works. Ask Tyler to check it.',
    declined: 'Claude wouldn’t make this one. Try describing something else.',
    offline: 'Sims Helper could not reach Claude. Check the internet connection and try again.',
    error: 'Something went wrong while making it. Try again later.'
  }
} as const

const ASK_TYLER: Readonly<Record<'no-key' | 'encryption-unavailable' | 'monthly-cap-reached' | 'per-mod-cap-reached', string>> = {
  'no-key': 'Tyler has not set up making things from words on this PC yet. You can still make things from a picture.',
  'encryption-unavailable': 'This PC cannot keep the making key safe right now, so making things from words is off.',
  'monthly-cap-reached': 'This month’s making budget is used up. You can ask Tyler, or make something from a picture.',
  'per-mod-cap-reached': 'This creation has used all the money one creation may use. Start a new one, or ask Tyler.'
}

interface Held {
  at: number
  projectId: string
  existing: boolean
  archetype: DescribeArchetype
  title: string
  request: string
  provider: AssistProvider
}

interface Session {
  jobId: string
  projectId: string
  template: DescribeTemplate
  request: string
  provider: AssistProvider
  script: string
  nextRound: 1 | 2
  scriptCalls: number
  release: () => void
  timer: ReturnType<typeof setTimeout> | null
  finishing: boolean // finish() has started: no more rounds
  ended: boolean // busy let go
}

type Call<T> = { ok: true; value: T } | { ok: false; result: Studio3dCreateResult }

function cleanTitle(raw: unknown, request: string, template: DescribeTemplate): string {
  const pick = typeof raw === 'string' && raw.trim() !== '' ? raw : request.split(/[.,;:!?\n]/)[0] ?? ''
  const text = pick.replace(CONTROL, ' ').replace(/\s+/g, ' ').trim()
  const title = truncateCodePoints(text, TITLE_CODE_POINTS_AT_MOST).trim()
  return title === '' ? template.defaultTitle : title
}

function hexOf(argb: number): string {
  return `#${(argb & 0xffffff).toString(16).padStart(6, '0')}`
}

function charsOf(system: string, texts: readonly string[]): number {
  return system.length + texts.reduce((sum, t) => sum + t.length, 0)
}

/** A fixed note for when Blender's own error text cannot be passed on safely. */
const BLENDER_DETAIL_WITHHELD = 'Blender stopped with an error (details withheld).'

export function createDescribeEngine(deps: DescribeEngineDeps): DescribeEngine {
  const donorFor = deps.donorFor ?? describeDonorProfile
  const measuredDonor = (archetype: DescribeArchetype): DonorProfile | null => {
    const donor = donorFor(archetype)
    return donor.isPlaceholder === true ? null : donor
  }
  const { ctx, store } = deps
  const budgetDeps: BudgetDeps = { gate: ctx.gate, paths: ctx.paths, clock: ctx.clock }
  const held = new Map<string, Held>()
  const system = buildDescribeSystemPrompt()
  const qaSystem = buildQaSystemPrompt()
  const qaWaitMs = deps.qaWaitMs ?? QA_WAIT_MS
  const lock = {}
  let session: Session | null = null
  let running: string | null = null // the project a create or a qa-sheet is working on right now
  let runningJob: string | null = null // its job id (the preview id)
  let stopAsked = false // she pressed Stop for runningJob: checked after every wait
  let sandboxBroken = false // a start the sandbox refused: off until the app restarts (fail closed)

  const stopped = (): boolean => stopAsked

  /** Blender's error text, made safe to send: her names and folders out, bounded, or a fixed note. */
  function safeDetail(detail: string): string {
    const userNames = userNamesOf(ctx)
    const clean = redactMakerText(detail.slice(0, 300), ctx.redact, userNames).replace(/[A-Za-z]:[\\/][^\s'"]*/g, '<path>').replace(/(?:^|[\s'"(])\/(?:Users|home|private|var|tmp)\/[^\s'"]*/g, ' <path>')
    return clean.trim() === '' || hasPrivacyLeak(clean, userNames) ? BLENDER_DETAIL_WITHHELD : clean
  }

  const now = (): number => ctx.clock.now().getTime()
  const nowIso = (): string => ctx.clock.now().toISOString()

  async function resolveProvider(req: Studio3dCreateRequest): Promise<AssistProvider> {
    if (req?.provider === 'chatgpt' || req?.provider === 'claude') return req.provider
    if (deps.plan && (await planState(await deps.plan)) === 'ready') return 'chatgpt'
    return 'claude'
  }

  async function planReady(): Promise<boolean> {
    return Boolean(deps.plan && (await planState(await deps.plan)) === 'ready')
  }

  const PLAN_NOT_READY_MESSAGE =
    'Sign in with ChatGPT in AI helpers, add a Claude API key, or use Build your own and Picture mode for free.'

  async function keyAsk(): Promise<'no-key' | 'encryption-unavailable' | null> {
    const status = await ctx.keyStore.status().catch(() => 'not-set' as const)
    if (status === 'not-set') return 'no-key'
    if (status === 'encryption-unavailable') return 'encryption-unavailable'
    return null
  }

  function askTyler(projectId: string | null, why: keyof typeof ASK_TYLER): Studio3dCreateResult {
    return { status: 'ask-tyler', projectId, why: why as MakerAskTylerReason, message: ASK_TYLER[why] }
  }

  function failed(projectId: string | null, why: Studio3dCreateFailure, message: string): Studio3dCreateResult {
    return { status: 'failed', projectId, why, message }
  }

  async function sandbox(): Promise<Studio3dEligibility | null> {
    if (sandboxBroken) return { kind: 'sandbox-off' }
    const state = await deps.sandboxState().catch((): SandboxState => ({ kind: 'sandbox-off' }))
    if (state.kind === 'sandbox-off') return { kind: 'sandbox-off' }
    if (state.kind === 'needs-blender') return { kind: 'needs-addon', components: ['blender'] }
    return null
  }

  /** The most the whole creation can cost: every script call and both checks, each at its largest. */
  function wholeEstimate(template: DescribeTemplate, request: string): number {
    const first = buildDescribeUserPrompt(template, request)
    const bigScript = 'x'.repeat(32_000)
    const repair = buildDescribeRepairPrompt(template, request, bigScript, Array.from({ length: 6 }, () => 'x'.repeat(200)))
    const revise = buildDescribeRevisePrompt(template, request, bigScript, { looksRight: false, problems: Array.from({ length: 6 }, () => 'x'.repeat(600)), fix: 'x'.repeat(600) })
    const later = repair.length >= revise.length ? repair : revise
    const qaText = buildQaUserText(template, request, 2)
    const sheet = [{ width: QA_SHEET_WIDTH, height: QA_SHEET_HEIGHT }]
    return (
      estimateMaxCostCents(MAKER_DEFAULT_MODEL, charsOf(system, [first]), DESCRIBE_SCRIPT_TOKENS_AT_MOST) +
      (SCRIPT_CALLS_AT_MOST - 1) * estimateMaxCostCents(MAKER_DEFAULT_MODEL, charsOf(system, [later]), DESCRIBE_SCRIPT_TOKENS_AT_MOST) +
      QA_ROUNDS_AT_MOST * estimateMaxCostCents(MAKER_DEFAULT_MODEL, charsOf(qaSystem, [qaText]), DESCRIBE_QA_TOKENS_AT_MOST, sheet)
    )
  }

  async function eligibility(projectId: string, firstCallCents: number, provider: AssistProvider): Promise<Studio3dEligibility> {
    const off = await sandbox()
    if (off !== null) return off
    if (provider === 'chatgpt') {
      if (!(await planReady())) return { kind: 'ask-tyler', why: 'no-key', message: PLAN_NOT_READY_MESSAGE }
      if ((await gameEligibility(ctx)).kind === 'game-running') return { kind: 'game-running' }
      return { kind: 'ok' }
    }
    const key = await keyAsk()
    if (key !== null) return { kind: 'ask-tyler', why: key, message: ASK_TYLER[key] }
    if ((await gameEligibility(ctx)).kind === 'game-running') return { kind: 'game-running' }
    const { summary, projectSpentCents } = await readBudgetSummary(budgetDeps, projectId)
    if (summary.damaged) return { kind: 'ok' } // create answers budget-damaged and spends nothing
    if (summary.monthlyCapReached || summary.monthlySpentCents + firstCallCents > summary.monthlyCapCents) {
      return { kind: 'ask-tyler', why: 'monthly-cap-reached', message: ASK_TYLER['monthly-cap-reached'] }
    }
    if (projectSpentCents + firstCallCents > summary.perModCapCents) {
      return { kind: 'ask-tyler', why: 'per-mod-cap-reached', message: ASK_TYLER['per-mod-cap-reached'] }
    }
    return { kind: 'ok' }
  }

  /** One paid POST: reserve, send, settle once. A failure answer is what she sees. */
  async function paid(
    projectId: string,
    reserveInput: { promptChars: number; maxOutputTokens: number; images?: { width: number; height: number }[] },
    send: () => Promise<MakerReply>
  ): Promise<Call<string>> {
    const reserved = await reserveBudget(budgetDeps, { projectId, model: MAKER_DEFAULT_MODEL, ...reserveInput })
    if (!reserved.ok) {
      if (reserved.why === 'monthly-cap-reached' || reserved.why === 'per-mod-cap-reached') return { ok: false, result: askTyler(projectId, reserved.why) }
      if (reserved.why === 'budget-damaged') return { ok: false, result: failed(projectId, 'budget-damaged', MESSAGES.budgetDamaged) }
      return { ok: false, result: failed(projectId, 'error', MESSAGES.failed.error) }
    }
    const reservation: BudgetReservation = reserved.reservation
    if ((await gameEligibility(ctx)).kind === 'game-running') {
      await settleBudget(budgetDeps, reservation, { billed: false })
      return { ok: false, result: failed(projectId, 'game-running', SAVE_AND_CLOSE) }
    }
    let reply: MakerReply
    try {
      reply = await send()
    } catch {
      reply = { status: 'failed', why: 'error' } // may have gone out: billed in full
    }
    const billed = reply.status === 'failed' && reply.why === 'no-key' ? { billed: false as const } : { billed: true as const, ...(reply.usage === undefined ? {} : { usage: reply.usage }) }
    await settleBudget(budgetDeps, reservation, billed)
    if (reply.status === 'text') return { ok: true, value: reply.text }
    if (reply.why === 'no-key') return { ok: false, result: askTyler(projectId, 'no-key') }
    if (reply.why === 'limit-reached') return { ok: false, result: askTyler(projectId, 'monthly-cap-reached') }
    return { ok: false, result: failed(projectId, reply.why, MESSAGES.failed[reply.why]) }
  }

  async function writeScript(projectId: string, userText: string, provider: AssistProvider): Promise<Call<string | null>> {
    if (provider === 'chatgpt') {
      if ((await gameEligibility(ctx)).kind === 'game-running') {
        return { ok: false, result: failed(projectId, 'game-running', SAVE_AND_CLOSE) }
      }
      const reply = await generateWithPlan(await deps.plan, { system, user: userText })
      if (reply.status === 'text') return { ok: true, value: extractScript(reply.text) }
      if (reply.why === 'plan-access') {
        return {
          ok: false,
          result: failed(projectId, 'key-rejected', 'Your ChatGPT session needs to be reconnected in AI helpers.')
        }
      }
      if (reply.why === 'limit-reached') {
        return {
          ok: false,
          result: failed(
            projectId,
            'limit-reached',
            'Your ChatGPT plan reached its usage limit for now. Check ChatGPT usage or try again later.'
          )
        }
      }
      if (reply.why === 'offline') {
        return {
          ok: false,
          result: failed(projectId, 'offline', 'Sims Helper could not reach ChatGPT. Check your internet connection and try again.')
        }
      }
      return {
        ok: false,
        result: failed(projectId, 'error', 'Something went wrong while making it with ChatGPT. Try again later.')
      }
    }
    const sent = await paid(projectId, { promptChars: charsOf(system, [userText]), maxOutputTokens: DESCRIBE_SCRIPT_TOKENS_AT_MOST }, () =>
      ctx.keyStore.generate({
        model: MAKER_DEFAULT_MODEL,
        system,
        messages: [{ role: 'user', content: userText }],
        maxTokens: DESCRIBE_SCRIPT_TOKENS_AT_MOST,
        effort: 'medium'
      })
    )
    return sent.ok ? { ok: true, value: extractScript(sent.value) } : sent
  }

  type Built = { ok: true; script: string; output: ValidatedBlenderOutput } | { ok: false; result: Studio3dCreateResult }

  /**
   * Gets a script that passes the verdict and builds in the sandbox. One repair is allowed per creation when a
   * script breaks a rule, does not fit, or builds nothing usable.
   */
  async function scriptAndBuild(
    s: Pick<Session, 'projectId' | 'template' | 'request' | 'scriptCalls' | 'provider'>,
    firstText: string,
    mayRepair: boolean
  ): Promise<Built & { calls: number }> {
    let calls = s.scriptCalls
    let text = firstText
    let repaired = !mayRepair
    for (;;) {
      if (stopped()) return { ok: false, calls, result: failed(s.projectId, 'cancelled', MESSAGES.stopped) }
      if (calls >= SCRIPT_CALLS_AT_MOST) return { ok: false, calls, result: failed(s.projectId, 'invalid-output', noScriptMessage(s.provider)) }
      calls += 1
      const got = await writeScript(s.projectId, text, s.provider)
      if (!got.ok) return { ...got, calls }
      if (stopped()) return { ok: false, calls, result: failed(s.projectId, 'cancelled', MESSAGES.stopped) }
      const script = got.value
      let problems: string[]
      if (script === null) {
        problems = ['The reply did not hold exactly one ```python code block.']
        if (repaired) return { ok: false, calls, result: failed(s.projectId, 'invalid-output', noScriptMessage(s.provider)) }
      } else {
        const verdict = deps.judge(script)
        if (verdict.verdict !== 'allow') {
          problems = (verdict.violations ?? []).map((v) => `line ${v.line}: ${v.detail}`)
          if (problems.length === 0) problems = ['The script used something that is not allowed.']
          if (repaired) return { ok: false, calls, result: failed(s.projectId, 'safety-blocked', blockedMessage(s.provider)) }
        } else {
          const built = await build(s.projectId, s.template.archetype, script, s.provider)
          if (built.ok) return { ok: true, calls, script, output: built.output }
          if (built.retry === null || repaired) return { ok: false, calls, result: built.result }
          problems = [built.retry]
        }
      }
      repaired = true
      text = buildDescribeRepairPrompt(s.template, s.request, script ?? '', problems)
    }
  }

  async function build(
    projectId: string,
    archetype: DescribeArchetype,
    script: string,
    provider: AssistProvider = 'claude'
  ): Promise<{ ok: true; output: ValidatedBlenderOutput } | { ok: false; result: Studio3dCreateResult; retry: string | null }> {
    // Checked again right before the start: nothing reaches the sandbox that the verdict did not allow.
    if (deps.judge(script).verdict !== 'allow') return { ok: false, retry: null, result: failed(projectId, 'safety-blocked', blockedMessage(provider)) }
    if (sandboxBroken) return { ok: false, retry: null, result: failed(projectId, 'sandbox-unavailable', MESSAGES.sandboxOff) }
    // A measured donor's bounds are what the compiler checks at install, so Blender fits into that same envelope.
    const donor = measuredDonor(archetype)
    let outcome: BlenderPipelineResult
    try {
      if ((await gameEligibility(ctx)).kind === 'game-running') {
        return { ok: false, retry: null, result: failed(projectId, 'game-running', SAVE_AND_CLOSE) }
      }
      outcome = await deps.runPipeline({
        archetype,
        ...(donor !== null ? { archetypeOverrides: { envelope: donor.envelope } } : {}),
        input: { kind: 'bpy-script', script: withPrelude(script), guardModule: deps.guardModule },
        textureSize: 512,
        bakeDiffuse: true
      })
    } catch {
      return { ok: false, retry: null, result: failed(projectId, 'error', MESSAGES.failed.error) }
    }
    if (outcome.status === 'ok') return { ok: true, output: outcome.output }
    if (outcome.status === 'does-not-fit') {
      return { ok: false, retry: `It did not fit (${outcome.reason}): ${safeDetail(outcome.detail)}`, result: failed(projectId, 'does-not-fit', outcome.message) }
    }
    if (outcome.why === 'sandbox-unavailable') {
      sandboxBroken = true
      return { ok: false, retry: null, result: failed(projectId, 'sandbox-unavailable', MESSAGES.sandboxOff) }
    }
    if (outcome.why === 'invalid-output') {
      return { ok: false, retry: `Blender ran it but the result was not usable: ${safeDetail(outcome.detail)}`, result: failed(projectId, 'invalid-output', outcome.message) }
    }
    return { ok: false, retry: null, result: failed(projectId, outcome.why, outcome.message) }
  }

  async function spentOn(projectId: string): Promise<number | null> {
    const { summary, projectSpentCents } = await readBudgetSummary(budgetDeps, projectId)
    return summary.damaged ? null : projectSpentCents
  }

  /** Saves a build (status 'building' until the checks end) and gives back the project. */
  async function saveBuild(
    projectId: string,
    h: Pick<Held, 'title' | 'request' | 'archetype'>,
    script: string,
    output: ValidatedBlenderOutput,
    status: 'building' | 'ready',
    qa: StoredDescribeProject['qa']
  ): Promise<Studio3dProject | null> {
    const got = await store.get(projectId)
    if (!got.ok) return null
    const previous = got.stored
    if (previous !== null && previous.archetype !== h.archetype) return null
    const spent = await spentOn(projectId)
    const lods = [output.lods[0].glbBytes, output.lods[1].glbBytes, output.lods[2].glbBytes] as const
    const at = nowIso()
    const stored: StoredDescribeProject = {
      project: {
        id: projectId,
        createdAt: previous?.project.createdAt ?? at,
        updatedAt: at,
        title: h.title,
        mode: 'describe',
        archetype: h.archetype,
        status,
        swatchCount: 1,
        swatches: [{ index: 0, name: 'Original', colorHex: hexOf(averageArgb(output.diffuse)) }],
        triangles: output.lods[0].triangles,
        spentCents: spent ?? previous?.project.spentCents ?? 0,
        installedFolder: previous?.project.installedFolder ?? null,
        installedGroupId: previous?.project.installedGroupId ?? null,
        lastEntryId: previous?.project.lastEntryId ?? null,
        lastError: null
      },
      archetype: h.archetype,
      request: h.request,
      script,
      version: (previous?.version ?? 0) + 1,
      files: { lod0: fileRecord(lods[0]), lod1: fileRecord(lods[1]), lod2: fileRecord(lods[2]), diffuse: fileRecord(output.diffusePng) },
      qa,
      installed: previous?.installed ?? null,
      sizedForGame: measuredDonor(h.archetype) !== null
    }
    return (await store.save(stored, { lods, diffusePng: output.diffusePng })) ? stored.project : null
  }

  /** Ends the checks: the creation as it stands is ready, and busy lets go. */
  async function finish(s: Session, looksRight: boolean | null): Promise<Studio3dCreateResult> {
    // Busy and the session stay held until the last write is done, so nothing can restart or remake meanwhile.
    s.finishing = true
    if (s.timer !== null) clearTimeout(s.timer)
    try {
      const spent = await spentOn(s.projectId)
      const saved = await store.update(s.projectId, (current) => {
        current.project.status = 'ready'
        current.project.updatedAt = nowIso()
        if (spent !== null) current.project.spentCents = spent
        current.qa = { rounds: current.qa.rounds, looksRight }
        return current
      })
      if (saved === null) return failed(s.projectId, 'error', MESSAGES.notSaved)
      return { status: 'ready', project: saved.project }
    } catch {
      return failed(s.projectId, 'error', MESSAGES.notSaved)
    } finally {
      endSession(s)
    }
  }

  function endSession(s: Session): void {
    if (s.ended) return
    s.ended = true
    if (s.timer !== null) clearTimeout(s.timer)
    s.release()
    if (session === s) session = null
  }

  function startWaiting(s: Session): void {
    if (s.timer !== null) clearTimeout(s.timer)
    s.timer = setTimeout(() => {
      // No contact sheet came back: keep what was built, and let busy go.
      void oneAtATime(lock, () => (s.finishing ? Promise.resolve(null) : finish(s, null))).catch(() => endSession(s))
    }, qaWaitMs)
    ;(s.timer as { unref?: () => void }).unref?.()
  }

  return {
    async preview(req) {
      const archetype = req?.archetype
      const notReady: Studio3dCreatePreview = { id: '', projectId: '', text: '', sendsToClaude: false, eligibility: { kind: 'not-ready' }, estimatedMaxCents: 0 }
      if (!isDescribeArchetype(archetype)) return notReady
      const template = DESCRIBE_TEMPLATES[archetype]
      const raw = truncateCodePoints(typeof req.prompt === 'string' ? req.prompt : '', RAW_PROMPT_CHARS_AT_MOST)
      const userNames = userNamesOf(ctx)
      const request = boundMakerRequest(redactMakerText(raw, ctx.redact, userNames))
      if (request.trim() === '' || hasPrivacyLeak(request, userNames)) return notReady

      let projectId: string
      let existing = false
      if (typeof req.projectId === 'string' && req.projectId !== '') {
        if (!STUDIO3D_PROJECT_ID.test(req.projectId)) return notReady
        const got = await store.get(req.projectId)
        if (!got.ok || got.stored === null || got.stored.archetype !== archetype) return notReady
        projectId = req.projectId
        existing = true
      } else {
        projectId = `s3-${ctx.newId()}`
        if (!STUDIO3D_PROJECT_ID.test(projectId)) return notReady
      }

      const provider = await resolveProvider(req)
      const isSubscription = provider === 'chatgpt'
      const userText = buildDescribeUserPrompt(template, request)
      const firstCallCents = isSubscription
        ? 0
        : estimateMaxCostCents(MAKER_DEFAULT_MODEL, charsOf(system, [userText]), DESCRIBE_SCRIPT_TOKENS_AT_MOST)
      const eligible = await eligibility(projectId, firstCallCents, provider)

      const at = now()
      for (const [id, item] of held) if (at - item.at > PREVIEW_LIFE_MS) held.delete(id)
      while (held.size >= PREVIEWS_AT_MOST) held.delete(held.keys().next().value!)
      const id = `s3d-${ctx.newId()}`
      held.set(id, { at, projectId, existing, archetype, title: cleanTitle(req.title, request, template), request, provider })
      return {
        id,
        projectId,
        text: request,
        sendsToClaude: true,
        provider,
        isSubscription,
        eligibility: eligible,
        estimatedMaxCents: isSubscription ? 0 : wholeEstimate(template, request)
      }
    },

    async create(previewId) {
      const h = held.get(previewId)
      held.delete(previewId)
      if (h === undefined || now() - h.at > PREVIEW_LIFE_MS) return { status: 'not-ready' }
      if (session !== null || running !== null) return failed(h.projectId, 'error', MESSAGES.busy)
      running = h.projectId
      runningJob = previewId
      stopAsked = false
      try {
        const off = await sandbox()
        if (off !== null) {
          return off.kind === 'sandbox-off'
            ? failed(h.projectId, 'sandbox-unavailable', MESSAGES.sandboxOff)
            : failed(h.projectId, 'error', 'Set up the 3D tools first: open More ways to make things and choose Install.')
        }
        if (h.provider === 'chatgpt') {
          if (!(await planReady())) {
            return { status: 'ask-tyler', projectId: h.projectId, why: 'no-key', message: PLAN_NOT_READY_MESSAGE }
          }
        } else {
          const key = await keyAsk()
          if (key !== null) return askTyler(h.projectId, key)
        }
        if ((await gameEligibility(ctx)).kind === 'game-running') return failed(h.projectId, 'game-running', SAVE_AND_CLOSE)
        if (h.existing) {
          const got = await store.get(h.projectId)
          if (!got.ok || got.stored === null || got.stored.archetype !== h.archetype) return failed(h.projectId, 'error', MESSAGES.notSaved)
        }
        const template = DESCRIBE_TEMPLATES[h.archetype]
        const made = await scriptAndBuild(
          { projectId: h.projectId, template, request: h.request, scriptCalls: 0, provider: h.provider },
          buildDescribeUserPrompt(template, h.request),
          true
        )
        if (!made.ok) return made.result
        // ChatGPT subscription via @siwc/local is text-only, so finish directly once Blender builds the object.
        if (h.provider === 'chatgpt') {
          const readyProject = await saveBuild(h.projectId, h, made.script, made.output, 'ready', { rounds: 0, looksRight: null })
          if (readyProject === null) return failed(h.projectId, 'error', MESSAGES.notSaved)
          return { status: 'ready', project: readyProject }
        }
        const project = await saveBuild(h.projectId, h, made.script, made.output, 'building', { rounds: 0, looksRight: null })
        if (project === null) return failed(h.projectId, 'error', MESSAGES.notSaved)
        // Held from here to the last round, so an update cannot restart the app between rounds.
        const release = ctx.holdBusy?.() ?? ((): void => undefined)
        const s: Session = {
          jobId: previewId,
          projectId: h.projectId,
          template,
          request: h.request,
          provider: h.provider,
          script: made.script,
          nextRound: 1,
          scriptCalls: made.calls,
          release,
          timer: null,
          finishing: false,
          ended: false
        }
        session = s
        if (stopped()) return await finish(s, null) // stopped while saving: keep it, no look-over
        startWaiting(s)
        return { status: 'needs-qa', jobId: s.jobId, projectId: s.projectId, round: 1 }
      } finally {
        running = null
        runningJob = null
        stopAsked = false
      }
    },

    qaSheet: (req) =>
      oneAtATime(lock, async (): Promise<Studio3dCreateResult> => {
        const s = session
        if (s === null || s.finishing || req === undefined || req.jobId !== s.jobId || req.round !== s.nextRound) return { status: 'not-ready' }
        // Only pixels go on: the renderer's PNG is decoded, checked for its fixed size, and encoded again here.
        // A picture that fails this ends the check (nothing is sent or spent) and keeps the build as it is.
        let sheet: Uint8Array
        try {
          if (!(req.png instanceof Uint8Array) || req.png.length === 0 || req.png.length > QA_PNG_BYTES_AT_MOST) throw new Error('size')
          const image = decodePng(req.png)
          if (image.width !== QA_SHEET_WIDTH || image.height !== QA_SHEET_HEIGHT) throw new Error('shape')
          sheet = encodePng(image)
          if (sheet.length > MAKER_IMAGE_BYTES_AT_MOST) throw new Error('too big to send')
        } catch {
          return await finish(s, null)
        }
        if (s.timer !== null) clearTimeout(s.timer)
        const round = s.nextRound
        running = s.projectId
        runningJob = s.jobId
        stopAsked = false
        try {
          await store.update(s.projectId, (current) => {
            current.qa = { rounds: round, looksRight: null }
            return current
          })
          const text = buildQaUserText(s.template, s.request, round)
          const image: MakerImageBlock = { type: 'image', mediaType: 'image/png', data: sheet, width: QA_SHEET_WIDTH, height: QA_SHEET_HEIGHT }
          const message: MakerVisionMessage = {
            model: MAKER_DEFAULT_MODEL,
            system: qaSystem,
            messages: [{ role: 'user', content: [image, text] }],
            maxTokens: DESCRIBE_QA_TOKENS_AT_MOST,
            effort: 'low'
          }
          const sent = await paid(
            s.projectId,
            { promptChars: charsOf(qaSystem, [text]), maxOutputTokens: DESCRIBE_QA_TOKENS_AT_MOST, images: [{ width: QA_SHEET_WIDTH, height: QA_SHEET_HEIGHT }] },
            () => ctx.keyStore.generateVision(message)
          )
          // A check that could not run keeps what was built: it is ready as it is.
          if (!sent.ok || stopped()) return await finish(s, null)
          const verdict: QaVerdict | null = parseQaVerdict(sent.value)
          if (verdict === null || verdict.looksRight || round >= QA_ROUNDS_AT_MOST) return await finish(s, verdict?.looksRight ?? null)

          // Round 1 found problems: one change, then the second (last) check.
          const revised = await scriptAndBuild(s, buildDescribeRevisePrompt(s.template, s.request, s.script, verdict), false)
          s.scriptCalls = revised.calls
          if (!revised.ok) return await finish(s, false) // the first build stays: still hers
          const h = await store.get(s.projectId)
          if (!h.ok || h.stored === null) return await finish(s, false)
          const keep = { title: h.stored.project.title, request: s.request, archetype: s.template.archetype }
          const project = await saveBuild(s.projectId, keep, revised.script, revised.output, 'building', { rounds: round, looksRight: false })
          if (project === null) return await finish(s, false)
          s.script = revised.script
          s.nextRound = 2
          if (stopped()) return await finish(s, null)
          startWaiting(s)
          return { status: 'needs-qa', jobId: s.jobId, projectId: s.projectId, round: 2 }
        } catch {
          return await finish(s, null)
        } finally {
          running = null
          runningJob = null
          stopAsked = false
        }
      }),

    async cancel(jobId) {
      if (typeof jobId !== 'string' || jobId === '') return { status: 'nothing-running' }
      const matchedRunning = runningJob === jobId
      if (matchedRunning) {
        // Seen after the current wait: no further paid call, build or round starts.
        stopAsked = true
        deps.cancelPipeline()
      }
      const s = session
      if (s !== null && !s.ended && jobId === s.jobId) {
        // Stop checking: keep what was built, and let busy go (after any round still finishing).
        await oneAtATime(lock, () => (s.finishing ? Promise.resolve(null) : finish(s, null)))
        return { status: 'cancelled' }
      }
      return matchedRunning ? { status: 'cancelled' } : { status: 'nothing-running' }
    },

    isActive: (projectId) => running === projectId || (session !== null && !session.ended && session.projectId === projectId)
  }
}

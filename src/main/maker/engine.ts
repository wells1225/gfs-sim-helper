// The Mod Maker's build and fix flow. She sees a preview of exactly what will be sent, and the build sends only a
// preview main kept, by its id, so the renderer can never change the text. Every paid call is reserved against
// the budget before it is made and settled once after, billed unless the call surely never reached Anthropic.
import { randomBytes } from 'node:crypto'
import type {
  AssistProvider,
  MakerAskTylerReason,
  MakerBudgetSummary,
  MakerBuildFailure,
  MakerBuildPreview,
  MakerBuildResult,
  MakerEligibility,
  MakerFixPreview,
  MakerModFileSpec,
  MakerProject
} from '../../shared/model.ts'
import { planState, type PlanSource } from '../assist/plan.ts'
import { generateWithPlan } from '../assist/plan-generate.ts'
import type { AppContext, MakerMessage, MakerReply } from '../ports.ts'
import { truncateCodePoints } from '../requests/names.ts'
import {
  MAKER_PER_MOD_CAP_CENTS,
  estimateMaxCostCents,
  readBudgetSummary,
  reserveBudget,
  settleBudget,
  type BudgetDeps,
  type BudgetReservation,
  type MakerAllowedModel
} from './budget.ts'
import { classifyMakerPrompt } from './classify.ts'
import { findRelevantExceptionLog } from './logs.ts'
import { packTs4Script, packTuningPackage, type SimDataReport } from './pack.ts'
import {
  boundMakerRequest,
  buildMakerFixSystemPrompt,
  buildMakerFixUserPrompt,
  buildMakerSystemPrompt,
  buildMakerUserPrompt,
  hasPrivacyLeak,
  parseMakerModelResponse,
  redactLogLabel,
  redactMakerText,
  type MakerModPayload
} from './prompt.ts'
import { installManifestKey, readHistory, reconcileProjectInstall } from './install.ts'
import { oneAtATime } from '../safety/lock.ts'
import { gatherGameFacts, resolveSimsFolder, userNamesOf } from './sims.ts'
import { MAKER_PROJECT_ID, draftPromptKeyOf, withProjectLock, type MakerArtifact, type MakerStore, type StoredMakerProject } from './store.ts'

export { MAKER_PROJECT_ID } from './store.ts'

export const MAKER_DEFAULT_MODEL: MakerAllowedModel = 'claude-sonnet-5-5'
export const MAKER_MAX_OUTPUT_TOKENS = 8_192
const PREVIEWS_KEPT = 32
const DRAFT_TITLE_CHARS = 60
const RAW_PROMPT_CHARS_AT_MOST = 20_000
const MINTED_KEPT = 64
const UNKNOWN_DRAFT = 'Unknown or completed mod draft'
const CANNOT_READ = 'Sims Helper cannot read its list of made mods. Ask Tyler.'
const CANNOT_SAVE = 'Sims Helper cannot save its list of made mods, so nothing was sent. Ask Tyler.'
const ID_ALPHABET = 'abcdefghijklmnopqrstuvwxyz0123456789'

type KeyOrBudgetReason = Exclude<MakerAskTylerReason, 'needs-3d-or-cas' | 'use-3d-creator'>
type AskTyler = Extract<MakerEligibility, { kind: 'ask-tyler' }>

const ASK_TYLER_MESSAGES: Readonly<Record<KeyOrBudgetReason, string>> = {
  'monthly-cap-reached': "This month's mod-making budget is used up. You can send this idea to Tyler instead.",
  'per-mod-cap-reached': 'This mod has used all the building money one mod may use. You can send it to Tyler instead.',
  'no-key': 'Tyler has not set up mod making on this PC yet. You can send this idea to Tyler instead.',
  'encryption-unavailable': 'This PC cannot keep the mod-making key safe right now. You can send this idea to Tyler instead.'
}

const FAILURE_DETAILS: Readonly<Record<MakerBuildFailure, string>> = {
  'safety-blocked': 'The mod Claude wrote did something Sims Helper does not allow, so it was not built.',
  'invalid-output': 'Claude did not send back a mod Sims Helper could read.',
  'cut-off': 'The mod was too big to finish in one go.',
  'key-rejected': 'The mod-making key no longer works. Ask Tyler to check it.',
  declined: 'Claude would not make this mod.',
  offline: 'Sims Helper could not reach Claude. Check the internet connection and try again.',
  'limit-reached': 'The mod-making account has reached its limit. Ask Tyler.',
  'budget-damaged': 'Sims Helper cannot read its budget file, so it will not spend anything. Ask Tyler.',
  error: 'Something went wrong while making the mod. Try again later.'
}

const EXPIRED = 'Preview expired. Preview your mod idea again before building.'

interface BuildPreviewHeld {
  projectId: string
  /** Her redacted request as bounded for sending: what is classified, keyed, saved and sent. */
  request: string
  system: string
  userText: string
  provider: AssistProvider
  eligibility: MakerEligibility
}

interface FixPreviewHeld {
  projectId: string
  version: number
  system: string
  userText: string
  provider: AssistProvider
  /** What was in Mods when she saw the preview: the fix is sent only while it still is. */
  canonicalSimsFolder: string
  activeVersion: number | null
  activeManifestKey: string
}

export interface MakerEngine {
  preview(req: unknown): Promise<MakerBuildPreview>
  build(req: unknown): Promise<MakerBuildResult>
  fixPreview(req: unknown): Promise<MakerFixPreview | null>
  fix(req: unknown): Promise<MakerBuildResult>
}

function pad2(n: number): string {
  return String(n).padStart(2, '0')
}

function randomBase36(length: number): string {
  let out = ''
  while (out.length < length) {
    for (const byte of randomBytes(length * 2)) {
      if (byte < 252) {
        out += ID_ALPHABET[byte % 36]! // 252 = 36 * 7: no character is likelier than another
        if (out.length === length) break
      }
    }
  }
  return out
}

/** m-<yyyymmdd>-<hhmmss>-<4 random a-z0-9>, in UTC. */
export function newMakerProjectId(now: Date): string {
  const date = `${now.getUTCFullYear()}${pad2(now.getUTCMonth() + 1)}${pad2(now.getUTCDate())}`
  const time = `${pad2(now.getUTCHours())}${pad2(now.getUTCMinutes())}${pad2(now.getUTCSeconds())}`
  return `m-${date}-${time}-${randomBase36(4)}`
}

function field(req: unknown, name: string): string | undefined {
  if (typeof req !== 'object' || req === null) return undefined
  const value = (req as Record<string, unknown>)[name]
  return typeof value === 'string' ? value : undefined
}

/** A bounded map that forgets its oldest entry first; `take` removes, so an id is good for one send. */
class Held<T> {
  private readonly map = new Map<string, T>()
  put(id: string, value: T): void {
    this.map.set(id, value)
    while (this.map.size > PREVIEWS_KEPT) this.map.delete(this.map.keys().next().value!)
  }
  take(id: string | undefined): T | null {
    if (id === undefined || !this.map.has(id)) return null
    const value = this.map.get(id)!
    this.map.delete(id)
    return value
  }
}

function askTyler(why: KeyOrBudgetReason): AskTyler {
  return { kind: 'ask-tyler', why, message: ASK_TYLER_MESSAGES[why] }
}

/** The settle the budget gets for a reply: only a call that surely never reached Anthropic is free. */
function draftTitleOf(request: string): string {
  const firstLine = request.trim().split('\n')[0]!.trim()
  return firstLine === '' ? 'New mod' : truncateCodePoints(firstLine, DRAFT_TITLE_CHARS)
}

function settleOutcome(reply: MakerReply): { billed: false } | { billed: true; usage?: MakerReply['usage'] } {
  if (reply.status === 'failed' && (reply.why === 'no-key' || reply.why === 'key-rejected')) return { billed: false }
  return reply.usage === undefined ? { billed: true } : { billed: true, usage: reply.usage }
}

export function createMakerEngine(ctx: AppContext, store: MakerStore, plan?: PlanSource): MakerEngine {
  const budgetDeps: BudgetDeps = { gate: ctx.gate, paths: ctx.paths, clock: ctx.clock }
  const buildPreviews = new Held<BuildPreviewHeld>()
  const fixPreviews = new Held<FixPreviewHeld>()
  const minted = new Map<string, string>() // draft ids main gave a preview this session, not built yet: id -> draft key

  const now = (): string => ctx.clock.now().toISOString()
  const budgetNow = async (): Promise<MakerBudgetSummary> => (await readBudgetSummary(budgetDeps)).summary

  async function resolveProvider(req: unknown): Promise<AssistProvider> {
    const asked = field(req, 'provider')
    if (asked === 'chatgpt' || asked === 'claude') return asked
    if (plan && (await planState(await plan)) === 'ready') return 'chatgpt'
    return 'claude'
  }

  async function planEligibility(): Promise<AskTyler | null> {
    if (plan && (await planState(await plan)) === 'ready') return null
    return {
      kind: 'ask-tyler',
      why: 'no-key',
      message: 'Sign in with ChatGPT in AI helpers, add a Claude API key, or send this idea to Tyler instead.'
    }
  }

  async function keyEligibility(): Promise<AskTyler | null> {
    const status = await ctx.keyStore.status().catch(() => 'not-set' as const)
    if (status === 'not-set') return askTyler('no-key')
    if (status === 'encryption-unavailable') return askTyler('encryption-unavailable')
    return null
  }

  async function eligibilityFor(
    projectId: string,
    estimatedMaxCents: number,
    provider: AssistProvider
  ): Promise<MakerEligibility> {
    if (provider === 'chatgpt') {
      const blocked = await planEligibility()
      return blocked ?? { kind: 'ok' }
    }
    const key = await keyEligibility()
    if (key !== null) return key
    const { summary, projectSpentCents } = await readBudgetSummary(budgetDeps, projectId)
    if (summary.damaged) return { kind: 'ok' } // the build answers 'budget-damaged' and spends nothing
    if (summary.monthlyCapReached || summary.monthlySpentCents + estimatedMaxCents > summary.monthlyCapCents) {
      return askTyler('monthly-cap-reached')
    }
    if (projectSpentCents + estimatedMaxCents > summary.perModCapCents) return askTyler('per-mod-cap-reached')
    return { kind: 'ok' }
  }

  async function spentOn(projectId: string): Promise<{ spentCents: number; perModCapReached: boolean } | null> {
    const { summary, projectSpentCents } = await readBudgetSummary(budgetDeps, projectId)
    if (summary.damaged) return null
    return { spentCents: projectSpentCents, perModCapReached: projectSpentCents >= MAKER_PER_MOD_CAP_CENTS }
  }

  function draftOf(projectId: string, request: string): StoredMakerProject {
    const at = now()
    const project: MakerProject = {
      id: projectId,
      createdAt: at,
      updatedAt: at,
      title: draftTitleOf(request),
      prompt: request,
      summary: '',
      kind: 'script',
      version: 0,
      status: 'draft',
      hasScript: false,
      spentCents: 0,
      perModCapReached: false,
      installedFolder: null,
      installedGroupId: null,
      lastEntryId: null,
      files: [],
      lastError: null
    }
    return {
      project,
      slug: '',
      draftPromptKey: draftPromptKeyOf(request),
      payload: null,
      versionPayloads: {},
      versionFiles: {},
      artifactVersion: null,
      installedVersion: null,
      installedSimsFolder: null,
      installedFiles: [],
      installedFileSpecs: []
    }
  }

  /** Records a failure on the project without touching what it has built or installed. */
  async function recordFailure(projectId: string, draft: StoredMakerProject | null, detail: string): Promise<void> {
    const spent = await spentOn(projectId)
    await store.update(projectId, (current) => {
      const next = current ?? draft
      if (next === null) return null
      if (next.payload === null) next.project.status = 'failed'
      next.project.lastError = detail
      next.project.updatedAt = now()
      if (spent !== null) {
        next.project.spentCents = spent.spentCents
        next.project.perModCapReached = spent.perModCapReached
      }
      return next
    })
  }

  /** Summarizes any skipped or dropped companion SimData entries for the store and player summary. */
  function simDataNotice(report: SimDataReport | null): { warnings: string[]; summaryNote: string | null } {
    if (report === null || (report.skipped.length === 0 && report.dropped.length === 0)) {
      return { warnings: [], summaryNote: null }
    }
    const warnings: string[] = []
    for (const item of report.skipped) {
      if (warnings.length >= 128) break
      warnings.push(truncateCodePoints(`skipped ${item.path}: ${item.reason}`, 500))
    }
    for (const item of report.dropped) {
      if (warnings.length >= 128) break
      warnings.push(truncateCodePoints(`dropped ${item.path} (${item.column}): ${item.reason}`, 500))
    }
    const parts: string[] = []
    if (report.dropped.length > 0) {
      parts.push(`${report.dropped.length} ${report.dropped.length === 1 ? 'setting' : 'settings'} left out`)
    }
    if (report.skipped.length > 0) {
      parts.push(`${report.skipped.length} ${report.skipped.length === 1 ? 'file' : 'files'} without SimData`)
    }
    const summaryNote = `Note: Some settings could not be included in the package (${parts.join(', ')}), so parts of this mod may not work as described.`
    return { warnings, summaryNote }
  }

  function summaryWithNotice(baseSummary: string, note: string | null): string {
    if (note === null) return baseSummary
    const combined = baseSummary.trim() === '' ? note : `${baseSummary}\n\n${note}`
    return combined.length <= 10_000 ? combined : truncateCodePoints(combined, 5_000)
  }

  /** Packs the payload into its .ts4script and .package; each one passes the safety check inside the packer first. */
  function packPayload(
    payload: MakerModPayload
  ):
    | { ok: true; artifacts: MakerArtifact[]; files: MakerModFileSpec[]; simData: SimDataReport | null }
    | { ok: false; why: MakerBuildFailure; detail: string } {
    const artifacts: MakerArtifact[] = []
    const files: MakerModFileSpec[] = []
    let simData: SimDataReport | null = null
    if (payload.pythonFiles.length > 0) {
      const packed = packTs4Script(payload.pythonFiles)
      if (!packed.ok) return { ok: false, why: packed.why === 'safety-blocked' ? 'safety-blocked' : 'error', detail: packed.detail }
      const name = `sims_helper_${payload.slug}.ts4script`
      artifacts.push({ name, bytes: packed.bytes })
      files.push({ name, kind: 'ts4script', bytes: packed.bytes.byteLength, sha256: packed.sha256 })
    }
    if (payload.tuningFiles.length > 0 || payload.stblStrings.length > 0) {
      const packed = packTuningPackage({
        tuningFiles: payload.tuningFiles,
        stblStrings: payload.stblStrings,
        stblName: `sims_helper_${payload.slug}_stbl`
      })
      if (!packed.ok) return { ok: false, why: packed.why === 'safety-blocked' ? 'safety-blocked' : 'error', detail: packed.detail }
      const name = `sims_helper_${payload.slug}.package`
      artifacts.push({ name, bytes: packed.bytes })
      files.push({ name, kind: 'package', bytes: packed.bytes.byteLength, sha256: packed.sha256 })
      simData = packed.simData ?? null
    }
    if (artifacts.length === 0) return { ok: false, why: 'invalid-output', detail: 'the mod has no files' }
    return { ok: true, artifacts, files, simData }
  }

  type Sent =
    | { kind: 'payload'; payload: MakerModPayload; budget: MakerBudgetSummary }
    | { kind: 'answer'; result: MakerBuildResult; detail: string | null }

  type Reserved = { kind: 'reserved'; message: MakerMessage; reservation: BudgetReservation }

  /** Calls the connected ChatGPT subscription without reserving or deducting Claude API budget. */
  async function callPlan(projectId: string, system: string, userText: string): Promise<Sent> {
    const budget = await budgetNow()
    const reply = await generateWithPlan(await plan, { system, user: userText })
    if (reply.status === 'failed') {
      if (reply.why === 'plan-access') {
        const detail = 'Your ChatGPT session needs to be reconnected in AI helpers.'
        return { kind: 'answer', result: { status: 'failed', projectId, why: 'key-rejected', detail, budget }, detail }
      }
      if (reply.why === 'limit-reached') {
        const detail = 'Your ChatGPT plan reached its usage limit for now. Check ChatGPT usage or try again later.'
        return { kind: 'answer', result: { status: 'failed', projectId, why: 'limit-reached', detail, budget }, detail }
      }
      if (reply.why === 'offline') {
        const detail = 'Sims Helper could not reach ChatGPT. Check your internet connection and try again.'
        return { kind: 'answer', result: { status: 'failed', projectId, why: 'offline', detail, budget }, detail }
      }
      const detail = 'Something went wrong while making the mod with ChatGPT. Try again later.'
      return { kind: 'answer', result: { status: 'failed', projectId, why: 'error', detail, budget }, detail }
    }
    const parsed = parseMakerModelResponse(reply.text)
    if (!parsed.ok) {
      const detail = `ChatGPT did not send back a mod Sims Helper could read. (${parsed.detail})`
      return { kind: 'answer', result: { status: 'failed', projectId, why: 'invalid-output', detail, budget }, detail }
    }
    return { kind: 'payload', payload: parsed.payload, budget }
  }

  /** The first half of a paid call: the key check and the reservation. Nothing is sent yet. */
  async function reserve(projectId: string, system: string, userText: string): Promise<Reserved | Extract<Sent, { kind: 'answer' }>> {
    const key = await keyEligibility()
    if (key !== null) {
      return { kind: 'answer', result: { status: 'ask-tyler', projectId, why: key.why, message: key.message, budget: await budgetNow() }, detail: null }
    }
    const message: MakerMessage = {
      model: MAKER_DEFAULT_MODEL,
      system,
      messages: [{ role: 'user', content: userText }],
      maxTokens: MAKER_MAX_OUTPUT_TOKENS,
      effort: 'medium'
    }
    const promptChars = message.system.length + message.messages.reduce((sum, turn) => sum + turn.content.length, 0)
    const reserved = await reserveBudget(budgetDeps, {
      projectId,
      model: MAKER_DEFAULT_MODEL,
      promptChars,
      maxOutputTokens: MAKER_MAX_OUTPUT_TOKENS
    })
    if (!reserved.ok) {
      if (reserved.why === 'monthly-cap-reached' || reserved.why === 'per-mod-cap-reached') {
        const ask = askTyler(reserved.why)
        return { kind: 'answer', result: { status: 'ask-tyler', projectId, why: ask.why, message: ask.message, budget: reserved.summary }, detail: null }
      }
      const why: MakerBuildFailure = reserved.why === 'budget-damaged' ? 'budget-damaged' : 'error'
      return { kind: 'answer', result: { status: 'failed', projectId, why, detail: FAILURE_DETAILS[why], budget: reserved.summary }, detail: null }
    }
    return { kind: 'reserved', message, reservation: reserved.reservation }
  }

  /** The second half: the call, one settle, and reading the reply. */
  async function call(projectId: string, { message, reservation }: Reserved): Promise<Sent> {
    let reply: MakerReply
    try {
      reply = await ctx.keyStore.generate(message)
    } catch {
      reply = { status: 'failed', why: 'error' } // a throw may have come after the request went out: billed
    }
    const budget = await settleBudget(budgetDeps, reservation, settleOutcome(reply))

    if (reply.status === 'failed') {
      if (reply.why === 'no-key') {
        const ask = askTyler('no-key')
        return { kind: 'answer', result: { status: 'ask-tyler', projectId, why: ask.why, message: ask.message, budget }, detail: null }
      }
      if (reply.why === 'limit-reached') {
        // The account itself is out of money this month: billed as a call, and the idea goes to Tyler.
        const ask = askTyler('monthly-cap-reached')
        return { kind: 'answer', result: { status: 'ask-tyler', projectId, why: ask.why, message: ask.message, budget }, detail: ask.message }
      }
      const why: MakerBuildFailure = reply.why
      return { kind: 'answer', result: { status: 'failed', projectId, why, detail: FAILURE_DETAILS[why], budget }, detail: FAILURE_DETAILS[why] }
    }
    const parsed = parseMakerModelResponse(reply.text)
    if (!parsed.ok) {
      const detail = `${FAILURE_DETAILS['invalid-output']} (${parsed.detail})`
      return { kind: 'answer', result: { status: 'failed', projectId, why: 'invalid-output', detail, budget }, detail }
    }
    return { kind: 'payload', payload: parsed.payload, budget }
  }

  /** Mods holds now what it held when the fix was previewed, read from the disk and a History read whole. */
  async function sameInstallAsPreview(stored: StoredMakerProject, held: FixPreviewHeld): Promise<boolean> {
    const simsFolderPath = await resolveSimsFolder(ctx)
    if (!simsFolderPath) return false
    const journal = await readHistory(ctx)
    if (journal === null) return false
    const install = await reconcileProjectInstall(simsFolderPath, journal, stored)
    return (
      install.ok &&
      install.canonicalSims === held.canonicalSimsFolder &&
      install.activeVersion === held.activeVersion &&
      installManifestKey(install) === held.activeManifestKey
    )
  }

  return {
    async preview(req) {
      const rawPrompt = truncateCodePoints(field(req, 'prompt') ?? '', RAW_PROMPT_CHARS_AT_MOST)
      const askedId = field(req, 'projectId')
      const userNames = userNamesOf(ctx)
      // One bounded request, so what she sees, what is sent, its draft key and the saved prompt never differ.
      const request = boundMakerRequest(redactMakerText(rawPrompt, ctx.redact, userNames))
      const key = draftPromptKeyOf(request)

      // A retry of a build that never finished keeps its id, so it stays under the same per-mod cap: the id she
      // sends back, or the unfinished draft of the same idea. Only an id main made is kept: one that is unknown,
      // or already has a built mod, is refused, so a made-up id can never start a fresh cap.
      const listed = await store.list()
      const storedOf = (id: string): StoredMakerProject | undefined =>
        listed.ok ? listed.projects.find((one) => one.project.id === id) : undefined
      const isOpenDraft = (id: string): boolean => {
        const stored = storedOf(id)
        return stored === undefined ? minted.has(id) : stored.payload === null
      }
      let projectId: string
      if (askedId !== undefined) {
        if (!MAKER_PROJECT_ID.test(askedId) || !isOpenDraft(askedId)) throw new Error(UNKNOWN_DRAFT)
        projectId = askedId
      } else {
        const draft = listed.ok
          ? listed.projects
              .filter((one) => one.payload === null && one.draftPromptKey === key)
              .sort((a, b) => (a.project.updatedAt < b.project.updatedAt ? 1 : a.project.updatedAt > b.project.updatedAt ? -1 : 0))[0]
          : undefined
        const mintedSame = [...minted].reverse().find(([id, mintedKey]) => mintedKey === key && isOpenDraft(id))?.[0]
        projectId = draft?.project.id ?? mintedSame ?? newMakerProjectId(ctx.clock.now())
      }
      if (storedOf(projectId) === undefined) {
        minted.delete(projectId)
        minted.set(projectId, key)
        while (minted.size > MINTED_KEPT) minted.delete(minted.keys().next().value!)
      }

      const provider = await resolveProvider(req)
      const isSubscription = provider === 'chatgpt'
      const game = await gatherGameFacts(ctx)
      const system = buildMakerSystemPrompt()
      const userText = buildMakerUserPrompt({ redactedPrompt: request, gameVersion: game.version, packs: game.packs })
      const estimatedMaxCents = isSubscription
        ? 0
        : estimateMaxCostCents(MAKER_DEFAULT_MODEL, system.length + userText.length, MAKER_MAX_OUTPUT_TOKENS)

      const classified = classifyMakerPrompt(request)
      const eligibility: MakerEligibility = classified.supported
        ? await eligibilityFor(projectId, estimatedMaxCents, provider)
        : { kind: 'ask-tyler', why: classified.why, message: classified.message }

      const id = ctx.newId()
      buildPreviews.put(id, { projectId, request, system, userText, provider, eligibility })
      return { id, projectId, text: userText, provider, isSubscription, eligibility, estimatedMaxCents }
    },

    async build(req) {
      const held = buildPreviews.take(field(req, 'previewId'))
      if (held === null) return { status: 'failed', projectId: null, why: 'error', detail: EXPIRED, budget: await budgetNow() }
      const { projectId } = held
      if (held.request.trim() === '') {
        return { status: 'failed', projectId, why: 'error', detail: 'Describe what you want the mod to do first.', budget: await budgetNow() }
      }
      if (held.eligibility.kind === 'ask-tyler' && (held.eligibility.why === 'needs-3d-or-cas' || held.eligibility.why === 'use-3d-creator')) {
        return { status: 'ask-tyler', projectId, why: held.eligibility.why, message: held.eligibility.message, budget: await budgetNow() }
      }

      // One build, fix or install of a project at a time: a second build of the same draft waits, then sees the
      // mod the first one built and is refused before anything is reserved.
      return await withProjectLock(ctx.paths.stateDir, projectId, async (): Promise<MakerBuildResult> => {
        const got = await store.get(projectId)
        if (!got.ok) return { status: 'failed', projectId, why: 'error', detail: CANNOT_READ, budget: await budgetNow() }
        if (got.stored !== null && got.stored.payload !== null) {
          return { status: 'failed', projectId, why: 'error', detail: EXPIRED, budget: await budgetNow() }
        }
        const authBlocked = held.provider === 'chatgpt' ? await planEligibility() : await keyEligibility()
        if (authBlocked !== null) {
          return { status: 'ask-tyler', projectId, why: authBlocked.why, message: authBlocked.message, budget: await budgetNow() }
        }
        // The draft, with the words this build sends, is saved before a cent is reserved: after a crash, the same
        // idea finds it again, and nothing is spent on a build that could not be saved.
        const persisted = await store.update(projectId, (current) => {
          if (current !== null && current.payload !== null) return null
          const next = current ?? draftOf(projectId, held.request)
          next.project.title = draftTitleOf(held.request)
          next.project.prompt = held.request
          next.project.updatedAt = now()
          next.draftPromptKey = draftPromptKeyOf(held.request)
          return next
        })
        if (!persisted.ok) return { status: 'failed', projectId, why: 'error', detail: CANNOT_SAVE, budget: await budgetNow() }
        const draft = persisted.stored

        let sent: Sent
        if (held.provider === 'chatgpt') {
          sent = await callPlan(projectId, held.system, held.userText)
        } else {
          const reserved = await reserve(projectId, held.system, held.userText)
          sent = reserved.kind === 'answer' ? reserved : await call(projectId, reserved)
        }
        if (sent.kind === 'answer') {
          if (sent.detail !== null) await recordFailure(projectId, draft, sent.detail)
          return sent.result
        }
        const { payload, budget } = sent
        const packed = packPayload(payload)
        if (!packed.ok) {
          await recordFailure(projectId, draft, packed.detail)
          return { status: 'failed', projectId, why: packed.why, detail: packed.detail, budget }
        }
        const written = await store.writeArtifacts(projectId, 1, packed.artifacts)
        if (!written.ok) {
          await recordFailure(projectId, draft, written.detail)
          return { status: 'failed', projectId, why: 'error', detail: FAILURE_DETAILS.error, budget }
        }
        const spent = await spentOn(projectId)
        const notice = simDataNotice(packed.simData)
        const saved = await store.update(projectId, (current) => {
          if (current === null || current.payload !== null) return null
          current.project = {
            ...current.project,
            updatedAt: now(),
            title: payload.title,
            summary: summaryWithNotice(payload.summary, notice.summaryNote),
            kind: payload.kind,
            version: 1,
            status: 'ready',
            hasScript: payload.pythonFiles.length > 0,
            spentCents: spent?.spentCents ?? current.project.spentCents,
            perModCapReached: spent?.perModCapReached ?? current.project.perModCapReached,
            files: packed.files,
            lastError: null
          }
          current.slug = payload.slug
          current.draftPromptKey = null
          current.payload = payload
          current.versionPayloads = { '1': payload }
          current.versionFiles = { '1': packed.files }
          current.artifactVersion = 1
          if (notice.warnings.length > 0) current.simDataWarnings = notice.warnings
          else delete current.simDataWarnings
          return current
        })
        if (!saved.ok) return { status: 'failed', projectId, why: 'error', detail: FAILURE_DETAILS.error, budget }
        minted.delete(projectId)
        return { status: 'ready', project: saved.stored.project, budget }
      })
    },

    async fixPreview(req) {
      const projectId = field(req, 'projectId')
      if (projectId === undefined || !MAKER_PROJECT_ID.test(projectId)) return null
      const logFile = field(req, 'logFile')
      const got = await store.get(projectId)
      if (!got.ok || got.stored === null || got.stored.payload === null) return null
      const stored = got.stored
      const simsFolderPath = await resolveSimsFolder(ctx)
      if (!simsFolderPath) return null

      // The fix patches the version that is in Mods now, which after an Undo may be older than the newest built.
      const journal = await readHistory(ctx)
      if (journal === null) return null
      const install = await reconcileProjectInstall(simsFolderPath, journal, stored)
      if (!install.ok) return null
      // Files of this mod in Mods that are no version it knows: no guess at which one to patch.
      if (install.active.length > 0 && install.activeVersion === null) return null
      const activePayload = (install.activeVersion === null ? undefined : stored.versionPayloads[String(install.activeVersion)]) ?? stored.payload!

      const userNames = userNamesOf(ctx)
      const match = await findRelevantExceptionLog({
        simsFolderPath,
        scanLogs: ctx.session.scan?.logs,
        project: { slug: stored.slug, installedFolder: install.activeFolder ?? stored.project.installedFolder, files: stored.project.files },
        ...(logFile === undefined ? {} : { requestedLogFile: logFile }),
        redact: ctx.redact,
        userNames
      })
      if (match === null) return null

      const safeLogLabel = redactLogLabel(match.logFile, ctx.redact, userNames)
      const game = await gatherGameFacts(ctx)
      const system = buildMakerFixSystemPrompt()
      const userText = buildMakerFixUserPrompt({
        payload: activePayload,
        redactedTraceback: match.redactedTraceback,
        logFile: safeLogLabel,
        gameVersion: game.version,
        redactedPrompt: stored.project.prompt,
        redact: ctx.redact,
        userNames
      })
      // What she sees is exactly what is sent, and nothing private in it is ever kept or sent.
      if (hasPrivacyLeak(userText, userNames)) return null
      const provider = await resolveProvider(req)
      const isSubscription = provider === 'chatgpt'
      const estimatedMaxCents = isSubscription
        ? 0
        : estimateMaxCostCents(MAKER_DEFAULT_MODEL, system.length + userText.length, MAKER_MAX_OUTPUT_TOKENS)
      const eligibility = await eligibilityFor(projectId, estimatedMaxCents, provider)

      const id = ctx.newId()
      fixPreviews.put(id, {
        projectId,
        version: stored.project.version,
        system,
        userText,
        provider,
        canonicalSimsFolder: install.canonicalSims,
        activeVersion: install.activeVersion,
        activeManifestKey: installManifestKey(install)
      })
      return { id, projectId, logFile: safeLogLabel, text: userText, provider, isSubscription, eligibility, estimatedMaxCents }
    },

    async fix(req) {
      const held = fixPreviews.take(field(req, 'previewId'))
      if (held === null) return { status: 'failed', projectId: null, why: 'error', detail: EXPIRED, budget: await budgetNow() }
      const { projectId } = held
      return await withProjectLock(ctx.paths.stateDir, projectId, async (): Promise<MakerBuildResult> => {
        // The last look at the project and at Mods, and the reservation, run as one safety action: an Undo in
        // History or another fix waits until the money is committed for what she saw, or runs first and the
        // preview expires. The lock is let go before the call, so a slow reply never holds up Undo.
        const reserved = await oneAtATime(
          ctx,
          async (): Promise<Reserved | { kind: 'plan-ready' } | Extract<Sent, { kind: 'answer' }>> => {
            const got = await store.get(projectId)
            if (!got.ok) return { kind: 'answer', result: { status: 'failed', projectId, why: 'error', detail: CANNOT_READ, budget: await budgetNow() }, detail: null }
            // A preview of an older version is not sent: the mod in it is not the mod as it is now. Nor is one of a mod
            // that changed in Mods since (an Undo in History, say).
            if (
              got.stored === null ||
              got.stored.payload === null ||
              got.stored.project.version !== held.version ||
              !(await sameInstallAsPreview(got.stored, held))
            ) {
              return { kind: 'answer', result: { status: 'failed', projectId, why: 'error', detail: EXPIRED, budget: await budgetNow() }, detail: null }
            }
            if (held.provider === 'chatgpt') {
              const authBlocked = await planEligibility()
              if (authBlocked !== null) {
                return {
                  kind: 'answer',
                  result: { status: 'ask-tyler', projectId, why: authBlocked.why, message: authBlocked.message, budget: await budgetNow() },
                  detail: null
                }
              }
              return { kind: 'plan-ready' }
            }
            return await reserve(projectId, held.system, held.userText)
          }
        )

        const sent =
          reserved.kind === 'answer'
            ? reserved
            : reserved.kind === 'plan-ready'
              ? await callPlan(projectId, held.system, held.userText)
              : await call(projectId, reserved)
        if (sent.kind === 'answer') {
          if (sent.detail !== null) await recordFailure(projectId, null, sent.detail)
          return sent.result
        }
        const { payload, budget } = sent
        const packed = packPayload(payload)
        if (!packed.ok) {
          await recordFailure(projectId, null, packed.detail)
          return { status: 'failed', projectId, why: packed.why, detail: packed.detail, budget }
        }
        const version = held.version + 1
        const written = await store.writeArtifacts(projectId, version, packed.artifacts)
        if (!written.ok) {
          await recordFailure(projectId, null, written.detail)
          return { status: 'failed', projectId, why: 'error', detail: FAILURE_DETAILS.error, budget }
        }
        const spent = await spentOn(projectId)
        const notice = simDataNotice(packed.simData)
        const saved = await store.update(projectId, (current) => {
          if (current === null || current.project.version !== held.version) return null
          // What is installed stays recorded until the new version is installed over it.
          current.project = {
            ...current.project,
            updatedAt: now(),
            title: payload.title,
            summary: summaryWithNotice(payload.summary, notice.summaryNote),
            kind: payload.kind,
            version,
            status: 'ready',
            hasScript: payload.pythonFiles.length > 0,
            spentCents: spent?.spentCents ?? current.project.spentCents,
            perModCapReached: spent?.perModCapReached ?? current.project.perModCapReached,
            files: packed.files,
            lastError: null
          }
          current.slug = payload.slug
          current.payload = payload
          current.versionPayloads[String(version)] = payload
          current.versionFiles[String(version)] = packed.files
          current.artifactVersion = version
          if (notice.warnings.length > 0) current.simDataWarnings = notice.warnings
          else delete current.simDataWarnings
          return current
        })
        if (!saved.ok || saved.stored.project.version !== version) {
          return { status: 'failed', projectId, why: 'error', detail: FAILURE_DETAILS.error, budget }
        }
        return { status: 'ready', project: saved.stored.project, budget }
      })
    }
  }
}

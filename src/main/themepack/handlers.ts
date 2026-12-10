// Theme Pack IPC handlers (TP-6). Every channel answers a clean not-ready shape while THEMEPACK_READY is false, so
// nothing of a pack reaches her before Gate 3 passes in the live game (plan §1). Only plain-English messages cross to
// the renderer: planner details, build issues and admission denials stay in main.
import type { Handlers } from '../../shared/ipc.ts'
import {
  THEMEPACK_READY,
  type FixOutcome,
  type ThemePackBuildOutcome,
  type ThemePackItem,
  type ThemePackPlanOutcome,
  type ThemePackPreview,
  type ThemePackView
} from '../../shared/model.ts'
import { THEMEPACK_ID_PATTERN } from '../../shared/themepack.ts'
import { readBudgetSummary } from '../maker/budget.ts'
import { readHistory } from '../maker/install.ts'
import { resolveSimsFolder, userNamesOf } from '../maker/sims.ts'
import type { AppContext, MakerMessage, MakerReply } from '../ports.ts'
import { oneAtATime } from '../safety/lock.ts'
import { buildThemePack, type ThemePackObjectSource } from './build.ts'
import { deleteThemePack, installThemePack, reconcileThemePackInstall, type ThemePackInstallOnDisk } from './install.ts'
import { generatePackObjectSources } from './objects/index.ts'
import { createThemePackPlanner, newThemePackId, type ThemePackPlan, type ThemePackPlanner } from './planner/index.ts'
import type { ThemePackObjectSpec } from './planner/types.ts'
import { createThemePackStore, themePackLock, type StoredThemePack, type ThemePackStore } from './store.ts'

export type ThemePackChannel =
  | 'themepack:status'
  | 'themepack:list'
  | 'themepack:preview'
  | 'themepack:plan'
  | 'themepack:cancel'
  | 'themepack:install'
  | 'themepack:delete'
  | 'themepack:build'

export interface ThemePackHandlerOptions {
  enabled?: boolean // defaults to THEMEPACK_READY; tests turn it on
  /** The paid call: the app's key store by default, a fake in tests. */
  callModel?: (message: MakerMessage) => Promise<MakerReply>
  /** Makes a pack's 3D objects from its plan: the app's own kit and picture maker by default, a fake in tests. */
  generateObjects?: (specs: readonly ThemePackObjectSpec[]) => ThemePackObjectSource[]
}

const NOT_STARTED: FixOutcome = { status: 'refused', refusal: { why: 'not-started' } }
const PREVIEWS_AT_MOST = 4
const PREVIEW_LIFE_MS = 15 * 60 * 1000

const NO_KEY = 'Tyler has not set up mod making on this PC yet. You can send this idea to Tyler instead.'
const NOT_SAVED = 'Sims Helper could not save your pack. Try again in a moment.'
const ALREADY_MADE = 'This pack is already made, so it was not planned again. Start a new pack instead.'
const NOT_BUILT = 'Sims Helper could not put this pack together safely, so nothing was made. You can send the idea to Tyler instead.'
const NOT_ALLOWED = 'Part of the pack did something Sims Helper does not allow, so the pack was not made.'
const NO_PLAN = 'Sims Helper could not find the saved plan for this pack. Start a new pack instead.'
const PLAN_CHANGED = 'The saved plan for this pack was changed or damaged, so Sims Helper did not build it. Start a new pack instead.'
const NOT_FINISHED = 'Sims Helper could not make the furniture in this pack. Your plan is still saved, so you can try again.'
const BUILD_ALREADY_MADE = 'This pack is already made. You can add it to your game from the list.'

/** What she reads when a saved draft could not be finished. */
function draftBuildMessage(why: Exclude<ThemePackDraftBuild, { ok: true }>['why']): string {
  switch (why) {
    case 'missing':
      return NO_PLAN
    case 'tampered':
    case 'damaged':
      return PLAN_CHANGED
    case 'already-made':
      return BUILD_ALREADY_MADE
    case 'not-allowed':
      return NOT_ALLOWED
    case 'not-saved':
      return NOT_SAVED
    case 'not-built':
      return NOT_FINISHED
  }
}

interface Pending {
  at: number
  packId: string
  idea: string
}

function notReadyPreview(): ThemePackPreview {
  return {
    id: '',
    packId: '',
    text: '',
    eligibility: { kind: 'not-ready' },
    firstStepMaxCents: 0,
    packCapCents: 0,
    packSpentCents: 0,
    monthlyRemainingCents: 0
  }
}

const packIdOf = (req: unknown): string | null => {
  const raw = typeof req === 'object' && req !== null ? (req as { packId?: unknown }).packId : undefined
  return typeof raw === 'string' && THEMEPACK_ID_PATTERN.test(raw) ? raw : null
}

function itemsOf(stored: StoredThemePack): ThemePackItem[] {
  const { objects, tunings } = stored.manifest
  return [
    ...objects.map((o): ThemePackItem => ({ kind: 'object', template: o.template, isLamp: o.isLamp })),
    // An object's own tuning is part of that object, so it is not listed as a gameplay change of its own.
    ...tunings.filter((t) => t.tuningType !== 'object').map((t): ThemePackItem => ({ kind: 'gameplay', tuningType: t.tuningType }))
  ]
}

/** The pack as she sees it. `onDisk` is what History and the files say is in Mods now, when they could be read. */
function viewOf(stored: StoredThemePack, onDisk: ThemePackInstallOnDisk | null): ThemePackView {
  const { manifest } = stored
  const items = itemsOf(stored)
  const view: ThemePackView = {
    packId: manifest.packId,
    title: manifest.title,
    status: stored.version === 0 ? 'draft' : 'ready',
    objectCount: manifest.objects.length,
    // Gameplay changes only, matching the items she sees: an object's own tuning is counted as that object.
    tuningCount: items.filter((item) => item.kind === 'gameplay').length,
    hasScript: manifest.script !== undefined,
    installedFolder: null,
    lastEntryId: null,
    updatedAt: stored.updatedAt,
    items
  }
  if (stored.version === 0) return view
  if (onDisk === null || !onDisk.ok) {
    // The disk could not be read: the store's own record is the best answer there is.
    if (stored.installed !== null) {
      view.status = 'installed'
      view.installedFolder = stored.installed.folder
      view.lastEntryId = stored.installed.entryId
    }
    return view
  }
  if (onDisk.latestFolder !== null) {
    view.status = 'installed'
    view.installedFolder = onDisk.latestFolder
    view.lastEntryId = onDisk.latestEntryId ?? (stored.installed?.folder === onDisk.latestFolder ? stored.installed.entryId : null)
  } else {
    // An older version still in Mods: ready to add the newest, and still in her game, so it can't be deleted.
    const older = onDisk.active[onDisk.active.length - 1]
    if (older !== undefined) {
      view.installedFolder = older.rel.split('/')[0]!
      view.lastEntryId = older.entryId
    }
  }
  return view
}

export type ThemePackDraftBuild =
  | { ok: true; stored: StoredThemePack; leftOut: number }
  | { ok: false; why: 'missing' | 'tampered' | 'damaged' | 'already-made' | 'not-built' | 'not-allowed' | 'not-saved' }

/**
 * Builds a pack from its saved draft plan once its 3D objects are made: the tunings and script Claude was paid for
 * come from the verified draft, the objects from the caller, and nothing is asked of Claude again. The pack is built,
 * admitted and saved as its first version. Callers hold the pack's lock (themePackLock), as install and delete do.
 */
export async function completeDraftBuild(
  store: ThemePackStore,
  packId: string,
  objects: readonly ThemePackObjectSource[]
): Promise<ThemePackDraftBuild> {
  const got = await store.get(packId)
  if (!got.ok) return { ok: false, why: 'damaged' }
  if (got.stored !== null && got.stored.version > 0) return { ok: false, why: 'already-made' }
  const read = await store.readDraft(packId)
  if (!read.ok) return { ok: false, why: read.why }
  const { manifest, draft } = read
  const built = buildThemePack({
    manifest,
    objects,
    tunings: draft.tunings,
    ...(draft.script === undefined ? {} : { scriptFiles: [{ path: draft.script.path, source: draft.script.source }] })
  })
  if (!built.ok) return { ok: false, why: built.why === 'script-unsafe' ? 'not-allowed' : 'not-built' }
  const saved = await store.saveBuild(built.manifest, built.artifacts)
  if (!saved.ok) return { ok: false, why: 'not-saved' }
  return { ok: true, stored: saved.stored, leftOut: built.warnings.length }
}

export function themePackHandlers(ctx: AppContext, options: ThemePackHandlerOptions = {}): Handlers<ThemePackChannel> {
  const enabled = options.enabled ?? THEMEPACK_READY
  const callModel = options.callModel ?? ((message: MakerMessage) => ctx.keyStore.generate(message))
  const generateObjects = options.generateObjects ?? generatePackObjectSources
  const budgetDeps = { gate: ctx.gate, paths: ctx.paths, clock: ctx.clock }
  const store = createThemePackStore({ gate: ctx.gate, paths: ctx.paths, clock: ctx.clock })
  const pending = new Map<string, Pending>()
  /** One plan per pack at a time; install and delete of that pack refuse while it runs. */
  const active = new Map<string, AbortController>()

  let made: ThemePackPlanner | null = null
  const planner = (): ThemePackPlanner =>
    (made ??= createThemePackPlanner({ ...budgetDeps, redact: ctx.redact, userNames: userNamesOf(ctx), callModel }))

  async function savePlan(plan: ThemePackPlan): Promise<ThemePackPlanOutcome> {
    const { manifest, spentCents } = plan
    const packId = manifest.packId
    // The pack's lock, as install and delete take it, so a save never races an install of the same pack.
    return await oneAtATime(themePackLock(ctx.paths.stateDir, packId), async (): Promise<ThemePackPlanOutcome> => {
      const got = await store.get(packId)
      if (!got.ok) return { status: 'failed', message: NOT_SAVED, spentCents }
      if (got.stored !== null && got.stored.version > 0) return { status: 'failed', message: ALREADY_MADE, spentCents }

      if (manifest.objects.length === 0) {
        // Gameplay only: nothing to make in 3D, so the pack is built, checked and saved now.
        const built = buildThemePack({
          manifest,
          objects: [],
          tunings: plan.tunings.map((t) => ({ id: t.id, xml: t.xml })),
          ...(plan.script === undefined ? {} : { scriptFiles: [{ path: plan.script.path, source: plan.script.source }] })
        })
        if (!built.ok) return { status: 'failed', message: built.why === 'script-unsafe' ? NOT_ALLOWED : NOT_BUILT, spentCents }
        const saved = await store.saveBuild(built.manifest, built.artifacts)
        if (!saved.ok) return { status: 'failed', message: NOT_SAVED, spentCents }
        return { status: 'ready', pack: viewOf(saved.stored, null), spentCents, leftOut: built.warnings.length }
      }

      // Objects still have to be made: the paid plan is kept whole as a draft that cannot go into her game yet, so
      // completeDraftBuild can build it later without paying Claude again.
      const saved = await store.saveDraft(manifest, {
        format: 1,
        packId,
        tunings: plan.tunings.map((t) => ({ id: t.id, xml: t.xml })),
        objectSpecs: plan.objectSpecs,
        ...(plan.script === undefined ? {} : { script: { path: plan.script.path, file: plan.script.file, source: plan.script.source } }),
        spentCents
      })
      if (!saved.ok) return { status: 'failed', message: NOT_SAVED, spentCents }
      const draft: ThemePackPlanOutcome = { status: 'draft', pack: viewOf(saved.stored, null), spentCents, leftOut: plan.warnings.length }

      // The paid plan is safe on disk; now make the objects and build it from that saved plan. Anything that goes
      // wrong leaves the draft as it is, for Finish building.
      try {
        const built = await completeDraftBuild(store, packId, generateObjects(plan.objectSpecs))
        if (!built.ok) return draft
        return { status: 'ready', pack: viewOf(built.stored, null), spentCents, leftOut: built.leftOut }
      } catch {
        return draft
      }
    })
  }

  /** Makes a saved draft's objects and builds it, with no paid call. Callers hold the pack's lock. */
  async function finishDraft(packId: string): Promise<ThemePackBuildOutcome> {
    const read = await store.readDraft(packId)
    if (!read.ok) {
      const got = await store.get(packId)
      if (got.ok && got.stored !== null && got.stored.version > 0) return { status: 'failed', message: BUILD_ALREADY_MADE }
      return { status: 'failed', message: draftBuildMessage(read.why) }
    }
    try {
      const built = await completeDraftBuild(store, packId, generateObjects(read.draft.objectSpecs))
      if (!built.ok) return { status: 'failed', message: draftBuildMessage(built.why) }
      return { status: 'ready', pack: viewOf(built.stored, null), leftOut: built.leftOut }
    } catch {
      return { status: 'failed', message: NOT_FINISHED }
    }
  }

  return {
    async 'themepack:status'() {
      if (!enabled) return { ready: false, hasKey: false, budget: null }
      const [keyStatus, { summary }] = await Promise.all([
        ctx.keyStore.status().catch(() => 'not-set' as const),
        readBudgetSummary(budgetDeps)
      ])
      return { ready: true, hasKey: keyStatus === 'set', budget: summary }
    },

    async 'themepack:list'() {
      if (!enabled) return []
      await ctx.startupRecovery()
      const read = await store.list()
      if (!read.ok || read.packs.length === 0) return []
      const [journal, sims] = await Promise.all([readHistory(ctx), resolveSimsFolder(ctx)])
      const out: ThemePackView[] = []
      for (const stored of read.packs) {
        const onDisk = stored.version > 0 && sims !== null && journal !== null ? await reconcileThemePackInstall(sims, journal, stored) : null
        out.push(viewOf(stored, onDisk))
      }
      return out.sort((a, b) =>
        a.updatedAt === b.updatedAt ? (a.packId < b.packId ? 1 : -1) : a.updatedAt < b.updatedAt ? 1 : -1
      )
    },

    async 'themepack:preview'(req) {
      if (!enabled) return notReadyPreview()
      const idea = typeof req?.idea === 'string' ? req.idea : ''
      let packId: string
      if (req?.packId === undefined) {
        packId = newThemePackId(ctx.clock.now())
      } else {
        // Only a pack that was never built may be planned again, so a plan can never replace a made pack.
        const given = packIdOf(req)
        if (given === null) return notReadyPreview()
        const got = await store.get(given)
        if (!got.ok || (got.stored !== null && got.stored.version > 0)) return notReadyPreview()
        packId = given
      }
      const [preview, keyStatus] = await Promise.all([
        planner().preview({ packId, idea }),
        ctx.keyStore.status().catch(() => 'not-set' as const)
      ])
      let eligibility: ThemePackPreview['eligibility']
      if (preview.eligibility.kind === 'refused') eligibility = { kind: 'refused', message: preview.eligibility.message }
      else if (preview.eligibility.kind === 'ask-tyler') eligibility = { kind: 'ask-tyler', message: preview.eligibility.message }
      else if (keyStatus !== 'set') eligibility = { kind: 'ask-tyler', message: NO_KEY }
      else eligibility = { kind: 'ok' }

      let id = ''
      if (eligibility.kind === 'ok') {
        const now = ctx.clock.now().getTime()
        for (const [key, item] of pending) if (now - item.at > PREVIEW_LIFE_MS) pending.delete(key)
        while (pending.size >= PREVIEWS_AT_MOST) pending.delete(pending.keys().next().value!)
        id = `tpp-${ctx.newId()}`
        pending.set(id, { at: now, packId, idea })
      }
      return {
        id,
        packId,
        text: preview.request,
        eligibility,
        firstStepMaxCents: preview.outlineMaxCents,
        packCapCents: preview.packCapCents,
        packSpentCents: preview.packSpentCents,
        monthlyRemainingCents: preview.monthlyRemainingCents
      }
    },

    async 'themepack:plan'(req) {
      if (!enabled) return { status: 'not-ready' }
      const previewId = typeof req?.previewId === 'string' ? req.previewId : ''
      const item = pending.get(previewId)
      pending.delete(previewId)
      if (item === undefined || ctx.clock.now().getTime() - item.at > PREVIEW_LIFE_MS) return { status: 'not-ready' }
      // Claimed before the first await, so a second click or a second preview of this pack is refused.
      if (active.has(item.packId)) return { status: 'busy' }
      const controller = new AbortController()
      active.set(item.packId, controller)
      try {
        // Re-check inside the pack lock before any paid call so a pack built after previewing cannot waste AI spend.
        const blocked = await oneAtATime(
          themePackLock(ctx.paths.stateDir, item.packId),
          async (): Promise<ThemePackPlanOutcome | null> => {
            const got = await store.get(item.packId)
            if (!got.ok) return { status: 'failed', message: NOT_SAVED, spentCents: 0 }
            if (got.stored !== null && got.stored.version > 0) return { status: 'failed', message: ALREADY_MADE, spentCents: 0 }
            return null
          }
        )
        if (blocked !== null) return blocked
        if (controller.signal.aborted) return { status: 'cancelled', spentCents: 0 }
        const result = await planner().plan({ packId: item.packId, idea: item.idea, signal: controller.signal })
        switch (result.status) {
          case 'refused':
            return { status: 'refused', message: result.message }
          case 'ask-tyler':
            return { status: 'ask-tyler', message: result.message, spentCents: result.spentCents }
          case 'failed':
            return { status: 'failed', message: result.message, spentCents: result.spentCents }
          case 'cancelled':
            return { status: 'cancelled', spentCents: result.spentCents }
          case 'planned':
            if (controller.signal.aborted) return { status: 'cancelled', spentCents: result.plan.spentCents }
            return await savePlan(result.plan)
        }
      } finally {
        active.delete(item.packId)
      }
    },

    async 'themepack:cancel'(req) {
      if (!enabled) return { status: 'nothing-running' }
      const packId = packIdOf(req)
      const controller = packId === null ? undefined : active.get(packId)
      if (controller === undefined || controller.signal.aborted) return { status: 'nothing-running' }
      controller.abort()
      return { status: 'cancelled' }
    },

    async 'themepack:install'(req) {
      if (!enabled) return NOT_STARTED
      const packId = packIdOf(req)
      if (packId === null || active.has(packId)) return NOT_STARTED
      return await installThemePack(ctx, store, { packId })
    },

    async 'themepack:delete'(req) {
      if (!enabled) return NOT_STARTED
      const packId = packIdOf(req)
      if (packId === null || active.has(packId)) return NOT_STARTED
      return await deleteThemePack(ctx, store, packId)
    },

    async 'themepack:build'(req) {
      if (!enabled) return { status: 'not-ready' }
      const packId = packIdOf(req)
      if (packId === null || active.has(packId)) return { status: 'not-ready' }
      return await oneAtATime(themePackLock(ctx.paths.stateDir, packId), () => finishDraft(packId))
    }
  }
}

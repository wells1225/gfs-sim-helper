// v0.11.0 Patch Day channels (docs/plan/v0.11.0-patch-day.md).
// While PATCH_DAY_READY is false (default), every channel answers not-ready and touches no port (contract test C10).
import type { Handlers } from '../../shared/ipc.ts'
import type { IsoTime, ModStatusReport, Scan } from '../../shared/model.ts'
import {
  notReadyPatchDayState,
  PATCH_DAY_ACKS,
  PATCH_DAY_CAPS,
  PATCH_DAY_READY,
  type PatchDayAck,
  type PatchDayAnswer,
  type PatchDayOpenResult,
  type PatchDayRefusal,
  type PatchDaySetAsideOutcome,
  type PatchDaySetAsidePreview,
  type PatchDayState
} from '../../shared/patchday.ts'
import { runHeldAutoFixPlan, type AutoFixRunRefused } from '../autofix/handlers.ts'
import { narrowAutoFixPlan, type StoredAutoFixPlan } from '../autofix/index.ts'
import { isAllowedStatusUrl } from '../modstatus/catalog.ts'
import { checkModStatus } from '../modstatus/index.ts'
import { locateCurrentInstall, markGameVersionSeen, readGameVersionState } from '../patchguard/watch.ts'
import type { AppContext } from '../ports.ts'
import { oneAtATime } from '../safety/lock.ts'
import {
  buildSetAsidePreview,
  derivePatchDayState,
  readExeMtimeIso,
  resolveRowUrl,
  resolveUpdateNoteUrl,
  type PatchDayLinkLookup
} from './service.ts'
import {
  readPatchDayState,
  resolveEpisode,
  writePatchDayState,
  type StoredPatchDayState
} from './store.ts'

export type PatchDayChannel =
  | 'patchday:state'
  | 'patchday:ack'
  | 'patchday:set-aside-preview'
  | 'patchday:set-aside'
  | 'patchday:open-page'

export interface PatchDayHandlerOptions {
  /** Override PATCH_DAY_READY for unit tests; defaults to PATCH_DAY_READY. */
  ready?: boolean
  /** Optional status checker override for tests (defaults to checkModStatus). */
  checkStatus?: (scan: Scan, opts: { checkedAt: IsoTime }) => Promise<ModStatusReport>
  /** Optional link resolver seam for tests or catalog v2 extensions (still gated by isAllowedStatusUrl). */
  links?: PatchDayLinkLookup
}

interface HeldSetAsidePlan {
  plan: StoredAutoFixPlan
  createdAtMs: number
}

const NOT_READY = { ok: false, refusal: { why: 'not-ready' } } as const
const SENTINEL_REFUSED: AutoFixRunRefused = {
  status: 'refused',
  refusal: { why: 'out-of-date', detail: 'file-changed' }
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function nonEmptyString(value: unknown): string | null {
  return typeof value === 'string' && value.length > 0 ? value : null
}

function isPatchDayAck(value: unknown): value is PatchDayAck {
  return typeof value === 'string' && (PATCH_DAY_ACKS as readonly string[]).includes(value)
}

export function patchDayHandlers(
  ctx: AppContext,
  opts: PatchDayHandlerOptions = {}
): Handlers<PatchDayChannel> {
  const ready = opts.ready ?? PATCH_DAY_READY
  const heldPlans = new Map<string, HeldSetAsidePlan>()
  let stateRead = 0
  let displayedVersion: string | null | undefined

  function rememberPlan(plan: StoredAutoFixPlan, createdAtMs: number): void {
    heldPlans.set(plan.planId, { plan, createdAtMs })
    while (heldPlans.size > PATCH_DAY_CAPS.maxHeldPlans) {
      const oldest = heldPlans.keys().next().value
      if (oldest === undefined) break
      heldPlans.delete(oldest)
    }
  }

  return {
    async 'patchday:state'(): Promise<PatchDayState> {
      if (!ready) return notReadyPatchDayState()
      const read = ++stateRead
      const state = await derivePatchDayState(ctx, { ready: true, checkStatus: opts.checkStatus })
      if (read === stateRead) displayedVersion = state.episode?.toVersion ?? null
      return state
    },

    async 'patchday:ack'(req): Promise<PatchDayAnswer<PatchDayState>> {
      if (!ready) return NOT_READY
      if (!isPlainObject(req) || !isPatchDayAck(req.ack)) {
        return { ok: false, refusal: { why: 'bad-request' } }
      }
      const ack = req.ack
      // Capture before entering the queue. A subsequent read cannot retarget this click.
      const expectedVersion = displayedVersion

      return await oneAtATime(ctx, async () => {
        await ctx.startupRecovery()
        const nowIso = ctx.clock.now().toISOString()
        const [install, storedGameVersion, storedPatchDay] = await Promise.all([
          locateCurrentInstall(ctx),
          readGameVersionState(ctx.paths.stateDir),
          readPatchDayState(ctx.paths.stateDir)
        ])
        const currentVersionRaw = install?.version ?? ctx.session.scan?.game?.version ?? null
        const currentVersion = currentVersionRaw && currentVersionRaw.trim() !== '' ? currentVersionRaw.trim() : null
        const exeMtimeIso = await readExeMtimeIso(install)

        const resolved = resolveEpisode({
          ctx,
          currentVersion,
          stored: storedPatchDay,
          lastSeenGameVersion: storedGameVersion?.version ?? null,
          exeMtimeIso,
          scanGameUpdatedAt: ctx.session.scan?.facts.gameUpdatedAt ?? null,
          nowIso
        })

        if (!resolved.isOpen || resolved.episode === null) {
          return { ok: false, refusal: { why: 'no-episode' } }
        }

        if (expectedVersion !== undefined && expectedVersion !== resolved.episode.toVersion) {
          return { ok: false, refusal: { why: 'out-of-date' } }
        }

        const nextAcks = { ...resolved.acks }
        let nextClosedAt: IsoTime | null = null
        let nextLastDealt = storedPatchDay?.lastDealtWithVersion ?? null

        if (ack === 'skip-set-aside') {
          nextAcks.skipSetAsideAt = nowIso
        } else if (ack === 'skip-caches') {
          nextAcks.skipCachesAt = nowIso
        } else if (ack === 'all-done') {
          nextClosedAt = nowIso
          nextLastDealt = resolved.episode.toVersion
        }

        const nextStored: StoredPatchDayState = {
          format: 1,
          lastDealtWithVersion: nextLastDealt,
          episode: {
            fromVersion: resolved.episode.fromVersion,
            toVersion: resolved.episode.toVersion,
            noticedAt: resolved.episode.noticedAt,
            closedAt: nextClosedAt,
            acks: nextAcks
          }
        }

        const written = await writePatchDayState(ctx, nextStored)
        if (!written) {
          return { ok: false, refusal: { why: 'out-of-date' } }
        }

        if (ack === 'all-done') {
          // One-way coupling: closing the episode also tells the Play banner this version was seen.
          // If writing game-version.json fails, the episode stays closed and the banner simply stays.
          await markGameVersionSeen(ctx).catch(() => undefined)
        }

        return { ok: true, value: await derivePatchDayState(ctx, { ready: true, checkStatus: opts.checkStatus }) }
      })
    },

    async 'patchday:set-aside-preview'(req): Promise<PatchDayAnswer<PatchDaySetAsidePreview>> {
      if (!ready) return NOT_READY
      if (!isPlainObject(req)) {
        return { ok: false, refusal: { why: 'bad-request' } }
      }
      const scanId = nonEmptyString(req.scanId)
      if (scanId === null) {
        return { ok: false, refusal: { why: 'bad-request' } }
      }
      const scan = ctx.session.scan
      if (!scan || scan.id !== scanId) {
        return { ok: false, refusal: { why: 'no-scan' } }
      }

      const now = ctx.clock.now()
      const checkStatus = opts.checkStatus ?? checkModStatus
      const report = await checkStatus(scan, { checkedAt: now.toISOString() })
      if (ctx.session.scan !== scan) return { ok: false, refusal: { why: 'no-scan' } }
      const planId = ctx.newId()
      const { stored, preview } = buildSetAsidePreview(scan, report, planId)
      rememberPlan(stored, now.getTime())
      return { ok: true, value: preview }
    },

    async 'patchday:set-aside'(req): Promise<PatchDaySetAsideOutcome> {
      if (!ready) return NOT_READY
      let patchDayRefusal: PatchDayRefusal | null = null

      const outcome = await runHeldAutoFixPlan(
        ctx,
        () => {
          if (!isPlainObject(req)) {
            patchDayRefusal = { why: 'bad-request' }
            return SENTINEL_REFUSED
          }
          const scanId = nonEmptyString(req.scanId)
          const planId = nonEmptyString(req.planId)
          const stepIds = req.stepIds
          if (scanId === null || planId === null || !Array.isArray(stepIds)) {
            patchDayRefusal = { why: 'bad-request' }
            return SENTINEL_REFUSED
          }

          const currentScan = ctx.session.scan
          if (!currentScan || currentScan.id !== scanId) {
            patchDayRefusal = { why: 'no-scan' }
            return SENTINEL_REFUSED
          }

          const held = heldPlans.get(planId)
          if (!held || held.plan.scanId !== scanId) {
            patchDayRefusal = { why: 'out-of-date' }
            return SENTINEL_REFUSED
          }

          const ageMs = ctx.clock.now().getTime() - held.createdAtMs
          if (ageMs > PATCH_DAY_CAPS.previewTtlMillis) {
            heldPlans.delete(planId)
            patchDayRefusal = { why: 'out-of-date' }
            return SENTINEL_REFUSED
          }

          const narrowed = narrowAutoFixPlan(held.plan, stepIds)
          if (narrowed === null) {
            patchDayRefusal = { why: 'bad-request' }
            return SENTINEL_REFUSED
          }

          return narrowed
        },
        (plan, runOutcome) => {
          // Keep the plan on retryable refusals (such as game-running); drop it once the run executes.
          if (runOutcome.status !== 'refused') {
            heldPlans.delete(plan.planId)
          }
        }
      )

      if (patchDayRefusal !== null) {
        return { ok: false, refusal: patchDayRefusal }
      }
      return { ok: true, run: outcome }
    },

    async 'patchday:open-page'(req): Promise<PatchDayOpenResult> {
      if (!ready) return 'not-ready'
      if (!isPlainObject(req)) return 'refused'

      if (req.which === 'update-note') {
        const scan = ctx.session.scan
        const raw = await resolveUpdateNoteUrl(ctx, opts.links)
        if (ctx.session.scan !== scan) return 'refused'
        const url = isAllowedStatusUrl(raw)
        if (!url) return 'refused'
        return await ctx.openWeb(url)
      }

      const scanId = nonEmptyString(req.scanId)
      const groupId = nonEmptyString(req.groupId)
      if (scanId === null || groupId === null) return 'refused'
      const scan = ctx.session.scan
      if (!scan || scan.id !== scanId) return 'refused'
      const group = scan.inventory.groups.find((g) => g.id === groupId)
      if (!group) return 'refused'

      if (req.which !== 'catalog' && req.which !== 'curseforge' && req.which !== 'removal-source') return 'refused'
      const raw = await resolveRowUrl(ctx, scan, group, req.which, opts.links)
      if (ctx.session.scan !== scan) return 'refused'
      const url = isAllowedStatusUrl(raw)
      if (!url) return 'refused'
      return await ctx.openWeb(url)
    }
  }
}

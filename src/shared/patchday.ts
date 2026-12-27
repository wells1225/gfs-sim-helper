// v0.11.0 "Patch Day" contract (docs/plan/v0.11.0-patch-day.md). Frozen after the Contract PR merges.
// The window never sends a path, a folder or a URL on any patchday:* channel, and never gets a URL back.
import type { AutoFixPlanPreview, AutoFixRunOutcome, IsoTime } from './model.ts'

// ── Readiness flags. Both false until the Release PR (after L11-1 and L11-2 on Tylers_PC).
export const HUBS_READY: boolean = false // false: today's flat nav exactly; true: the six-hub shell
export const PATCH_DAY_READY: boolean = false // false: every patchday:* channel answers not-ready, the old PatchDayScreen shows

// ── The six hubs (plan §2.2). Order is the order on screen. The gear (About, key setup, updates) is not a hub.
// Which screen sits in which hub is HUB_OF in src/renderer/shell/hubs.ts (a renderer table: Route is a renderer type).
export const HUB_IDS = ['home', 'patch-day', 'mods-cc', 'saves', 'create', 'history'] as const
export type HubId = (typeof HUB_IDS)[number]

// ── The one banner slot (plan §2.2). Listed in priority order, highest first. 'recovery' is always shown and never
// folded away; the shell PR decides the cap for the rest. Until a banner component is split, App passes it under its
// higher-priority id (PatchGuardBanner as 'play-notice', PlaySetsBanner as 'playsets-interrupted') and null for the other.
export const BANNER_IDS = [
  'recovery',
  'playsets-interrupted',
  'playsets-mods-off',
  'fifty',
  'play-notice',
  'game-update', // its button reads "Open Patch Day" once HUBS_READY
  'app-update',
  'share'
] as const
export type BannerId = (typeof BANNER_IDS)[number]
export const ALWAYS_SHOWN_BANNERS: readonly BannerId[] = ['recovery']

// ── The checklist (plan §3.1 P2). Five steps, always in this order.
export const PATCH_DAY_STEPS = ['saves-copied', 'set-aside', 'caches-cleared', 'played', 'put-back'] as const
export type PatchDayStepId = (typeof PATCH_DAY_STEPS)[number]

/**
 * not-yet: can be done now. done: the fact is true (main reads it from disk or History, never from a click alone).
 * skipped: she chose to skip it (an ack). not-needed: nothing to do (no mods to set aside, no cache, nothing waiting).
 * blocked: an earlier step must come first (step 4 'played' needs 'saves-copied' done or not-needed).
 */
export type PatchDayStepState = 'not-yet' | 'done' | 'skipped' | 'not-needed' | 'blocked'

export interface PatchDayStep {
  id: PatchDayStepId
  state: PatchDayStepState
  at: IsoTime | null // when it became done or skipped
  runId: string | null // 'set-aside' only: the auto-fix run id, for autofix:undo-run ("Undo all"); null otherwise
  blockedBy: PatchDayStepId | null // set only when state is 'blocked'
}

/**
 * One game update being dealt with. An episode is keyed on the game version itself: it is open while her game version
 * differs from Patch Day's own "last dealt-with version", a value kept in Patch Day's own app-data state and set only
 * by the 'all-done' ack. There is no mark, finish or clear-caches channel: steps are read from facts, and the only
 * hand-made records are the PATCH_DAY_ACKS.
 *
 * 'all-done' also calls markGameVersionSeen(ctx), so the game-update banner stops too. The coupling is one-way:
 * patchguard:seen (the banner's own dismiss) never closes or hides an episode; only 'all-done' does.
 */
export interface PatchDayEpisode {
  fromVersion: string | null // null: first run, or the old version was never seen
  toVersion: string
  noticedAt: IsoTime // when this app first saw toVersion ("since the app last saw an update", plan §3.5 risk 4)
  closedAt: IsoTime | null // "All done", or a newer version arrived (a hotfix opens a new episode)
}

/** A note for the whole update, from the catalog (plan §3.1 P3). Its source page opens through patchday:open-page. */
export interface PatchDayUpdateNote {
  versionPrefix: string // e.g. "1.130"; longest prefix of her game version wins
  kind: 'wait-for-ea' | 'heads-up' // wait-for-ea: a known game-side break; do not rebuild the folder
  title: string
  body: string
  hasSource: boolean // true: { which: 'update-note' } opens the source page
}

export interface PatchDayState {
  ready: boolean // PATCH_DAY_READY
  gameVersion: string | null
  catalogCheckedFor: string | null // newest game version the shipped catalog was checked against
  episode: PatchDayEpisode | null
  steps: PatchDayStep[] // always five, in PATCH_DAY_STEPS order
  note: PatchDayUpdateNote | null // the whole-update note for her game version (there is no separate channel for it)
}

/** The only things she can record by hand. Everything else is read from facts. */
export const PATCH_DAY_ACKS = ['skip-set-aside', 'skip-caches', 'all-done'] as const
export type PatchDayAck = (typeof PATCH_DAY_ACKS)[number]

// ── Step 2: set aside, as one auto-fix run with issue 'after-update' and one Undo (plan §3.2).
export type PatchDayRowReason = 'broken-for-this-version' | 'usually-needs-update' | 'no-note'
export type PatchDayPageKind = 'catalog' | 'curseforge' | 'removal-source'

export interface PatchDaySetAsideRow {
  stepId: string // the AutoFixStepPreview.id of this row's disable-group step; what patchday:set-aside narrows to
  groupId: string
  label: string
  reason: PatchDayRowReason
  preTicked: boolean // true ONLY for 'broken-for-this-version' (catalog says broken for this exact game version)
  removalRisk: { note: string; hasSource: boolean } | null // sourced catalog entries only; never a heuristic
  canOpen: PatchDayPageKind[]
}

export interface PatchDaySetAsidePreview {
  planId: string
  scanId: string
  plan: AutoFixPlanPreview // issue 'after-update'; canOfferAi false; aiPreviewText null; every step fix 'disable-group'
  rows: PatchDaySetAsideRow[] // order: broken-for-this-version, usually-needs-update, no-note; then by label
}

export const PATCH_DAY_CAPS = {
  maxRows: 500, // groups listed in step 2; past it the rest are not offered (the page says so)
  maxHeldPlans: 4, // set-aside previews main keeps; the oldest is dropped
  previewTtlMillis: 15 * 60_000
} as const

// ── Links by id, never by URL (plan §3.1 P3). Main builds the address from the catalog or the local CurseForge
// addonId, and every branch passes it through isAllowedStatusUrl (modstatus/catalog.ts) before ctx.openWeb.
export type PatchDayOpenPage =
  | { which: PatchDayPageKind; scanId: string; groupId: string }
  | { which: 'update-note' }
export type PatchDayOpenResult = 'opened' | 'refused' | 'not-ready'

// ── Answers
export type PatchDayRefusal =
  | { why: 'not-ready' } // PATCH_DAY_READY false
  | { why: 'no-scan' } // no check-up held, or the scanId is not the one held
  | { why: 'out-of-date' } // planId unknown, expired, or for another check-up
  | { why: 'bad-request' } // malformed request, or stepIds not a non-empty subset of the plan's steps
  | { why: 'no-episode' } // an ack with no game update to deal with
export type PatchDayAnswer<T> = { ok: true; value: T } | { ok: false; refusal: PatchDayRefusal }
/** ok:true carries the auto-fix run as it came back: its own 'refused' (game running, 50/50, ...) stays inside. */
export type PatchDaySetAsideOutcome = { ok: true; run: AutoFixRunOutcome } | { ok: false; refusal: PatchDayRefusal }

// ── Mod status v2 facts (plan §3.1 P3), carried on ModStatusEntry.patch. No URL reaches the window.
export interface ModStatusPatchFacts {
  checkedFor: string | null // game version this catalog entry was last checked against; null: no catalog entry
  newSinceUpdate: 'yes' | 'no' | 'unknown' // CurseForge fileDate vs the app's game-update time; a catalog 'cleared' beats it
  removalRisk: { note: string; hasSource: boolean } | null
  canOpen: PatchDayPageKind[]
}

/** The not-ready state every stub answers while PATCH_DAY_READY is false: five not-yet steps, nothing else. */
export function notReadyPatchDayState(): PatchDayState {
  return {
    ready: false,
    gameVersion: null,
    catalogCheckedFor: null,
    episode: null,
    steps: PATCH_DAY_STEPS.map((id) => ({ id, state: 'not-yet', at: null, runId: null, blockedBy: null })),
    note: null
  }
}

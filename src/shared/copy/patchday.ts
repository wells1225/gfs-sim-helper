// v0.11.0 Patch Day words (docs/plan/v0.11.0-patch-day.md). Pure strings and formatters, no React.
import type {
  PatchDayPageKind,
  PatchDayRefusal,
  PatchDayRowReason,
  PatchDayState,
  PatchDayStepId,
  PatchDayStepState,
  PatchDayUpdateNote
} from '../patchday.ts'

export type PatchDayPhase = 'no-game' | 'idle' | 'active' | 'finished'

export const PATCH_DAY_COPY = {
  /** Every set-aside confirmation carries this line (plan §3.1 P3). */
  setAsideGeneral:
    'This is safe to undo. If you play and save while a mod is set aside, things it added can be missing from that save. A copy of your saves is made before you play.',
  setAsideSaveCopyTip: 'Your saves have not been copied for this update yet, so copy them in step 1 first.',

  // Page header and scope
  pageTitle: 'Patch Day',
  loadingLabel: 'Loading Patch Day checklist...',
  loadFailedTitle: "Couldn't load Patch Day right now",
  loadFailedDetail: 'Nothing was changed. Try again in a moment.',
  notReadyTitle: 'Patch Day checklist is not turned on yet',
  notReadyDetail: 'You can still check your mods from Your mods or run a check-up.',
  scopeHeading: 'What usually breaks after a game update',
  scopeWhatBreaks:
    'After a game update, mods that change menus (UI mods) and script mods are what usually break first. Clothes, hair and furniture usually stay fine.',
  scopeWhatWeKnow:
    "We can see which mods changed on this PC since the update. We can't test whether a mod works with the new game. Only its creator can say that.",
  showStepsButton: 'Show steps',
  hideStepsButton: 'Hide steps',
  tryAgainButton: 'Try again',

  // Step 1: saves-copied
  copyNowButton: 'Copy my saves now',
  savesCopiedDescription: 'A dated copy of your saves and households, made before you change anything.',

  // Step 2: set-aside
  checkUpFirstTitle: 'A quick check-up comes first',
  checkUpFirstDetail: 'We need a quick check-up to see your mods. It only looks at your files and changes nothing.',
  gameBugHoldLine:
    "Because of the game problem above, it's best to wait before setting mods aside. You can still choose some yourself.",
  removalNotesHeading: 'Read this first',
  setAsideConfirmYes: 'Set aside',
  cancelButton: 'Cancel',
  keepThemButton: 'I looked, keep them',
  undoAllButton: 'Undo all',
  undoingAllLabel: 'Putting your mods back...',
  undoAllDoneTitle: 'Put your mods back',
  undoAllDoneDetail: 'The mods you set aside in that step are back in your Mods folder.',
  setAsideNothingSelected: 'Tick any mod you want to set aside, or choose "I looked, keep them".',
  setAsideDoneDetail:
    'You can undo this from here or History. Try the game in a new save, or update these mods first.',
  setAsideSkippedDetail: 'You chose to keep your mods in for now. You can still tick and set any aside below.',
  setAsideNotNeededDetail: 'No menu or script mods to look at for this update.',
  setAsideRefreshButton: 'Refresh mod list',
  setAsideLoadingPreview: 'Checking which mods may need attention...',
  openPageRefused: "We couldn't open that page. Nothing was changed.",
  rowCapNote:
    'Showing the first 500 mods here. If you have more to check, open Your mods to see the full list.',

  // CurseForge lag note (backed: "a day or more", never names a number of hours)
  curseForgeLagNote:
    "CurseForge often gets a new version a day or more after the creator posts it. If the creator's page says there's a new version, open the CurseForge app again tomorrow and press Update.",

  // Verbatim status phrases required by plan §3.1
  noNewVersionOftenFine: 'No new version since the update. That is often fine.',
  notCheckedYetChip: 'Not checked for this update yet',
  noNoteChip: 'We have no note on this one',
  noNoteHint: 'Its page is the best place to check.',

  // Step 3: caches-cleared
  cacheDetail:
    "These are the game's temporary picture files. The game makes them again next time, so the first load may be a little slower. This can't be undone, and nothing of yours is lost.",
  cacheButton: 'Clear the caches',
  cacheConfirmTitle: "Clear the game's leftover caches?",
  cacheConfirmBody: 'The game must be closed. Your saves, mods and settings are not touched.',
  cacheDoneDetail: 'Leftover cache files were cleared. The game will make fresh ones next time you play.',
  cacheSkippedDetail: 'You skipped clearing caches for now.',
  cacheNotNeededDetail: 'Nothing to clear.',
  cacheNoFindingNote: 'No leftover cache needed clearing in your latest check-up.',
  skipStepButton: 'Skip this step',

  // Step 4: played
  playTestSaveLine:
    "First time after an update, try a new game or a save you don't mind. If you load your main save, look around and leave without saving.",
  playBlockedBySavesLine: 'Copy your saves in step 1 first before starting the game.',
  playCachePromptTitle: 'Clear the caches first?',
  playCachePromptBody:
    'Your mods changed since the caches were made. Clearing them first can stop odd pictures and slow loading.',
  clearAndPlayButton: 'Clear and play',
  playAnywayButton: 'Play anyway',
  howDidItGoHeading: 'How did it go?',
  allDoneButton: "All good, I'm done",
  somethingWrongButton: "Something's wrong",
  finishRefused: "We couldn't save that just now. Nothing was changed. Try again in a moment.",

  // Step 5: put-back
  putBackTitle: 'Put back what has been updated',
  putBackIntro: 'Mods you set aside after this update. When a new version is in, turn it back on here.',
  putBackNothing: 'Nothing is waiting. Anything you set aside will show here.',

  // Update note
  waitForEaTail: "Wait for EA's fix before you change your Mods folder. Setting mods aside won't fix this one.",
  updateNoteSourceButton: 'Read the update note',
  nextChip: 'Next'
} as const

export const STEP_STATUS_CHIP: Record<PatchDayStepState, string> = {
  'not-yet': 'To do',
  done: 'Done',
  skipped: 'Skipped',
  'not-needed': 'Nothing to do',
  blocked: 'Waiting on step 1'
}

export const ROW_REASON_CHIP: Record<PatchDayRowReason, string> = {
  'broken-for-this-version': 'Known to break on this update',
  'usually-needs-update': 'Usually needs an update',
  'no-note': PATCH_DAY_COPY.noNoteChip
}

export const PAGE_LINK_LABEL: Record<PatchDayPageKind, string> = {
  catalog: "Creator's page",
  curseforge: 'CurseForge page',
  'removal-source': 'Read why'
}

export function patchDayPhaseOf(state: PatchDayState): PatchDayPhase {
  if (state.episode !== null) {
    return state.episode.closedAt === null ? 'active' : 'finished'
  }
  return state.gameVersion === null ? 'no-game' : 'idle'
}

export function phaseLine(state: PatchDayState): string {
  const phase = patchDayPhaseOf(state)
  if (phase === 'active' && state.episode) {
    return state.episode.fromVersion
      ? `The Sims 4 updated (${state.episode.fromVersion} \u2192 ${state.episode.toVersion}). Follow these steps before you play.`
      : `The Sims 4 updated to ${state.episode.toVersion}. Follow these steps before you play.`
  }
  if (phase === 'finished' && state.episode) {
    return `Patch Day is done for game version ${state.episode.toVersion}. If something acts up later, come back here.`
  }
  if (phase === 'no-game') {
    return "We couldn't find The Sims 4 on this PC. Run a check-up to look again."
  }
  return 'No new game update since you last checked. You can still look over your mods.'
}

// Mirror main/modstatus/version.ts without importing main into the window.
const VERSION_PATTERN = /^\d{1,3}(?:\.\d{1,6}){1,3}$/

/** Compare only the parts the check specifies. An unreadable version gives no comparison. */
export function compareGameToCheck(gameVersion: string | null, checkedFor: string | null): -1 | 0 | 1 | null {
  if (typeof gameVersion !== 'string' || typeof checkedFor !== 'string') return null
  if (!VERSION_PATTERN.test(gameVersion) || !VERSION_PATTERN.test(checkedFor)) return null
  const installed = gameVersion.split('.').map(Number)
  const prefix = checkedFor.split('.').map(Number)
  for (const [index, part] of prefix.entries()) {
    const actual = installed[index] ?? 0
    if (actual !== part) return actual < part ? -1 : 1
  }
  return 0
}

export function listFreshnessLine(gameVersion: string | null, checkedFor: string | null): string | null {
  const comparison = compareGameToCheck(gameVersion, checkedFor)
  if (comparison === null || comparison === 0) return null
  return `Our mod list was last checked for game version ${checkedFor}. Your game is on ${gameVersion}, so check each mod's page before setting it aside.`
}

export function stepTitle(id: PatchDayStepId, state: PatchDayStepState): string {
  switch (id) {
    case 'saves-copied':
      return state === 'done' ? 'Your saves are copied' : 'Copy your saves first'
    case 'set-aside':
      return 'These mods usually break on an update'
    case 'caches-cleared':
      return "Clear the game's leftover caches"
    case 'played':
      return 'Play and see'
    case 'put-back':
      return PATCH_DAY_COPY.putBackTitle
  }
}

export function stepSummaryLine(id: PatchDayStepId, state: PatchDayStepState, count?: number): string {
  switch (id) {
    case 'saves-copied':
      if (state === 'done') return 'Your saves and households are backed up.'
      if (state === 'not-needed') return 'Nothing to copy.'
      return PATCH_DAY_COPY.savesCopiedDescription
    case 'set-aside':
      if (state === 'done') return 'Looked over.'
      if (state === 'skipped') return 'Kept in for now.'
      if (state === 'not-needed') return 'No menu or script mods to look at.'
      return typeof count === 'number' && count > 0 ? `${count.toLocaleString()} to look at.` : 'Look over your mods.'
    case 'caches-cleared':
      if (state === 'done') return 'Caches cleared.'
      if (state === 'skipped') return 'Skipped.'
      if (state === 'not-needed') return 'Nothing to clear.'
      return 'Recommended after mods change.'
    case 'played':
      if (state === 'done') return 'Played.'
      if (state === 'blocked') return 'Copy your saves in step 1 first.'
      return 'Try the game once.'
    case 'put-back':
      if (state === 'done') return 'All put back.'
      if (state === 'not-needed') return 'Nothing set aside.'
      return typeof count === 'number' && count > 0
        ? `${count.toLocaleString()} waiting on an update.`
        : 'Waiting on updates.'
  }
}

export function rowReasonDetail(reason: PatchDayRowReason, gameVersion: string | null): string | null {
  switch (reason) {
    case 'broken-for-this-version':
      return gameVersion
        ? `Our mod list marks this as broken for game version ${gameVersion}.`
        : 'Our mod list marks this as broken for this update.'
    case 'usually-needs-update':
      return 'Menu and script mods like this usually need a new version after an update.'
    case 'no-note':
      return PATCH_DAY_COPY.noNoteHint
  }
}

export function setAsideButtonLabel(count: number): string {
  return count === 1 ? 'Set aside 1 mod' : `Set aside ${count.toLocaleString()} mods`
}

export function setAsideConfirmTitle(count: number): string {
  return count === 1 ? 'Set aside 1 mod?' : `Set aside ${count.toLocaleString()} mods?`
}

export function setAsideDoneTitle(count: number): string {
  return count === 1 ? 'Set aside 1 mod' : `Set aside ${count.toLocaleString()} mods`
}

export function putBackAllButtonLabel(count: number): string {
  return `Turn all ${count.toLocaleString()} back on`
}

export function otherCcLine(count: number): string {
  const unit = count === 1 ? '1 file' : `${count.toLocaleString()} files`
  return `Your clothes, hair and furniture (${unit}) usually stay fine after an update. Nothing to do.`
}

export function removalNoteLine(label: string, note: string): string {
  return `${label}: ${note}`
}

export function updateNoteMeta(note: PatchDayUpdateNote): {
  tone: 'warn' | 'info'
  badge: string
  tail: string | null
} {
  if (note.kind === 'wait-for-ea') {
    return {
      tone: 'warn',
      badge: 'Game-side problem',
      tail: PATCH_DAY_COPY.waitForEaTail
    }
  }
  return {
    tone: 'info',
    badge: 'Update note',
    tail: null
  }
}

export function patchDayRefusalWords(refusal: PatchDayRefusal): {
  title: string
  detail: string
  tone: 'info' | 'warn'
} {
  switch (refusal.why) {
    case 'not-ready':
      return {
        title: PATCH_DAY_COPY.notReadyTitle,
        detail: PATCH_DAY_COPY.notReadyDetail,
        tone: 'info'
      }
    case 'no-scan':
      return {
        title: 'Run a check-up first',
        detail: 'Run a quick check-up so we have a fresh look at your Mods folder, then try again.',
        tone: 'info'
      }
    case 'out-of-date':
      return {
        title: 'This mod list is out of date',
        detail: 'Refresh the list to check your current mods before setting them aside.',
        tone: 'warn'
      }
    case 'bad-request':
      return {
        title: "Couldn't use that selection",
        detail: 'Nothing was changed. Refresh the list and try again.',
        tone: 'warn'
      }
    case 'no-episode':
      return {
        title: 'No game update is open right now',
        detail: 'Nothing was changed. Patch Day opens automatically when a new update arrives.',
        tone: 'info'
      }
  }
}

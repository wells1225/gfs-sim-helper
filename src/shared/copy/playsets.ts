import type { PlaySetPlan, PlaySetRefusal, PlaySetsState } from '../corebundle.ts'

function plural(n: number, one: string, many: string): string {
  return `${n} ${n === 1 ? one : many}`
}

export const PLAY_SETS_COPY = {
  screenTitle: 'Play sets',
  screenSubtitle: 'Switch between saved groups of mods, or play without mods for a session.',
  playWithoutModsTitle: 'Play without mods today',
  playWithoutModsDetail:
    'Switches mods off in your game settings without moving your mod files. You can turn them back on here any time.',
  playWithoutModsButton: 'Turn mods off for today',
  playWithoutModsConfirmTitle: 'Turn mods off for today?',
  playWithoutModsConfirmBody:
    'If you load a save that uses mods and then save it, things from those mods can be lost. We keep a copy of your saves first.',
  playWithoutModsConfirmAction: 'Turn mods off',
  modsOffBannerTitle: 'Mods are switched off.',
  modsOffBannerDetail: 'The game will start without mods until you turn them back on.',
  turnModsBackOnButton: 'Turn mods back on',
  historyUndoUnclearNote: 'Use Turn mods back on to switch your mods back on cleanly.',
  interruptedTitle: 'Your last play set switch did not finish',
  interruptedDetail:
    'Nothing was lost. You can finish switching to that set, or put all play-set mods back where they started.',
  finishSwitchingButton: 'Finish switching',
  restoreAllButton: 'Restore all',
  restoreAllHint: 'Puts back every mod set aside by a play set. Mods you set aside yourself stay where they are.',
  saveSetTitle: 'Save your current mods as a play set',
  saveSetButton: 'Save this set',
  saveSetAgainButton: 'Save this set again',
  renameButton: 'Rename',
  removeButton: 'Remove set',
  removeNote: 'Removing a set only removes the saved name. None of your mod files are moved.',
  switchButton: 'Switch to this set',
  previewTitle: 'Before we switch your mods',
  previewConfirmButton: 'Switch now',
  previewCancelButton: 'Cancel',
  previewEmptyNote: 'Your mods already match this play set.',
  setAsideUndoNote: 'Every mod we set aside can be put back in History at any time.',
  noSetsYet: 'No play sets saved yet. Save your current mods to switch back to them later.',
  homeCardTitle: 'Play sets',
  homeCardOpenButton: 'Open Play sets',
  unreadableNotice: 'We could not read your saved play sets list, so we are starting fresh. Your old file was kept safe.',
  saveFailed: 'Something went wrong while saving your play set.',
  renameFailed: 'Something went wrong while renaming your play set.',
  removeFailed: 'Something went wrong while removing that play set.',
  previewFailed: 'Something went wrong while checking that play set.',
  switchFailed: 'Something went wrong while switching play sets.',
  restoreAllFailed: 'Something went wrong while restoring your mods.',
  modsOffFailed: 'Something went wrong while switching mods off.',
  modsOnFailed: 'Something went wrong while turning your mods back on.',
  movesFailedTitle: 'Some mods could not be moved',
  moveFailedFallback: 'Could not move.'
} as const

export interface PlaySetPreviewSectionCopy {
  key: keyof Omit<PlaySetPlan, 'setId'>
  title: string
  description: string
}

export const PREVIEW_SECTIONS: readonly PlaySetPreviewSectionCopy[] = [
  {
    key: 'toSetAside',
    title: 'Setting aside',
    description: 'These mods will be set aside while you use this set. You can undo this in History at any time.'
  },
  {
    key: 'toPutBack',
    title: 'Putting back',
    description: 'These mods were set aside by an earlier play set and will be put back in your Mods folder.'
  },
  {
    key: 'leftAlone',
    title: 'Leaving alone',
    description: 'You set these mods aside yourself, so play sets never move them.'
  },
  {
    key: 'missing',
    title: 'Missing from your folder',
    description: 'These were in the saved set, but are no longer in Mods or holding (removed or renamed).'
  },
  {
    key: 'newSince',
    title: 'New since you saved this set',
    description: 'These mods were added after you saved this set. They will stay on.'
  },
  {
    key: 'reinstalled',
    title: 'Already back in Mods',
    description: 'A newer copy is already in Mods, so we will keep that one and leave the older copy in History.'
  }
] as const

export function playSetSummaryWords(state?: Pick<PlaySetsState, 'sets' | 'activeSetId' | 'matchesActive' | 'modsOff' | 'heldByPlaySets'>): string {
  if (!state) return PLAY_SETS_COPY.noSetsYet
  if (state.modsOff) {
    return `${PLAY_SETS_COPY.modsOffBannerTitle} ${PLAY_SETS_COPY.turnModsBackOnButton}.`
  }
  const active = state.activeSetId ? state.sets.find((s) => s.id === state.activeSetId) : null
  if (active) {
    return state.matchesActive
      ? `Using "${active.name}" (${plural(state.heldByPlaySets, 'mod', 'mods')} set aside).`
      : `Using "${active.name}", with changes made by hand since then.`
  }
  if (state.heldByPlaySets > 0) {
    return `${plural(state.heldByPlaySets, 'mod is', 'mods are')} set aside by a play set. You can put them back any time.`
  }
  if (state.sets.length === 0) return PLAY_SETS_COPY.noSetsYet
  return `${plural(state.sets.length, 'saved play set', 'saved play sets')} ready to switch.`
}

export function playSetRefusalWords(refusal: PlaySetRefusal): string {
  switch (refusal.why) {
    case 'not-ready':
      return 'Play sets are not turned on yet.'
    case 'recovering':
      return 'Finishing up checks from your last session. Try again in a moment.'
    case 'fifty-fifty-running':
      return 'Finish or stop your 50/50 test before switching play sets.'
    case 'stale':
      return 'Run a fresh Check-up first so we have an up-to-date list of your mods.'
    case 'bad-request':
      return 'Please check the play set name and try again.'
    case 'unknown-set':
      return 'That play set is no longer saved.'
    case 'too-many-sets':
      return 'You have reached the maximum number of saved play sets. Remove one first.'
    case 'name-taken':
      return 'A play set with that name already exists. Pick a different name.'
    case 'nothing-to-do':
      return 'Your mods are already in that state, so nothing needed to move.'
    case 'fix':
      switch (refusal.refusal.why) {
        case 'gate':
          if (refusal.refusal.refusal.reason === 'game-running') {
            return 'Close The Sims 4 first before changing your mods.'
          }
          if (refusal.refusal.refusal.reason === 'game-state-unknown') {
            return 'We could not check whether The Sims 4 is running. Close the game and try again.'
          }
          if (refusal.refusal.refusal.reason === 'no-verified-backup') {
            return 'We need a safety copy before moving mods. Try again after a Check-up.'
          }
          return 'We stopped to keep your files safe. Close the game and try again.'
        case 'backup':
          return 'We could not make a safety copy before moving mods. Free up some disk space and try again.'
        case 'fifty-fifty-running':
          return 'Finish or stop your 50/50 test before switching play sets.'
        case 'out-of-date':
          return 'A mod file changed since your last Check-up. Run a fresh Check-up and try again.'
        case 'not-started':
        default:
          return 'We could not finish that change right now. Nothing was lost; try again after a Check-up.'
      }
  }
}

export function previewCountWords(plan: PlaySetPlan): string {
  const parts: string[] = []
  if (plan.toSetAside.length > 0) parts.push(`${plural(plan.toSetAside.length, 'mod', 'mods')} to set aside`)
  if (plan.toPutBack.length > 0) parts.push(`${plural(plan.toPutBack.length, 'mod', 'mods')} to put back`)
  if (parts.length === 0) return PLAY_SETS_COPY.previewEmptyNote
  return `${parts.join(', ')}. ${PLAY_SETS_COPY.setAsideUndoNote}`
}

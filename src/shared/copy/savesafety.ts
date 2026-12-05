import { KNOWN_EA_ERRORS, type BeforePlayCopy, type EaErrorId, type VerBackups } from '../corebundle.ts'
import type { FindingWords } from './findings.ts'

export interface CloudOnlyFilesWordsInput {
  onlineOnly: number
  examples?: readonly string[]
}

export interface EaLaunchErrorWordsInput {
  code: string
  id: EaErrorId
}

export interface SaveSafetyNoticeWords {
  title: string
  detail: string
  tone: 'info' | 'warn'
}

/** Pillar 3 warning copy for OneDrive online-only files (§5.3.2). */
export function cloudOnlyFilesWords(input: CloudOnlyFilesWordsInput = { onlineOnly: 1 }): FindingWords {
  const count = input.onlineOnly
  const countLine =
    count === 1
      ? 'At least 1 Sims file is stored only in OneDrive right now, not on this PC.'
      : `At least ${count.toLocaleString('en-US')} Sims files are stored only in OneDrive right now, not on this PC.`
  return {
    title: 'Some of your Sims files are only in OneDrive, not on this PC',
    detail:
      `${countLine} When files are online-only, The Sims 4 can miss saves or mods, or pause while Windows downloads them. ` +
      'Open File Explorer, right-click your The Sims 4 folder, and choose "Always keep on this device". ' +
      'Nothing in your folder was changed.'
  }
}

/** Pillar 3 info copy for known EA launch errors that are not caused by mods (§5.3.4). */
export function eaLaunchErrorWords(
  input: EaLaunchErrorWordsInput = { code: '85262c58', id: 'corrupt-marketplace-data' }
): FindingWords {
  return {
    title: `Game message ${input.code}: not caused by your mods`,
    detail:
      'This error comes from the game itself, not from your mods. It also happens with no mods at all. ' +
      'Close The Sims 4, open the EA app, and run Repair on The Sims 4. ' +
      'If it still shows up, clear the EA app cache from the EA app menu under Help > App Recovery, then try again.'
  }
}

/** Pillar 3 `.ver` awareness line for the Save copies screen (§5.3.3). */
export function verBackupsLine(ver: VerBackups): string {
  const noun = ver.slots === 1 ? 'save has' : 'saves have'
  return `The game also keeps up to 5 older versions of each save. ${ver.slotsWithBackups} of your ${ver.slots} ${noun} them.`
}

/** The Play button's words while Play runs, which may include the before-play copy (§5.3.1). */
export const SAVING_BEFORE_PLAY_TEXT = 'Saving a copy of your saves first…'

/** Calm notice beside the Play button when the game started without a before-play copy (§5.3.1). */
export function beforePlayNotMadeNotice(
  why: Extract<BeforePlayCopy, { kind: 'not-made' }>['why']
): SaveSafetyNoticeWords {
  switch (why) {
    case 'disk-full':
      return {
        title: 'The game is starting, but a save copy could not be made',
        detail: 'Not enough free disk space for a before-play copy. Your existing saves were not changed.',
        tone: 'warn'
      }
    case 'too-big':
      return {
        title: 'The game is starting without an automatic save copy',
        detail: 'Your saves and households are larger than the automatic limit. You can still make a copy on Save copies.',
        tone: 'info'
      }
    case 'game-running':
    case 'game-state-unknown':
      return {
        title: 'The game is starting without a fresh save copy',
        detail: 'We could not confirm the game was closed before copying, so your saves were left untouched.',
        tone: 'info'
      }
    case 'no-folder':
    case 'error':
      return {
        title: 'The game is starting, but a save copy could not be made',
        detail: 'Nothing of yours was changed. You can make a copy by hand on Save copies.',
        tone: 'info'
      }
  }
}

/** Calm summary of the last before-play save copy outcome for the Save copies screen. */
export function beforePlayLastNotice(outcome: BeforePlayCopy): SaveSafetyNoticeWords | null {
  if (outcome.kind === 'made') {
    return {
      title: 'Last Play saved a fresh copy of your saves',
      detail: 'A copy was made right before The Sims 4 started.',
      tone: 'info'
    }
  }
  if (outcome.kind === 'not-needed') {
    switch (outcome.why) {
      case 'nothing-changed':
        return {
          title: 'Last Play did not need a new copy',
          detail: 'Your saves had not changed since your newest checked copy.',
          tone: 'info'
        }
      case 'made-recently':
        return {
          title: 'Last Play already had a recent copy',
          detail: 'A before-play copy was made within the last 6 hours and no mod changes happened since.',
          tone: 'info'
        }
      case 'switched-off':
      case 'not-ready':
        return null
    }
  }
  switch (outcome.why) {
    case 'disk-full':
      return {
        title: 'Last Play could not save a copy: low disk space',
        detail: 'Free up some space on your drive so automatic before-play copies can run again. Your saves were not changed.',
        tone: 'warn'
      }
    case 'too-big':
      return {
        title: 'Last Play skipped the automatic copy',
        detail: 'Your saves and households are larger than the automatic 4 GB limit. You can still use Save a copy now below.',
        tone: 'info'
      }
    case 'game-running':
    case 'game-state-unknown':
      return {
        title: 'Last Play started without a fresh copy',
        detail: 'We could not confirm The Sims 4 was closed before copying, so your saves were left untouched.',
        tone: 'info'
      }
    case 'no-folder':
    case 'error':
      return {
        title: 'Last Play could not save a copy',
        detail: 'Nothing of yours was changed. You can still make a copy by hand below.',
        tone: 'info'
      }
  }
}

/** Matches a player-typed or pasted EA launch error string against KNOWN_EA_ERRORS locally. */
export function matchKnownEaError(rawInput: string): (typeof KNOWN_EA_ERRORS)[number] | null {
  const cleaned = rawInput.trim().toLowerCase()
  if (cleaned.length === 0) return null
  for (const entry of KNOWN_EA_ERRORS) {
    const code = entry.code.toLowerCase()
    const pattern = new RegExp(`(?<![0-9a-f])${code}(?![0-9a-f])`, 'i')
    if (cleaned === code || pattern.test(cleaned)) {
      return entry
    }
  }
  return null
}

export const EA_LOOKUP_UNKNOWN: SaveSafetyNoticeWords = {
  title: 'We do not have a special note for that code yet',
  detail: 'Run a check-up to look at your crash logs and mods, or use Send to Tyler so he can take a look.',
  tone: 'info'
}

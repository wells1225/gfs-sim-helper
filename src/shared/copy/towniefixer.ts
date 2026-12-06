// Plain-language copy for the townie fixer (docs/plan/v0.10.0-cc-perf-and-townie-fixer.md §5.2.8, §6, Amendment 3).
// Plain words only: zero technical format words, zero paths past the file name.
import { TOWNIE_CAPS, type TownieRefusal, type TownieSkip } from '../ccv2.ts'
import type { Progress } from '../model.ts'

export const TOWNIE_COPY = {
  title: 'Keep my custom content off townies',
  description:
    'Stop Create-a-Sim custom content from showing up on townies (the Sims the game makes up to fill the world). You can still pick these items yourself. The app keeps your original files, so you can undo this anytime in History.',
  previewButton: 'See what would change',
  checkingPreview: 'Checking which custom content files can be updated...',
  cancelButton: 'Cancel',
  closePreviewButton: 'Not now',
  nothingToChange: 'No custom content files need to be changed right now.',
  moreWaiting: 'More files are waiting after this run. You can run this again after it finishes.',
  leftAloneHeading: 'Left alone',
  undoButton: 'Undo',
  undoingButton: 'Putting files back...',
  undoneMessage: 'Put back. Your original files are back in your Mods folder.',
  undoFailedMessage: 'Some files could not be put back right now. Open History to check or try Undo again.',
  needsAttentionMessage:
    'This change stopped part way and could not put every file back on its own. Your original files are kept safely. Try Undo below or open History.',
  busyNotice: 'Sims Helper is working on another change right now. Try again in a moment.'
} as const

/** Plain file name only — strips every folder and drive name so full paths never appear. */
export function townieFileName(relPath: string): string {
  const parts = relPath.split(/[\\/]/)
  return parts[parts.length - 1] || relPath
}

export function formatSpaceBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return 'less than 1 MB'
  const mb = bytes / (1024 * 1024)
  if (mb < 1) return 'less than 1 MB'
  if (mb < 1024) return `${Math.ceil(mb).toLocaleString()} MB`
  return `${(mb / 1024).toFixed(1)} GB`
}

export function previewSummaryText(files: number, items: number): string {
  const fileWord = files === 1 ? 'file' : 'files'
  const itemWord = items === 1 ? 'item' : 'items'
  return `${files.toLocaleString()} ${fileWord} (${items.toLocaleString()} ${itemWord}) ready to update.`
}

export function spaceNeededText(runBytes: number): string {
  const needed = Math.max(0, runBytes) * TOWNIE_CAPS.spaceFactor
  return `Needs about ${formatSpaceBytes(needed)} of free space to keep your original files safely.`
}

export function applyButtonText(files: number): string {
  return `Change ${files.toLocaleString()} ${files === 1 ? 'file' : 'files'}`
}

export function doneResultText(items: number, files: number): string {
  const itemWord = items === 1 ? 'item' : 'items'
  const fileWord = files === 1 ? 'file' : 'files'
  return `Done. ${items.toLocaleString()} ${itemWord} in ${files.toLocaleString()} ${fileWord} will no longer be given to townies. You can still pick them yourself. The app kept your original files, so you can undo this.`
}

/** One plain sentence per left-alone reason (§6, Amendment 3). */
export const TOWNIE_SKIP_TEXT: Record<TownieSkip, string> = {
  'already-off': 'Already kept off townies.',
  'replaces-game-item': "This changes one of the game's own items, so the app left it alone.",
  'unknown-layout': 'The app is not sure it can change this file safely.',
  'packed-differently': 'The app is not sure it can change this file safely.',
  'game-files-unknown': "The app could not read the game's own files to check this.",
  'too-big': 'This file is too large to change safely.',
  'helper-folder': 'This file was installed by Sims Helper or sent from Tyler, so the app left it alone.',
  link: 'The app could not read this file safely.',
  unreadable: 'The app could not read this file safely.',
  damaged: 'The app could not read this file safely.',
  changed: 'The app could not read this file safely.',
  'not-cas': 'This file has no Create-a-Sim items.'
}

export function townieSkipText(why: TownieSkip): string {
  return TOWNIE_SKIP_TEXT[why]
}

export function townieRefusalText(refusal: TownieRefusal): string {
  switch (refusal.why) {
    case 'not-ready':
      return 'This tool is not turned on yet.'
    case 'recovering':
      return 'Wait for Sims Helper to finish checking your previous change, then try again.'
    case 'bad-request':
      return 'Something did not match up. Refresh your custom content list and try again.'
    case 'fifty-fifty-running':
      return 'Finish or stop your 50/50 mod check first before changing custom content.'
    case 'stale':
      return 'Your custom content list is out of date. Run a check-up and refresh the list first.'
    case 'busy':
      return 'Sims Helper is busy with another task right now. Try again in a moment.'
    case 'game-running':
      return 'Close The Sims 4 first, then try again. Nothing was changed.'
    case 'game-state-unknown':
      return 'Sims Helper could not tell whether The Sims 4 is closed. Close the game if it is open and try again. Nothing was changed.'
    case 'no-space':
      return 'There is not enough free space on your drive to keep a copy of your original files. Free up some space and try again. Nothing was changed.'
    case 'nothing-to-do':
      return 'There are no files left to change right now. Nothing was changed.'
    case 'cancelled':
      return 'Stopped. Nothing was changed.'
    case 'stopped-put-back':
      return 'This change stopped part way, so the app put every file back. Nothing was changed.'
    case 'fix': {
      const inner = refusal.refusal
      if (inner.why === 'fifty-fifty-running') {
        return 'Finish or stop your 50/50 mod check first before changing custom content.'
      }
      if (inner.why === 'gate') {
        if (inner.refusal.reason === 'game-running') {
          return 'Close The Sims 4 first, then try again. Nothing was changed.'
        }
        if (inner.refusal.reason === 'game-state-unknown') {
          return 'Sims Helper could not tell whether The Sims 4 is closed. Close the game if it is open and try again. Nothing was changed.'
        }
        if (inner.refusal.reason === 'no-verified-backup') {
          return 'Sims Helper needs a verified safety copy before changing files. Nothing was changed.'
        }
        return 'Sims Helper stopped to keep your files safe. Nothing was changed.'
      }
      if (inner.why === 'backup') {
        if (inner.reason === 'not-enough-space') {
          return 'There is not enough free space on your drive to make a safety copy first. Free up some space and try again. Nothing was changed.'
        }
        if (inner.reason === 'game-running') {
          return 'Close The Sims 4 first, then try again. Nothing was changed.'
        }
        if (inner.reason === 'game-state-unknown') {
          return 'Sims Helper could not tell whether The Sims 4 is closed. Close the game if it is open and try again. Nothing was changed.'
        }
        return 'Sims Helper could not finish making a safety copy first. Nothing was changed.'
      }
      if (inner.why === 'out-of-date') {
        if (inner.detail === 'file-changed') {
          return 'One of these files changed before the app could update it. Check what would change again. Nothing was changed.'
        }
        if (inner.detail === 'nothing-to-do') {
          return 'There are no files left to change right now. Nothing was changed.'
        }
        return 'Your folder changed since your last check-up. Run a check-up and refresh the list first. Nothing was changed.'
      }
      return 'Sims Helper could not start this change right now. Nothing was changed.'
    }
  }
}

export function townieProgressText(progress: Progress | null): { label: string; pct: number | null; canCancel: boolean } {
  if (!progress) return { label: 'Getting ready...', pct: null, canCancel: true }
  const pct =
    progress.total !== null && progress.total > 0
      ? Math.min(100, Math.round((progress.done / progress.total) * 100))
      : null
  const count =
    progress.total !== null
      ? ` (${progress.done.toLocaleString()} of ${progress.total.toLocaleString()} files)`
      : ''

  if (progress.task === 'townie-fix') {
    if (progress.stage === 'checking') {
      return { label: `Checking your files${count}...`, pct, canCancel: true }
    }
    if (progress.stage === 'copying') {
      return { label: `Preparing updated copies${count}...`, pct, canCancel: true }
    }
    if (progress.stage === 'verifying') {
      return { label: `Double-checking updated copies${count}...`, pct, canCancel: true }
    }
    return { label: `Updating your custom content${count}...`, pct, canCancel: true }
  }
  if (progress.task === 'backup') {
    return { label: 'Making a safety copy first...', pct, canCancel: false }
  }
  if (progress.task === 'fix') {
    return { label: 'Swapping in the checked copies...', pct, canCancel: false }
  }
  return { label: 'Working...', pct, canCancel: false }
}

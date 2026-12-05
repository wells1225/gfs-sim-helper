// The words she reads for Crash-to-Culprit v2 (docs/plan/v0.9.0-core-bundle.md §5.1.4, §6). Plain words only:
// say what was seen and what to do, never accuse a creator, and say every set-aside can be undone in History.
import type { CulpritHit } from '../corebundle.ts'
import type { FindingWords, ModName } from './findings.ts'

/** The button on a culprit card. */
export const CULPRIT_FIX_BUTTON = 'Set aside just this one and test'

export const CULPRIT_WHY: Record<CulpritHit['match'], string> = {
  'named-in-log': 'The error report names this file.',
  'holds-resource': 'This file changes the part of the game the error mentions.'
}

const TRY_IT =
  'Set aside just this one and test: play for a while and see if the error comes back. Nothing is deleted, and you can undo it any time in History.'

function whereFrom(mod: ModName | null): string {
  if (!mod || mod.source === 'loose') return ''
  if (mod.source === 'folder') return ` in your “${mod.label}” folder`
  return ` from ${mod.label}`
}

/** fileName is the file's own name as it shows in her Mods folder (no folders before it). */
export function culpritPackageWords(input: {
  fileName: string
  mod: ModName | null
  match: CulpritHit['match']
}): FindingWords {
  const file = `“${input.fileName}”${whereFrom(input.mod)}`
  if (input.match === 'named-in-log') {
    return {
      title: `An error report points to ${file}`,
      detail: `${CULPRIT_WHY['named-in-log']} So it is likely part of the problem, though one mod's error can sometimes show up while another mod is the real cause. ${TRY_IT}`
    }
  }
  return {
    title: `${file} may be linked to an error`,
    detail: `${CULPRIT_WHY['holds-resource']} That makes it worth testing, not proven. ${TRY_IT}`
  }
}

/** The short note above the culprit cards on the Check-up screen. */
export function culpritSummaryWords(input: { hitCount: number }): FindingWords {
  const one = input.hitCount === 1
  return {
    title: one ? 'Your error reports point to one file' : `Your error reports point to ${input.hitCount} files`,
    detail: one
      ? 'We read your recent error reports and found one file they lead to. Its card below has a button to set just that file aside and test.'
      : 'We read your recent error reports and found the files they lead to. Each card below has a button to set just that file aside and test.'
  }
}

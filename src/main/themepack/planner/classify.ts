// Whether a Theme Pack idea is one the planner can build, decided before anything is paid for. It reuses the Mod
// Maker's classifier: an idea it sends to the 3D Creator (decor, plants, lamps, chairs, paintings, rugs) is exactly
// what a pack's objects are made of, so a pack takes it. Anything it marks as needing CAS, animations or objects the
// Creator cannot make (beds, doors, windows, plumbing) stays refused.
import { classifyMakerPrompt } from '../../maker/classify.ts'
import type { ThemePackRefusal } from './types.ts'

/** Her idea, once redacted, may be this long at most. Matches the Mod Maker's bounded request. */
export const THEMEPACK_IDEA_CHARS_AT_MOST = 3_000

export const THEMEPACK_REFUSAL_MESSAGES: Readonly<Record<ThemePackRefusal, string>> = {
  empty: 'Tell us a little about the pack you would like first, like its theme and a few things you want in it.',
  'too-long': 'That idea is a bit long for one pack. Try describing it in a few sentences.',
  'needs-3d-or-cas':
    'A Theme Pack can hold decor, chairs, lamps, plants, rugs and paintings, plus gameplay like traits and moodlets. ' +
    'It cannot make clothes, hair, makeup or animations, or things like beds, doors, windows and sinks. ' +
    'You can send this idea to Tyler instead.'
}

export type ThemePackIdeaClassification = { supported: true } | { supported: false; why: ThemePackRefusal; message: string }

function refused(why: ThemePackRefusal): ThemePackIdeaClassification {
  return { supported: false, why, message: THEMEPACK_REFUSAL_MESSAGES[why] }
}

/** Pure. `idea` is her request after redaction. */
export function classifyThemePackIdea(idea: unknown): ThemePackIdeaClassification {
  if (typeof idea !== 'string' || idea.trim() === '') return refused('empty')
  if (idea.length > THEMEPACK_IDEA_CHARS_AT_MOST) return refused('too-long')
  const maker = classifyMakerPrompt(idea)
  if (maker.supported || maker.why === 'use-3d-creator') return { supported: true }
  return refused('needs-3d-or-cas')
}

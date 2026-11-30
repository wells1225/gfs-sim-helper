import type { FixOutcome, Studio3dArchetype, Studio3dPickedImage, Studio3dProject } from '../../shared/model.ts'
import { refusalMessage, type RefusalCopy } from '../fixes/words.ts'
import { DESCRIBE_KINDS } from './describe/words.ts'

export const PICTURE_KINDS = [
  { archetype: 'wall-painting', name: 'Wall painting', detail: 'Hang your picture on a wall, in a thin frame.' },
  { archetype: 'rug', name: 'Rug', detail: 'Lay your picture on the floor as a rug.' }
] as const

export type PictureKind = (typeof PICTURE_KINDS)[number]['archetype']

export const TITLE_CHARS_AT_MOST = 60

export function kindName(archetype: Studio3dArchetype): string {
  return [...PICTURE_KINDS, ...DESCRIBE_KINDS].find((kind) => kind.archetype === archetype)?.name ?? 'Creation'
}

export function pickedProblem(picked: Exclude<Studio3dPickedImage, { status: 'picked' } | { status: 'cancelled' }>): string {
  switch (picked.why) {
    case 'too-big':
      return 'That picture is too big. Pick one under 25 MB.'
    case 'not-an-image':
      return 'That file isn’t a picture Sims Helper can use. Pick a photo or a PNG, JPEG or WebP picture.'
    case 'not-ready':
      return 'This part of Sims Helper is not ready yet.'
  }
}

export const UNREADABLE_PICTURE = 'Sims Helper couldn’t open that picture. Try another one.'

export function statusLabel(project: Studio3dProject): string {
  switch (project.status) {
    case 'installed':
      return 'In your game'
    case 'ready':
      return project.lastError === null ? 'Ready to add' : 'Saved on this PC'
    case 'building':
      return 'Being made…'
    case 'failed':
      return 'Didn’t finish'
    default:
      return 'Not finished'
  }
}

export interface OutcomeCopy {
  title: string
  detail: string
  tone: 'ok' | 'info' | 'warn'
}

/** What she reads after clicking Add to my game. */
export function installOutcomeCopy(outcome: FixOutcome, project: Studio3dProject): OutcomeCopy {
  if (outcome.status === 'done') {
    return {
      title: `${project.title} is in your game`,
      detail: 'Open The Sims 4 and look for it in Buy mode by its name. To take it out again, use Undo in History.',
      tone: 'ok'
    }
  }
  if (outcome.status === 'stopped-part-way') return { title: 'That stopped partway', detail: outcome.detail, tone: 'warn' }
  if (outcome.refusal.why === 'not-started' && project.lastError !== null) return { title: 'Not just yet', detail: project.lastError, tone: 'info' }
  if (outcome.refusal.why === 'out-of-date' && outcome.refusal.detail === 'nothing-to-do') {
    return { title: 'Already in your game', detail: 'This version is already in your Mods folder.', tone: 'info' }
  }
  const copy: RefusalCopy = refusalMessage(outcome.refusal)
  return { title: copy.title, detail: copy.detail, tone: copy.tone === 'info' ? 'info' : 'warn' }
}

export function deleteOutcomeCopy(outcome: FixOutcome): OutcomeCopy | null {
  // nothing-to-do is the deleted answer: only Sims Helper's own copy went, and nothing in her game changed.
  if (outcome.status === 'refused' && outcome.refusal.why === 'out-of-date' && outcome.refusal.detail === 'nothing-to-do') return null
  return { title: 'That didn’t go through', detail: 'Your creation is still here. Try again in a moment.', tone: 'warn' }
}

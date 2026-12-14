// What she reads in Photo to 3D. Plain words only: the screen test forbids tool and file-format jargon.
import type { Progress, Studio3dCreateResult, Studio3dEligibility } from '../../../shared/model.ts'

export const PHOTO_KINDS = [
  { archetype: 'tabletop-decor', name: 'Decor', detail: 'A vase, a statue, a bowl: something small for a table or shelf.' },
  { archetype: 'table-plant', name: 'Plant or flowers', detail: 'A potted plant or a bunch of flowers for a table.' },
  { archetype: 'lamp', name: 'Lamp', detail: 'A table or floor lamp.' },
  { archetype: 'side-table', name: 'Table', detail: 'A small table to put things on.' },
  { archetype: 'dining-chair', name: 'Chair', detail: 'A chair your Sims can sit on.' },
  { archetype: 'armchair', name: 'Armchair', detail: 'A comfy chair for the living room.' }
] as const

export type PhotoKind = (typeof PHOTO_KINDS)[number]['archetype']

/** Color touch-ups for her photo before it is made into 3D. The CSS filter is what the canvas draws with. */
export const PHOTO_TONES = [
  { id: 'natural', name: 'As it is', filter: 'none' },
  { id: 'brighter', name: 'Brighter', filter: 'brightness(1.15) saturate(1.05)' },
  { id: 'warmer', name: 'Warmer', filter: 'sepia(0.25) saturate(1.15)' },
  { id: 'cooler', name: 'Cooler', filter: 'hue-rotate(-12deg) saturate(0.9) brightness(1.05)' },
  { id: 'richer', name: 'Richer colors', filter: 'saturate(1.35) contrast(1.05)' }
] as const

export type PhotoTone = (typeof PHOTO_TONES)[number]['id']

export function toneFilter(tone: PhotoTone): string {
  return PHOTO_TONES.find((t) => t.id === tone)?.filter ?? 'none'
}

export const PHOTO_TIP = 'Works best with one thing in the photo, on a plain background, in good light.'

export const NEEDS_SETUP =
  'Photo to 3D needs the 3D tools first. Click Install all on the 3D tools card just below. It’s a one-time download.'

export const GAME_OPEN = 'Save and close The Sims 4 first so your graphics card has room to build this.'

export const NOT_READY = 'Photo to 3D isn’t ready on this PC yet. You can still make wall paintings and rugs from a picture.'

export const STOPPED = 'Stopped. Nothing was changed.'

export const TRY_AGAIN = 'That didn’t go through. Try again in a moment.'

export const KEEP_CLOSED = 'This can take a few minutes. Keep The Sims 4 closed until it’s done.'

export const KEEP_CLOSED_LOW_MEMORY =
  'This can take a few minutes. Keep The Sims 4 and other heavy apps closed until it’s done.'

export const LOW_MEMORY_NOTE =
  'Memory-friendly mode is on for this PC. Save and close The Sims 4 and other heavy apps before making pictures or 3D items, and keep the game closed until it finishes.'

export const BUILD_USABLE_CHAIR_LABEL = 'Build a usable chair'

export const BUILD_USABLE_CHAIR_NOTE =
  'You can still build a usable chair with a standard chair shape and similar colors. It won’t keep the exact shape from your photo.'

export type EligibilityProblem = { text: string; tone: 'warn' | 'info'; setup: boolean }

/** What she reads when create-preview says she can't start yet, or null when she can. */
export function eligibilityProblem(eligibility: Studio3dEligibility): EligibilityProblem | null {
  switch (eligibility.kind) {
    case 'ok':
      return null
    case 'needs-addon':
      return { text: NEEDS_SETUP, tone: 'info', setup: true }
    case 'game-running':
      return { text: GAME_OPEN, tone: 'warn', setup: false }
    default:
      return { text: NOT_READY, tone: 'info', setup: false }
  }
}

/** The three steps she sees, in order. */
export const PHOTO_STEPS = ['Making the 3D shape from your photo', 'Tidying it up for the game', 'Getting it ready for your game'] as const

/** Which step a 'studio3d-job' progress event is on (0, 1 or 2), and how far along the bar is. */
export function stepOf(progress: Progress | null): { step: number; percent: number } {
  if (progress === null || progress.total === null || progress.total <= 0) return { step: 0, percent: 5 }
  const step = Math.min(PHOTO_STEPS.length - 1, Math.max(0, progress.done))
  // Halfway into the step that is running, so the bar moves as soon as a step starts.
  if (progress.done >= progress.total) return { step, percent: 100 }
  return { step, percent: Math.round(((Math.max(0, progress.done) + 0.5) / progress.total) * 100) }
}

/** What she reads when a creation did not finish. Game-running reads the same friendly line as before the start. */
export function failureText(result: Exclude<Studio3dCreateResult, { status: 'ready' } | { status: 'needs-qa' }>): string {
  if (result.status === 'not-ready') return NOT_READY
  if (result.status === 'failed' && result.why === 'game-running') return GAME_OPEN
  if (result.status === 'failed' && result.why === 'cancelled') return STOPPED
  return result.message
}

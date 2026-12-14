// What Describe it (PR 3D-8) says to her. The kinds mirror main's engine/templates.ts; main checks every value again.
import type { Studio3dCreatePreview } from '../../../shared/model.ts'

export const DESCRIBE_KINDS = [
  { archetype: 'tabletop-decor', name: 'Tabletop decor', detail: 'A vase, a candle, a bowl, a little statue.', example: 'A tall blue ceramic vase with a thin neck and a gold rim' },
  { archetype: 'table-plant', name: 'Plant or flowers for a table', detail: 'A small potted plant, a vase of flowers, a little cactus.', example: 'Pink tulips in a white round pot' },
  { archetype: 'floor-plant', name: 'Floor plant', detail: 'A big plant in a pot that stands on the floor.', example: 'A leafy fiddle-leaf fig in a woven basket pot' }
] as const

export type DescribeKind = (typeof DESCRIBE_KINDS)[number]['archetype']

/** Her words box holds at most this many characters (main cuts again). */
export const DESCRIBE_WORDS_AT_MOST = 1_500

/** The contact sheet's fixed size. Main refuses any other size. */
export const SHEET_WIDTH = 1024
export const SHEET_HEIGHT = 768

export function dollars(cents: number): string {
  const safe = Number.isFinite(cents) ? Math.max(0, Math.round(cents)) : 0
  return `$${(safe / 100).toFixed(2)}`
}

/** Why Create can't go ahead yet, in her words; null when it can. */
export function eligibilityNote(preview: Studio3dCreatePreview): string | null {
  const eligibility = preview.eligibility
  switch (eligibility.kind) {
    case 'ok':
      return null
    case 'ask-tyler':
      return eligibility.message
    case 'needs-addon':
      return 'Making things from your words needs the one-time 3D download first. You can start it below, under “More ways to make things”.'
    case 'sandbox-off':
      return 'Making things from your words only runs inside Sims Helper’s safety box, and that isn’t working on this PC right now. Nothing was sent or spent. Ask Tyler to take a look.'
    case 'game-running':
      return 'Save and close The Sims 4 first, then try again. Making something needs the graphics card to itself.'
    case 'not-ready':
      // Main answers not-ready with no text when her words were empty or looked private once cleaned.
      return preview.text === ''
        ? 'Sims Helper couldn’t use those words, so nothing was sent. Try describing it another way, without names or anything private.'
        : 'This part of Sims Helper is not ready yet.'
    default:
      return 'This can’t start right now. Try again in a moment.'
  }
}

export const STEP_WRITING = 'Writing and building your creation… This can take a few minutes.'

export function stepChecking(round: 1 | 2): string {
  return round === 1 ? 'Taking a look at it from every side…' : 'Fixing what looked off and checking again…'
}

export const CANT_DRAW_NOTE = 'This PC couldn’t draw the pictures for the look-over, so your creation was kept as it is.'
export const DID_NOT_GO_THROUGH = 'That didn’t go through. Try again in a moment.'
export const STOPPED_KEPT_NOTE = 'Stopped. What was made so far is kept in Your creations.'
export const LOOK_OVER_CUT_NOTE = 'The look-over didn’t finish, so your creation was kept as it is. You can find it in Your creations.'
export const MAKING_ALREADY = 'Sims Helper is still making your last creation. Wait for it to finish, then try again.'

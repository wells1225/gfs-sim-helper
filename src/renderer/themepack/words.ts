// Plain words for the Theme Packs screen. Raw ids from main (templates, tuning types) never reach her screen: each
// is turned into everyday words here, with a safe default for anything new.
import type { ThemePackItem, ThemePackView, ThemePackViewStatus } from '../../shared/model.ts'

/** The longest idea main takes (THEMEPACK_IDEA_CHARS_AT_MOST in main); a test keeps the two equal. */
export const MAX_PACK_IDEA_CHARS = 3_000

export const PACK_EXAMPLE_IDEAS: readonly { label: string; idea: string }[] = [
  {
    label: 'Cozy reading nook',
    idea: 'Cozy reading nook: a warm table lamp, a reading chair, a Bookworm Cozy trait, and a Relaxed Reading moodlet'
  },
  {
    label: 'Garden party',
    idea: 'Garden party: a floor plant, a little side table, and a Sunny Afternoon moodlet that makes Sims happy outdoors'
  },
  {
    label: 'Night owl',
    idea: 'Night owl: a Night Owl trait for Sims who love staying up late, and a Midnight Snack moodlet'
  }
]

export interface PackStatusMeta {
  label: string
  variant: 'ok' | 'info' | 'secondary'
}

export const PACK_STATUS_META: Readonly<Record<ThemePackViewStatus, PackStatusMeta>> = {
  draft: { label: 'Plan saved', variant: 'secondary' },
  ready: { label: 'Ready', variant: 'info' },
  installed: { label: 'In your game', variant: 'ok' }
}

export const DRAFT_NOTE =
  'Your plan is saved, but its furniture isn’t made yet. Click Finish building to make it, then you can add the pack to your game.'
export const INSTALLED_NOTE = 'Find it in your game. To take it out, use Undo in History.'
export const OLDER_IN_GAME_NOTE = 'An older version of this pack is in your game. Add this one to swap it for the newest.'
export const LEFT_OUT_NOTE = 'A few small details were left out to keep the pack safe. Everything else is in.'

const OBJECT_NAMES: Readonly<Record<string, string>> = {
  'wall-painting': 'wall painting',
  rug: 'rug',
  'tabletop-decor': 'tabletop decoration',
  'table-plant': 'table plant',
  'floor-plant': 'floor plant',
  'side-table': 'side table',
  lamp: 'lamp',
  'dining-chair': 'dining chair',
  armchair: 'armchair'
}

const GAMEPLAY_NAMES: Readonly<Record<string, string>> = {
  trait: 'trait',
  buff: 'moodlet',
  mood: 'mood',
  career: 'career',
  career_level: 'career level',
  career_track: 'career path',
  zone_modifier: 'lot trait',
  reward: 'reward',
  aspiration: 'aspiration',
  aspiration_track: 'aspiration',
  relbit: 'relationship type',
  developmental_milestone: 'milestone',
  statistic: 'skill',
  pie_menu_category: 'menu group',
  interaction: 'new action',
  recipe: 'recipe'
}

/** One thing in the pack, in everyday words, like 'lamp' or 'moodlet'. */
export function itemName(item: ThemePackItem): string {
  if (item.kind === 'object') return OBJECT_NAMES[item.template] ?? (item.isLamp ? 'lamp' : 'decoration')
  return GAMEPLAY_NAMES[item.tuningType] ?? 'gameplay tweak'
}

const plural = (count: number, one: string, many: string): string => `${count} ${count === 1 ? one : many}`

/** '2 objects, 3 gameplay tweaks', and ', plus a script' when it has one. */
export function packCounts(pack: Pick<ThemePackView, 'objectCount' | 'tuningCount' | 'hasScript'>): string {
  const parts: string[] = []
  if (pack.objectCount > 0) parts.push(plural(pack.objectCount, 'object', 'objects'))
  if (pack.tuningCount > 0) parts.push(plural(pack.tuningCount, 'gameplay tweak', 'gameplay tweaks'))
  if (parts.length === 0) parts.push('Nothing inside yet')
  return pack.hasScript ? `${parts.join(', ')}, plus a script` : parts.join(', ')
}

/** 'Inside: a lamp, an armchair and a moodlet.' Repeats are counted: '2 traits'. */
export function packContents(items: readonly ThemePackItem[]): string {
  if (items.length === 0) return ''
  const counts = new Map<string, number>()
  for (const item of items) {
    const name = itemName(item)
    counts.set(name, (counts.get(name) ?? 0) + 1)
  }
  const phrases = [...counts].map(([name, count]) => {
    if (count > 1) return `${count} ${name.endsWith('s') ? name : `${name}s`}`
    return `${/^[aeiou]/.test(name) ? 'an' : 'a'} ${name}`
  })
  const list = phrases.length === 1 ? phrases[0]! : `${phrases.slice(0, -1).join(', ')} and ${phrases[phrases.length - 1]}`
  return `Inside: ${list}.`
}

// Shared, pure fixtures for the planner tests: a model's outline, tuning and script replies for one cozy pack.
// No file or network access here; the tests build their own budget folder.
import { fnv32 } from '../../maker/pack.ts'

export const PACK = 'tp-20261130-120000-abcd'

export const hex = (n: number): string => `0x${n.toString(16).toUpperCase().padStart(8, '0')}`
export const stringKeyHash = (key: string): number => fnv32(`simshelper:pack:${PACK}:strings:${key}`)

export interface OutlineShape {
  title?: unknown
  objects?: unknown
  tunings?: unknown
  strings?: unknown
  needsScript?: unknown
  scriptSummary?: unknown
}

export const OBJECTS = [
  {
    id: 'plaid-chair',
    template: 'armchair',
    title: 'Plaid Cabin Armchair',
    description: 'A soft plaid armchair for long winter evenings.',
    price: 450,
    swatches: 3,
    prompt: 'A chunky armchair with red and green plaid cushions and dark wooden legs.'
  },
  {
    id: 'lantern-lamp',
    template: 'lamp',
    title: 'Lantern Lamp',
    description: 'A warm lantern-style table lamp.',
    price: 120,
    swatches: 1,
    prompt: 'A small iron lantern with a warm glow, sized for a side table.'
  }
]

export const TUNINGS = [
  { id: 'cozy', tuningType: 'trait', tuningClass: 'Trait', name: 'cozy_cabin:trait_cozy', summary: 'Sims who love cozy places.', usesStrings: ['trait-cozy-name'], usesTunings: ['warm-glow'] },
  { id: 'warm-glow', tuningType: 'buff', tuningClass: 'Buff', name: 'cozy_cabin:buff_warm_glow', summary: 'A happy moodlet near the fire.', usesStrings: ['buff-warm-glow-name'], usesTunings: [] },
  {
    id: 'sit-snug',
    tuningType: 'interaction',
    tuningClass: 'SuperInteraction',
    name: 'cozy_cabin:si_sit_snug',
    summary: 'Sit snugly in the armchair.',
    usesStrings: [],
    usesTunings: ['warm-glow']
  }
]

export const STRINGS = [
  { key: 'trait-cozy-name', text: 'Cozy' },
  { key: 'buff-warm-glow-name', text: 'Warm Glow' }
]

export function outlineJson(overrides: OutlineShape = {}): string {
  return JSON.stringify({
    title: 'Cozy Cabin',
    objects: OBJECTS,
    tunings: TUNINGS,
    strings: STRINGS,
    needsScript: false,
    scriptSummary: '',
    ...overrides
  })
}

/** The tuning XML a well-behaved model writes for each of TUNINGS, keyed by `n=`. */
export const TUNING_XML: Readonly<Record<string, string>> = {
  'cozy_cabin:trait_cozy': [
    '<?xml version="1.0" encoding="utf-8"?>',
    '<I c="Trait" i="trait" m="traits.traits" n="cozy_cabin:trait_cozy" s="0">',
    `  <T n="display_name">${hex(stringKeyHash('trait-cozy-name'))}</T>`,
    '  <E n="trait_type">PERSONALITY</E>',
    '</I>'
  ].join('\n'),
  'cozy_cabin:buff_warm_glow': [
    '<I c="Buff" i="buff" m="buffs.buff" n="cozy_cabin:buff_warm_glow" s="0">',
    '  <T n="mood_weight">2</T>',
    '  <T n="mood_type">Mood_Happy</T>',
    '</I>'
  ].join('\n'),
  'cozy_cabin:si_sit_snug': '<I c="SuperInteraction" i="interaction" m="interactions.base.super_interaction" n="cozy_cabin:si_sit_snug" s="0"></I>'
}

export const SCRIPT_SLUG = 'tp_20261130_120000_abcd'

export function scriptJson(source = 'from functools import wraps\n\nGREETING = "cozy"\n'): string {
  return JSON.stringify({
    title: 'Cozy Cabin script',
    summary: 'Makes the cabin cozy.',
    kind: 'script',
    slug: SCRIPT_SLUG,
    pythonFiles: [{ path: `sims_helper_${SCRIPT_SLUG}/__init__.py`, source }],
    tuningFiles: [],
    stblStrings: []
  })
}

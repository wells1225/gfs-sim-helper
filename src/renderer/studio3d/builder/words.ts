// What the Modular builder says to her. Plain words, no file or tool names.
import type { ModularArchetype, ModularSize } from './kit.ts'

export const BUILDER_TITLE = 'Build your own'
export const BUILDER_DESCRIPTION = 'Pick a kind of thing, its parts and its colors, and see it as you go. No download needed, and your design stays on this PC.'

export const BUILDER_DETAILS: Readonly<Record<ModularArchetype, string>> = {
  'table-plant': 'A small potted plant for a table or shelf.',
  'floor-plant': 'A big potted plant that stands on the floor.',
  'tabletop-decor': 'A vase, with or without flowers.',
  lamp: 'A table lamp with a shade.',
  'side-table': 'A small table to put things on.',
  'dining-chair': 'A chair your Sims can sit on.',
  armchair: 'A comfy chair for the living room.'
}

export const BUILDER_SIZES: readonly { size: ModularSize; name: string }[] = [
  { size: 0.9, name: 'Small' },
  { size: 0.95, name: 'Medium' },
  { size: 1, name: 'Large' }
]

export const BUILDER_NOT_READY = 'This part of Sims Helper is not ready yet.'
export const BUILDER_TRY_AGAIN = 'That didn’t go through. Try again in a moment.'

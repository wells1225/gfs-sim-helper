// @vitest-environment node
import { describe, expect, it } from 'vitest'
import { classifyMakerPrompt } from '../../maker/classify.ts'
import { THEMEPACK_IDEA_CHARS_AT_MOST, THEMEPACK_REFUSAL_MESSAGES, classifyThemePackIdea } from './classify.ts'

describe('classifyThemePackIdea', () => {
  it.each([
    'A cozy cabin theme pack with plaid armchairs, lamps, a rug and a trait that makes sims love the outdoors',
    'a gothic pack with candles, paintings and a vampire-ish trait',
    'a garden pack with potted plants and a gardening buff',
    'Create a cottage pack with potted plants, a wooden chair, and a gardening trait',
    'I want a new lamp and a cozy trait',
    'Make a reading nook pack with a custom armchair, a lamp and a bookworm moodlet',
    'A cozy autumn cottage reading corner with a warm oak side table and a brass reading lamp in 3 rustic color swatches',
    'Make a reading chair and floor plant with 4 swatches and a Cozy Reader moodlet'
  ])('takes a mixed decor and gameplay pack: %s', (idea) => {
    expect(classifyThemePackIdea(idea)).toEqual({ supported: true })
  })

  it('takes pure decor, which the Mod Maker alone would send to the 3D Creator', () => {
    const idea = 'a cottage set with a floor plant, a side table and some wall paintings'
    expect(classifyMakerPrompt(idea)).toMatchObject({ supported: false, why: 'use-3d-creator' })
    expect(classifyThemePackIdea(idea)).toEqual({ supported: true })
  })

  it('takes pure gameplay', () => {
    expect(classifyThemePackIdea('a pack with a new career and a trait for bookworms')).toEqual({ supported: true })
  })

  it.each([
    'a pack with new sweaters and hair for my sims',
    'make clothes for a cozy winter pack',
    'a pack with a custom dance animation',
    'cozy cabin pack with a bed and a door',
    'make new beds',
    'Make a cabin pack with a bed and a cozy moodlet',
    'a cabin pack with a bed and a cozy moodlet',
    'a pack with a lamp, a rug, and a bed plus a cozy trait',
    'a pack with a plaid armchair and a big comfy bed and a trait',
    'cabin pack: lamp, bed, door, sleepy trait',
    'a pack with a lamp and a fireplace and a cozy trait',
    'a pack with a plant, a sink and a fridge',
    'Recolor the base game sofa into pastel colors',
    'Add new swatches for the kitchen counters',
    'Add new swatches for the base game lamp',
    'Make custom floral wallpaper and warm oak flooring',
    'Make a 3D mesh of a cat lamp in Blender'
  ])('refuses CAS, animations and objects the Creator cannot make: %s', (idea) => {
    const result = classifyThemePackIdea(idea)
    expect(result).toEqual({ supported: false, why: 'needs-3d-or-cas', message: THEMEPACK_REFUSAL_MESSAGES['needs-3d-or-cas'] })
  })

  it('says it in warm, plain words with Tyler as the way forward', () => {
    const message = THEMEPACK_REFUSAL_MESSAGES['needs-3d-or-cas']
    expect(message).toMatch(/send this idea to Tyler/)
    expect(message).not.toMatch(/CAS|mesh|tuning|SimData/)
  })

  it.each(['', '   \n\t ', undefined, 42])('refuses an empty idea: %j', (idea) => {
    expect(classifyThemePackIdea(idea)).toMatchObject({ supported: false, why: 'empty' })
  })

  it('refuses an idea that is too long', () => {
    expect(classifyThemePackIdea('a cozy trait. '.repeat(400))).toMatchObject({ supported: false, why: 'too-long' })
    expect(classifyThemePackIdea('a'.repeat(THEMEPACK_IDEA_CHARS_AT_MOST))).toEqual({ supported: true })
  })
})

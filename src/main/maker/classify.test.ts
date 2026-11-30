// @vitest-environment node
import { describe, expect, it } from 'vitest'
import { classifyMakerPrompt } from './classify.ts'

describe('classifyMakerPrompt', () => {
  const unsupportedPrompts = [
    // CAS clothing
    'Make a cute pink sundress for my sims',
    'Create an oversized black hoodie and baggy jeans',
    'I want new pajamas and a cozy sweater for toddlers',
    'Pink floral crop top and pleated skirt',
    // CAS hair
    'Create a long curly hairstyle with bangs',
    'Add new braided hair for kids',
    'Make alpha CC hair for young adults',
    // CAS footwear
    'I want new platform boots and chunky sneakers',
    'Design cute pastel heels for formal wear',
    // CAS accessories & jewelry
    'Design gold hoop earrings and a pearl necklace',
    'Make a cute knit beanie hat and round sunglasses',
    // CAS makeup, skin, nails, tattoos, presets
    'Make glittery pink eyeshadow and glossy lipstick',
    'Create a skin overlay with soft freckles and 3D eyelashes',
    'Add cute floral tattoos and long acrylic nails',
    'Make a custom CAS preset for nose and eyes',
    // Build/buy furniture, decor, recolors, textures
    'Create a boho bedroom furniture set with a canopy bed and rug',
    'Recolor the base game sofa into pastel colors',
    'Add new swatches for the kitchen counters',
    'Make custom floral wallpaper and warm oak flooring',
    // 3D meshes & modeling tools
    'Make a 3D mesh of a cat lamp in Blender',
    'Edit the UV map and normal map in Sims 4 Studio',
    // Custom animations & poses
    'Create a custom pose pack for family photos',
    'Make a custom animation where sims do a cartwheel',
    'Add a new bubbly walkstyle for cheerful sims',
    'Animate my Sim doing a backflip',
    'A cartwheel animation',
    'Add a custom pose pack',
    // Mixed request that still asks to create a 3D CAS item
    'Make a new lace dress that also gives sims a happy moodlet',
    'add a baseball jersey that gives a happy buff'
  ]

  const supportedPrompts = [
    'Give sims a happy moodlet when wearing formal outfits',
    'Make sims change clothes faster',
    'Faster homework and skill gain',
    'Stop sims from autonomously dancing or sitting on chairs',
    'Add a buff when sims paint',
    'Custom trait for bookworms',
    'Make sims earn double simoleons in the writer career',
    'Make beds restore energy twice as fast',
    'Make furniture cheaper in build mode',
    'Make chairs more comfortable for reading',
    'Stop sims from autonomously getting glasses of water',
    'Give sims a confident moodlet when wearing a new outfit',
    'Skip the idle animation when sims stand around',
    'stop sims from doing idle animations',
    'skip the autonomous dance animation',
    'automatically change into CAS outfits they already own',
    'no new meshes, just a trait that likes winter clothes',
    'Add a new painting interaction for toddlers',
    'Sims never get dirty clothes or piles of laundry',
    'Increase relationship gain from friendly interactions',
    'Make sims autonomously put on pajamas before bed',
    'Add a cheat command to fill all sim needs',
    'Longer lifespan for cats and dogs',
    '   '
  ]

  it.each(unsupportedPrompts)('routes 3D/CAS/animation prompt to Ask Tyler: %s', (prompt) => {
    const result = classifyMakerPrompt(prompt)
    expect(result.supported).toBe(false)
    if (!result.supported) {
      expect(result.why).toBe('needs-3d-or-cas')
      expect(result.message.length).toBeGreaterThan(20)
      expect(result.message).toMatch(/Tyler/i)
    }
  })

  // v0.6.0 (PR 3D-8): decor, plants, flowers and furniture go to the 3D Creator instead of Ask Tyler.
  const creatorPrompts = [
    'Build a cozy wooden dining table and matching chairs',
    'A tall blue vase with a gold rim',
    'Make a pot of pink tulips for my kitchen table',
    'I want a big leafy floor plant in a woven basket',
    'Create a little cactus in a terracotta pot',
    'Make some candles and a ceramic bowl for the shelf',
    'a 3d model of a cute cat figurine',
    'Make a cozy armchair'
  ]

  it.each(creatorPrompts)('routes decor, plant and furniture prompt to the 3D Creator: %s', (prompt) => {
    const result = classifyMakerPrompt(prompt)
    expect(result.supported).toBe(false)
    if (!result.supported) {
      expect(result.why).toBe('use-3d-creator')
      expect(result.message).toMatch(/3D Creator/)
    }
  })

  it.each([
    'Make a 3D mesh of a cat lamp in Blender',
    'Create a boho bedroom furniture set with a canopy bed and rug',
    'Recolor the base game sofa into pastel colors',
    'Make a flower crown hairstyle',
    'A pink flower dress'
  ])('keeps CAS, recolors, pro tools and objects the Creator cannot make with Tyler: %s', (prompt) => {
    const result = classifyMakerPrompt(prompt)
    expect(result.supported).toBe(false)
    if (!result.supported) expect(result.why).toBe('needs-3d-or-cas')
  })

  it.each(['Make plants grow faster',
    'Let Sims harvest roses in winter',
    'Let Sims sell bouquets from their inventory', 'Make chairs more comfortable for reading', 'Sims get a happy moodlet near flowers'])(
    'never sends a gameplay idea about an object to the 3D Creator: %s',
    (prompt) => {
      expect(classifyMakerPrompt(prompt)).not.toMatchObject({ why: 'use-3d-creator' })
    }
  )

  it.each(supportedPrompts)('allows gameplay/script/tuning prompt: %s', (prompt) => {
    expect(classifyMakerPrompt(prompt)).toEqual({ supported: true })
  })
})

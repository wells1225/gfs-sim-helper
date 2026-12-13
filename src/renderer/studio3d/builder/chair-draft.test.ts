// @vitest-environment node
import { describe, expect, it } from 'vitest'
import { checkModularFit, modularLods } from '../../../main/studio3d/modular/templates.ts'
import { buildChairDraftFromPhoto, inferChairMaterialsFromText, nearestModularMaterial } from './chair-draft.ts'
import { designFromParts, MODULAR_KIT_ID, modularMaterial, partsFromDesign } from './kit.ts'

describe('chair-draft', () => {
  it('maps common chair prompts and leg materials to the closest available modular materials', () => {
    expect(inferChairMaterialsFromText('pink velvet armchair with gold legs')).toEqual({
      fabric: 'blush',
      legs: 'brass'
    })
    expect(inferChairMaterialsFromText('rose velvet armchair with brass legs')).toEqual({
      fabric: 'rose',
      legs: 'brass'
    })
    expect(inferChairMaterialsFromText('deep pink reading chair on golden feet')).toEqual({
      fabric: 'rose',
      legs: 'brass'
    })
    expect(inferChairMaterialsFromText('navy dining chair with oak legs')).toEqual({
      fabric: 'navy',
      legs: 'oak'
    })
    expect(inferChairMaterialsFromText('sage green armchair with dark wood legs')).toEqual({
      fabric: 'sage',
      legs: 'walnut'
    })
    expect(inferChairMaterialsFromText('cream dining chair with black metal legs')).toEqual({
      fabric: 'cream',
      legs: 'charcoal'
    })
    expect(inferChairMaterialsFromText('IMG_4821')).toEqual({
      fabric: null,
      legs: null
    })
  })

  it('falls back to closest sampled picture RGB colors when text has no color words', () => {
    expect(nearestModularMaterial([230, 182, 176])).toBe('blush')
    expect(nearestModularMaterial([182, 82, 106])).toBe('rose')
    expect(nearestModularMaterial([185, 146, 62])).toBe('brass')
    expect(nearestModularMaterial([47, 69, 101])).toBe('navy')

    const draft = buildChairDraftFromPhoto({
      requestId: 1,
      archetype: 'armchair',
      title: 'My Reading Chair',
      hintText: 'IMG_4821',
      sampledRgb: { body: [230, 182, 176], legs: [185, 146, 62] }
    })
    expect(draft.design.materials).toEqual({
      seat: 'blush',
      arms: 'blush',
      back: 'blush',
      legs: 'brass'
    })
  })

  it('round-trips generated armchair and dining-chair drafts through real modular parts and fit checks', () => {
    const cases = [
      { archetype: 'armchair' as const, title: 'Pink Velvet Chair', hintText: 'pink velvet armchair with gold legs', fabric: 'blush', legs: 'brass' },
      { archetype: 'dining-chair' as const, title: 'Rose Dining Chair', hintText: 'rose dining chair with walnut legs', fabric: 'rose', legs: 'walnut' }
    ]

    for (const [idx, c] of cases.entries()) {
      const draft = buildChairDraftFromPhoto({
        requestId: idx + 1,
        archetype: c.archetype,
        title: c.title,
        hintText: c.hintText
      })
      expect(draft.title).toBe(c.title)
      expect(draft.design.archetype).toBe(c.archetype)
      expect(draft.design.materials.seat).toBe(c.fabric)
      expect(draft.design.materials.back).toBe(c.fabric)
      expect(draft.design.materials.legs).toBe(c.legs)
      if (c.archetype === 'armchair') expect(draft.design.materials.arms).toBe(c.fabric)
      for (const matId of Object.values(draft.design.materials)) {
        expect(modularMaterial(matId)).not.toBeNull()
      }

      const parts = partsFromDesign(draft.design)
      const roundTripped = designFromParts(draft.design.archetype, MODULAR_KIT_ID, parts)
      expect(roundTripped).toEqual(draft.design)
      expect(checkModularFit(draft.design.archetype, modularLods(roundTripped!))).toEqual({ ok: true })
    }
  })
})

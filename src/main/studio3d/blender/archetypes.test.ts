// @vitest-environment node
import { describe, expect, it } from 'vitest'
import type { Studio3dArchetype } from '../../../shared/model.ts'
import { BLENDER_ARCHETYPES, resolveArchetypeSpec } from './archetypes.ts'

const ALL_ARCHETYPES: readonly Studio3dArchetype[] = [
  'wall-painting',
  'rug',
  'tabletop-decor',
  'table-plant',
  'floor-plant',
  'side-table',
  'lamp',
  'dining-chair',
  'armchair'
]

describe('Blender archetype physical specifications', () => {
  it('defines valid grounded envelopes, caps, and plain-English refusal copy for every archetype', () => {
    for (const id of ALL_ARCHETYPES) {
      const spec = BLENDER_ARCHETYPES[id]
      expect(spec.archetype).toBe(id)
      expect(spec.envelope.min[1]).toBe(0)
      for (let axis = 0; axis < 3; axis += 1) {
        expect(spec.envelope.max[axis]!).toBeGreaterThan(spec.envelope.min[axis]!)
        expect(spec.minDimensions[axis]!).toBeGreaterThan(0)
        expect(spec.minDimensions[axis]!).toBeLessThan(spec.envelope.max[axis]! - spec.envelope.min[axis]!)
      }
      expect(spec.doesNotFitMessage.length).toBeGreaterThan(15)
    }

    expect(BLENDER_ARCHETYPES['dining-chair'].category).toBe('seating')
    expect(BLENDER_ARCHETYPES.armchair.category).toBe('seating')
    expect(BLENDER_ARCHETYPES['tabletop-decor'].category).toBe('decor')
    expect(BLENDER_ARCHETYPES['dining-chair'].doesNotFitMessage).toContain('dining chair')
    expect(BLENDER_ARCHETYPES['dining-chair'].contactPlane?.maxCorrectionRatio).toBe(0.1)
    expect(BLENDER_ARCHETYPES['dining-chair'].contactPlane?.tolerance).toBe(0.01)
    expect(BLENDER_ARCHETYPES['dining-chair'].keepOutBoxes.length).toBeGreaterThan(0)
    expect(BLENDER_ARCHETYPES['side-table'].slots.length).toBeGreaterThan(0)
  })

  it('resolveArchetypeSpec applies donor overrides cleanly without mutating defaults', () => {
    const custom = resolveArchetypeSpec('dining-chair', {
      envelope: { min: [-0.5, 0, -0.5], max: [0.5, 1.2, 0.5] },
      contactPlane: null,
      keepOutBoxes: []
    })
    expect(custom.envelope.max[1]).toBe(1.2)
    expect(custom.contactPlane).toBeNull()
    expect(custom.keepOutBoxes).toEqual([])
    expect(BLENDER_ARCHETYPES['dining-chair'].contactPlane).not.toBeNull()
    expect(BLENDER_ARCHETYPES['dining-chair'].keepOutBoxes.length).toBe(1)
  })

  it('rejects degenerate keep-out boxes thinner than 4 mm on any axis', () => {
    expect(() =>
      resolveArchetypeSpec('dining-chair', {
        keepOutBoxes: [{ id: 'thin', label: 'paper thin', min: [-0.1, 0.5, 0.0], max: [0.1, 0.502, 0.1] }]
      })
    ).toThrow(/keep-out/i)
  })
})

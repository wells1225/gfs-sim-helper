import { describe, expect, it } from 'vitest'
import { DESCRIBE_ARCHETYPES, DESCRIBE_DONORS, DESCRIBE_TEMPLATES, describeDonorProfile } from './templates.ts'

describe('Describe it donors', () => {
  it('holds the measured base-game object for every kind, from game 1.128.90.1030, no longer a placeholder', () => {
    for (const archetype of DESCRIBE_ARCHETYPES) {
      const donor = DESCRIBE_DONORS[archetype]
      expect(donor.gameVersion).toBe('1.128.90.1030')
      expect(donor.isPlaceholder).toBe(false)
      expect(donor.rigKey).toMatchObject({ type: 0x8eaf13de, group: 0 })
      expect(donor.slotKey).toMatchObject({ type: 0xd3044521, group: 0 })
      expect(donor.footprintKey).toMatchObject({ type: 0xd382bf57, group: 0 })
      expect(donor.slotKey.instance).toBe(donor.rigKey.instance)
      expect(donor.envelopeModl.min[1]).toBe(0)
    }
  })

  it('pins each donor as measured', () => {
    expect(DESCRIBE_DONORS['tabletop-decor']).toMatchObject({
      donor: 'sculptTableFCHenBasket_01_set1',
      objdInstance: 0x61c3,
      tuningName: 'object_sculpture',
      tuningId: 0x3a71n,
      rigKey: { instance: 0x6c9487841902a79fn },
      footprintKey: { instance: 0x8393f4f7827b522en },
      envelopeModl: { min: [-0.268, 0, -0.217], max: [0.268, 0.436, 0.217] },
      cobj: { placementFlagsLow: 0, slotTypeSet: 0xe0e05e611f225c2bn, slotDecoSize: 2 }
    })
    expect(DESCRIBE_DONORS['table-plant']).toMatchObject({
      donor: 'plantPotTableSC_03_set1',
      objdInstance: 0x61af,
      tuningName: 'object_plant_non_gardening_generic',
      tuningId: 0x12ea3n,
      rigKey: { instance: 0x0b23ee142879798cn },
      footprintKey: { instance: 0xf7207370e5a89cfbn },
      envelopeModl: { min: [-0.19, 0, -0.19], max: [0.19, 0.455, 0.19] },
      cobj: { placementFlagsLow: 0x800, slotTypeSet: 0xe0e05e611f225c2bn, slotDecoSize: 1 }
    })
    expect(DESCRIBE_DONORS['floor-plant']).toMatchObject({
      donor: 'plantPotFloorSC_01_set1',
      objdInstance: 0x4fb8,
      tuningName: 'object_plant_non_gardening_generic',
      tuningId: 0x12ea3n,
      rigKey: { instance: 0xf81ed3845ff2286fn },
      footprintKey: { instance: 0xf81ed3845ff2286fn },
      envelopeModl: { min: [-0.389, 0, -0.372], max: [0.372, 1.319, 0.372] },
      cobj: { placementFlagsLow: 0x800, slotTypeSet: 0n, slotDecoSize: 0 }
    })
  })
})

describe('Describe it size limits', () => {
  it('keep everything Claude builds, centred on the origin, inside the donor the compiler checks at install', () => {
    for (const archetype of DESCRIBE_ARCHETYPES) {
      const { anchors } = DESCRIBE_TEMPLATES[archetype]
      const { envelope } = describeDonorProfile(archetype) // Y-up: x width, y height, z depth
      expect(anchors.widthAtMost / 2, archetype).toBeLessThanOrEqual(Math.min(-envelope.min[0], envelope.max[0]))
      expect(anchors.depthAtMost / 2, archetype).toBeLessThanOrEqual(Math.min(-envelope.min[2], envelope.max[2]))
      expect(anchors.heightAtMost, archetype).toBeLessThanOrEqual(envelope.max[1])
      expect(anchors.heightAtLeast, archetype).toBeLessThan(anchors.heightAtMost)
      expect(anchors.baseRadiusAtMost, archetype).toBeLessThanOrEqual(Math.min(anchors.widthAtMost, anchors.depthAtMost) / 2)
      if (anchors.potHeight !== null) expect(anchors.potHeight.to, archetype).toBeLessThan(anchors.heightAtMost)
    }
  })

  it('pins the limits she gets since v0.6.1', () => {
    const limits = Object.fromEntries(
      DESCRIBE_ARCHETYPES.map((a) => [a, [DESCRIBE_TEMPLATES[a].anchors.widthAtMost, DESCRIBE_TEMPLATES[a].anchors.depthAtMost, DESCRIBE_TEMPLATES[a].anchors.heightAtMost]])
    )
    expect(limits).toEqual({ 'tabletop-decor': [0.482, 0.391, 0.392], 'table-plant': [0.342, 0.342, 0.41], 'floor-plant': [0.67, 0.67, 1.187] })
  })
})

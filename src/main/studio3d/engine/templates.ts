// Describe it (PR 3D-8): the three kinds of thing she can make from her words, as clean-room templates of our own.
// The physical envelope and its checks come from blender/archetypes.ts (one home for sizes); this file adds the
// anchor constants Claude builds on, the words she reads, and the prompt hints. DESCRIBE_DONORS below holds the
// base-game object each kind will borrow from, measured on game 1.128.90.1030 (numbers only, no EA bytes). They do not
// cover every field the compiler writes yet, so these kinds still cannot go into her game (the same rule as Picture
// mode); install refuses them with DESCRIBE_NOT_INSTALLABLE_YET.
import type { Studio3dArchetype, Vec3 } from '../../../shared/model.ts'
import type { DonorProfile } from '../package/index.ts'
import { resolveArchetypeSpec } from '../blender/archetypes.ts'

export type DescribeArchetype = Extract<Studio3dArchetype, 'tabletop-decor' | 'table-plant' | 'floor-plant'>

export const DESCRIBE_ARCHETYPES: readonly DescribeArchetype[] = ['tabletop-decor', 'table-plant', 'floor-plant']

export function isDescribeArchetype(value: unknown): value is DescribeArchetype {
  return typeof value === 'string' && (DESCRIBE_ARCHETYPES as readonly string[]).includes(value)
}

/** Sizes in metres in Blender's own axes: Z is up, the floor (or the table top) is z = 0, centred on the origin. */
export interface DescribeAnchors {
  /** Widest the whole thing may be along X and along Y. */
  widthAtMost: number
  depthAtMost: number
  /** Tallest it may be, from z = 0. */
  heightAtMost: number
  /** Lowest it should be, so it reads as the right kind of thing in the game. */
  heightAtLeast: number
  /** The flat base that touches the surface: its radius at most, centred on the origin. */
  baseRadiusAtMost: number
  /** Plants: how tall the pot is, from and to. Null for tabletop decor. */
  potHeight: { from: number; to: number } | null
}

export interface DescribeTemplate {
  archetype: DescribeArchetype
  /** What she reads on the kind picker. */
  label: string
  hint: string
  defaultTitle: string
  /** Placeholder text in the words box: one example of hers. */
  example: string
  anchors: DescribeAnchors
  /** What Claude is told about this kind, in plain sentences. */
  promptBrief: string
}

function envelopeOf(archetype: DescribeArchetype): { width: number; depth: number; height: number } {
  const { envelope } = resolveArchetypeSpec(archetype)
  // The archetype envelope is Y-up (Sims 4 / glTF): x is width, z is depth, y is height.
  return {
    width: round3(envelope.max[0] - envelope.min[0]),
    depth: round3(envelope.max[2] - envelope.min[2]),
    height: round3(envelope.max[1] - envelope.min[1])
  }
}

function round3(n: number): number {
  return Math.round(n * 1000) / 1000
}

/** A little inside the hard envelope, so a mesh Claude builds to these numbers never trips the fit check. */
const INSIDE = 0.9

function anchorsFor(archetype: DescribeArchetype, extra: Omit<DescribeAnchors, 'widthAtMost' | 'depthAtMost' | 'heightAtMost'>): DescribeAnchors {
  const env = envelopeOf(archetype)
  return {
    widthAtMost: round3(env.width * INSIDE),
    depthAtMost: round3(env.depth * INSIDE),
    heightAtMost: round3(env.height * INSIDE),
    ...extra
  }
}

export const DESCRIBE_TEMPLATES: Readonly<Record<DescribeArchetype, DescribeTemplate>> = {
  'tabletop-decor': {
    archetype: 'tabletop-decor',
    label: 'Tabletop decor',
    hint: 'A vase, a candle, a bowl, a little statue: something that sits on a table or a shelf.',
    defaultTitle: 'My decor',
    example: 'A tall blue ceramic vase with a thin neck and a gold rim',
    anchors: anchorsFor('tabletop-decor', { heightAtLeast: 0.05, baseRadiusAtMost: 0.18, potHeight: null }),
    promptBrief:
      'A small decorative object that sits on a table, a counter or a shelf. It stands on its own flat base at z = 0 and does not need anything to lean on.'
  },
  'table-plant': {
    archetype: 'table-plant',
    label: 'Plant or flowers for a table',
    hint: 'A small potted plant, a vase of flowers, a little cactus.',
    defaultTitle: 'My table plant',
    example: 'Pink tulips in a white round pot',
    anchors: anchorsFor('table-plant', { heightAtLeast: 0.12, baseRadiusAtMost: 0.14, potHeight: { from: 0.06, to: 0.2 } }),
    promptBrief:
      'A small potted plant or a vase of flowers that sits on a table. Build the pot (or vase) first, standing on z = 0, then the soil top, then the stems, leaves and flowers growing up out of it. Leaves and petals stay inside the size limits.'
  },
  'floor-plant': {
    archetype: 'floor-plant',
    label: 'Floor plant',
    hint: 'A big plant in a pot that stands on the floor, like a fern, a palm or a small tree.',
    defaultTitle: 'My floor plant',
    example: 'A leafy fiddle-leaf fig in a woven basket pot',
    anchors: anchorsFor('floor-plant', { heightAtLeast: 0.5, baseRadiusAtMost: 0.3, potHeight: { from: 0.2, to: 0.55 } }),
    promptBrief:
      'A large potted plant that stands on the floor. Build the pot first, standing on z = 0, then the soil top, then the trunk or stems, then the leaves. Keep the leaves inside the size limits so it fits next to a wall.'
  }
}

/** The base-game object a Describe kind borrows its rig, slots, footprint and tuning from, as measured. */
export interface DescribeDonor {
  donor: string
  gameVersion: '1.128.90.1030'
  objdInstance: number
  rigKey: DonorProfile['rigKey']
  slotKey: DonorProfile['slotKey']
  footprintKey: DonorProfile['footprintKey']
  tuningName: string
  tuningId: bigint
  /** The donor's model bounds, Y-up like archetypes.ts. */
  envelopeModl: { min: Vec3; max: Vec3 }
  cobj: Pick<DonorProfile['cobj'], 'placementFlagsLow' | 'slotTypeSet' | 'slotDecoSize'>
  /** True until every field the compiler writes is measured and one has loaded in the game. */
  isPlaceholder: true
}

const RIG_TYPE = 0x8eaf13de
const SLOT_TYPE = 0xd3044521
const FOOTPRINT_TYPE = 0xd382bf57
const key = (type: number, instance: bigint) => ({ type, group: 0x00000000, instance })

export const DESCRIBE_DONORS: Readonly<Record<DescribeArchetype, DescribeDonor>> = {
  'tabletop-decor': {
    donor: 'sculptTableFCHenBasket_01_set1',
    gameVersion: '1.128.90.1030',
    objdInstance: 0x61c3,
    rigKey: key(RIG_TYPE, 0x6c9487841902a79fn),
    slotKey: key(SLOT_TYPE, 0x6c9487841902a79fn),
    footprintKey: key(FOOTPRINT_TYPE, 0x8393f4f7827b522en),
    tuningName: 'object_sculpture',
    tuningId: 0x3a71n,
    envelopeModl: { min: [-0.268, 0, -0.217], max: [0.268, 0.436, 0.217] },
    cobj: { placementFlagsLow: 0x00000000, slotTypeSet: 0x0n, slotDecoSize: 2 },
    isPlaceholder: true
  },
  'table-plant': {
    donor: 'plantPotTableSC_03_set1',
    gameVersion: '1.128.90.1030',
    objdInstance: 0x61af,
    rigKey: key(RIG_TYPE, 0x0b23ee142879798cn),
    slotKey: key(SLOT_TYPE, 0x0b23ee142879798cn),
    footprintKey: key(FOOTPRINT_TYPE, 0xf7207370e5a89cfbn),
    tuningName: 'object_plant_non_gardening_generic',
    tuningId: 0x12ea3n,
    envelopeModl: { min: [-0.19, 0, -0.19], max: [0.19, 0.455, 0.19] },
    cobj: { placementFlagsLow: 0x00000000, slotTypeSet: 0x0n, slotDecoSize: 1 },
    isPlaceholder: true
  },
  'floor-plant': {
    donor: 'plantPotFloorSC_01_set1',
    gameVersion: '1.128.90.1030',
    objdInstance: 0x4fb8,
    rigKey: key(RIG_TYPE, 0xf81ed3845ff2286fn),
    slotKey: key(SLOT_TYPE, 0xf81ed3845ff2286fn),
    footprintKey: key(FOOTPRINT_TYPE, 0xf81ed3845ff2286fn),
    tuningName: 'object_plant_non_gardening_generic',
    tuningId: 0x12ea3n,
    envelopeModl: { min: [-0.389, 0, -0.372], max: [0.372, 1.319, 0.372] },
    cobj: { placementFlagsLow: 0x00000000, slotTypeSet: 0x0n, slotDecoSize: 0 },
    isPlaceholder: true
  }
}

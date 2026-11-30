// Describe it (PR 3D-8): the three kinds of thing she can make from her words, as clean-room templates of our own.
// The physical envelope and its checks come from blender/archetypes.ts (one home for sizes); this file adds the
// anchor constants Claude builds on, the words she reads, and the prompt hints. DESCRIBE_DONORS below holds the
// base-game object each kind will borrow from, read from the one table of live donors (package/templates/donors-1128.ts,
// game 1.128.90.1030, ClientDeltaBuild0, numbers only). Since v0.6.1 a Describe creation goes into her game like a
// Photo one: the size limits Claude builds to, and the envelope Blender checks, are the donor's own model bounds, which
// is what the compiler checks at install.
import type { Studio3dArchetype, Vec3 } from '../../../shared/model.ts'
import type { DonorProfile } from '../package/index.ts'
import { DONOR_GAME_VERSION, MEASURED_DONORS, shippedDonorProfile } from '../package/templates/donors-1128.ts'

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

/** The donor a Describe kind compiles with, and the envelope its build is fitted to (the same profile Photo uses). */
export function describeDonorProfile(archetype: DescribeArchetype): DonorProfile {
  return shippedDonorProfile(archetype)
}

function envelopeOf(archetype: DescribeArchetype): { width: number; depth: number; height: number } {
  const { envelope } = describeDonorProfile(archetype)
  // The envelope is Y-up (Sims 4 / glTF): x is width, z is depth, y is height. Claude centres the thing on the origin,
  // so each side gets twice the nearer bound (a donor's bounds need not be symmetric).
  const centred = (axis: 0 | 2): number => 2 * Math.min(-envelope.min[axis]!, envelope.max[axis]!)
  return {
    width: round3(centred(0)),
    depth: round3(centred(2)),
    height: round3(envelope.max[1]! - envelope.min[1]!)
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
  /** False since v0.6.0 (Tyler approved shipping after a live 1.129.39.1030 Main Menu boot with zero crashes). */
  isPlaceholder: boolean
}

function describeDonor(archetype: DescribeArchetype): DescribeDonor {
  const measured = MEASURED_DONORS[archetype]
  const profile = describeDonorProfile(archetype)
  return {
    donor: measured.name,
    gameVersion: DONOR_GAME_VERSION,
    objdInstance: Number(measured.objdInstance),
    rigKey: profile.rigKey,
    slotKey: profile.slotKey,
    footprintKey: profile.footprintKey,
    tuningName: profile.tuningName,
    tuningId: profile.tuningId,
    envelopeModl: { min: [...measured.modlBounds.min], max: [...measured.modlBounds.max] },
    cobj: {
      placementFlagsLow: profile.cobj.placementFlagsLow,
      slotTypeSet: profile.cobj.slotTypeSet,
      slotDecoSize: profile.cobj.slotDecoSize
    },
    isPlaceholder: profile.isPlaceholder === true
  }
}

export const DESCRIBE_DONORS: Readonly<Record<DescribeArchetype, DescribeDonor>> = {
  'tabletop-decor': describeDonor('tabletop-decor'),
  'table-plant': describeDonor('table-plant'),
  'floor-plant': describeDonor('floor-plant')
}

// Base-game donors for the side table, lamp, dining chair and armchair (PR 3D-10).
//
// Measured read-only on Tylers_PC from game 1.128.90.1030, ClientFullBuild0.package: numbers only, no EA bytes.
// Each entry gives the donor's OBJD instance, catalog category, object tuning, the rig, slot and footprint keys
// (group 0), the MODL bounds, the seat or top height, and three COBJ placement fields. Nothing else was measured, so
// every other DonorProfile field still comes from the K1 placeholder (BORROWED_FROM_K1) and the profiles stay
// placeholders: compileObjectPackage refuses them, and nothing built from one reaches Mods until the rest is measured
// and each piece has passed the live-game checklist (plan §3.2 layer 5).
import type { Vec3 } from '../../../../shared/model.ts'
import { K1_DECOR_DONOR_PROFILE } from '../k1-cube.ts'
import { type ArchetypeCapCategory, type BoundingBox3D, type DonorProfile, RESOURCE_TYPES } from '../types.ts'

export const DONOR_GAME_VERSION = '1.128.90.1030'

export type FurnitureArchetype = 'side-table' | 'lamp' | 'dining-chair' | 'armchair'

export const FURNITURE_ARCHETYPES: readonly FurnitureArchetype[] = ['side-table', 'lamp', 'dining-chair', 'armchair']

/** DonorProfile fields not measured on 1.128.90.1030; they come from the K1 placeholder. */
export const BORROWED_FROM_K1 = [
  'components (seating needs its sit components, a lamp its light component)',
  'objdUnknown1',
  'objdUnknown2',
  'objdUnknown3',
  'objdUnknown4',
  'thumbnailGeometryState',
  'positiveEnvScore',
  'negativeEnvScore',
  'envScoreEmotionTags',
  'envScoreEmotionTags32',
  'envScores',
  'cobj (every field except placementFlagsLow, slotTypeSet and slotDecoSize)',
  'rcol (every field: format versions, shader, mesh flags, LOD ids and distances, groups)',
  'the lamp light (LITE) key and position'
] as const

export interface MeasuredDonor {
  /** The donor object's name in the game files. */
  name: string
  objdInstance: bigint
  category: 'decor' | 'seating'
  tuningName: string
  tuningId: bigint
  /** The rig and slot resources share one instance on all four donors. */
  rigSlotInstance: bigint
  footprintInstance: bigint
  /** The donor MODL's bounds (Y-up metres, +Z front). */
  modlBounds: { min: Vec3; max: Vec3 }
  /** Seat or table-top height, where the donor has one. */
  contactHeight: number | null
  cobj: { placementFlagsLow: number; slotTypeSet: bigint; slotDecoSize: number }
}

export const MEASURED_DONORS: Readonly<Record<FurnitureArchetype, MeasuredDonor>> = {
  'side-table': {
    name: 'tableEndQA1x1_01_country01',
    objdInstance: 0xd4fan,
    category: 'decor',
    tuningName: 'object_tableGeneric',
    tuningId: 0x12e79n,
    rigSlotInstance: 0x7e047f5bb883f702n,
    footprintInstance: 0x5957371ca8d0a4c9n,
    modlBounds: { min: [-0.423, 0, -0.36], max: [0.423, 0.741, 0.333] },
    contactHeight: 0.741,
    cobj: { placementFlagsLow: 0x00000000, slotTypeSet: 0x0n, slotDecoSize: 0 }
  },
  lamp: {
    name: 'lightTableQA_01_set1',
    objdInstance: 0x047bn,
    category: 'decor',
    tuningName: 'object_lightTableQA_01',
    tuningId: 0x8ebfn,
    rigSlotInstance: 0xf621777c038aec96n,
    footprintInstance: 0x1d08ce7254c5830bn,
    modlBounds: { min: [-0.207, 0, -0.207], max: [0.207, 0.675, 0.207] },
    contactHeight: null,
    cobj: { placementFlagsLow: 0x00001000, slotTypeSet: 0x0n, slotDecoSize: 2 }
  },
  'dining-chair': {
    name: 'sitDiningQA_01_country01',
    objdInstance: 0xceb2n,
    category: 'seating',
    tuningName: 'object_sitDiningQA_01',
    tuningId: 0x8f54n,
    rigSlotInstance: 0x1194cab67150d15fn,
    footprintInstance: 0x4b7fcc5ca56e2e54n,
    modlBounds: { min: [-0.369, 0, -0.35], max: [0.374, 1.088, 0.386] },
    contactHeight: 0.481,
    cobj: { placementFlagsLow: 0x00001000, slotTypeSet: 0x3ddfe3ee4cf7c09en, slotDecoSize: 0 }
  },
  armchair: {
    name: 'sitLivingQA_01_country01',
    objdInstance: 0xf135n,
    category: 'seating',
    tuningName: 'object_sitLivingQA_01',
    tuningId: 0x9e59n,
    rigSlotInstance: 0xcd86a76f03b9831fn,
    footprintInstance: 0xb9a71a025553bc14n,
    modlBounds: { min: [-0.444, 0, -0.452], max: [0.443, 1.083, 0.347] },
    contactHeight: 0.425,
    cobj: { placementFlagsLow: 0x00001000, slotTypeSet: 0x0n, slotDecoSize: 0 }
  }
}

/**
 * The measured donor laid over the K1 base. `envelope` is the space a creation may fill, which can be a little taller
 * than the donor's own MODL bounds (see BLENDER_ARCHETYPES). Stays a placeholder while BORROWED_FROM_K1 is not empty.
 */
export function measuredDonorProfile(archetype: FurnitureArchetype, envelope: BoundingBox3D): DonorProfile {
  const measured = MEASURED_DONORS[archetype]
  const base = K1_DECOR_DONOR_PROFILE
  const category: ArchetypeCapCategory = measured.category
  return {
    ...base,
    id: `${measured.name}@${DONOR_GAME_VERSION}`,
    gameVersion: DONOR_GAME_VERSION,
    isPlaceholder: true,
    archetypeCategory: category,
    rigKey: { type: RESOURCE_TYPES.RIG, group: 0, instance: measured.rigSlotInstance },
    slotKey: { type: RESOURCE_TYPES.RSLT, group: 0, instance: measured.rigSlotInstance },
    footprintKey: { type: RESOURCE_TYPES.FTPT, group: 0, instance: measured.footprintInstance },
    tuningName: measured.tuningName,
    tuningId: measured.tuningId,
    cobj: { ...base.cobj, ...measured.cobj },
    envelope
  }
}

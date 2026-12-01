// The 9 base-game donors every Studio 3D kind borrows its rig, slots, footprint and tuning from: one home for Picture
// (wall painting, rug), Describe and Modular decor (tabletop decor, table plant, floor plant) and Furniture (side
// table, lamp, dining chair, armchair).
//
// Measured read-only on Tylers_PC from game 1.128.90.1030, from the winning ClientDeltaBuild0.package copies (each
// donor's OBJD, COBJ, MODL and MLODs are all overridden there; ClientFullBuild0 holds older copies). Numbers only, no
// EA bytes: docs/research/v070-spikes.md §1.4. Fields the compiler writes that the donors do not give in full are
// listed in NOT_FROM_DONOR and still come from the K1 base. Since v0.6.0 no profile is a placeholder: Tyler approved
// shipping after a live 1.129.39.1030 Main Menu boot with zero crashes (v070-spikes.md §1.5).
import type { Vec3 } from '../../../../shared/model.ts'
import { K1_DECOR_DONOR_PROFILE } from '../k1-cube.ts'
import {
  type ArchetypeCapCategory,
  type BoundingBox3D,
  type DonorCobjConfig,
  type DonorLightConfig,
  type DonorProfile,
  RESOURCE_TYPES,
  SHADER_HASHES
} from '../types.ts'

export const DONOR_GAME_VERSION = '1.128.90.1030'

export type FurnitureArchetype = 'side-table' | 'lamp' | 'dining-chair' | 'armchair'

export const FURNITURE_ARCHETYPES: readonly FurnitureArchetype[] = ['side-table', 'lamp', 'dining-chair', 'armchair']

export type DonorArchetype = 'wall-painting' | 'rug' | 'tabletop-decor' | 'table-plant' | 'floor-plant' | FurnitureArchetype

export const DONOR_ARCHETYPES: readonly DonorArchetype[] = [
  'wall-painting',
  'rug',
  'tabletop-decor',
  'table-plant',
  'floor-plant',
  ...FURNITURE_ARCHETYPES
]

/**
 * What the compiler writes that the donors do not give in full (v070-spikes.md §1.4), so it still comes from the K1
 * base or the compiler's own layout.
 */
export const NOT_FROM_DONOR = [
  'OBJD: the encoder writes Unknown1, Unknown3, IsBaby, ThumbnailGeometryState and NegativeEnvironmentScore (as 0), which the donors leave out',
  'OBJD: property 0x6ed6c8e9 (4 bytes, 0 on every donor) is not written',
  'OBJD: PositiveEnvironmentScore and Unknown2 are written as 0 where a donor leaves them out',
  'COBJ: swatchColorsSortPriority (65535 on every donor; the compiler writes each color’s own sort order)',
  'COBJ: fallbackObjectKey (only the instance was measured on rug, side table and chairs; ours is the zero key)',
  'RCOL: modlOpaque20 (only bytes 4, 10, 11 and 12 were measured)',
  'RCOL: matdUnknown2 (0 in the profile; the encoder writes each MTRL block’s value byte count, as every live 1.129 MATD does)',
  'RCOL: LOD ids, LOD distances and MLOD groups (donors have 2 to 6 LODs; the compiler writes 3)',
  'RCOL: VRTF format codes (donors use packed vertices; the compiler writes float3/float3/float2)',
  'LITE: the lamp writes its own light at its own MODL instance with the donor’s measured values; only its height is scaled to the custom lamp, and the field names past intensity are inferred'
] as const

export interface MeasuredDonor {
  /** The donor object's name in the game files. */
  name: string
  objdInstance: bigint
  category: ArchetypeCapCategory
  tuningName: string
  /** OBJD TuningID, a plain little-endian u64 that matches the live tuning instance. */
  tuningId: bigint
  rigInstance: bigint
  /** 0 on the wall painting, which has no slot key; every other donor uses its rig instance. */
  slotInstance: bigint
  modelInstance: bigint
  footprintInstance: bigint
  /** OBJD Components: 7 hashes on the wall painting, 8 on the rest. */
  components: readonly number[]
  /** OBJD PositiveEnvironmentScore, 0 where the donor leaves it out. */
  positiveEnvScore: number
  /** OBJD Unknown2, 0 where the donor leaves it out. */
  objdUnknown2: number
  /** The donor MODL's bounds (Y-up metres, +Z front). */
  modlBounds: { min: Vec3; max: Vec3 }
  /** Seat or table-top height, where the donor has one. */
  contactHeight: number | null
  cobj: Pick<
    DonorCobjConfig,
    | 'devCategoryFlags'
    | 'productStyles'
    | 'auralMaterials'
    | 'unused'
    | 'placementFlagsHigh'
    | 'placementFlagsLow'
    | 'slotTypeSet'
    | 'slotDecoSize'
    | 'tags'
    | 'sellingPoints'
  >
  shaderHash: number
  meshFlags: number
  /** The donor's own lamp light, measured from its LITE (lamp only). */
  light?: DonorLightConfig
}

const SEVEN_COMPONENTS = [0x222e5f81, 0xee17c6ad, 0xc807312a, 0x5e19d274, 0x0555bf01, 0x73cb32c9, 0x3fc40859] as const
const EIGHT_COMPONENTS = [0x222e5f81, 0xee17c6ad, 0xc807312a, 0x2ef1e401, 0x5e19d274, 0x0555bf01, 0x73cb32c9, 0x3fc40859] as const

/** FNV-32 offset basis: EA's "no sound" aural hash, in the third aural material and the quality and ambient fields. */
const NO_SOUND = 0x811c9dc5

const style = (instance: bigint) => [{ type: 0x9f5cff10, group: 0, instance }]
const aural = (a: number, b: number) => [a, b, NO_SOUND] as const
const points = (...pairs: [number, number][]) => pairs.map(([commodity, amount]) => ({ commodity, amount }))

const PHONG_MESH = { shaderHash: SHADER_HASHES.Phong, meshFlags: 0x1850 } as const

export const MEASURED_DONORS: Readonly<Record<DonorArchetype, MeasuredDonor>> = {
  'wall-painting': {
    name: 'paintWallQA2x1x2_01_set1',
    objdInstance: 0x097cn,
    category: 'decor',
    tuningName: 'object_painting',
    tuningId: 0x3a69n,
    rigInstance: 0xde6f093068c5c614n,
    slotInstance: 0n,
    modelInstance: 0xde6f093068c5c614n,
    footprintInstance: 0xde6f093068c5c614n,
    components: SEVEN_COMPONENTS,
    positiveEnvScore: 8,
    objdUnknown2: 0,
    modlBounds: { min: [-0.7143, -0.1585, 0], max: [0.7143, 1.6556, 0.0681] },
    contactHeight: null,
    cobj: {
      devCategoryFlags: 0xa0,
      productStyles: style(0x9609n),
      auralMaterials: aural(0x9375c65e, 0x9375c65e),
      unused: [0, 0x80, 0x1],
      placementFlagsHigh: 0x4000,
      placementFlagsLow: 0x6,
      slotTypeSet: 0n,
      slotDecoSize: 0,
      tags: [0x1be, 0x4ed, 0x4801a, 0x1e801, 0x54f, 0xc9, 0x5f, 0x6b, 0x803, 0x1e4, 0x990, 0x1e804, 0x789, 0x81c, 0x37e, 0x983, 0x855, 0x85c, 0xaea],
      sellingPoints: points([739, 2], [3166, 0])
    },
    ...PHONG_MESH
  },
  rug: {
    name: 'rugC2x2_01_set1',
    objdInstance: 0x404fn,
    category: 'decor',
    tuningName: 'object_rug',
    tuningId: 0x3a6en,
    rigInstance: 0x67980e6e0dc13db6n,
    slotInstance: 0x67980e6e0dc13db6n,
    modelInstance: 0xa0de74c529db409en,
    footprintInstance: 0x2a622e59047fdca8n,
    components: EIGHT_COMPONENTS,
    positiveEnvScore: 0,
    objdUnknown2: 1,
    modlBounds: { min: [-0.925, 0.006, -0.925], max: [0.925, 0.006, 0.925] },
    contactHeight: null,
    cobj: {
      devCategoryFlags: 0x80,
      productStyles: style(0x5c04n),
      auralMaterials: aural(0x8fcd7364, 0x8fcd7364),
      unused: [0, 0x4080, 0],
      placementFlagsHigh: 0,
      placementFlagsLow: 0,
      slotTypeSet: 0n,
      slotDecoSize: 0,
      tags: [0x667, 0x4ed, 0xc6, 0x125, 0x5a, 0x789, 0x81c, 0x815, 0x7e4, 0x5f8],
      sellingPoints: []
    },
    shaderHash: SHADER_HASHES.Rug,
    meshFlags: 0x1840
  },
  'tabletop-decor': {
    name: 'sculptTableFCHenBasket_01_set1',
    objdInstance: 0x61c3n,
    category: 'decor',
    tuningName: 'object_sculpture',
    tuningId: 0x3a71n,
    rigInstance: 0x6c9487841902a79fn,
    slotInstance: 0x6c9487841902a79fn,
    modelInstance: 0x8393f4f7827b522en,
    footprintInstance: 0x8393f4f7827b522en,
    components: EIGHT_COMPONENTS,
    positiveEnvScore: 5,
    objdUnknown2: 0,
    modlBounds: { min: [-0.268, 0, -0.217], max: [0.268, 0.436, 0.217] },
    contactHeight: null,
    cobj: {
      devCategoryFlags: 0x80,
      productStyles: style(0x9615n),
      auralMaterials: aural(0xee29abf7, 0x754e2f8b),
      unused: [0, 0x80, 0],
      placementFlagsHigh: 0,
      placementFlagsLow: 0,
      slotTypeSet: 0xe0e05e611f225c2bn,
      slotDecoSize: 2,
      tags: [0x4ed, 0xc8, 0x5a, 0x69, 0x1e4, 0x8a1, 0x485, 0xc65, 0x789, 0x3060, 0xcc9, 0x304a, 0x855, 0x85b],
      sellingPoints: points([739, 2], [3166, 0])
    },
    ...PHONG_MESH
  },
  'table-plant': {
    name: 'plantPotTableSC_03_set1',
    objdInstance: 0x61afn,
    category: 'decor',
    tuningName: 'object_plant_non_gardening_generic',
    tuningId: 0x12ea3n,
    rigInstance: 0x0b23ee142879798cn,
    slotInstance: 0x0b23ee142879798cn,
    modelInstance: 0xf7207370e5a89cfbn,
    footprintInstance: 0xf7207370e5a89cfbn,
    components: EIGHT_COMPONENTS,
    positiveEnvScore: 2,
    objdUnknown2: 0,
    modlBounds: { min: [-0.19, 0, -0.19], max: [0.19, 0.455, 0.19] },
    contactHeight: null,
    cobj: {
      devCategoryFlags: 0x80,
      productStyles: style(0xe596n),
      auralMaterials: aural(0x48896d1c, 0x48896d1c),
      unused: [0, 0x80, 0],
      placementFlagsHigh: 0,
      placementFlagsLow: 0x800,
      slotTypeSet: 0xe0e05e611f225c2bn,
      slotDecoSize: 1,
      tags: [0x664, 0xaba, 0xca, 0x45, 0x69, 0xc82, 0x990, 0x1e804, 0x83c, 0x789, 0x81c, 0x478, 0x8dc, 0xc00f, 0x479],
      sellingPoints: points([739, 1], [3166, 0])
    },
    ...PHONG_MESH
  },
  'floor-plant': {
    name: 'plantPotFloorSC_01_set1',
    objdInstance: 0x4fb8n,
    category: 'decor',
    tuningName: 'object_plant_non_gardening_generic',
    tuningId: 0x12ea3n,
    rigInstance: 0xf81ed3845ff2286fn,
    slotInstance: 0xf81ed3845ff2286fn,
    modelInstance: 0xf81ed3845ff2286fn,
    footprintInstance: 0xf81ed3845ff2286fn,
    components: EIGHT_COMPONENTS,
    positiveEnvScore: 5,
    objdUnknown2: 0,
    modlBounds: { min: [-0.389, 0, -0.372], max: [0.372, 1.319, 0.372] },
    contactHeight: null,
    cobj: {
      devCategoryFlags: 0x80,
      productStyles: style(0xe596n),
      auralMaterials: aural(0x754e2f8b, 0x754e2f8b),
      unused: [0, 0x80, 0],
      placementFlagsHigh: 0,
      placementFlagsLow: 0x800,
      slotTypeSet: 0n,
      slotDecoSize: 0,
      tags: [0x664, 0xaba, 0xca, 0x45, 0x69, 0xc82, 0x990, 0x1e804, 0x789, 0x81c, 0x478, 0x8dc, 0xc00f],
      sellingPoints: points([739, 1], [3166, 0])
    },
    ...PHONG_MESH
  },
  'side-table': {
    name: 'tableEndQA1x1_01_country01',
    objdInstance: 0xd4fan,
    category: 'decor',
    // object_tableGeneric (0x12E79) is still live on 68 other OBJDs, but this donor now points here.
    tuningName: 'object_TableEnd',
    tuningId: 0x25f6an,
    rigInstance: 0x7e047f5bb883f702n,
    slotInstance: 0x7e047f5bb883f702n,
    modelInstance: 0x7e047f5bb883f702n,
    footprintInstance: 0x5957371ca8d0a4c9n,
    components: EIGHT_COMPONENTS,
    positiveEnvScore: 0,
    objdUnknown2: 0,
    modlBounds: { min: [-0.423, 0, -0.36], max: [0.423, 0.741, 0.333] },
    contactHeight: 0.741,
    cobj: {
      devCategoryFlags: 0x80,
      productStyles: style(0x9609n),
      auralMaterials: aural(0x7aab588a, 0x433616ce),
      unused: [0, 0x1000, 0x20],
      placementFlagsHigh: 0,
      placementFlagsLow: 0,
      slotTypeSet: 0n,
      slotDecoSize: 0,
      tags: [0x4ed, 0x463, 0xd5, 0x5c, 0x3f1, 0x98d, 0x9d4, 0xc48, 0xc3d, 0x1e804, 0x789, 0x81c, 0xc3e, 0xc00f, 0x1e6],
      sellingPoints: points([3166, 0])
    },
    ...PHONG_MESH
  },
  lamp: {
    name: 'lightTableQA_01_set1',
    objdInstance: 0x047bn,
    category: 'decor',
    // object_lightTableQA_01 (0x8EBF) no longer exists in the live game's tuning.
    tuningName: 'object_light_table',
    tuningId: 0x3a59n,
    rigInstance: 0xf621777c038aec96n,
    slotInstance: 0xf621777c038aec96n,
    modelInstance: 0x1d08ce7254c5830bn,
    footprintInstance: 0x1d08ce7254c5830bn,
    components: EIGHT_COMPONENTS,
    positiveEnvScore: 0,
    objdUnknown2: 0,
    modlBounds: { min: [-0.207, 0, -0.207], max: [0.207, 0.675, 0.207] },
    contactHeight: null,
    cobj: {
      devCategoryFlags: 0xa0,
      productStyles: style(0x9609n),
      auralMaterials: aural(0x9375c65e, 0x9375c65e),
      unused: [0, 0x20, 0],
      placementFlagsHigh: 0,
      placementFlagsLow: 0x1000,
      slotTypeSet: 0xe0e05e611f225c2bn,
      slotDecoSize: 2,
      tags: [0x665, 0x4ed, 0x1e801, 0xcb, 0x5f, 0xc82, 0xc48, 0xc3d, 0xc65, 0x789, 0x81c, 0x3060, 0x304a, 0xc3e, 0xc00f, 0x85b],
      sellingPoints: points([2398, 10], [3166, 0])
    },
    // LITE v8 at the donor's MODL instance, group 0: one light, no occluder records (v070-spikes.md §1.4 D).
    light: {
      version: 8,
      referenceTop: 0.675,
      lights: [
        {
          type: 5,
          position: [0, 0.548058, 0],
          color: [1, 0.98, 0.78],
          intensity: 100,
          falloff: [0.15, 4, 0.2],
          mode: 0,
          tint: [1, 1, 1, 1],
          shape: [0, 1, 0, 40, 1, 55, 0.4, 0.4, 0.3, 0],
          flags: 0
        }
      ]
    },
    ...PHONG_MESH
  },
  'dining-chair': {
    name: 'sitDiningQA_01_country01',
    objdInstance: 0xceb2n,
    category: 'seating',
    tuningName: 'object_sitDiningQA_01',
    tuningId: 0x8f54n,
    rigInstance: 0x1194cab67150d15fn,
    slotInstance: 0x1194cab67150d15fn,
    modelInstance: 0x4b7fcc5ca56e2e54n,
    footprintInstance: 0x4b7fcc5ca56e2e54n,
    components: EIGHT_COMPONENTS,
    positiveEnvScore: 0,
    objdUnknown2: 0,
    modlBounds: { min: [-0.4266, -0.0001, -0.4266], max: [0.4266, 1.0883, 0.4266] },
    contactHeight: 0.481,
    cobj: {
      devCategoryFlags: 0x80,
      productStyles: style(0x9609n),
      auralMaterials: aural(0x7aab588a, 0x5180a26b),
      unused: [0, 0x800, 0x4],
      placementFlagsHigh: 0,
      placementFlagsLow: 0x1000,
      slotTypeSet: 0x3ddfe3ee4cf7c09en,
      slotDecoSize: 0,
      tags: [0x4ed, 0xaba, 0xd9, 0x44, 0x5c, 0x3ee, 0x98d, 0xc48, 0xc3d, 0x1e804, 0x789, 0x81c, 0xe018, 0xc3e, 0xc00f, 0x85c, 0x68c],
      sellingPoints: points([784, 1], [3166, 0])
    },
    ...PHONG_MESH
  },
  armchair: {
    name: 'sitLivingQA_01_country01',
    objdInstance: 0xf135n,
    category: 'seating',
    tuningName: 'object_sitLivingQA_01',
    tuningId: 0x9e59n,
    rigInstance: 0xcd86a76f03b9831fn,
    slotInstance: 0xcd86a76f03b9831fn,
    modelInstance: 0xb9a71a025553bc14n,
    footprintInstance: 0xb9a71a025553bc14n,
    components: EIGHT_COMPONENTS,
    positiveEnvScore: 0,
    objdUnknown2: 0,
    modlBounds: { min: [-0.444, 0, -0.452], max: [0.443, 1.083, 0.347] },
    contactHeight: 0.425,
    cobj: {
      devCategoryFlags: 0x80,
      productStyles: [],
      auralMaterials: aural(0x7aab588a, 0x5180a26b),
      unused: [0, 0x80000000, 0x20],
      placementFlagsHigh: 0,
      placementFlagsLow: 0x1000,
      slotTypeSet: 0xa7f713203b98169en,
      slotDecoSize: 0,
      tags: [0x4ed, 0xdd, 0x44, 0x5c, 0x98d, 0x3e5, 0xc48, 0xc3d, 0x1e804, 0x789, 0x81c, 0x756, 0x457, 0xe018, 0xc3e, 0xc00f, 0x85c, 0x68c],
      sellingPoints: points([784, 7], [3166, 0])
    },
    ...PHONG_MESH
  }
}

/** COBJ fields that are the same on all 9 live donors. */
const LIVE_COBJ = {
  version: 0x1a,
  commonBlockVersion: 11,
  auralMaterialsVersion: 1,
  auralPropertiesVersion: 5,
  auralQuality: NO_SOUND,
  auralAmbientObject: NO_SOUND,
  packId: 0,
  packFlags: 0,
  stateUsage: 0,
  fenceHeight: 1,
  isStackable: 1,
  canItemDepreciate: 1,
  variantThumbImageHash: 0n
} as const satisfies Partial<DonorCobjConfig>

/** RCOL fields that are the same on all 9 live donors. */
const LIVE_RCOL = {
  rcolVersion: 3,
  modlVersion: 0x300,
  mlodVersion: 0x205,
  vrtfVersion: 2,
  vbufVersion: 0x101,
  ibufVersion: 2,
  ibufFlags: 1,
  matdVersion: 0x103,
  matdTag: 'MTRL',
  matdUnknown1: 0,
  matdUnknown3: 0,
  isVideoSurface: 0,
  isPaintingSurface: 0,
  mtstVersion: 0x300,
  chunkKeyGroup: 0
} as const

/**
 * The measured donor laid over the K1 base. `envelope` is the space a creation may fill (kept as the same object, so a
 * template and its fit rules share one space); it defaults to a copy of the donor's own MODL bounds. Not a placeholder
 * since v0.6.0: Tyler approved shipping after a live Sims 4 1.129.39.1030 boot to the Main Menu with zero crashes or
 * exceptions (2026-11-29).
 */
export function shippedDonorProfile(archetype: DonorArchetype, envelope?: BoundingBox3D): DonorProfile {
  const m = MEASURED_DONORS[archetype]
  const base = K1_DECOR_DONOR_PROFILE
  return {
    ...base,
    id: `${m.name}@${DONOR_GAME_VERSION}`,
    gameVersion: DONOR_GAME_VERSION,
    isPlaceholder: false,
    archetypeCategory: m.category,
    rigKey: { type: RESOURCE_TYPES.RIG, group: 0, instance: m.rigInstance },
    slotKey: m.slotInstance === 0n ? { type: 0, group: 0, instance: 0n } : { type: RESOURCE_TYPES.RSLT, group: 0, instance: m.slotInstance },
    footprintKey: { type: RESOURCE_TYPES.FTPT, group: 0, instance: m.footprintInstance },
    tuningName: m.tuningName,
    tuningId: m.tuningId,
    components: m.components,
    objdUnknown1: 0,
    objdUnknown2: m.objdUnknown2,
    objdUnknown3: 0n,
    objdUnknown4: [],
    thumbnailGeometryState: 0,
    positiveEnvScore: m.positiveEnvScore,
    negativeEnvScore: 0,
    envScoreEmotionTags: [],
    envScoreEmotionTags32: [],
    envScores: [],
    cobj: { ...base.cobj, ...LIVE_COBJ, ...m.cobj },
    rcol: { ...base.rcol, ...LIVE_RCOL, shaderHash: m.shaderHash, meshFlags: m.meshFlags },
    envelope: envelope ?? { min: [...m.modlBounds.min], max: [...m.modlBounds.max] },
    ...(m.light !== undefined ? { light: m.light } : {})
  }
}

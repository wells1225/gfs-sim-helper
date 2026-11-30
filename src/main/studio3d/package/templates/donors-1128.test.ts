// @vitest-environment node
import { describe, expect, it } from 'vitest'
import type { Vec3 } from '../../../../shared/model.ts'
import { createGoldenCubeInput } from '../k1-cube.ts'
import { compileObjectPackage } from '../compile.ts'
import { decodePackage } from '../decode.ts'
import {
  DONOR_ARCHETYPES,
  DONOR_GAME_VERSION,
  type DonorArchetype,
  MEASURED_DONORS,
  NOT_FROM_DONOR,
  shippedDonorProfile
} from './donors-1128.ts'

// Pinned from docs/research/v070-spikes.md §1.4 (live ClientDeltaBuild0.package, game 1.128.90.1030).
const SEVEN = [0x222e5f81, 0xee17c6ad, 0xc807312a, 0x5e19d274, 0x0555bf01, 0x73cb32c9, 0x3fc40859]
const EIGHT = [0x222e5f81, 0xee17c6ad, 0xc807312a, 0x2ef1e401, 0x5e19d274, 0x0555bf01, 0x73cb32c9, 0x3fc40859]

const TABLE: Record<
  DonorArchetype,
  {
    objd: number
    tuning: [string, bigint]
    rig: bigint
    model: bigint
    footprint: bigint
    posEnv: number
    unknown2: number
    devCat: number
    style: bigint | null
    aural: [number, number]
    unused: [number, number, number]
    placement: [number, number]
    slot: [bigint, number]
    sellingPoints: [number, number][]
    tagCount: number
  }
> = {
  'wall-painting': { objd: 0x097c, tuning: ['object_painting', 0x3a69n], rig: 0xde6f093068c5c614n, model: 0xde6f093068c5c614n, footprint: 0xde6f093068c5c614n, posEnv: 8, unknown2: 0, devCat: 0xa0, style: 0x9609n, aural: [0x9375c65e, 0x9375c65e], unused: [0, 0x80, 0x1], placement: [0x4000, 0x6], slot: [0n, 0], sellingPoints: [[739, 2], [3166, 0]], tagCount: 19 },
  rug: { objd: 0x404f, tuning: ['object_rug', 0x3a6en], rig: 0x67980e6e0dc13db6n, model: 0xa0de74c529db409en, footprint: 0x2a622e59047fdca8n, posEnv: 0, unknown2: 1, devCat: 0x80, style: 0x5c04n, aural: [0x8fcd7364, 0x8fcd7364], unused: [0, 0x4080, 0], placement: [0, 0], slot: [0n, 0], sellingPoints: [], tagCount: 10 },
  'tabletop-decor': { objd: 0x61c3, tuning: ['object_sculpture', 0x3a71n], rig: 0x6c9487841902a79fn, model: 0x8393f4f7827b522en, footprint: 0x8393f4f7827b522en, posEnv: 5, unknown2: 0, devCat: 0x80, style: 0x9615n, aural: [0xee29abf7, 0x754e2f8b], unused: [0, 0x80, 0], placement: [0, 0], slot: [0xe0e05e611f225c2bn, 2], sellingPoints: [[739, 2], [3166, 0]], tagCount: 14 },
  'table-plant': { objd: 0x61af, tuning: ['object_plant_non_gardening_generic', 0x12ea3n], rig: 0x0b23ee142879798cn, model: 0xf7207370e5a89cfbn, footprint: 0xf7207370e5a89cfbn, posEnv: 2, unknown2: 0, devCat: 0x80, style: 0xe596n, aural: [0x48896d1c, 0x48896d1c], unused: [0, 0x80, 0], placement: [0, 0x800], slot: [0xe0e05e611f225c2bn, 1], sellingPoints: [[739, 1], [3166, 0]], tagCount: 15 },
  'floor-plant': { objd: 0x4fb8, tuning: ['object_plant_non_gardening_generic', 0x12ea3n], rig: 0xf81ed3845ff2286fn, model: 0xf81ed3845ff2286fn, footprint: 0xf81ed3845ff2286fn, posEnv: 5, unknown2: 0, devCat: 0x80, style: 0xe596n, aural: [0x754e2f8b, 0x754e2f8b], unused: [0, 0x80, 0], placement: [0, 0x800], slot: [0n, 0], sellingPoints: [[739, 1], [3166, 0]], tagCount: 13 },
  'side-table': { objd: 0xd4fa, tuning: ['object_TableEnd', 0x25f6an], rig: 0x7e047f5bb883f702n, model: 0x7e047f5bb883f702n, footprint: 0x5957371ca8d0a4c9n, posEnv: 0, unknown2: 0, devCat: 0x80, style: 0x9609n, aural: [0x7aab588a, 0x433616ce], unused: [0, 0x1000, 0x20], placement: [0, 0], slot: [0n, 0], sellingPoints: [[3166, 0]], tagCount: 15 },
  lamp: { objd: 0x047b, tuning: ['object_light_table', 0x3a59n], rig: 0xf621777c038aec96n, model: 0x1d08ce7254c5830bn, footprint: 0x1d08ce7254c5830bn, posEnv: 0, unknown2: 0, devCat: 0xa0, style: 0x9609n, aural: [0x9375c65e, 0x9375c65e], unused: [0, 0x20, 0], placement: [0, 0x1000], slot: [0xe0e05e611f225c2bn, 2], sellingPoints: [[2398, 10], [3166, 0]], tagCount: 16 },
  'dining-chair': { objd: 0xceb2, tuning: ['object_sitDiningQA_01', 0x8f54n], rig: 0x1194cab67150d15fn, model: 0x4b7fcc5ca56e2e54n, footprint: 0x4b7fcc5ca56e2e54n, posEnv: 0, unknown2: 0, devCat: 0x80, style: 0x9609n, aural: [0x7aab588a, 0x5180a26b], unused: [0, 0x800, 0x4], placement: [0, 0x1000], slot: [0x3ddfe3ee4cf7c09en, 0], sellingPoints: [[784, 1], [3166, 0]], tagCount: 17 },
  armchair: { objd: 0xf135, tuning: ['object_sitLivingQA_01', 0x9e59n], rig: 0xcd86a76f03b9831fn, model: 0xb9a71a025553bc14n, footprint: 0xb9a71a025553bc14n, posEnv: 0, unknown2: 0, devCat: 0x80, style: null, aural: [0x7aab588a, 0x5180a26b], unused: [0, 0x80000000, 0x20], placement: [0, 0x1000], slot: [0xa7f713203b98169en, 0], sellingPoints: [[784, 7], [3166, 0]], tagCount: 18 }
}

describe('live ClientDeltaBuild0 donors (v070-spikes.md §1.4)', () => {
  it('covers all 9 archetypes on game 1.128.90.1030, every one still a placeholder until the live K1 check', () => {
    expect([...DONOR_ARCHETYPES].sort()).toEqual(Object.keys(TABLE).sort())
    for (const archetype of DONOR_ARCHETYPES) {
      const donor = shippedDonorProfile(archetype)
      expect(donor.gameVersion).toBe(DONOR_GAME_VERSION)
      expect(DONOR_GAME_VERSION).toBe('1.128.90.1030')
      expect(donor.isPlaceholder).toBe(true)
    }
    expect(NOT_FROM_DONOR.length).toBeGreaterThan(0)
  })

  it.each(DONOR_ARCHETYPES)('%s: OBJD keys, tuning, components and the measured OBJD values', (archetype) => {
    const want = TABLE[archetype]
    const measured = MEASURED_DONORS[archetype]
    const donor = shippedDonorProfile(archetype)
    expect(measured.objdInstance).toBe(BigInt(want.objd))
    expect([donor.tuningName, donor.tuningId]).toEqual(want.tuning)
    expect(donor.rigKey).toEqual({ type: 0x8eaf13de, group: 0, instance: want.rig })
    expect(measured.modelInstance).toBe(want.model)
    expect(donor.footprintKey).toEqual({ type: 0xd382bf57, group: 0, instance: want.footprint })
    expect(donor.slotKey).toEqual(
      archetype === 'wall-painting' ? { type: 0, group: 0, instance: 0n } : { type: 0xd3044521, group: 0, instance: want.rig }
    )
    expect(donor.components).toEqual(archetype === 'wall-painting' ? SEVEN : EIGHT)
    expect(donor.positiveEnvScore).toBe(want.posEnv)
    expect(donor.objdUnknown2).toBe(want.unknown2)
    expect([donor.objdUnknown1, donor.objdUnknown3, donor.thumbnailGeometryState, donor.negativeEnvScore]).toEqual([0, 0n, 0, 0])
    expect([donor.envScoreEmotionTags, donor.envScoreEmotionTags32, donor.envScores, donor.objdUnknown4]).toEqual([[], [], [], []])
  })

  it('carries each donor MODL\'s live bounds (§1.4 C)', () => {
    const bounds: Record<DonorArchetype, [Vec3, Vec3]> = {
      'wall-painting': [[-0.7143, -0.1585, 0], [0.7143, 1.6556, 0.0681]],
      rug: [[-0.925, 0.006, -0.925], [0.925, 0.006, 0.925]],
      'tabletop-decor': [[-0.2681, 0, -0.2172], [0.2681, 0.4362, 0.2172]],
      'table-plant': [[-0.1898, 0, -0.1898], [0.1898, 0.4548, 0.1898]],
      'floor-plant': [[-0.3887, 0, -0.3718], [0.3718, 1.3194, 0.3718]],
      'side-table': [[-0.4233, 0, -0.3601], [0.4233, 0.7414, 0.3334]],
      lamp: [[-0.2074, 0, -0.2074], [0.2074, 0.6755, 0.2074]],
      'dining-chair': [[-0.4266, -0.0001, -0.4266], [0.4266, 1.0883, 0.4266]],
      armchair: [[-0.4436, 0, -0.4521], [0.4433, 1.0828, 0.3473]]
    }
    for (const archetype of DONOR_ARCHETYPES) {
      const { min, max } = MEASURED_DONORS[archetype].modlBounds
      const [wantMin, wantMax] = bounds[archetype]
      for (let axis = 0; axis < 3; axis += 1) {
        expect(min[axis], `${archetype} min ${axis}`).toBeCloseTo(wantMin[axis]!, 2)
        expect(max[axis], `${archetype} max ${axis}`).toBeCloseTo(wantMax[axis]!, 2)
      }
    }
  })

  it('fixes the deleted lamp tuning and the outdated side-table tuning (§1.3 item 3)', () => {
    expect(shippedDonorProfile('lamp')).toMatchObject({ tuningName: 'object_light_table', tuningId: 0x3a59n })
    expect(shippedDonorProfile('side-table')).toMatchObject({ tuningName: 'object_TableEnd', tuningId: 0x25f6an })
  })

  it.each(DONOR_ARCHETYPES)('%s: COBJ 0x1A / block 11 / aural 5 with the measured catalog fields', (archetype) => {
    const want = TABLE[archetype]
    const { cobj } = shippedDonorProfile(archetype)
    expect([cobj.version, cobj.commonBlockVersion, cobj.auralMaterialsVersion, cobj.auralPropertiesVersion]).toEqual([0x1a, 11, 1, 5])
    expect(cobj.auralMaterials).toEqual([...want.aural, 0x811c9dc5])
    expect([cobj.auralQuality, cobj.auralAmbientObject]).toEqual([0x811c9dc5, 0x811c9dc5])
    expect(cobj.devCategoryFlags).toBe(want.devCat)
    expect(cobj.productStyles).toEqual(want.style === null ? [] : [{ type: 0x9f5cff10, group: 0, instance: want.style }])
    expect(cobj.unused).toEqual(want.unused)
    expect([cobj.placementFlagsHigh, cobj.placementFlagsLow]).toEqual(want.placement)
    expect([cobj.slotTypeSet, cobj.slotDecoSize]).toEqual(want.slot)
    expect(cobj.sellingPoints).toEqual(want.sellingPoints.map(([commodity, amount]) => ({ commodity, amount })))
    expect(cobj.tags).toHaveLength(want.tagCount)
    expect([cobj.packId, cobj.packFlags, cobj.stateUsage, cobj.fenceHeight, cobj.isStackable, cobj.canItemDepreciate]).toEqual([0, 0, 0, 1, 1, 1])
    expect(cobj.variantThumbImageHash).toBe(0n)
  })

  it('pins the 32-bit tags of one donor exactly', () => {
    expect(shippedDonorProfile('lamp').cobj.tags).toEqual([
      0x665, 0x4ed, 0x1e801, 0xcb, 0x5f, 0xc82, 0xc48, 0xc3d, 0xc65, 0x789, 0x81c, 0x3060, 0x304a, 0xc3e, 0xc00f, 0x85b
    ])
  })

  it.each(DONOR_ARCHETYPES)('%s: RCOL versions, shader and mesh flags', (archetype) => {
    const { rcol } = shippedDonorProfile(archetype)
    expect([rcol.rcolVersion, rcol.modlVersion, rcol.mlodVersion, rcol.vrtfVersion, rcol.vbufVersion]).toEqual([3, 0x300, 0x205, 2, 0x101])
    expect([rcol.ibufVersion, rcol.ibufFlags, rcol.matdVersion, rcol.matdTag, rcol.mtstVersion]).toEqual([2, 1, 0x103, 'MTRL', 0x300])
    expect([rcol.matdUnknown1, rcol.matdUnknown3, rcol.isVideoSurface, rcol.isPaintingSurface, rcol.chunkKeyGroup]).toEqual([0, 0, 0, 0, 0])
    expect(rcol.shaderHash).toBe(archetype === 'rug' ? 0x2a72b9a1 : 0xb9105a6d)
    expect(rcol.meshFlags).toBe(archetype === 'rug' ? 0x1840 : 0x1850)
  })

  it.each(DONOR_ARCHETYPES)('%s: a compiled cube decodes with no COBJ bytes left over and no mesh problems', (archetype) => {
    // A roomy envelope: this checks the donor's format fields, not whether a cube fits a painting.
    const donor = { ...shippedDonorProfile(archetype), envelope: { min: [-1, -1, -1] as Vec3, max: [1, 2, 1] as Vec3 } }
    const compiled = compileObjectPackage({ ...createGoldenCubeInput({ donor, sizeMeters: 0.1 }), allowPlaceholderDonor: true })
    expect(compiled.ok, compiled.ok ? '' : compiled.reasons.join('; ')).toBe(true)
    if (!compiled.ok) return
    const decoded = decodePackage(compiled.bytes)
    const cobj = decoded.resources.find((r) => r.decoded.kind === 'COBJ')?.decoded
    if (cobj?.kind !== 'COBJ') throw new Error('no COBJ')
    expect(cobj.value).toMatchObject({ version: 0x1a, auralPropertiesVersion: 5, trailingBytes: 0 })
    for (const res of decoded.resources) {
      expect(res.decoded.kind).not.toBe('error')
      if (res.decoded.kind === 'MLOD') for (const mesh of res.decoded.value.lod.meshes) expect(mesh.problems).toEqual([])
    }
  })
})

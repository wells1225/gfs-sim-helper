// @vitest-environment node
import { describe, expect, it } from 'vitest'
import { admitThemePack } from './admit.ts'
import { fnv32, fnv64, fnv64Bit62, fnv64HighBit, stblInstanceId, TUNING_TYPE_IDS } from '../maker/pack.ts'
import { fnv24 } from '../simdata/hash.ts'
import { COMPILER_CAPS } from '../studio3d/package/types.ts'
import {
  THEMEPACK_CAPS,
  THEMEPACK_DENY_CODES,
  THEMEPACK_FORBIDDEN_TYPES,
  THEMEPACK_ID_RANGES,
  THEMEPACK_NAMESPACE_PREFIX,
  THEMEPACK_OBJECT_TYPES as T,
  THEMEPACK_SIMDATA_TYPE,
  THEMEPACK_STBL_GROUP,
  THEMEPACK_STBL_TYPE,
  THEMEPACK_STRINGS_OWNER,
  THEMEPACK_TUNING_TYPES,
  themePackIdWidth,
  themePackSimDataRule
} from '../../shared/themepack.ts'
import type {
  ThemePackAdmitInput,
  ThemePackAdmitVerdict,
  ThemePackDenyCode,
  ThemePackIdWidth,
  ThemePackObjectEntry,
  ThemePackResourceEntry,
  ThemePackTuningEntry,
  ThemePackTuningType
} from '../../shared/themepack.ts'

// ── Builders for a valid pack

const PACK = 'cozy-cabin'
const MIB = 1024 * 1024

const seedFor = (pack: string, owner: string, rest: string): string => `${THEMEPACK_NAMESPACE_PREFIX}${pack}:${owner}:${rest}`

const id64 = (seed: string): bigint => fnv64HighBit(seed)
const id63 = (seed: string): bigint => fnv64Bit62(seed)
const id32 = (seed: string): bigint => BigInt((fnv32(seed) | 0x80000000) >>> 0)
const id31 = (seed: string): bigint => BigInt(((fnv32(seed) & 0x3fffffff) | 0x40000000) >>> 0)
const idFor = (width: ThemePackIdWidth, seed: string): bigint => (width === 64 ? id64(seed) : width === 63 ? id63(seed) : width === 32 ? id32(seed) : id31(seed))

interface ObjectSpec {
  id: string
  category?: 'decor' | 'seating'
  lamp?: boolean
  swatches?: number
  lods?: number
  dstPerSwatch?: number
}

function objectResources(pack: string, spec: ObjectSpec): ThemePackResourceEntry[] {
  const owner = spec.id
  const res = (type: number, rest: string, group = 0): ThemePackResourceEntry => {
    const nameSeed = seedFor(pack, owner, rest)
    // Catalog resources (OBJD and COBJ) use 63-bit IDs; every other object resource uses 64-bit IDs.
    const id = type === T.OBJD || type === T.COBJ ? id63 : id64
    return { type, group, instance: id(nameSeed), byteLength: 256, nameSeed, owner }
  }
  const swatches = spec.swatches ?? 1
  const out: ThemePackResourceEntry[] = []
  for (let s = 0; s < swatches; s += 1) out.push(res(T.OBJD, `objd:${s}`), res(T.COBJ, `cobj:${s}`))
  out.push(res(T.MODL, 'model'))
  for (let l = 0; l < (spec.lods ?? 1); l += 1) out.push(res(T.MLOD, 'model', l + 1))
  for (let s = 0; s < swatches; s += 1) {
    for (let d = 0; d < (spec.dstPerSwatch ?? 1); d += 1) out.push(res(T.DST, `dst:${s}:${d}`))
  }
  if (spec.lamp === true) out.push(res(T.LITE, 'model'))
  return out
}

function objectEntry(spec: ObjectSpec): ThemePackObjectEntry {
  const lods = spec.lods ?? 1
  const triangles = [12, 8, 4]
  return {
    id: spec.id,
    category: spec.category ?? 'decor',
    isLamp: spec.lamp === true,
    meshes: Array.from({ length: lods }, (_, lod) => ({ lod, vertices: 24, triangles: triangles[lod] ?? 4 })),
    textures: [{ width: 256, height: 256, fourCC: 'DST1' }]
  }
}

interface TuningSpec {
  id: string
  tuningType: ThemePackTuningType
  tuningClass: string
  simData?: boolean
}

function tuningResources(pack: string, spec: TuningSpec): ThemePackResourceEntry[] {
  const info = THEMEPACK_TUNING_TYPES[spec.tuningType]
  const nameSeed = seedFor(pack, spec.id, 'tuning')
  const instance = idFor(themePackIdWidth(spec.tuningType, spec.tuningClass), nameSeed)
  const out: ThemePackResourceEntry[] = [{ type: info.typeId, group: 0, instance, byteLength: 512, nameSeed, owner: spec.id }]
  if (spec.simData !== false) {
    out.push({ type: THEMEPACK_SIMDATA_TYPE, group: info.simDataGroup, instance, byteLength: 192, nameSeed, owner: spec.id })
  }
  return out
}

function stblEntry(pack: string, locale = 0x00, rest = 'table'): ThemePackResourceEntry {
  const nameSeed = seedFor(pack, THEMEPACK_STRINGS_OWNER, rest)
  const entry: ThemePackResourceEntry = {
    type: THEMEPACK_STBL_TYPE,
    group: THEMEPACK_STBL_GROUP,
    instance: stblInstanceId(nameSeed, locale),
    byteLength: 64,
    nameSeed,
    owner: THEMEPACK_STRINGS_OWNER
  }
  return locale === 0x00 ? entry : { ...entry, stblLocale: locale }
}

const LAMP: ObjectSpec = { id: 'lamp', category: 'decor', lamp: true, lods: 3 }
const CHAIR: ObjectSpec = { id: 'chair', category: 'seating' }
const GOLDEN_TUNINGS: TuningSpec[] = [
  { id: 'chair-tuning', tuningType: 'object', tuningClass: 'GameObject' },
  { id: 'cozy', tuningType: 'trait', tuningClass: 'Trait' },
  { id: 'warm-glow', tuningType: 'buff', tuningClass: 'Buff' },
  { id: 'sit-snug', tuningType: 'interaction', tuningClass: 'SuperInteraction', simData: false }
]

function buildPack(objects: ObjectSpec[], tunings: TuningSpec[], pack = PACK): ThemePackAdmitInput {
  return {
    packId: pack,
    packageBytes: 8 * MIB,
    resources: [
      ...objects.flatMap((o) => objectResources(pack, o)),
      ...tunings.flatMap((t) => tuningResources(pack, t)),
      stblEntry(pack)
    ],
    objects: objects.map(objectEntry),
    tunings: tunings.map(({ id, tuningType, tuningClass }): ThemePackTuningEntry => ({ id, tuningType, tuningClass })),
    donorKeys: [{ type: T.OBJD, group: 0, instance: 0x047bn }]
  }
}

const golden = (): ThemePackAdmitInput => buildPack([LAMP, CHAIR], GOLDEN_TUNINGS)

// ── Mutators

type Pred = (r: ThemePackResourceEntry) => boolean
const isRes = (owner: string, type: number): Pred => (r) => r.owner === owner && r.type === type

function patchResource(input: ThemePackAdmitInput, pred: Pred, patch: Partial<ThemePackResourceEntry> | Record<string, unknown>): ThemePackAdmitInput {
  let hit = 0
  const resources = input.resources.map((r) => {
    if (!pred(r) || hit > 0) return r
    hit += 1
    return { ...r, ...patch } as ThemePackResourceEntry
  })
  if (hit === 0) throw new Error('test bug: no resource matched')
  return { ...input, resources }
}

/** Gives a resource a new seed and the matching instance, so only the seed rule is in play. */
const reseed = (input: ThemePackAdmitInput, pred: Pred, nameSeed: string, id: (s: string) => bigint = id64): ThemePackAdmitInput =>
  patchResource(input, pred, { nameSeed, instance: id(nameSeed) })

const dropResource = (input: ThemePackAdmitInput, pred: Pred): ThemePackAdmitInput => {
  const index = input.resources.findIndex(pred)
  if (index < 0) throw new Error('test bug: no resource matched')
  return { ...input, resources: input.resources.filter((_, i) => i !== index) }
}

const addResources = (input: ThemePackAdmitInput, ...extra: ThemePackResourceEntry[]): ThemePackAdmitInput => ({
  ...input,
  resources: [...input.resources, ...extra]
})

function patchObject(input: ThemePackAdmitInput, id: string, patch: Record<string, unknown>): ThemePackAdmitInput {
  return { ...input, objects: input.objects.map((o) => (o.id === id ? ({ ...o, ...patch } as ThemePackObjectEntry) : o)) }
}

function patchTuning(input: ThemePackAdmitInput, id: string, patch: Record<string, unknown>): ThemePackAdmitInput {
  return { ...input, tunings: input.tunings.map((t) => (t.id === id ? ({ ...t, ...patch } as ThemePackTuningEntry) : t)) }
}

// ── Verdict helpers

const admit = (input: unknown): ThemePackAdmitVerdict => admitThemePack(input as ThemePackAdmitInput)

function codesOf(verdict: ThemePackAdmitVerdict): ThemePackDenyCode[] {
  expect(verdict.allowed).toBe(false)
  if (verdict.allowed) throw new Error('expected a denial')
  expect(verdict.denials.length).toBeGreaterThan(0)
  return verdict.denials.map((d) => d.code)
}

function expectAllowed(input: unknown): void {
  const verdict = admit(input)
  if (!verdict.allowed) throw new Error(`expected allow, got ${JSON.stringify(verdict.denials)}`)
  expect(verdict).toEqual({ allowed: true })
}

function expectDenied(input: unknown, code: ThemePackDenyCode): void {
  expect(codesOf(admit(input))).toContain(code)
}

/** Denied with exactly these codes (in any order, duplicates folded). */
function expectOnly(input: unknown, ...codes: ThemePackDenyCode[]): void {
  expect([...new Set(codesOf(admit(input)))].sort()).toEqual([...new Set(codes)].sort())
}

// ── Contract constants

describe('Theme Pack contract constants', () => {
  it('every tuning type ID is the FNV-32 of its name, and relbit is fnv32("relationshipbit")', () => {
    for (const [name, info] of Object.entries(THEMEPACK_TUNING_TYPES)) {
      expect(info.typeId, name).toBe(fnv32(name === 'relbit' ? 'relationshipbit' : name))
    }
  })

  it('agrees with Mod Maker TUNING_TYPE_IDS wherever both name a type', () => {
    let shared = 0
    for (const [name, info] of Object.entries(THEMEPACK_TUNING_TYPES)) {
      const maker = TUNING_TYPE_IDS[name]
      if (maker === undefined) continue
      shared += 1
      expect(info.typeId, name).toBe(maker)
    }
    expect(shared).toBeGreaterThanOrEqual(15)
  })

  it('every SimData group is fnv24 of the type name and never a tuning group', () => {
    for (const [name, info] of Object.entries(THEMEPACK_TUNING_TYPES)) {
      expect(info.simDataGroup, name).toBe(fnv24(name))
      expect(info.simDataGroup).not.toBe(0)
      expect(info.simDataGroup).not.toBe(0x80000000)
    }
    // Measured live groups (spikes §2.1) for the Gate 3 types.
    expect(THEMEPACK_TUNING_TYPES.trait.simDataGroup).toBe(0x005fdd0c)
    expect(THEMEPACK_TUNING_TYPES.object.simDataGroup).toBe(0x001de602)
    expect(THEMEPACK_TUNING_TYPES.zone_modifier.simDataGroup).toBe(0x001d87a5)
    expect(THEMEPACK_TUNING_TYPES.relbit.simDataGroup).toBe(0x004dfb84)
  })

  it('keeps Studio 3D per-object caps and raises the pack-wide ones', () => {
    expect(THEMEPACK_CAPS.maxLod0TrianglesDecor).toBe(COMPILER_CAPS.maxLod0TrianglesDecor)
    expect(THEMEPACK_CAPS.maxLod0TrianglesSeating).toBe(COMPILER_CAPS.maxLod0TrianglesSeating)
    expect(THEMEPACK_CAPS.maxLod1Triangles).toBe(COMPILER_CAPS.maxLod1Triangles)
    expect(THEMEPACK_CAPS.maxLod2Triangles).toBe(COMPILER_CAPS.maxLod2Triangles)
    expect(THEMEPACK_CAPS.maxVerticesPerLod).toBe(COMPILER_CAPS.maxVerticesPerLod)
    expect(THEMEPACK_CAPS.maxTextureWidth).toBe(COMPILER_CAPS.maxTextureWidth)
    expect(THEMEPACK_CAPS.maxTextureHeight).toBe(COMPILER_CAPS.maxTextureHeight)
    expect(THEMEPACK_CAPS.maxResources).toBe(1024)
    expect(THEMEPACK_CAPS.maxPackageBytes).toBe(64 * MIB)
  })

  it('puts every ID range wholly above the largest base-game gameplay ID', () => {
    for (const range of Object.values(THEMEPACK_ID_RANGES)) {
      expect(range.min > 0x83bfdn).toBe(true)
      expect(range.min <= range.max).toBe(true)
    }
    expect(THEMEPACK_ID_RANGES[32]).toEqual({ min: 0x80000000n, max: 0xffffffffn })
    expect(THEMEPACK_ID_RANGES[31]).toEqual({ min: 0x40000000n, max: 0x7fffffffn })
  })

  it('has unique deny codes', () => {
    expect(new Set(THEMEPACK_DENY_CODES).size).toBe(THEMEPACK_DENY_CODES.length)
  })

  it('picks the narrowest ID width from type and class', () => {
    expect(themePackIdWidth('trait', 'Trait')).toBe(32)
    expect(themePackIdWidth('trait', 'Preference')).toBe(32)
    expect(themePackIdWidth('reward', 'SimReward')).toBe(32)
    expect(themePackIdWidth('relbit', 'RelationshipBit')).toBe(32)
    expect(themePackIdWidth('aspiration', 'AspirationWhimSet')).toBe(32)
    expect(themePackIdWidth('snippet', 'ZoneDirectorEventListener')).toBe(32)
    expect(themePackIdWidth('developmental_milestone', 'DevelopmentalMilestone')).toBe(31)
    expect(themePackIdWidth('statistic', 'DevelopmentalMilestone')).toBe(31)
    expect(themePackIdWidth('buff', 'Buff')).toBe(64)
    expect(themePackIdWidth('object', 'GameObject')).toBe(64)
  })

  it('requires SimData by type, and by class for the class-dependent types', () => {
    expect(themePackSimDataRule('trait', 'Trait')).toBe('required')
    expect(themePackSimDataRule('interaction', 'SuperInteraction')).toBe('never')
    expect(themePackSimDataRule('aspiration', 'Aspiration')).toBe('required')
    expect(themePackSimDataRule('aspiration', 'AspirationWhimSet')).toBe('optional')
    expect(themePackSimDataRule('statistic', 'Skill')).toBe('required')
    expect(themePackSimDataRule('snippet', 'DisplaySnippet')).toBe('required')
    expect(themePackSimDataRule('snippet', 'Snippet')).toBe('optional')
    expect(themePackSimDataRule('action', 'LootActions')).toBe('optional')
  })
})

// ── The gate

describe('admitThemePack: allows', () => {
  it('allows the golden pack: a lamp, a chair, object tuning, trait, buff, interaction and the shared STBL', () => {
    expectAllowed(golden())
  })

  it('allows a tuning-only pack and an object-only pack', () => {
    expectAllowed(buildPack([], [{ id: 'cozy', tuningType: 'trait', tuningClass: 'Trait' }]))
    expectAllowed(buildPack([CHAIR], []))
  })

  it('allows every admitted tuning type with its own ID width and SimData rule', () => {
    const tunings: TuningSpec[] = (Object.keys(THEMEPACK_TUNING_TYPES) as ThemePackTuningType[]).map((tuningType) => {
      const tuningClass = tuningType === 'developmental_milestone' ? 'DevelopmentalMilestone' : 'Custom'
      return { id: `t-${tuningType.replaceAll('_', '-')}`, tuningType, tuningClass, simData: themePackSimDataRule(tuningType, tuningClass) !== 'never' }
    })
    expectAllowed(buildPack([], tunings))
  })

  it('allows a 31-bit milestone, a 32-bit relbit and reward, and a 32-bit class on a 64-bit type', () => {
    expectAllowed(
      buildPack(
        [],
        [
          { id: 'first-steps', tuningType: 'developmental_milestone', tuningClass: 'DevelopmentalMilestone' },
          { id: 'cabin-pals', tuningType: 'relbit', tuningClass: 'RelationshipBit' },
          { id: 'cabin-reward', tuningType: 'reward', tuningClass: 'SimReward' },
          { id: 'zone-listener', tuningType: 'snippet', tuningClass: 'ZoneDirectorEventListener', simData: false }
        ]
      )
    )
  })

  it('allows tuning group 0x80000000 as well as 0', () => {
    expectAllowed(patchResource(golden(), isRes('cozy', THEMEPACK_TUNING_TYPES.trait.typeId), { group: 0x80000000 }))
  })

  it('allows optional SimData to be present or absent', () => {
    const whim: TuningSpec = { id: 'whims', tuningType: 'aspiration', tuningClass: 'AspirationWhimSet' }
    expectAllowed(buildPack([], [whim]))
    expectAllowed(buildPack([], [{ ...whim, simData: false }]))
  })

  it('allows extra STBL locales that share the one seed', () => {
    expectAllowed(addResources(golden(), stblEntry(PACK, 0x08), stblEntry(PACK, 0x12)))
  })

  it('allows an STBL donor key in another group (STBL collisions need the group too)', () => {
    const table = stblEntry(PACK)
    expectAllowed({ ...golden(), donorKeys: [{ type: THEMEPACK_STBL_TYPE, group: 0, instance: table.instance }] })
  })

  it('allows a pack with no donorKeys at all', () => {
    const rest: ThemePackAdmitInput = { ...golden() }
    delete rest.donorKeys
    expectAllowed(rest)
  })

  it('allows each cap exactly at the cap', () => {
    expectAllowed(buildPack([{ id: 'wide', swatches: 8, dstPerSwatch: 3 }], []))
    expectAllowed({ ...golden(), packageBytes: 64 * MIB })
    expectAllowed({ ...golden(), packageBytes: 1 })
    const pack = buildPack([{ id: 'big', category: 'seating', lods: 3 }, { id: 'small', category: 'decor', lods: 3 }], [])
    const atCaps = patchObject(
      patchObject(pack, 'big', {
        meshes: [
          { lod: 0, vertices: 65_535, triangles: 10_000 },
          { lod: 1, vertices: 1, triangles: 2_500 },
          { lod: 2, vertices: 1, triangles: 800 }
        ],
        textures: [{ width: 1024, height: 1024, fourCC: 'DST5' }]
      }),
      'small',
      { meshes: [{ lod: 0, vertices: 3, triangles: 6_000 }, { lod: 2, vertices: 3, triangles: 1 }, { lod: 1, vertices: 3, triangles: 1 }] }
    )
    expectAllowed(atCaps)
    expectAllowed(buildPack([CHAIR], [], 'a'.repeat(40)))
  })

  it('allows exactly 1024 resources, 24 objects and 256 tunings', () => {
    const { input } = packAtResourceCap()
    expect(input.resources.length).toBe(1024)
    expect(input.objects.length).toBe(24)
    expectAllowed(input)
    const tunings: TuningSpec[] = Array.from({ length: 256 }, (_, i) => ({
      id: `act-${i}`,
      tuningType: 'interaction',
      tuningClass: 'SuperInteraction',
      simData: false
    }))
    expectAllowed(buildPack([], tunings))
  })
})

/** The golden pack padded with 8-swatch objects and interactions to exactly 1024 resources and 24 objects. */
function packAtResourceCap(): { input: ThemePackAdmitInput; objects: ObjectSpec[]; tunings: TuningSpec[] } {
  const objects: ObjectSpec[] = [LAMP, CHAIR]
  const tunings: TuningSpec[] = [...GOLDEN_TUNINGS]
  const big = (i: number): ObjectSpec => ({ id: `big-${i}`, swatches: 8, lods: 3, dstPerSwatch: 3 })
  const count = (): number => buildPack(objects, tunings).resources.length
  while (objects.length < 24 && count() + 44 <= 1024) objects.push(big(objects.length))
  let n = 0
  while (count() < 1024) tunings.push({ id: `pad-${n++}`, tuningType: 'interaction', tuningClass: 'SuperInteraction', simData: false })
  return { input: buildPack(objects, tunings), objects, tunings }
}

describe('admitThemePack: unreadable input', () => {
  it('denies input that is not a pack description with exactly one input-unreadable at pack', () => {
    for (const bad of [null, undefined, 7, 'pack', true]) {
      const verdict = admit(bad)
      expect(verdict).toEqual({ allowed: false, denials: [expect.objectContaining({ code: 'input-unreadable', at: 'pack' })] })
    }
    expect(admit([])).toEqual({ allowed: false, denials: [expect.objectContaining({ code: 'input-unreadable', at: 'pack' })] })
  })

  it('never treats an array as a pack, entry, mesh, texture or key, even with every field copied onto it', () => {
    expectOnly(Object.assign([], golden()), 'input-unreadable')
    const asArray = <V extends object>(v: V): V => Object.assign([], v) as unknown as V
    expectDenied(addResources(golden(), asArray(golden().resources[0]!)), 'resource-entry')
    expectDenied({ ...golden(), objects: [asArray(golden().objects[0]!), golden().objects[1]!] }, 'object-entry')
    expectDenied({ ...golden(), tunings: [asArray(golden().tunings[0]!), ...golden().tunings.slice(1)] }, 'tuning-entry')
    expectDenied(patchObject(golden(), 'chair', { meshes: [asArray({ lod: 0, vertices: 24, triangles: 12 })] }), 'object-mesh')
    expectDenied(patchObject(golden(), 'chair', { textures: [asArray({ width: 256, height: 256, fourCC: 'DST1' })] }), 'object-texture')
    expectDenied({ ...golden(), donorKeys: [asArray({ type: T.OBJD, group: 0, instance: 5n })] }, 'donor-keys')
  })

  it('stops at the cap on huge sparse lists instead of reporting every hole', () => {
    const huge = (): unknown[] => {
      const list: unknown[] = []
      list.length = 1_000_000
      return list
    }
    const bounded = (input: unknown, code: ThemePackDenyCode): void => {
      const codes = codesOf(admit(input))
      expect(codes).toContain(code)
      expect(codes.length).toBeLessThan(2_000)
    }
    bounded({ ...golden(), objects: huge() }, 'object-list')
    bounded({ ...golden(), tunings: huge() }, 'tuning-list')
    bounded({ ...golden(), resources: huge() }, 'resource-list')
    bounded(patchObject(golden(), 'chair', { meshes: huge() }), 'object-lods')
    bounded(patchObject(golden(), 'chair', { textures: huge() }), 'object-texture')
    bounded({ ...golden(), donorKeys: huge() }, 'donor-keys')
  })

  it('denies, and never throws, when reading the input throws', () => {
    const hostile = new Proxy(golden(), {
      get(target, key, receiver) {
        if (key === 'resources') throw new Error('boom')
        return Reflect.get(target, key, receiver) as unknown
      }
    })
    expect(() => admit(hostile)).not.toThrow()
    expectDenied(hostile, 'input-unreadable')
  })

  it('denies a resource whose field getter throws without throwing itself', () => {
    const base = golden()
    const trap = Object.defineProperty({ ...base.resources[0]! }, 'instance', {
      get(): bigint {
        throw new Error('boom')
      }
    })
    const input = { ...base, resources: [trap, ...base.resources.slice(1)] }
    expect(() => admit(input)).not.toThrow()
    expect(admit(input).allowed).toBe(false)
  })

  it('reports codes only from the frozen list, each with an at and a detail', () => {
    const verdict = admit({ ...golden(), packId: 'Bad Id', packageBytes: 0 })
    if (verdict.allowed) throw new Error('expected a denial')
    for (const d of verdict.denials) {
      expect(THEMEPACK_DENY_CODES).toContain(d.code)
      expect(d.at).toMatch(/^(pack|resources\[\d+\]|objects\[\d+\]|tunings\[\d+\]|donorKeys\[\d+\])$/)
      expect(typeof d.detail).toBe('string')
      expect(d.detail.length).toBeGreaterThan(0)
    }
  })
})

describe('admitThemePack: pack rules', () => {
  it('denies a bad packId', () => {
    for (const packId of ['Cozy', '', 'a'.repeat(41), 'cozy cabin', '-cozy', 'cozy:cabin', 'cozé', 42, null]) {
      expectDenied({ ...golden(), packId }, 'pack-id')
    }
  })

  it('denies seeds built for another packId', () => {
    expectDenied({ ...golden(), packId: 'other-pack' }, 'name-seed')
  })

  it('denies a package size out of range', () => {
    for (const packageBytes of [0, -1, 1.5, 64 * MIB + 1, Number.NaN, '4096', 4096n]) {
      expectOnly({ ...golden(), packageBytes }, 'package-bytes')
    }
  })

  it('denies a missing, empty or oversized resource list', () => {
    expectDenied({ ...golden(), resources: undefined }, 'resource-list')
    expectDenied({ ...golden(), resources: {} }, 'resource-list')
    expectDenied({ ...golden(), resources: [] }, 'resource-list')
    const { objects, tunings } = packAtResourceCap()
    const over = buildPack(objects, [...tunings, { id: 'one-more', tuningType: 'interaction', tuningClass: 'SuperInteraction', simData: false }])
    expect(over.resources.length).toBe(1025)
    expectDenied(over, 'resource-list')
  })

  it('denies object and tuning lists that are not lists or are over the cap', () => {
    expectDenied({ ...golden(), objects: undefined }, 'object-list')
    expectDenied({ ...golden(), objects: 'lamp' }, 'object-list')
    expectDenied({ ...golden(), tunings: undefined }, 'tuning-list')
    expectDenied({ ...golden(), tunings: {} }, 'tuning-list')
    const objects: ObjectSpec[] = Array.from({ length: 25 }, (_, i) => ({ id: `o-${i}` }))
    expectDenied(buildPack(objects, []), 'object-list')
    expectAllowed(buildPack(objects.slice(0, 24), []))
    const tunings: TuningSpec[] = Array.from({ length: 257 }, (_, i) => ({
      id: `act-${i}`,
      tuningType: 'interaction',
      tuningClass: 'SuperInteraction',
      simData: false
    }))
    expectDenied(buildPack([], tunings), 'tuning-list')
  })

  it('denies a pack with no objects and no tunings', () => {
    expectOnly(buildPack([], []), 'pack-empty')
  })

  it('denies malformed donorKeys', () => {
    expectDenied({ ...golden(), donorKeys: 'none' }, 'donor-keys')
    expectDenied({ ...golden(), donorKeys: [null] }, 'donor-keys')
    expectDenied({ ...golden(), donorKeys: [{ type: T.OBJD, group: 0, instance: 5 }] }, 'donor-keys')
    expectDenied({ ...golden(), donorKeys: [{ type: -1, group: 0, instance: 5n }] }, 'donor-keys')
    expectDenied({ ...golden(), donorKeys: [{ type: T.OBJD, group: 2 ** 32, instance: 5n }] }, 'donor-keys')
  })

  it('denies any resource that reuses a donor key by type and instance, whatever the group', () => {
    const modl = golden().resources.find(isRes('lamp', T.MODL))!
    expectOnly({ ...golden(), donorKeys: [{ type: T.MODL, group: 7, instance: modl.instance }] }, 'donor-collision')
    const table = stblEntry(PACK)
    expectOnly(
      { ...golden(), donorKeys: [{ type: THEMEPACK_STBL_TYPE, group: THEMEPACK_STBL_GROUP, instance: table.instance }] },
      'donor-collision'
    )
  })

  it('denies bad or reserved part ids', () => {
    for (const id of ['Lamp', '', 'a'.repeat(41), 'my lamp', 'lamp:1', 7]) {
      expectDenied(patchObject(golden(), 'lamp', { id }), 'part-id')
    }
    expectDenied(patchTuning(golden(), 'cozy', { id: THEMEPACK_STRINGS_OWNER }), 'part-id')
  })

  it('denies an id shared by two parts, across objects and tunings', () => {
    expectDenied(patchTuning(golden(), 'cozy', { id: 'lamp' }), 'duplicate-part-id')
    const twoChairs = { ...golden(), objects: [...golden().objects, golden().objects[1]!] }
    expectDenied(twoChairs, 'duplicate-part-id')
  })
})

describe('admitThemePack: resource rules', () => {
  it('denies a resource entry that is not an object', () => {
    for (const bad of [null, 5, 'OBJD']) expectDenied(addResources(golden(), bad as unknown as ThemePackResourceEntry), 'resource-entry')
  })

  it('denies every EA-override type with forbidden-type', () => {
    for (const type of Object.values(THEMEPACK_FORBIDDEN_TYPES)) {
      const nameSeed = seedFor(PACK, 'lamp', `override:${type}`)
      expectDenied(addResources(golden(), { type, group: 0, instance: id64(nameSeed), byteLength: 64, nameSeed, owner: 'lamp' }), 'forbidden-type')
    }
  })

  it('denies unknown types, including tuning types outside the admitted list', () => {
    const situation = 0xfbc3aeeb
    for (const type of [0x12345678, situation, TUNING_TYPE_IDS.whim!, 0x03b33ddf, -1, 2 ** 32, 1.5, '0xC0DB5AE7']) {
      const nameSeed = seedFor(PACK, 'lamp', `odd:${String(type)}`)
      expectDenied(addResources(golden(), { type, group: 0, instance: id64(nameSeed), byteLength: 64, nameSeed, owner: 'lamp' } as ThemePackResourceEntry), 'unknown-type')
    }
  })

  it('denies a bad group, instance or byte length', () => {
    const modl = isRes('lamp', T.MODL)
    for (const group of [-1, 2 ** 32, 1.5, '0', null]) expectDenied(patchResource(golden(), modl, { group }), 'group')
    for (const instance of [5, -1n, 2n ** 64n, '0x80', null]) expectDenied(patchResource(golden(), modl, { instance }), 'instance')
    for (const byteLength of [-1, 64 * MIB + 1, 1.5, '10', undefined]) expectOnly(patchResource(golden(), modl, { byteLength }), 'byte-length')
    expectAllowed(patchResource(golden(), modl, { byteLength: 64 * MIB }))
    expectAllowed(patchResource(golden(), modl, { byteLength: 0 }))
  })

  it('denies a duplicate resource key', () => {
    const modl = golden().resources.find(isRes('lamp', T.MODL))!
    expectDenied(addResources(golden(), modl), 'duplicate-key')
  })

  it('denies the same tuning or SimData twice in the two tuning groups', () => {
    const trait = golden().resources.find(isRes('cozy', THEMEPACK_TUNING_TYPES.trait.typeId))!
    expectDenied(addResources(golden(), { ...trait, group: 0x80000000 }), 'duplicate-key')
    const sim = golden().resources.find(isRes('cozy', THEMEPACK_SIMDATA_TYPE))!
    expectDenied(addResources(golden(), { ...sim, group: 0x80000000 }), 'duplicate-key')
  })

  it('denies seeds outside the pack namespace or the owner prefix', () => {
    const modl = isRes('lamp', T.MODL)
    const bad = [
      `simshelper:studio3d:lamp:model`,
      `${THEMEPACK_NAMESPACE_PREFIX}other-pack:lamp:model`,
      `${THEMEPACK_NAMESPACE_PREFIX}${PACK}:chair:model`,
      `${THEMEPACK_NAMESPACE_PREFIX}${PACK}:lamp:`,
      `${THEMEPACK_NAMESPACE_PREFIX}${PACK}:lamp`,
      `${THEMEPACK_NAMESPACE_PREFIX}${PACK}:lampshade:model`,
      `SIMSHELPER:PACK:${PACK}:lamp:model`,
      `${THEMEPACK_NAMESPACE_PREFIX}${PACK}:lamp:mödel`,
      `${THEMEPACK_NAMESPACE_PREFIX}${PACK}:lamp:mo\ndel`
    ]
    for (const nameSeed of bad) expectDenied(reseed(golden(), modl, nameSeed), 'name-seed')
    expectDenied(patchResource(golden(), modl, { nameSeed: 42 }), 'name-seed')
  })

  it('denies a resource whose owner is not a part of the pack', () => {
    const nameSeed = seedFor(PACK, 'ghost', 'objd:0')
    expectDenied(addResources(golden(), { type: T.OBJD, group: 0, instance: id64(nameSeed), byteLength: 64, nameSeed, owner: 'ghost' }), 'owner')
  })

  it('denies a resource type that does not fit its owner', () => {
    const lampTuningSeed = seedFor(PACK, 'lamp', 'tuning')
    expectDenied(
      addResources(golden(), { type: THEMEPACK_TUNING_TYPES.buff.typeId, group: 0, instance: id64(lampTuningSeed), byteLength: 64, nameSeed: lampTuningSeed, owner: 'lamp' }),
      'owner-type'
    )
    const traitObjd = seedFor(PACK, 'cozy', 'objd:0')
    expectDenied(addResources(golden(), { type: T.OBJD, group: 0, instance: id64(traitObjd), byteLength: 64, nameSeed: traitObjd, owner: 'cozy' }), 'owner-type')
    const traitBuff = seedFor(PACK, 'cozy', 'other')
    expectDenied(
      addResources(golden(), { type: THEMEPACK_TUNING_TYPES.buff.typeId, group: 0, instance: id64(traitBuff), byteLength: 64, nameSeed: traitBuff, owner: 'cozy' }),
      'owner-type'
    )
    const stringsObjd = seedFor(PACK, THEMEPACK_STRINGS_OWNER, 'objd')
    expectDenied(
      addResources(golden(), { type: T.OBJD, group: 0, instance: id64(stringsObjd), byteLength: 64, nameSeed: stringsObjd, owner: THEMEPACK_STRINGS_OWNER }),
      'owner-type'
    )
    const lampStbl = seedFor(PACK, 'lamp', 'table')
    expectDenied(
      addResources(golden(), { type: THEMEPACK_STBL_TYPE, group: THEMEPACK_STBL_GROUP, instance: stblInstanceId(lampStbl), byteLength: 64, nameSeed: lampStbl, owner: 'lamp' }),
      'owner-type'
    )
  })

  it('denies an object resource without bit 63, or not hashed from its seed', () => {
    const modl = isRes('chair', T.MODL)
    const seed = seedFor(PACK, 'chair', 'model')
    const low = fnv64(seed) & 0x7fffffffffffffffn
    expectOnly(patchResource(golden(), modl, { instance: low }), 'instance-width')
    expectOnly(patchResource(golden(), modl, { instance: id64(seedFor(PACK, 'chair', 'other')) }), 'instance-hash')
  })

  it('allows an OBJD and COBJ only in group 0 with a 63-bit ID', () => {
    for (const [type, rest] of [[T.OBJD, 'objd:0'], [T.COBJ, 'cobj:0']] as const) {
      const pred = isRes('chair', type)
      const seed = seedFor(PACK, 'chair', rest)
      expect(id63(seed) >= 0x4000000000000000n && id63(seed) <= 0x7fffffffffffffffn).toBe(true)
      // Bit 63 set: the 64-bit hash of the same seed.
      expectOnly(patchResource(golden(), pred, { instance: id64(seed) }), 'instance-width')
      expectOnly(patchResource(golden(), pred, { instance: id63(seed) | 0x8000000000000000n }), 'instance-width')
      // Bit 62 clear: EA's low range, and the seed's own hash with both top bits cleared.
      expectOnly(patchResource(golden(), pred, { instance: 0xceb2n }), 'instance-width')
      expectOnly(patchResource(golden(), pred, { instance: id63(seed) & 0x3fffffffffffffffn }), 'instance-width')
      // In range but not the seed's hash.
      expectOnly(patchResource(golden(), pred, { instance: id63(seedFor(PACK, 'chair', 'other')) }), 'instance-hash')
      // Any group other than 0, even with the right instance.
      for (const group of [0x80000000, 1, 0xffffffff]) expectOnly(patchResource(golden(), pred, { group }), 'group')
    }
  })

  it('still denies a MODL, MLOD, DST or LITE with a 63-bit ID', () => {
    for (const [owner, type, rest] of [['chair', T.MODL, 'model'], ['chair', T.MLOD, 'model'], ['chair', T.DST, 'dst:0:0'], ['lamp', T.LITE, 'model']] as const) {
      expectDenied(patchResource(golden(), isRes(owner, type), { instance: id63(seedFor(PACK, owner, rest)) }), 'instance-width')
    }
  })

  it('keeps checking a resource after one of its fields is bad, and collects every reason', () => {
    const codes = codesOf(admit(patchResource(golden(), isRes('lamp', T.MODL), { group: -1, byteLength: -1, nameSeed: 'nope' })))
    expect(codes).toEqual(expect.arrayContaining(['group', 'byte-length', 'name-seed']))
    const many = codesOf(admit({ ...golden(), packId: 'BAD', packageBytes: 0, objects: 'x', tunings: 'y' }))
    expect(many).toEqual(expect.arrayContaining(['pack-id', 'package-bytes', 'object-list', 'tuning-list']))
  })
})

describe('admitThemePack: shared STBL', () => {
  const stbl = isRes(THEMEPACK_STRINGS_OWNER, THEMEPACK_STBL_TYPE)

  it('denies an STBL outside group 0x80000000', () => {
    expectOnly(patchResource(golden(), stbl, { group: 0 }), 'stbl-group')
  })

  it('denies a bad locale byte', () => {
    for (const stblLocale of [-1, 256, 1.5, '0']) expectDenied(patchResource(golden(), stbl, { stblLocale }), 'stbl-locale')
  })

  it('denies an STBL instance that is not stblInstanceId of its seed and locale', () => {
    const seed = seedFor(PACK, THEMEPACK_STRINGS_OWNER, 'table')
    expectOnly(patchResource(golden(), stbl, { instance: stblInstanceId(seed, 0x08) }), 'instance-hash')
    expectOnly(patchResource(golden(), stbl, { instance: fnv64HighBit(seed) }), 'instance-hash')
  })

  it('denies a pack with no English STBL', () => {
    const noStrings = dropResource(golden(), stbl)
    expectOnly(noStrings, 'stbl-missing')
    expectDenied(addResources(noStrings, stblEntry(PACK, 0x08)), 'stbl-missing')
  })

  it('denies two STBLs for one locale, and STBLs with different seeds', () => {
    expectDenied(addResources(golden(), stblEntry(PACK, 0x00, 'second')), 'stbl-duplicate-locale')
    expectDenied(addResources(golden(), stblEntry(PACK, 0x08, 'second')), 'stbl-seed')
  })
})

describe('admitThemePack: objects', () => {
  it('denies a malformed object entry', () => {
    expectDenied({ ...golden(), objects: [...golden().objects, null] }, 'object-entry')
    expectDenied(patchObject(golden(), 'chair', { meshes: 'lod0' }), 'object-entry')
    expectDenied(patchObject(golden(), 'chair', { textures: undefined }), 'object-entry')
    expectDenied(patchObject(golden(), 'chair', { isLamp: 'no' }), 'object-entry')
  })

  it('denies an unknown category', () => {
    for (const category of ['lighting', 'Decor', undefined]) expectDenied(patchObject(golden(), 'chair', { category }), 'object-category')
  })

  it('denies an object missing a required part or with too many', () => {
    for (const type of [T.OBJD, T.MODL, T.MLOD, T.DST]) {
      expectDenied(dropResource(golden(), isRes('chair', type)), 'object-incomplete')
    }
    const extraModl = seedFor(PACK, 'chair', 'model-2')
    expectDenied(addResources(golden(), { type: T.MODL, group: 0, instance: id64(extraModl), byteLength: 64, nameSeed: extraModl, owner: 'chair' }), 'object-incomplete')
    expectDenied(buildPack([{ id: 'chair', lods: 4 }], []), 'object-incomplete')
  })

  it('denies too many swatches, or OBJD and COBJ counts that differ', () => {
    expectDenied(buildPack([{ id: 'wide', swatches: 9 }], []), 'object-swatches')
    expectDenied(dropResource(golden(), isRes('lamp', T.COBJ)), 'object-swatches')
  })

  it('denies more DSTs than three per swatch', () => {
    const pack = buildPack([{ id: 'wide', swatches: 2, dstPerSwatch: 3 }], [])
    const seed = seedFor(PACK, 'wide', 'dst:extra')
    expectOnly(addResources(pack, { type: T.DST, group: 0, instance: id64(seed), byteLength: 64, nameSeed: seed, owner: 'wide' }), 'object-textures')
  })

  it('denies bad LOD sets', () => {
    const mesh = (lod: number) => ({ lod, vertices: 24, triangles: 4 })
    for (const meshes of [[], [mesh(0), mesh(0)], [mesh(1)], [mesh(0), mesh(3)], [mesh(0), mesh(1), mesh(2), mesh(1)], [mesh(0), { ...mesh(1), lod: '1' }]]) {
      expectDenied(patchObject(golden(), 'lamp', { meshes }), 'object-lods')
    }
  })

  it('denies meshes over the vertex or per-category triangle caps', () => {
    const lamp = (meshes: unknown[]) => patchObject(golden(), 'lamp', { meshes })
    expectOnly(lamp([{ lod: 0, vertices: 65_536, triangles: 12 }]), 'object-mesh')
    expectOnly(lamp([{ lod: 0, vertices: 0, triangles: 12 }]), 'object-mesh')
    expectOnly(lamp([{ lod: 0, vertices: 24, triangles: 0 }]), 'object-mesh')
    expectOnly(lamp([{ lod: 0, vertices: 24, triangles: 6_001 }]), 'object-mesh')
    expectOnly(lamp([{ lod: 0, vertices: 24, triangles: 12 }, { lod: 1, vertices: 24, triangles: 2_501 }]), 'object-mesh')
    expectOnly(lamp([{ lod: 0, vertices: 24, triangles: 12 }, { lod: 2, vertices: 24, triangles: 801 }]), 'object-mesh')
    expectOnly(lamp([{ lod: 0, vertices: 1.5, triangles: 12 }]), 'object-mesh')
    expectOnly(patchObject(golden(), 'chair', { meshes: [{ lod: 0, vertices: 24, triangles: 10_001 }] }), 'object-mesh')
    expectAllowed(patchObject(golden(), 'chair', { meshes: [{ lod: 0, vertices: 24, triangles: 10_000 }] }))
  })

  it('denies bad textures', () => {
    const chair = (textures: unknown) => patchObject(golden(), 'chair', { textures })
    expectDenied(chair([]), 'object-texture')
    expectOnly(chair([{ width: 0, height: 256, fourCC: 'DST1' }]), 'object-texture')
    expectOnly(chair([{ width: 1025, height: 256, fourCC: 'DST1' }]), 'object-texture')
    expectOnly(chair([{ width: 256, height: 1025, fourCC: 'DST1' }]), 'object-texture')
    expectOnly(chair([{ width: 256, height: 256, fourCC: 'DXT5' }]), 'object-texture')
    expectOnly(chair([null]), 'object-texture')
  })

  it('requires exactly one LITE on a lamp, in group 0, at its MODL instance', () => {
    const lite = isRes('lamp', T.LITE)
    expectOnly(dropResource(golden(), lite), 'object-lite')
    expectOnly(patchResource(golden(), lite, { group: 1 }), 'object-lite')
    expectOnly(reseed(golden(), lite, seedFor(PACK, 'lamp', 'light')), 'object-lite')
    const second = seedFor(PACK, 'lamp', 'light-2')
    expectDenied(addResources(golden(), { type: T.LITE, group: 0, instance: id64(second), byteLength: 64, nameSeed: second, owner: 'lamp' }), 'object-lite')
  })

  it('denies a LITE on anything that is not a lamp', () => {
    const seed = seedFor(PACK, 'chair', 'model')
    expectOnly(addResources(golden(), { type: T.LITE, group: 0, instance: id64(seed), byteLength: 64, nameSeed: seed, owner: 'chair' }), 'object-lite')
    expectDenied(patchObject(golden(), 'lamp', { isLamp: false }), 'object-lite')
  })
})

describe('admitThemePack: tunings and SimData', () => {
  const trait = isRes('cozy', THEMEPACK_TUNING_TYPES.trait.typeId)
  const traitSim = isRes('cozy', THEMEPACK_SIMDATA_TYPE)
  const traitSeed = seedFor(PACK, 'cozy', 'tuning')

  it('denies a malformed tuning entry', () => {
    expectDenied({ ...golden(), tunings: [...golden().tunings, null] }, 'tuning-entry')
  })

  it('denies a tuning type outside the admitted list', () => {
    for (const tuningType of ['situation', 'Trait', 'commodity', 'loot', undefined]) {
      expectDenied(patchTuning(golden(), 'cozy', { tuningType }), 'tuning-type')
    }
  })

  it('denies a bad tuning class', () => {
    for (const tuningClass of ['', 'Not Valid', '1Trait', 'a'.repeat(65), 7]) {
      expectOnly(patchTuning(golden(), 'warm-glow', { tuningClass }), 'tuning-class')
    }
  })

  it('denies a tuning without its resource, or with two', () => {
    expectDenied(dropResource(golden(), trait), 'tuning-resource')
    const other = seedFor(PACK, 'cozy', 'tuning-2')
    expectDenied(
      addResources(golden(), { type: THEMEPACK_TUNING_TYPES.trait.typeId, group: 0, instance: id32(other), byteLength: 64, nameSeed: other, owner: 'cozy' }),
      'tuning-resource'
    )
  })

  it('denies a tuning group that encodes a pack', () => {
    for (const group of [0x00000001, 0x00000011, 0x7fffffff, 0x80000001]) expectOnly(patchResource(golden(), trait, { group }), 'tuning-group')
  })

  it('denies a 32-bit tuning with a 64-bit or low ID', () => {
    const low = BigInt(fnv32(traitSeed) & 0x7fffffff)
    expectDenied(patchResource(golden(), trait, { instance: id64(traitSeed) }), 'instance-width')
    expectDenied(patchResource(golden(), trait, { instance: low }), 'instance-width')
    expectDenied(patchResource(golden(), trait, { instance: 0x83bfdn }), 'instance-width')
  })

  it('denies a 32-bit class on a 64-bit type that uses a 64-bit ID', () => {
    const spec: TuningSpec = { id: 'listener', tuningType: 'snippet', tuningClass: 'ZoneDirectorEventListener', simData: false }
    const pack = buildPack([], [spec])
    const seed = seedFor(PACK, 'listener', 'tuning')
    expectOnly(patchResource(pack, isRes('listener', THEMEPACK_TUNING_TYPES.snippet.typeId), { instance: id64(seed) }), 'instance-width')
  })

  it('denies a 31-bit milestone with a 32-bit or bit-30-clear ID', () => {
    const spec: TuningSpec = { id: 'first-steps', tuningType: 'developmental_milestone', tuningClass: 'DevelopmentalMilestone' }
    const pack = buildPack([], [spec])
    const seed = seedFor(PACK, 'first-steps', 'tuning')
    const pred = isRes('first-steps', THEMEPACK_TUNING_TYPES.developmental_milestone.typeId)
    expectDenied(patchResource(pack, pred, { instance: id32(seed) }), 'instance-width')
    expectDenied(patchResource(pack, pred, { instance: BigInt(fnv32(seed) & 0x3fffffff) }), 'instance-width')
  })

  it('denies a 64-bit tuning with a 32-bit ID', () => {
    const buffSeed = seedFor(PACK, 'warm-glow', 'tuning')
    expectDenied(patchResource(golden(), isRes('warm-glow', THEMEPACK_TUNING_TYPES.buff.typeId), { instance: id32(buffSeed) }), 'instance-width')
  })

  it('denies a tuning ID in range but not hashed from its seed', () => {
    const other = seedFor(PACK, 'cozy', 'elsewhere')
    expectDenied(patchResource(golden(), trait, { instance: id32(other) }), 'instance-hash')
  })

  it('denies missing required SimData', () => {
    expectOnly(dropResource(golden(), traitSim), 'simdata-missing')
    expectDenied(buildPack([], [{ id: 'goal', tuningType: 'aspiration', tuningClass: 'Aspiration', simData: false }]), 'simdata-missing')
    expectDenied(buildPack([], [{ id: 'skill', tuningType: 'statistic', tuningClass: 'Skill', simData: false }]), 'simdata-missing')
  })

  it('denies SimData on a type that never has it, and a second SimData', () => {
    expectDenied(buildPack([], [{ id: 'sit', tuningType: 'interaction', tuningClass: 'SuperInteraction', simData: true }]), 'simdata-unexpected')
    const sim = golden().resources.find(traitSim)!
    const twin = seedFor(PACK, 'cozy', 'tuning-twin')
    expectDenied(addResources(golden(), { ...sim, nameSeed: twin, instance: id32(twin) }), 'simdata-unexpected')
  })

  it('denies SimData in a tuning group or another type group', () => {
    for (const group of [0, 0x80000000, THEMEPACK_TUNING_TYPES.buff.simDataGroup]) {
      expectOnly(patchResource(golden(), traitSim, { group }), 'simdata-group')
    }
  })

  it('denies SimData whose instance or seed differs from its tuning', () => {
    const other = seedFor(PACK, 'cozy', 'elsewhere')
    expectDenied(patchResource(golden(), traitSim, { instance: id32(other), nameSeed: other }), 'simdata-pair')
    expectDenied(patchResource(golden(), traitSim, { instance: id32(other) }), 'simdata-pair')
  })
})

describe('admitThemePack: review round 1 boundaries', () => {
  const stbl = isRes(THEMEPACK_STRINGS_OWNER, THEMEPACK_STBL_TYPE)
  const traitSim = isRes('cozy', THEMEPACK_SIMDATA_TYPE)
  const traitSeed = seedFor(PACK, 'cozy', 'tuning')

  it('still reports stbl-missing when the only STBL has the wrong owner', () => {
    const codes = codesOf(admit(patchResource(golden(), stbl, { owner: 'cozy' })))
    expect(codes).toEqual(expect.arrayContaining(['owner-type', 'stbl-missing']))
  })

  it('leaves an STBL with another owner out of the locale and seed checks', () => {
    const extra = { ...stblEntry(PACK), owner: 'lamp' }
    const nameSeed = seedFor(PACK, 'lamp', 'table')
    expectOnly(addResources(golden(), { ...extra, nameSeed, instance: stblInstanceId(nameSeed, 0x00) }), 'owner-type')
  })

  it('gives a lone STBL with an unreadable seed name-seed only', () => {
    expectOnly(patchResource(golden(), stbl, { nameSeed: 42 }), 'name-seed')
  })

  it('denies prototype names as tuning types and owners, and allows them as plain slugs', () => {
    for (const tuningType of ['__proto__', 'constructor', 'toString', 'hasOwnProperty', 'valueOf']) {
      expectDenied(patchTuning(golden(), 'cozy', { tuningType }), 'tuning-type')
    }
    for (const owner of ['__proto__', 'constructor', 'toString']) {
      expectDenied(patchResource(golden(), isRes('lamp', T.DST), { owner }), 'owner')
    }
    expectAllowed(buildPack([{ id: 'constructor' }], [{ id: 'prototype', tuningType: 'buff', tuningClass: 'Buff' }], 'constructor'))
  })

  it('does not throw on values whose conversion to text throws', () => {
    const hostile = { toString(): string { throw new Error('boom') }, [Symbol.toPrimitive](): string { throw new Error('boom') } }
    for (const input of [
      { ...golden(), packId: hostile },
      patchResource(golden(), isRes('lamp', T.DST), { owner: hostile }),
      patchTuning(golden(), 'cozy', { tuningType: hostile }),
      patchResource(golden(), isRes('lamp', T.DST), { type: hostile })
    ]) {
      expect(() => admit(input)).not.toThrow()
      expect(admit(input).allowed).toBe(false)
    }
  })

  it('denies a hole in the resource list', () => {
    const base = golden()
    const holey = [...base.resources]
    holey.length += 1
    expectDenied({ ...base, resources: holey }, 'resource-entry')
  })

  it('denies SimData whose seed differs from its tuning only by case', () => {
    expectOnly(patchResource(golden(), traitSim, { nameSeed: seedFor(PACK, 'cozy', 'TUNING') }), 'simdata-pair')
  })

  it('denies SimData with an ID of the wrong width', () => {
    expectDenied(patchResource(golden(), traitSim, { instance: id64(traitSeed) }), 'instance-width')
  })

  it('allows locale 0xFF and an explicit English locale, and denies two of one non-English locale', () => {
    expectAllowed(addResources(golden(), stblEntry(PACK, 0xff)))
    expectAllowed(patchResource(golden(), stbl, { stblLocale: 0x00 }))
    expectDenied(addResources(golden(), stblEntry(PACK, 0x08), stblEntry(PACK, 0x08)), 'stbl-duplicate-locale')
  })

  it('denies more COBJs than OBJDs, and strings as an object id', () => {
    const extra = seedFor(PACK, 'lamp', 'cobj:extra')
    expectOnly(addResources(golden(), { type: T.COBJ, group: 0, instance: id63(extra), byteLength: 64, nameSeed: extra, owner: 'lamp' }), 'object-swatches')
    expectDenied(patchObject(golden(), 'lamp', { id: THEMEPACK_STRINGS_OWNER }), 'part-id')
  })

  it('keeps the SimData rule from the type when the class is bad', () => {
    expectDenied(patchTuning(dropResource(golden(), traitSim), 'cozy', { tuningClass: 'Not Valid' }), 'simdata-missing')
    const whim = buildPack([], [{ id: 'goal', tuningType: 'aspiration', tuningClass: 'Aspiration', simData: false }])
    expectOnly(patchTuning(whim, 'goal', { tuningClass: 'Not Valid' }), 'tuning-class')
  })

  it('reports entry checks but not resource-count checks when the resource list is bad', () => {
    const codes = codesOf(admit(patchTuning(patchObject({ ...golden(), resources: [] }, 'chair', { category: 'lighting' }), 'cozy', { tuningType: 'situation' })))
    expect(codes).toEqual(expect.arrayContaining(['resource-list', 'object-category', 'tuning-type']))
    for (const skipped of ['stbl-missing', 'object-incomplete', 'tuning-resource', 'simdata-missing'] as const) expect(codes).not.toContain(skipped)
  })

  it('caps textures at 24 per object and donor keys at 4096', () => {
    const tex = { width: 8, height: 8, fourCC: 'DST1' }
    expectAllowed(patchObject(golden(), 'chair', { textures: Array.from({ length: 24 }, () => tex) }))
    expectDenied(patchObject(golden(), 'chair', { textures: Array.from({ length: 25 }, () => tex) }), 'object-texture')
    const key = (i: number) => ({ type: T.OBJD, group: 0, instance: BigInt(i + 1) })
    expectAllowed({ ...golden(), donorKeys: Array.from({ length: 4096 }, (_, i) => key(i)) })
    expectDenied({ ...golden(), donorKeys: Array.from({ length: 4097 }, (_, i) => key(i)) }, 'donor-keys')
  })

  it('allows a 64-character class, and 1x1 textures; denies height 0', () => {
    expectAllowed(patchTuning(golden(), 'warm-glow', { tuningClass: 'B' + 'a'.repeat(63) }))
    expectAllowed(patchObject(golden(), 'chair', { textures: [{ width: 1, height: 1, fourCC: 'DST1' }] }))
    expectOnly(patchObject(golden(), 'chair', { textures: [{ width: 256, height: 0, fourCC: 'DST1' }] }), 'object-texture')
  })

  it('denies donor keys whose instance is out of the uint64 range', () => {
    for (const instance of [-1n, 2n ** 64n]) expectDenied({ ...golden(), donorKeys: [{ type: T.OBJD, group: 0, instance }] }, 'donor-keys')
  })

  it('makes the shared helpers throw on a type name that is not admitted', () => {
    for (const name of ['constructor', '__proto__', 'situation']) {
      expect(() => themePackIdWidth(name as ThemePackTuningType, 'Buff')).toThrow()
      expect(() => themePackSimDataRule(name as ThemePackTuningType, 'Buff')).toThrow()
    }
  })
})

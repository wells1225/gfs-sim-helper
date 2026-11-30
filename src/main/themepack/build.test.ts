// @vitest-environment node
// TP-5 build: a whole pack (a lamp, a 3-color chair, a 32-bit trait, a 64-bit buff, a lot trait, an interaction and
// manifest strings) compiled, packed into one .package, decoded again and admitted by the real admitThemePack.
import { describe, expect, it, vi } from 'vitest'
import { fnv32, stblInstanceId, type DbpfResourceInput } from '../maker/pack.ts'
import type { ThemePackAdmitInput } from '../../shared/themepack.ts'
import {
  THEMEPACK_CAPS,
  THEMEPACK_OBJECT_TYPES as T,
  THEMEPACK_SIMDATA_TYPE,
  THEMEPACK_STBL_TYPE,
  THEMEPACK_TUNING_TYPES,
  type ThemePackResourceEntry
} from '../../shared/themepack.ts'
import { decodePackage, decodeStbl } from '../studio3d/package/decode.ts'
import { buildThemePack, themePackStblSeed, type ThemePackBuildInput, type ThemePackBuildResult, type ThemePackObjectSource } from './build.ts'
import { packObjectInstance, packObjectSeed } from './objects/seeds.ts'
import { chairInput, lampInput } from './objects/test-fixtures.ts'
import { checkThemePackManifest, type ThemePackManifest } from './store.ts'
import { makeThemePackTuningSeed, themePackTuningInstance } from './tuning/ids.ts'

// The real tuning compiler, unless one test swaps in a wrapper (an object tuning's SimData cannot be encoded yet).
const tuningOverride = vi.hoisted(() => ({ wrap: null as null | ((real: (...args: never[]) => unknown, input: unknown) => unknown) }))
vi.mock('./tuning/compile.ts', async (importOriginal) => {
  const actual = await importOriginal<typeof import('./tuning/compile.ts')>()
  return {
    ...actual,
    compileThemePackTunings: (input: Parameters<typeof actual.compileThemePackTunings>[0]) =>
      tuningOverride.wrap === null ? actual.compileThemePackTunings(input) : tuningOverride.wrap(actual.compileThemePackTunings as never, input)
  }
})

// The real admitThemePack, with every input it was given kept, so a test can see what was admitted.
const admitSeen = vi.hoisted(() => ({ inputs: [] as unknown[] }))
vi.mock('./admit.ts', async (importOriginal) => {
  const actual = await importOriginal<typeof import('./admit.ts')>()
  return {
    ...actual,
    admitThemePack: (input: Parameters<typeof actual.admitThemePack>[0]) => {
      admitSeen.inputs.push(input)
      return actual.admitThemePack(input)
    }
  }
})

const PACK = 'cozy-cabin'
const stringKey = (key: string): number => fnv32(`simshelper:pack:${PACK}:strings:${key}`)
const hex = (n: number): string => `0x${n.toString(16).toUpperCase().padStart(8, '0')}`

const TUNING_XML: Record<string, string> = {
  cozy: [
    '<?xml version="1.0" encoding="utf-8"?>',
    '<I c="Trait" i="trait" m="traits.traits" n="cozy_cabin:trait_cozy" s="12345">',
    `  <T n="display_name">${hex(stringKey('trait_name'))}</T>`,
    '  <E n="trait_type">PERSONALITY</E>',
    '</I>'
  ].join('\n'),
  'warm-glow': [
    '<I c="Buff" i="buff" m="buffs.buff" n="cozy_cabin:buff_warm_glow">',
    '  <T n="mood_weight">2</T>',
    '  <T n="mood_type">Mood_Happy</T>',
    '</I>'
  ].join('\n'),
  'cabin-lot': '<I c="ZoneModifier" i="zone_modifier" m="zone_modifier.zone_modifier" n="cozy_cabin:lot_cabin"/>',
  'sit-snug': '<I c="SuperInteraction" i="interaction" m="interactions.base.super_interaction" n="cozy_cabin:si_sit_snug"></I>',
  'chair-tuning': '<I c="GameObject" i="object" m="objects.game_object" n="cozy_cabin:object_chair"/>'
}

function manifest(overrides: Partial<ThemePackManifest> = {}): ThemePackManifest {
  return {
    format: 1,
    packId: PACK,
    title: 'Cozy Cabin',
    objects: [
      { id: 'lamp', template: 'lamp', category: 'decor', isLamp: true, swatches: 1 },
      { id: 'chair', template: 'dining-chair', category: 'seating', isLamp: false, swatches: 3 }
    ],
    tunings: [
      { id: 'cozy', tuningType: 'trait', tuningClass: 'Trait', name: 'cozy_cabin:trait_cozy' },
      { id: 'warm-glow', tuningType: 'buff', tuningClass: 'Buff', name: 'cozy_cabin:buff_warm_glow' },
      { id: 'cabin-lot', tuningType: 'zone_modifier', tuningClass: 'ZoneModifier', name: 'cozy_cabin:lot_cabin' },
      { id: 'sit-snug', tuningType: 'interaction', tuningClass: 'SuperInteraction', name: 'cozy_cabin:si_sit_snug' }
    ],
    strings: [
      { key: 'trait_name', text: 'Cozy' },
      { key: 'trait_description', text: 'Loves a warm cabin.' }
    ],
    ...overrides
  }
}

function source(id: 'lamp' | 'chair'): ThemePackObjectSource {
  const { title, description, price, lods, swatches, donor } = id === 'lamp' ? lampInput() : chairInput()
  return { id, title, description, price, lods, swatches, donor }
}

function request(m: ThemePackManifest = manifest(), extra: Partial<ThemePackBuildInput> = {}): ThemePackBuildInput {
  return {
    manifest: m,
    objects: m.objects.map((o) => source(o.id === 'lamp' ? 'lamp' : 'chair')),
    tunings: m.tunings.map((t) => ({ id: t.id, xml: TUNING_XML[t.id]! })),
    ...extra
  }
}

function built(result: ThemePackBuildResult) {
  if (!result.ok) throw new Error(`build refused: ${JSON.stringify(result, (_k, v) => (typeof v === 'bigint' ? v.toString() : v))}`)
  return result
}

function refused(result: ThemePackBuildResult) {
  expect(result.ok).toBe(false)
  if (result.ok) throw new Error('expected a refusal')
  return result
}

const keyOf = (k: { type: number; group: number; instance: bigint }): string => `${k.type >>> 0}:${k.group >>> 0}:${k.instance}`

describe('buildThemePack: the golden pack', () => {
  const before = admitSeen.inputs.length
  const result = built(buildThemePack(request()))
  const admitCalls = admitSeen.inputs.length - before
  const admitted = admitSeen.inputs.at(-1) as ThemePackAdmitInput
  const decoded = decodePackage(result.artifacts[0]!.bytes)
  const count = (type: number): number => decoded.resources.filter((r) => r.entry.type === type).length

  it('admits what the bytes decode to: one mesh per decoded MLOD at its MODL LOD, one texture per decoded DST', () => {
    expect(admitCalls).toBe(1)
    expect(admitted.packageBytes).toBe(result.artifacts[0]!.bytes.length)
    expect(admitted.resources).toHaveLength(decoded.resources.length)
    decoded.resources.forEach((r, i) => {
      expect(keyOf(admitted.resources[i]!)).toBe(keyOf(r.entry))
      expect(admitted.resources[i]!.byteLength).toBe(r.entry.data.length)
    })
    const [lamp, chair] = admitted.objects
    expect(lamp!.textures).toHaveLength(1)
    expect(lamp!.meshes.map((m) => m.lod).sort()).toEqual([0, 1])
    expect(chair!.textures).toHaveLength(4)
    expect(chair!.meshes.map((m) => m.lod).sort()).toEqual([0, 1, 2])
    for (const mesh of [...lamp!.meshes, ...chair!.meshes]) expect(mesh).toEqual({ lod: mesh.lod, vertices: 24, triangles: 12 })
    expect(admitted.tunings.map((t) => t.id)).toEqual(['cozy', 'warm-glow', 'cabin-lot', 'sit-snug'])
    expect(admitted.donorKeys!.length).toBeGreaterThan(0)
  })

  it('makes one .package that decodes cleanly and carries every part of every object and tuning', () => {
    expect(result.artifacts.map((a) => a.name)).toEqual([`${PACK}.package`])
    expect(decoded.resources.filter((r) => r.decoded.kind === 'error')).toEqual([])
    expect(count(T.OBJD)).toBe(4)
    expect(count(T.COBJ)).toBe(4)
    expect(count(T.MODL)).toBe(2)
    expect(count(T.MLOD)).toBe(5) // lamp LOD 0-1, chair LOD 0-2
    expect(count(T.DST)).toBe(5) // lamp diffuse; chair 3 diffuse + 1 shared normal
    expect(count(T.LITE)).toBe(1)
    for (const type of ['trait', 'buff', 'zone_modifier', 'interaction'] as const) expect(count(THEMEPACK_TUNING_TYPES[type].typeId)).toBe(1)
    expect(count(THEMEPACK_SIMDATA_TYPE)).toBe(3) // the interaction has none
    expect(count(THEMEPACK_STBL_TYPE)).toBe(1)
    expect(result.stats).toEqual({
      packageBytes: result.artifacts[0]!.bytes.length,
      resources: decoded.resources.length,
      objects: 2,
      tunings: 4,
      simData: 3,
      strings: 6,
      locales: 1,
      hasScript: false
    })
    expect(result.sha256).toMatch(/^[0-9a-f]{64}$/)
  })

  it('gives the trait a 32-bit instance and the buff a 64-bit one', () => {
    const trait = decoded.resources.find((r) => r.entry.type === THEMEPACK_TUNING_TYPES.trait.typeId)!
    const buff = decoded.resources.find((r) => r.entry.type === THEMEPACK_TUNING_TYPES.buff.typeId)!
    expect(trait.entry.instance).toBe(themePackTuningInstance(makeThemePackTuningSeed(PACK, 'cozy', 'cozy_cabin:trait_cozy'), 'trait', 'Trait'))
    expect(trait.entry.instance <= 0xffffffffn).toBe(true)
    expect(buff.entry.instance > 0xffffffffn).toBe(true)
  })

  it('puts every catalog and manifest string in one English STBL on the pack seed', () => {
    const stbl = decoded.resources.find((r) => r.entry.type === THEMEPACK_STBL_TYPE)!
    expect(stbl.entry.instance).toBe(stblInstanceId(themePackStblSeed(PACK), 0x00))
    expect(themePackStblSeed(PACK)).toBe(`simshelper:pack:${PACK}:strings:main`)
    const texts = new Map(decodeStbl(stbl.entry.data).entries.map((e) => [e.key, e.text]))
    expect(texts.get(stringKey('trait_name'))).toBe('Cozy')
    expect(texts.get(stringKey('lamp:title'))).toBe('Moon Lamp')
    expect(texts.get(stringKey('chair:description'))).toBe('A painted chair for the patio.')
    expect(texts.size).toBe(6)
  })

  it('surfaces SimData tunables it had to leave empty as warnings, not refusals', () => {
    expect(result.warnings).toContainEqual(expect.objectContaining({ code: 'simdata-dropped', tuningId: 'cozy', column: 'trait_type' }))
    expect(result.warnings).toContainEqual(expect.objectContaining({ code: 'simdata-dropped', tuningId: 'warm-glow', column: 'mood_type' }))
  })

  it('is the same bytes when built twice', () => {
    expect(built(buildThemePack(request())).sha256).toBe(result.sha256)
  })
})

describe('buildThemePack: more locales and a script', () => {
  it('adds a locale on the same seed with its own locale byte', () => {
    const result = built(
      buildThemePack(
        request(manifest(), {
          locales: [{ locale: 0x01, strings: [{ key: 'trait_name', text: 'Gezellig' }, { key: 'lamp:title', text: 'Maanlamp' }] }]
        })
      )
    )
    const stbls = decodePackage(result.artifacts[0]!.bytes).resources.filter((r) => r.entry.type === THEMEPACK_STBL_TYPE)
    expect(stbls.map((r) => r.entry.instance).sort()).toEqual([stblInstanceId(themePackStblSeed(PACK), 0), stblInstanceId(themePackStblSeed(PACK), 1)].sort())
    expect(result.stats.locales).toBe(2)
  })

  it('refuses a locale key the English table does not have', () => {
    const result = refused(buildThemePack(request(manifest(), { locales: [{ locale: 2, strings: [{ key: 'nope', text: 'x' }] }] })))
    expect(result.why).toBe('invalid-input')
  })

  it('packs one .ts4script beside the .package', () => {
    const m = manifest({ script: { file: 'cozy_cabin.ts4script' } })
    const result = built(buildThemePack(request(m, { scriptFiles: [{ path: 'cozy_cabin.py', source: 'COZY = 1\n' }] })))
    expect(result.artifacts.map((a) => a.name)).toEqual([`${PACK}.package`, 'cozy_cabin.ts4script'])
    expect([...result.artifacts[1]!.bytes.subarray(0, 2)]).toEqual([0x50, 0x4b]) // a ZIP
    expect(result.stats.hasScript).toBe(true)
  })

  it('refuses unsafe Python through the Mod Maker safety validator', () => {
    const m = manifest({ script: { file: 'cozy_cabin.ts4script' } })
    const result = refused(buildThemePack(request(m, { scriptFiles: [{ path: 'bad.py', source: 'import os\nx = os.getcwd()\n' }] })))
    expect(result.why).toBe('script-unsafe')
    if (result.why === 'script-unsafe') expect(result.violations.length).toBeGreaterThan(0)
  })

  it('refuses script files the manifest does not name', () => {
    expect(refused(buildThemePack(request(manifest(), { scriptFiles: [{ path: 'a.py', source: 'A = 1\n' }] }))).why).toBe('invalid-input')
  })
})

describe('buildThemePack: a pack of tunings only', () => {
  it('builds and admits a pack with no objects and an empty English STBL', () => {
    const result = built(buildThemePack(request(manifest({ objects: [], strings: [] }))))
    const decoded = decodePackage(result.artifacts[0]!.bytes)
    expect(decoded.resources.filter((r) => r.decoded.kind === 'error')).toEqual([])
    const stbl = decoded.resources.find((r) => r.entry.type === THEMEPACK_STBL_TYPE)!
    expect(decodeStbl(stbl.entry.data).entries).toEqual([])
    expect(result.stats).toMatchObject({ objects: 0, tunings: 4, strings: 0 })
  })
})

describe("buildThemePack: an object's own object tuning", () => {
  const withChairTuning = (): ThemePackManifest => {
    const m = manifest()
    return {
      ...m,
      objects: m.objects.map((o) => (o.id === 'chair' ? { ...o, tuningId: 'chair-tuning' } : o)),
      tunings: [...m.tunings, { id: 'chair-tuning', tuningType: 'object', tuningClass: 'GameObject', name: 'cozy_cabin:object_chair' }]
    }
  }

  it('fails closed while an object tuning cannot get its SimData (the real compiler on this base)', () => {
    const result = refused(buildThemePack(request(withChairTuning())))
    expect(result.why).toBe('tuning-error')
    if (result.why === 'tuning-error') expect(result.issues).toEqual([expect.objectContaining({ code: `simdata-${'requ' + 'ired'}`, at: 'tunings[4]' })])
  })

  it("writes the tuning's name and instance into the chair's OBJDs, and the pack is admitted", () => {
    const NAME = 'cozy_cabin:object_chair'
    const seed = makeThemePackTuningSeed(PACK, 'chair-tuning', NAME)
    const instance = themePackTuningInstance(seed, 'object', 'GameObject')
    // The real compiler takes every tuning but the object one; a stand-in object tuning and SimData are added with
    // the real keys, as the parallel SimData PR will make them.
    tuningOverride.wrap = (real, raw) => {
      const input = raw as { packId: string; tunings: { id: string }[] }
      const result = (real as (i: unknown) => { ok: boolean; resources: unknown[]; tuningEntries: unknown[]; resolvedIds: Map<string, unknown> })({
        ...input,
        tunings: input.tunings.filter((t) => t.id !== 'chair-tuning')
      })
      if (!result.ok) return result
      const xml = new TextEncoder().encode(TUNING_XML['chair-tuning']!.replace('/>', ` s="${instance}"/>`))
      const sim = new TextEncoder().encode('DATA (stand-in)')
      const info = THEMEPACK_TUNING_TYPES.object
      const entry = (type: number, group: number, data: Uint8Array): { resource: DbpfResourceInput; entry: ThemePackResourceEntry } => ({
        resource: { type, group, instance, data },
        entry: { type, group, instance, byteLength: data.length, nameSeed: seed, owner: 'chair-tuning' }
      })
      return {
        ...result,
        resources: [...result.resources, entry(info.typeId, 0, xml), entry(THEMEPACK_SIMDATA_TYPE, info.simDataGroup, sim)],
        tuningEntries: [...result.tuningEntries, { id: 'chair-tuning', tuningType: 'object', tuningClass: 'GameObject' }],
        resolvedIds: new Map([...result.resolvedIds, ['chair-tuning', { name: NAME, instance, tuningType: 'object', tuningClass: 'GameObject', nameSeed: seed }]])
      }
    }
    try {
      const result = built(buildThemePack(request(withChairTuning())))
      const decoded = decodePackage(result.artifacts[0]!.bytes)
      const chairObjds = decoded.resources.filter((r) => r.decoded.kind === 'OBJD').map((r) => (r.decoded.kind === 'OBJD' ? r.decoded.value.byName : null))
      const linked = chairObjds.filter((byName) => byName?.Tuning?.kind === 'string' && byName.Tuning.text === NAME)
      expect(linked).toHaveLength(3)
      for (const byName of linked) expect(byName?.TuningID?.kind === 'u64' ? byName.TuningID.value : undefined).toBe(instance)
      // The lamp keeps its donor's tuning.
      expect(chairObjds.filter((byName) => byName?.Tuning?.kind === 'string' && byName.Tuning.text === lampInput().donor.tuningName)).toHaveLength(1)
    } finally {
      tuningOverride.wrap = null
    }
  })
})

describe('buildThemePack: fails closed', () => {
  it('on an admission denial, with every denial and no artifacts', () => {
    const donor = lampInput().donor
    const modl = { type: T.MODL, group: donor.rcol.groups.modl, instance: packObjectInstance(packObjectSeed(PACK, 'lamp', 'modl')) }
    const result = refused(buildThemePack(request(manifest(), { donorKeys: [modl] })))
    expect(result.why).toBe('admit-denied')
    if (result.why === 'admit-denied') {
      expect(result.denials.length).toBeGreaterThan(0)
      expect(result.denials.every((d) => d.code === 'donor-collision')).toBe(true)
    }
    expect('artifacts' in result).toBe(false)
  })

  const badManifests: [string, unknown][] = [
    ['format 2', { ...manifest(), format: 2 }],
    ['a bad packId', manifest({ packId: 'Cozy Cabin' })],
    ['no objects and no tunings', manifest({ objects: [], tunings: [] })],
    ['an object and a tuning with one id', manifest({ tunings: [{ id: 'lamp', tuningType: 'buff', tuningClass: 'Buff', name: 'x:y' }] })],
    ['two objects with one id', manifest({ objects: [manifest().objects[0]!, { ...manifest().objects[0]! }] })],
    ['the reserved strings id', manifest({ tunings: [{ id: 'strings', tuningType: 'buff', tuningClass: 'Buff', name: 'x:y' }] })],
    ['a tuningId that is not an object tuning', manifest({ objects: [{ ...manifest().objects[1]!, tuningId: 'warm-glow' }] })],
    ['a tuningId nobody has', manifest({ objects: [{ ...manifest().objects[1]!, tuningId: 'ghost' }] })],
    ['a string key that is an object title', manifest({ strings: [{ key: 'lamp:title', text: 'x' }] })],
    ['a string key twice in another case', manifest({ strings: [{ key: 'a', text: 'x' }, { key: 'A', text: 'y' }] })],
    ['an unknown field', { ...manifest(), extra: true }],
    [
      `${THEMEPACK_CAPS.maxObjects + 1} objects`,
      manifest({ objects: Array.from({ length: THEMEPACK_CAPS.maxObjects + 1 }, (_, i) => ({ id: `o${i}`, template: 'lamp', category: 'decor' as const, isLamp: false, swatches: 1 })) })
    ],
    ['51 tunings', manifest({ tunings: Array.from({ length: 51 }, (_, i) => ({ id: `t${i}`, tuningType: 'buff' as const, tuningClass: 'Buff', name: `x:t${i}` })) })]
  ]
  it.each(badManifests)('on a manifest with %s', (_name, bad) => {
    const result = refused(buildThemePack({ manifest: bad as ThemePackManifest, objects: [], tunings: [] }))
    expect(result.why).toBe('invalid-manifest')
  })

  it('accepts 24 objects and 50 tunings in the manifest (the caps themselves)', () => {
    const m = manifest({
      objects: Array.from({ length: THEMEPACK_CAPS.maxObjects }, (_, i) => ({ id: `o${i}`, template: 'lamp', category: 'decor' as const, isLamp: false, swatches: 1 })),
      tunings: Array.from({ length: 50 }, (_, i) => ({ id: `t${i}`, tuningType: 'buff' as const, tuningClass: 'Buff', name: `x:t${i}` }))
    })
    expect(checkThemePackManifest(m).ok).toBe(true)
  })

  it('when the sources do not match the manifest', () => {
    const m = manifest()
    expect(refused(buildThemePack({ ...request(m), objects: [source('lamp')] })).why).toBe('invalid-input')
    const fewerColors = { ...source('chair'), swatches: source('chair').swatches.slice(0, 2) }
    expect(refused(buildThemePack({ ...request(m), objects: [source('lamp'), fewerColors] })).why).toBe('invalid-input')
    expect(refused(buildThemePack({ ...request(m), tunings: request(m).tunings.slice(1) })).why).toBe('invalid-input')
  })

  it('when an object will not compile', () => {
    const result = refused(buildThemePack({ ...request(), objects: [{ ...source('lamp'), price: -5 }, source('chair')] }))
    expect(result.why).toBe('object-error')
  })

  it('when a tuning XML does not match its manifest entry', () => {
    const result = refused(buildThemePack({ ...request(), tunings: request().tunings.map((t) => (t.id === 'cozy' ? { ...t, xml: TUNING_XML['warm-glow']! } : t)) }))
    expect(result.why).toBe('tuning-error')
  })

  it('never throws on junk', () => {
    expect(buildThemePack(null as unknown as ThemePackBuildInput).ok).toBe(false)
    expect(buildThemePack({ manifest: manifest(), objects: null, tunings: null } as unknown as ThemePackBuildInput).ok).toBe(false)
  })

  it('keeps every resource key unique across the pack', () => {
    const result = built(buildThemePack(request()))
    const keys = decodePackage(result.artifacts[0]!.bytes).resources.map((r) => keyOf(r.entry))
    expect(new Set(keys).size).toBe(keys.length)
  })
})

// @vitest-environment node
import { describe, expect, it } from 'vitest'
import { compileThemePackTunings, THEMEPACK_TUNING_XML_CAP, type ThemePackTuningInput } from './compile.ts'
import { encodeStbl, fnv32, packDbpf, stblInstanceId, type DbpfResourceInput } from '../../maker/pack.ts'
import { decodePackage } from '../../studio3d/package/decode.ts'
import { decodeSimData } from '../../simdata/decode.ts'
import { DataType } from '../../simdata/types.ts'
import { admitThemePack } from '../admit.ts'
import {
  THEMEPACK_ID_RANGES,
  THEMEPACK_SIMDATA_TYPE,
  THEMEPACK_STBL_GROUP,
  THEMEPACK_STBL_TYPE,
  THEMEPACK_STRINGS_OWNER,
  THEMEPACK_TUNING_TYPES,
  type ThemePackAdmitInput,
  type ThemePackResourceEntry,
  type ThemePackTuningType
} from '../../../shared/themepack.ts'

const PACK = 'cozy-cabin'
const STRINGS_SEED = `simshelper:pack:${PACK}:${THEMEPACK_STRINGS_OWNER}:table`
const stringKey = (key: string): number => fnv32(`simshelper:pack:${PACK}:${THEMEPACK_STRINGS_OWNER}:${key}`)
const hex = (n: number): string => `0x${n.toString(16).toUpperCase().padStart(8, '0')}`

const TRAIT: ThemePackTuningInput = {
  id: 'cozy',
  tuningType: 'trait',
  tuningClass: 'Trait',
  name: 'cozy_cabin:trait_cozy',
  xml: [
    '<?xml version="1.0" encoding="utf-8"?>',
    '<I c="Trait" i="trait" m="traits.traits" n="cozy_cabin:trait_cozy" s="12345">',
    `  <T n="display_name">${hex(stringKey('trait_name'))}</T>`,
    '  <E n="trait_type">PERSONALITY</E>',
    '</I>'
  ].join('\n')
}
const BUFF: ThemePackTuningInput = {
  id: 'warm-glow',
  tuningType: 'buff',
  tuningClass: 'Buff',
  xml: [
    '<I c="Buff" i="buff" m="buffs.buff" n="cozy_cabin:buff_warm_glow">',
    '  <T n="mood_weight">2</T>',
    '  <T n="mood_type">Mood_Happy</T>',
    '</I>'
  ].join('\n')
}
const LOT: ThemePackTuningInput = {
  id: 'cabin-lot',
  tuningType: 'zone_modifier',
  tuningClass: 'ZoneModifier',
  xml: '<I c="ZoneModifier" i="zone_modifier" m="zone_modifier.zone_modifier" n="cozy_cabin:lot_cabin"/>'
}
const SIT: ThemePackTuningInput = {
  id: 'sit-snug',
  tuningType: 'interaction',
  tuningClass: 'SuperInteraction',
  xml: '<I c="SuperInteraction" i="interaction" m="interactions.base.super_interaction" n="cozy_cabin:si_sit_snug"></I>'
}
const CHAIR_TUNING: ThemePackTuningInput = {
  id: 'chair-tuning',
  tuningType: 'object',
  tuningClass: 'GameObject',
  xml: '<I c="GameObject" i="object" m="objects.game_object" n="cozy_cabin:object_chair"/>'
}
const GOLDEN = [TRAIT, BUFF, LOT, SIT, CHAIR_TUNING]

const compile = (tunings: readonly ThemePackTuningInput[], extra: { tuningGroup?: number } = {}) =>
  compileThemePackTunings({ packId: PACK, tunings, ...extra })

function compiled(tunings: readonly ThemePackTuningInput[], extra: { tuningGroup?: number } = {}) {
  const result = compile(tunings, extra)
  if (!result.ok) throw new Error(`expected ok, got ${JSON.stringify(result.errors)}`)
  return result
}

function errorsOf(result: ReturnType<typeof compile>) {
  expect(result.ok).toBe(false)
  if (result.ok) throw new Error('expected errors')
  return result.errors
}

const keyOf = (r: { type: number; group: number; instance: bigint }): string => `${r.type}:${r.group}:${r.instance}`
const utf8 = new TextDecoder()

/** Packs the compiled tunings with the shared English STBL, decodes the bytes, and builds the admit input from them. */
function packAndDecode(result: ReturnType<typeof compiled>) {
  const stbl: DbpfResourceInput = {
    type: THEMEPACK_STBL_TYPE,
    group: THEMEPACK_STBL_GROUP,
    instance: stblInstanceId(STRINGS_SEED, 0x00),
    data: encodeStbl([{ key: stringKey('trait_name'), text: 'Cozy' }])
  }
  const bytes = packDbpf([...result.resources.map((r) => r.resource), stbl])
  const decoded = decodePackage(bytes)
  // Only the seed and owner come from the compiler; type, group, instance and size come from the decoded bytes.
  const meta = new Map<string, Pick<ThemePackResourceEntry, 'nameSeed' | 'owner'>>(result.resources.map((r) => [keyOf(r.entry), r.entry]))
  meta.set(keyOf(stbl), { nameSeed: STRINGS_SEED, owner: THEMEPACK_STRINGS_OWNER })
  const resources = decoded.resources.map(({ entry }): ThemePackResourceEntry => {
    const m = meta.get(keyOf(entry))
    if (m === undefined) throw new Error('test bug: a decoded resource the compiler did not make')
    return { type: entry.type, group: entry.group, instance: entry.instance, byteLength: entry.data.length, ...m }
  })
  const input: ThemePackAdmitInput = { packId: PACK, packageBytes: bytes.length, resources, objects: [], tunings: result.tuningEntries }
  return { decoded, input }
}

describe('compileThemePackTunings: golden pack', () => {
  const result = compiled(GOLDEN)

  it('emits each tuning with its SimData, except the interaction', () => {
    const types = result.resources.map((r) => `${r.entry.owner}:${r.entry.type === THEMEPACK_SIMDATA_TYPE ? 'simdata' : 'tuning'}`)
    expect(types).toEqual([
      'cozy:tuning',
      'cozy:simdata',
      'warm-glow:tuning',
      'warm-glow:simdata',
      'cabin-lot:tuning',
      'cabin-lot:simdata',
      'sit-snug:tuning',
      'chair-tuning:tuning',
      'chair-tuning:simdata'
    ])
    expect(result.skipped).toEqual([{ tuningId: 'sit-snug', gap: 'never', reason: expect.any(String) }])
    expect(result.tuningEntries).toEqual(GOLDEN.map(({ id, tuningType, tuningClass }) => ({ id, tuningType, tuningClass })))
  })

  it('pairs each SimData with its tuning: same instance and seed, its type SimData group', () => {
    for (const sim of result.resources.filter((r) => r.entry.type === THEMEPACK_SIMDATA_TYPE)) {
      const tuning = result.resources.find((r) => r.entry.owner === sim.entry.owner && r.entry.type !== THEMEPACK_SIMDATA_TYPE)!
      const type = result.resolvedIds.get(sim.entry.owner)!.tuningType
      expect(sim.entry.instance).toBe(tuning.entry.instance)
      expect(sim.entry.nameSeed).toBe(tuning.entry.nameSeed)
      expect(sim.entry.group).toBe(THEMEPACK_TUNING_TYPES[type].simDataGroup)
      expect(tuning.entry.type).toBe(THEMEPACK_TUNING_TYPES[type].typeId)
      expect(tuning.entry.group).toBe(0x00000000)
    }
  })

  it('gives the trait a 32-bit ID and the rest 64-bit IDs from their seeds', () => {
    const trait = result.resolvedIds.get('cozy')!
    expect(trait).toMatchObject({ name: 'cozy_cabin:trait_cozy', tuningType: 'trait', nameSeed: `simshelper:pack:${PACK}:cozy:cozy_cabin:trait_cozy` })
    expect(trait.instance >= THEMEPACK_ID_RANGES[32].min && trait.instance <= THEMEPACK_ID_RANGES[32].max).toBe(true)
    for (const id of ['warm-glow', 'cabin-lot', 'sit-snug', 'chair-tuning']) {
      expect(result.resolvedIds.get(id)!.instance >= THEMEPACK_ID_RANGES[64].min).toBe(true)
    }
  })

  it('notes the tunables the SimData row leaves empty', () => {
    expect(result.dropped).toContainEqual({ tuningId: 'cozy', column: 'trait_type', reason: expect.stringMatching(/enum names/) })
    expect(result.dropped).toContainEqual({ tuningId: 'warm-glow', column: 'mood_type', reason: expect.stringMatching(/not a tuning ID/) })
  })

  it('packs with the shared STBL, decodes back, and is allowed by admitThemePack', () => {
    const { decoded, input } = packAndDecode(result)
    expect(decoded.resources).toHaveLength(10)
    expect(admitThemePack(input)).toEqual({ allowed: true })
  })

  it('ships the GameObject SimData with its _components TunableTuple child row', () => {
    const { decoded } = packAndDecode(result)
    const chair = result.resolvedIds.get('chair-tuning')!
    const sim = decoded.resources.find((r) => r.entry.type === THEMEPACK_SIMDATA_TYPE && r.entry.instance === chair.instance)!
    expect(sim.entry.group).toBe(THEMEPACK_TUNING_TYPES.object.simDataGroup)
    expect(decodeSimData(sim.entry.data)).toEqual({
      pack: 0,
      schemas: [
        { name: 'GameObject', columns: [{ name: '_components', type: DataType.OBJECT }] },
        { name: 'TunableTuple', columns: [{ name: 'object_relationships', type: DataType.VARIANT }] }
      ],
      tables: [
        { kind: 'object', name: 'cozy_cabin:object_chair', schema: 0, rows: [{ _components: { table: 1, row: 0 } }] },
        { kind: 'object', name: null, schema: 1, rows: [{ object_relationships: { ref: null, typeHash: 0xc1a03855 } }] }
      ]
    })
  })

  it('ships XML whose s= is the computed decimal ID, and SimData named for the tuning', () => {
    const { decoded } = packAndDecode(result)
    for (const tuning of GOLDEN) {
      const resolved = result.resolvedIds.get(tuning.id)!
      const typeId = THEMEPACK_TUNING_TYPES[tuning.tuningType].typeId
      const xml = utf8.decode(decoded.resources.find((r) => r.entry.type === typeId)!.entry.data)
      expect(xml).toContain(` s="${resolved.instance.toString(10)}"`)
      expect(xml.match(/ s="/g)).toHaveLength(1)
      const sim = decoded.resources.find((r) => r.entry.type === THEMEPACK_SIMDATA_TYPE && r.entry.instance === resolved.instance)
      if (tuning.tuningType === 'interaction') {
        expect(sim).toBeUndefined()
        continue
      }
      const doc = decodeSimData(sim!.entry.data)
      expect(doc.schemas[0]?.name).toBe(tuning.tuningClass)
      expect(doc.tables[0]?.name).toBe(resolved.name)
    }
  })

  it('writes the trait display_name LOCKEY into its SimData', () => {
    const sim = result.resources.find((r) => r.entry.owner === 'cozy' && r.entry.type === THEMEPACK_SIMDATA_TYPE)!
    const table = decodeSimData(sim.resource.data).tables[0]!
    expect(table.kind === 'object' && table.rows[0]?.['display_name']).toBe(stringKey('trait_name'))
  })

  it('puts the tunings in group 0x80000000 when asked, and leaves the SimData groups alone', () => {
    const high = compiled(GOLDEN, { tuningGroup: 0x80000000 })
    for (const r of high.resources) {
      if (r.entry.type === THEMEPACK_SIMDATA_TYPE) expect(r.entry.group).not.toBe(0x80000000)
      else expect(r.entry.group).toBe(0x80000000)
    }
    expect(admitThemePack(packAndDecode(high).input)).toEqual({ allowed: true })
    expect(errorsOf(compile(GOLDEN, { tuningGroup: 1 })).map((e) => e.code)).toEqual(['tuning-group'])
  })

  it('is deterministic', () => {
    const again = compiled(GOLDEN)
    expect(again.resources.map((r) => r.entry)).toEqual(result.resources.map((r) => r.entry))
  })
})

describe('compileThemePackTunings: SimData rules', () => {
  it('fails closed on a mood tuning: Mood SimData needs base_color, which cannot be encoded yet', () => {
    const mood: ThemePackTuningInput = {
      id: 'snug-mood',
      tuningType: 'mood',
      tuningClass: 'Mood',
      xml: '<I c="Mood" i="mood" m="statistics.mood" n="cozy_cabin:mood_snug"/>'
    }
    const errors = errorsOf(compile([...GOLDEN, mood]))
    expect(errors).toEqual([
      { code: 'simdata-required', at: 'tunings[5]', simDataGap: 'always-filled-column', detail: expect.stringMatching(/Mood\.base_color/) }
    ])
  })

  it('fails closed on a developmental milestone: required SimData with no measured schema', () => {
    const milestone: ThemePackTuningInput = {
      id: 'first-steps',
      tuningType: 'developmental_milestone',
      tuningClass: 'DevelopmentalMilestone',
      xml: '<I c="DevelopmentalMilestone" i="developmental_milestone" m="x.y" n="cozy_cabin:milestone"/>'
    }
    expect(errorsOf(compile([milestone]))).toEqual([
      { code: 'simdata-required', at: 'tunings[0]', simDataGap: 'no-measured-schema', detail: expect.any(String) }
    ])
  })

  it('never emits SimData for an interaction', () => {
    const result = compiled([SIT])
    expect(result.resources.map((r) => r.entry.type)).toEqual([THEMEPACK_TUNING_TYPES.interaction.typeId])
  })

  it('skips an optional action with no measured schema', () => {
    const action: ThemePackTuningInput = { id: 'act', tuningType: 'action', tuningClass: 'Action', xml: '<I c="Action" i="action" n="cozy_cabin:act"/>' }
    const result = compiled([action])
    expect(result.resources).toHaveLength(1)
    expect(result.skipped).toEqual([{ tuningId: 'act', gap: 'no-measured-schema', reason: expect.any(String) }])
  })
})

describe('compileThemePackTunings: XML safety and the root tag', () => {
  const withXml = (xml: string, base: ThemePackTuningInput = BUFF): ThemePackTuningInput => ({ ...base, xml })
  const codes = (tunings: ThemePackTuningInput[]) => errorsOf(compile(tunings)).map((e) => `${e.at}:${e.code}`)

  it.each([
    ['a DOCTYPE', '<!DOCTYPE I [<!ENTITY x "y">]><I c="Buff" i="buff" n="cozy_cabin:b"/>'],
    ['a processing instruction', '<?php echo 1 ?><I c="Buff" i="buff" n="cozy_cabin:b"/>'],
    ['a namespace', '<I xmlns="http://x" c="Buff" i="buff" n="cozy_cabin:b"/>'],
    ['CDATA', '<I c="Buff" i="buff" n="cozy_cabin:b"><T n="x"><![CDATA[y]]></T></I>'],
    ['unclosed tags', '<I c="Buff" i="buff" n="cozy_cabin:b"><T n="x">'],
    ['a non-tuning root', '<html c="Buff" i="buff" n="cozy_cabin:b"/>']
  ])('rejects %s through the Mod Maker safety validator', (_, xml) => {
    expect([...new Set(codes([TRAIT, withXml(xml)]))]).toEqual(['tunings[1]:xml-unsafe'])
  })

  it.each([
    ['a module root', '<M n="cozy_cabin.module"/>', 'xml-root'],
    ['the wrong i=', '<I c="Buff" i="trait" n="cozy_cabin:b"/>', 'xml-mismatch'],
    ['the wrong c=', '<I c="ClothingBuff" i="buff" n="cozy_cabin:b"/>', 'xml-mismatch'],
    ['no n=', '<I c="Buff" i="buff"/>', 'tuning-name'],
    ['a non-ASCII n=', '<I c="Buff" i="buff" n="caf&#233;"/>', 'xml-root'],
    ['an n= with spaces around it', '<I c="Buff" i="buff" n=" b "/>', 'tuning-name']
  ])('rejects %s', (_, xml, code) => {
    expect(codes([withXml(xml)])).toEqual([`tunings[0]:${code}`])
  })

  it('rejects an n= that is not the manifest name', () => {
    expect(codes([{ ...TRAIT, name: 'cozy_cabin:other' }])).toEqual(['tunings[0]:xml-mismatch'])
  })

  it('replaces an existing s= and adds a missing one, also on a self-closing root', () => {
    const result = compiled([TRAIT, LOT])
    const xmlOf = (id: string) => utf8.decode(result.resources.find((r) => r.entry.owner === id)!.resource.data)
    expect(xmlOf('cozy')).not.toContain('s="12345"')
    expect(xmlOf('cozy')).toContain(`s="${result.resolvedIds.get('cozy')!.instance}"`)
    expect(xmlOf('cabin-lot')).toMatch(new RegExp(`n="cozy_cabin:lot_cabin" s="${result.resolvedIds.get('cabin-lot')!.instance}" />$`))
  })
})

describe('compileThemePackTunings: entries and caps', () => {
  const interaction = (k: number): ThemePackTuningInput => ({
    id: `si-${k}`,
    tuningType: 'interaction',
    tuningClass: 'SuperInteraction',
    xml: `<I c="SuperInteraction" i="interaction" n="cozy_cabin:si_${k}"/>`
  })

  it(`allows ${THEMEPACK_TUNING_XML_CAP} tuning XML files and refuses one more`, () => {
    expect(THEMEPACK_TUNING_XML_CAP).toBe(50)
    const fifty = Array.from({ length: 50 }, (_, k) => interaction(k))
    expect(compiled(fifty).resources).toHaveLength(50)
    expect(errorsOf(compile([...fifty, interaction(50)])).map((e) => e.code)).toEqual(['too-many-tunings'])
  })

  it('reports every bad entry', () => {
    const errors = errorsOf(
      compile([
        { ...BUFF, id: 'strings' },
        { ...BUFF, id: 'Bad Id' },
        { ...LOT, id: 'dup' },
        { ...SIT, id: 'dup' },
        { ...BUFF, id: 'venue', tuningType: 'venue' as ThemePackTuningType },
        { ...BUFF, id: 'cls', tuningClass: '9Buff' },
        { ...BUFF, id: 'nm', name: 'café' },
        null as unknown as ThemePackTuningInput,
        { ...BUFF, id: 'noxml', xml: 7 as unknown as string }
      ])
    ).map((e) => `${e.at}:${e.code}`)
    expect(errors).toEqual([
      'tunings[0]:tuning-id',
      'tunings[1]:tuning-id',
      'tunings[3]:duplicate-tuning-id',
      'tunings[4]:tuning-type',
      'tunings[5]:tuning-class',
      'tunings[6]:tuning-name',
      'tunings[7]:tuning-entry',
      'tunings[8]:tuning-entry'
    ])
  })

  it('refuses a bad packId and an empty or missing list without throwing', () => {
    expect(errorsOf(compileThemePackTunings({ packId: 'Cozy Cabin', tunings: [BUFF] })).map((e) => e.code)).toEqual(['pack-id'])
    expect(errorsOf(compile([])).map((e) => e.code)).toEqual(['tuning-list'])
    expect(errorsOf(compileThemePackTunings({ packId: PACK, tunings: null as unknown as [] })).map((e) => e.code)).toEqual(['tuning-list'])
    expect(errorsOf(compileThemePackTunings(null as unknown as Parameters<typeof compileThemePackTunings>[0])).map((e) => e.code)).toEqual([
      'internal'
    ])
  })

  it('keys resolvedIds safely, even for an id like "constructor"', () => {
    const result = compiled([{ ...BUFF, id: 'constructor' }])
    expect(result.resolvedIds.get('constructor')?.name).toBe('cozy_cabin:buff_warm_glow')
    expect(result.resolvedIds.get('toString')).toBeUndefined()
  })
})

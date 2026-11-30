// @vitest-environment node
import { describe, expect, it } from 'vitest'
import { buildThemePackSimData, getThemePackSimDataSchema, listThemePackSupportedSchemas } from './themepack.ts'
import { MEASURED_SIMDATA_SCHEMAS } from '../../maker/simdata-gen.ts'
import { decodeSimData } from '../decode.ts'
import { fnv24 } from '../hash.ts'
import { THEMEPACK_TUNING_TYPES, type ThemePackTuningType } from '../../../shared/themepack.ts'

const xmlFor = (type: string, cls: string, name = 'cozy_cabin:x'): string => `<I c="${cls}" i="${type}" n="${name}" s="1" />`
const ALL_TYPES = Object.keys(THEMEPACK_TUNING_TYPES) as ThemePackTuningType[]

describe('getThemePackSimDataSchema', () => {
  it.each(ALL_TYPES)('resolves %s without throwing, with the group from the shared contract', (tuningType) => {
    const found = getThemePackSimDataSchema(tuningType, 'SomeClass')
    expect(found.status).toBe('unencodable')
    expect(found.rule).toBe(THEMEPACK_TUNING_TYPES[tuningType].simData)
    // The contract's group is fnv24 of the canonical name, also for types simdata/hash.ts does not list.
    expect(THEMEPACK_TUNING_TYPES[tuningType].simDataGroup).toBe(fnv24(tuningType))
  })

  it.each<[ThemePackTuningType, string]>([
    ['trait', 'Trait'],
    ['buff', 'Buff'],
    ['zone_modifier', 'ZoneModifier'],
    ['relbit', 'RelationshipBit'],
    ['aspiration', 'Aspiration'],
    ['statistic', 'Statistic'],
    ['object', 'GameObject'],
    ['object', 'Terrain'],
    ['career_level', 'CareerLevel'],
    ['statistic', 'Commodity'],
    ['reward', 'HouseholdReward'],
    ['recipe', 'Recipe'],
    ['recipe', 'PaintByReferenceRecipe'],
    ['snippet', 'ScenarioOutcome'],
    ['snippet', 'ScenarioTag']
  ])('%s %s is encodable in its contract SimData group', (tuningType, cls) => {
    const found = getThemePackSimDataSchema(tuningType, cls)
    expect(found.status).toBe('encodable')
    if (found.status !== 'encodable') return
    expect(found.group).toBe(THEMEPACK_TUNING_TYPES[tuningType].simDataGroup)
    // The measured schema is shared, not copied.
    expect(MEASURED_SIMDATA_SCHEMAS[tuningType as keyof typeof MEASURED_SIMDATA_SCHEMAS]).toContain(found.schema)
  })

  it('names the always-filled column that still blocks mood/Mood and statistic/RankedStatistic', () => {
    expect(getThemePackSimDataSchema('mood', 'Mood')).toMatchObject({
      status: 'unencodable',
      rule: 'required',
      gap: 'always-filled-column',
      column: 'Mood.base_color'
    })
    expect(getThemePackSimDataSchema('statistic', 'RankedStatistic')).toMatchObject({
      status: 'unencodable',
      gap: 'always-filled-column',
      column: 'RankedStatistic.bar_color_override'
    })
  })

  it('reports a 31-bit milestone as required with no measured schema', () => {
    expect(getThemePackSimDataSchema('developmental_milestone', 'DevelopmentalMilestone')).toMatchObject({
      status: 'unencodable',
      rule: 'required',
      gap: 'no-measured-schema'
    })
  })

  it('never throws on an unadmitted type, a prototype key or a bad class', () => {
    expect(getThemePackSimDataSchema('venue' as ThemePackTuningType, 'Venue')).toMatchObject({ gap: 'unadmitted-type' })
    expect(getThemePackSimDataSchema('constructor' as ThemePackTuningType, 'X')).toMatchObject({ gap: 'unadmitted-type' })
    expect(getThemePackSimDataSchema('trait', 'not a class')).toMatchObject({ gap: 'bad-class' })
  })
})

describe('buildThemePackSimData', () => {
  it('builds a required trait companion that decodes to the tuning name and class', () => {
    const result = buildThemePackSimData({ tuningType: 'trait', tuningClass: 'Trait', xml: xmlFor('trait', 'Trait') })
    expect(result.kind).toBe('companion')
    if (result.kind !== 'companion') return
    expect(result).toMatchObject({ rule: 'required', schema: 'Trait', group: 0x005fdd0c })
    const doc = decodeSimData(result.data)
    expect(doc.schemas[0]?.name).toBe('Trait')
    expect(doc.tables[0]?.name).toBe('cozy_cabin:x')
  })

  it('fails closed when a required class has an always-filled column', () => {
    const result = buildThemePackSimData({ tuningType: 'mood', tuningClass: 'Mood', xml: xmlFor('mood', 'Mood') })
    expect(result).toMatchObject({ kind: 'error', rule: 'required', gap: 'always-filled-column', column: 'Mood.base_color' })
  })

  it('builds a required object/GameObject companion with its _components child row', () => {
    const result = buildThemePackSimData({ tuningType: 'object', tuningClass: 'GameObject', xml: xmlFor('object', 'GameObject') })
    expect(result).toMatchObject({ kind: 'companion', rule: 'required', schema: 'GameObject', group: THEMEPACK_TUNING_TYPES.object.simDataGroup })
    if (result.kind !== 'companion') return
    const doc = decodeSimData(result.data)
    expect(doc.schemas.map((s) => s.name)).toEqual(['GameObject', 'TunableTuple'])
    expect(doc.tables[0]).toMatchObject({ name: 'cozy_cabin:x', rows: [{ _components: { table: 1, row: 0 } }] })
  })

  it('builds required recipe and snippet companions in their contract groups', () => {
    expect(buildThemePackSimData({ tuningType: 'recipe', tuningClass: 'Recipe', xml: xmlFor('recipe', 'Recipe') })).toMatchObject({
      kind: 'companion',
      rule: 'required',
      group: THEMEPACK_TUNING_TYPES.recipe.simDataGroup
    })
    expect(
      buildThemePackSimData({ tuningType: 'snippet', tuningClass: 'ScenarioTag', xml: xmlFor('snippet', 'ScenarioTag') })
    ).toMatchObject({ kind: 'companion', rule: 'required', group: THEMEPACK_TUNING_TYPES.snippet.simDataGroup })
  })

  it('fails closed when a required class has no measured schema', () => {
    const xml = xmlFor('developmental_milestone', 'DevelopmentalMilestone')
    const result = buildThemePackSimData({ tuningType: 'developmental_milestone', tuningClass: 'DevelopmentalMilestone', xml })
    expect(result).toMatchObject({ kind: 'error', gap: 'no-measured-schema' })
    // An optional type whose class is on the always-required list fails too.
    const snippet = buildThemePackSimData({ tuningType: 'snippet', tuningClass: 'Scholarship', xml: xmlFor('snippet', 'Scholarship') })
    expect(snippet).toMatchObject({ kind: 'error', rule: 'required', gap: 'no-measured-schema' })
  })

  it('fails closed when a required tuning has no usable name', () => {
    const result = buildThemePackSimData({ tuningType: 'buff', tuningClass: 'Buff', xml: '<I c="Buff" i="buff" s="1" />' })
    expect(result).toMatchObject({ kind: 'error', gap: 'unreadable-tuning' })
  })

  it('refuses XML whose class is not the one asked for', () => {
    const result = buildThemePackSimData({ tuningType: 'trait', tuningClass: 'Trait', xml: xmlFor('trait', 'Preference') })
    expect(result.kind).toBe('error')
  })

  it('never emits SimData for an interaction', () => {
    const xml = xmlFor('interaction', 'SuperInteraction')
    expect(buildThemePackSimData({ tuningType: 'interaction', tuningClass: 'SuperInteraction', xml })).toMatchObject({
      kind: 'skipped',
      rule: 'never',
      gap: 'never'
    })
  })

  it('skips an optional class with no measured schema, and builds an optional class that has one', () => {
    expect(buildThemePackSimData({ tuningType: 'action', tuningClass: 'Action', xml: xmlFor('action', 'Action') })).toMatchObject({
      kind: 'skipped',
      rule: 'optional',
      gap: 'no-measured-schema'
    })
    expect(
      buildThemePackSimData({ tuningType: 'statistic', tuningClass: 'SentimentTrack', xml: xmlFor('statistic', 'SentimentTrack') })
    ).toMatchObject({ kind: 'companion', rule: 'optional', group: THEMEPACK_TUNING_TYPES.statistic.simDataGroup })
  })
})

describe('listThemePackSupportedSchemas', () => {
  const list = listThemePackSupportedSchemas()

  it('lists all 19 admitted types and every measured class once', () => {
    expect(list.map((t) => t.tuningType)).toEqual(ALL_TYPES)
    for (const t of list) {
      const measured = (MEASURED_SIMDATA_SCHEMAS as Record<string, readonly { name: string }[]>)[t.tuningType] ?? []
      expect(t.classes.map((c) => c.tuningClass)).toEqual(measured.map((s) => s.name))
      expect(t.simDataGroup).toBe(THEMEPACK_TUNING_TYPES[t.tuningType].simDataGroup)
    }
  })

  it('agrees with getThemePackSimDataSchema for every listed class', () => {
    for (const t of list) {
      for (const c of t.classes) {
        expect(getThemePackSimDataSchema(t.tuningType, c.tuningClass).status).toBe(c.encodable ? 'encodable' : 'unencodable')
      }
    }
  })

  it('knows which required measured classes cannot be encoded yet', () => {
    const blocked = list.flatMap((t) =>
      t.classes.filter((c) => c.rule === 'required' && !c.encodable).map((c) => `${t.tuningType}:${c.tuningClass} (${c.blockedBy})`)
    )
    expect(blocked).toEqual(['statistic:RankedStatistic (RankedStatistic.bar_color_override)', 'mood:Mood (Mood.base_color)'])
  })

  it('lists no classes for the admitted types with nothing measured', () => {
    const empty = list.filter((t) => t.classes.length === 0).map((t) => t.tuningType)
    expect(empty).toEqual(['developmental_milestone', 'interaction', 'action'])
  })
})

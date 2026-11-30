// @vitest-environment node
import { describe, expect, it } from 'vitest'
import { DataType, decodeSimData, fnv32Utf8, layoutSchema, simDataGroup, type SimDataObjectTable } from '../simdata/index.ts'
import {
  buildCompanionSimData,
  COMPANION_TUNING_TYPES,
  EMPTY_VARIANT_TYPE_HASH,
  MEASURED_SIMDATA_SCHEMAS,
  unfillableColumn,
  type CompanionTuningType,
  type MeasuredChildSchema
} from './simdata-gen.ts'

function decodeRow(data: Uint8Array): { name: string | null; schema: string; row: Record<string, unknown>; tables: number } {
  const doc = decodeSimData(data)
  expect(doc.pack).toBe(0)
  const table = doc.tables[0] as SimDataObjectTable
  expect(table.kind).toBe('object')
  expect(table.rows).toHaveLength(1)
  return { name: table.name, schema: doc.schemas[table.schema]!.name, row: table.rows[0]!, tables: doc.tables.length }
}

const BUFF_XML = [
  '<?xml version="1.0" encoding="utf-8"?>',
  '<I c="Buff" i="buff" m="buffs.buff" n="sims_helper_cozy_buff" s="9871234567890123456">',
  '  <T n="audio_sting_on_add">39b2aa4a:00000000:8af8b916cf64c646</T>',
  '  <T n="buff_description">0x11223344<!--Feeling cozy--></T>',
  '  <T n="buff_name">0x55667788</T>',
  '  <T n="icon">2f7d0004:00000000:0000000000abcdef</T>',
  '  <T n="mood_type">14640<!--Mood_Happy--></T>',
  '  <T n="mood_weight">2</T>',
  '  <T n="ui_sort_order">-3</T>',
  '  <T n="visible">True</T>',
  '</I>'
].join('\n')

describe('measured SimData schemas (Tylers_PC, game 1.128.90.1030)', () => {
  it('covers exactly the companion tuning types', () => {
    expect(Object.keys(MEASURED_SIMDATA_SCHEMAS).sort()).toEqual([...COMPANION_TUNING_TYPES].sort())
  })

  it('reproduces every measured schema hash and row size from its columns', () => {
    let checked = 0
    for (const type of COMPANION_TUNING_TYPES) {
      const names = new Set<string>()
      for (const schema of MEASURED_SIMDATA_SCHEMAS[type]) {
        const layout = layoutSchema(schema.name, schema.columns)
        expect({ type, name: schema.name, hash: layout.hash, size: layout.size }).toEqual({
          type,
          name: schema.name,
          hash: schema.hash,
          size: schema.size
        })
        expect(names.has(schema.name)).toBe(false)
        names.add(schema.name)
        checked += 1
      }
    }
    expect(checked).toBe(62)
  })

  it('reproduces every measured child schema hash and row size, reached from its parent column', () => {
    const children = new Map<MeasuredChildSchema, string[]>()
    const walk = (parent: string, columns: readonly { name: string; child?: MeasuredChildSchema }[]): void => {
      for (const column of columns) {
        if (column.child === undefined) continue
        children.set(column.child, [...(children.get(column.child) ?? []), `${parent}.${column.name}`])
        walk(column.child.name, column.child.columns)
      }
    }
    for (const type of COMPANION_TUNING_TYPES) for (const schema of MEASURED_SIMDATA_SCHEMAS[type]) walk(schema.name, schema.columns)
    const measured = [...children.keys()].map((child) => {
      const layout = layoutSchema(child.name, child.columns)
      expect({ name: child.name, hash: layout.hash, size: layout.size }).toEqual({ name: child.name, hash: child.hash, size: child.size })
      return `${child.name} 0x${child.hash.toString(16).padStart(8, '0')}/${child.size} <- ${children.get(child)!.length}`
    })
    expect(measured.sort()).toEqual([
      'TunableArrowData 0x2804ccf3/24 <- 1',
      'TunableDistressThreshold 0x0ff0bf5c/16 <- 1',
      'TunableTuple 0x63a92969/8 <- 21',
      'TunableWeeklySchedule 0xc897ddb0/8 <- 1'
    ])
  })

  it('pins the always-set variants to their measured type hash and raw table type', () => {
    const column = (type: CompanionTuningType, cls: string, name: string) =>
      MEASURED_SIMDATA_SCHEMAS[type].find((s) => s.name === cls)!.columns.find((c) => c.name === name)!
    expect(column('career_level', 'CareerLevel', 'pay_type').filledVariant).toEqual({ typeHash: 0xded374d3, rawType: DataType.INT32 })
    expect(column('reward', 'HouseholdReward', 'reward_description').filledVariant).toEqual({ typeHash: 0xf8cbbf4c, rawType: DataType.LOCKEY })
    expect(fnv32Utf8('enabled')).toBe(0xf8cbbf4c)
  })

  it('leaves Mood, RankedStatistic and ObjectRelationshipTrack without a measured fill', () => {
    const blocked = COMPANION_TUNING_TYPES.flatMap((type) =>
      MEASURED_SIMDATA_SCHEMAS[type].filter((s) => unfillableColumn(s) !== undefined).map((s) => `${s.name}.${unfillableColumn(s)!.name}`)
    )
    expect(blocked).toEqual(['ObjectRelationshipTrack.display_priority', 'RankedStatistic.bar_color_override', 'Mood.base_color'])
  })

  it('puts recipe and snippet companions in their SimData groups', () => {
    expect(simDataGroup('recipe')).toBe(0x0097f8c8)
    expect(simDataGroup('snippet')).toBe(0x00f216e1)
  })

  it('has no measured schema for holiday_tradition (no base-game instances)', () => {
    expect(MEASURED_SIMDATA_SCHEMAS.holiday_tradition).toEqual([])
  })
})

describe('buildCompanionSimData', () => {
  it('writes a Buff row from the scalar tunables and round-trips through decodeSimData', () => {
    const result = buildCompanionSimData({ tuningType: 'buff', xml: BUFF_XML })
    expect(result.kind).toBe('companion')
    if (result.kind !== 'companion') return
    expect(result.schema).toBe('Buff')
    expect(result.group).toBe(simDataGroup('buff'))
    expect(result.group).toBe(0x0017e8f6)
    expect(result.dropped).toEqual([])

    const { name, schema, row, tables } = decodeRow(result.data)
    expect(name).toBe('sims_helper_cozy_buff')
    expect(schema).toBe('Buff')
    expect(tables).toBe(1)
    expect(row).toEqual({
      audio_sting_on_add: { type: 0x39b2aa4a, group: 0, instance: 0x8af8b916cf64c646n },
      audio_sting_on_remove: { type: 0, group: 0, instance: 0n },
      buff_description: 0x11223344,
      buff_name: 0x55667788,
      cas_vfx: '',
      icon: { type: 0x2f7d0004, group: 0, instance: 0xabcdefn },
      mood_type: 14640n,
      mood_weight: 2,
      plumbob_vfx: '',
      timeout_string: 0,
      timeout_string_no_next_buff: 0,
      ui_sort_order: -3
    })
  })

  it('records every tunable it cannot convert instead of guessing, and leaves those columns empty', () => {
    const xml = [
      '<I c="Trait" i="trait" n="sims_helper_bookworm" s="2147483905">',
      '  <T n="display_name">0x00ABCDEF</T>',
      '  <T n="trait_description">123456</T>',
      '  <E n="trait_type">PERSONALITY</E>',
      '  <L n="ages"><E>TEEN</E><E>YOUNGADULT</E></L>',
      '  <L n="tags"><E>TraitPersonality</E></L>',
      '  <V n="ui_category" t="enabled"><E n="enabled">LIFESTYLE</E></V>',
      '  <T n="cas_trait_hidden">maybe</T>',
      '  <T n="icon">not-a-key</T>',
      '  <T n="refresh_sim_thumbnail">false</T>',
      '  <T n="not_in_simdata">7</T>',
      '</I>'
    ].join('\n')
    const result = buildCompanionSimData({ tuningType: 'trait', xml })
    expect(result.kind).toBe('companion')
    if (result.kind !== 'companion') return
    expect(result.schema).toBe('Trait')
    expect(result.dropped.map((d) => d.column)).toEqual(['ages', 'cas_trait_hidden', 'icon', 'tags', 'trait_type', 'ui_category'])
    for (const d of result.dropped) expect(d.reason).not.toBe('')

    const { row } = decodeRow(result.data)
    expect(row['display_name']).toBe(0x00abcdef)
    expect(row['trait_description']).toBe(123456)
    expect(row['trait_type']).toBe(0n)
    expect(row['ages']).toEqual({ ref: null, count: 0 })
    expect(row['tags']).toEqual({ ref: null, count: 0 })
    expect(row['ui_category']).toEqual({ ref: null, typeHash: EMPTY_VARIANT_TYPE_HASH })
    expect(row['cas_trait_hidden']).toBe(false)
    expect(row['icon']).toEqual({ type: 0, group: 0, instance: 0n })
    expect(row['refresh_sim_thumbnail']).toBe(false)
    expect(row).not.toHaveProperty('not_in_simdata')
  })

  it('accepts a numeric INT64 enum value', () => {
    const xml = '<I c="Trait" i="trait" n="sims_helper_numeric" s="2147483906"><E n="trait_type">2</E></I>'
    const result = buildCompanionSimData({ tuningType: 'trait', xml })
    expect(result.kind).toBe('companion')
    if (result.kind === 'companion') {
      expect(result.dropped).toEqual([])
      expect(decodeRow(result.data).row['trait_type']).toBe(2n)
    }
  })

  it('reads only direct children of the root: a nested n="icon" does not fill the icon column', () => {
    const xml = [
      '<I c="Buff" i="buff" n="sims_helper_nested" s="9871234567890123457">',
      '  <U n="some_tuple"><T n="icon">2f7d0004:00000000:0000000000000001</T></U>',
      '</I>'
    ].join('\n')
    const result = buildCompanionSimData({ tuningType: 'buff', xml })
    expect(result.kind).toBe('companion')
    if (result.kind !== 'companion') return
    expect(result.dropped).toEqual([])
    expect(decodeRow(result.data).row['icon']).toEqual({ type: 0, group: 0, instance: 0n })
  })

  it('refuses out-of-range and malformed numbers as dropped tunables', () => {
    const xml = [
      '<I c="Buff" i="buff" n="sims_helper_ranges" s="9871234567890123458">',
      '  <T n="buff_name">0x1FFFFFFFF</T>',
      '  <T n="mood_weight">2147483648</T>',
      '  <T n="ui_sort_order">1.5</T>',
      '  <T n="mood_type">-1</T>',
      '  <T n="buff_description" />',
      '</I>'
    ].join('\n')
    const result = buildCompanionSimData({ tuningType: 'buff', xml })
    expect(result.kind).toBe('companion')
    if (result.kind !== 'companion') return
    expect(result.dropped.map((d) => d.column)).toEqual(['buff_description', 'buff_name', 'mood_type', 'mood_weight', 'ui_sort_order'])
  })

  it('drops a tunable that is set twice', () => {
    const xml = '<I c="Buff" i="buff" n="sims_helper_twice" s="1"><T n="buff_name">1</T><T n="buff_name">2</T></I>'
    const result = buildCompanionSimData({ tuningType: 'buff', xml })
    expect(result.kind === 'companion' && result.dropped.map((d) => d.column)).toEqual(['buff_name'])
  })

  it('decodes numeric character references in values', () => {
    const xml = [
      '<I c="Buff" i="buff" n="sims_helper_refs" s="1">',
      '  <T n="cas_vfx">it&#39;s&#x21; &amp;#65;</T>',
      '  <T n="mood_weight">&#50;</T>',
      '</I>'
    ].join('\n')
    const result = buildCompanionSimData({ tuningType: 'buff', xml })
    expect(result.kind).toBe('companion')
    if (result.kind !== 'companion') return
    expect(result.dropped).toEqual([])
    const { row } = decodeRow(result.data)
    expect(row['cas_vfx']).toBe("it's! &#65;")
    expect(row['mood_weight']).toBe(2)
  })

  it('does not report an explicitly empty STRING8 as dropped', () => {
    const result = buildCompanionSimData({
      tuningType: 'buff',
      xml: '<I c="Buff" i="buff" n="sims_helper_empty" s="1"><T n="cas_vfx" /><T n="plumbob_vfx"></T></I>'
    })
    expect(result.kind === 'companion' && result.dropped).toEqual([])
  })

  it.each([
    '<I c="Buff" i="buff" n="sims_helper_x"><T n="cas_vfx">a<bad attr=1>b</T></I>',
    '<I c="Buff" i="buff" n="sims_helper_x"><T n="mood_weight">2</U></I>',
    '<I c="Buff" i="buff" n="sims_helper_x"><T n="mood_weight">2</T></I><I n="again" />',
    '<I c="Buff" i="buff" n="sims_helper_x"><T n="mood_weight">2</T>'
  ])('skips XML whose tags do not line up: %s', (xml) => {
    expect(buildCompanionSimData({ tuningType: 'buff', xml }).kind).toBe('skipped')
  })

  it('writes the measured empty-variant hash of each column', () => {
    expect(EMPTY_VARIANT_TYPE_HASH).toBe(0xc1a03855)
    const zone = buildCompanionSimData({
      tuningType: 'zone_modifier',
      xml: '<I c="ZoneModifier" i="zone_modifier" n="sims_helper_lot_none" s="1" />'
    })
    expect(zone.kind === 'companion' && decodeRow(zone.data).row['venue_requirements']).toEqual({ ref: null, typeHash: 0x2ca33bdb })
    const bit = buildCompanionSimData({ tuningType: 'relbit', xml: '<I c="RelationshipBit" i="relbit" n="sims_helper_bit" s="1" />' })
    expect(bit.kind === 'companion' && decodeRow(bit.data).row['small_icon']).toEqual({ ref: null, typeHash: 0xc1a03855 })
  })

  it.each<[CompanionTuningType, string]>([
    ['mood', 'Mood'],
    ['statistic', 'RankedStatistic'],
    ['statistic', 'ObjectRelationshipTrack']
  ])('skips %s class %s: the live game always fills one of its object or variant columns', (tuningType, cls) => {
    const result = buildCompanionSimData({ tuningType, xml: `<I c="${cls}" i="${tuningType}" n="sims_helper_x" s="1" />` })
    expect(result.kind).toBe('skipped')
    if (result.kind === 'skipped') expect(result.reason).toMatch(/always filled/)
  })

  it('writes STRING8 and BOOL columns', () => {
    const xml = [
      '<I c="Buff" i="buff" n="sims_helper_strings" s="9871234567890123459">',
      '  <T n="cas_vfx">sims_helper_glow</T>',
      '</I>'
    ].join('\n')
    const result = buildCompanionSimData({ tuningType: 'buff', xml })
    expect(result.kind === 'companion' && decodeRow(result.data).row['cas_vfx']).toBe('sims_helper_glow')

    const zone = buildCompanionSimData({
      tuningType: 'zone_modifier',
      xml: '<I c="ZoneModifier" i="zone_modifier" n="sims_helper_lot" s="9871234567890123460"><T n="zone_modifier_locked">True</T></I>'
    })
    expect(zone.kind === 'companion' && decodeRow(zone.data).row['zone_modifier_locked']).toBe(true)
  })

  it.each<[CompanionTuningType, string]>([
    ['buff', 'BuffWithANewClass'],
    ['holiday_tradition', 'HolidayTradition'],
    ['trait', '']
  ])('skips a companion when no measured %s schema matches c="%s"', (tuningType, cls) => {
    const classAttr = cls === '' ? '' : ` c="${cls}"`
    const result = buildCompanionSimData({ tuningType, xml: `<I${classAttr} i="${tuningType}" n="sims_helper_x" s="1" />` })
    expect(result.kind).toBe('skipped')
    if (result.kind === 'skipped') expect(result.reason).toMatch(/schema/)
  })

  it('names the table after the tuning n and needs a printable ASCII name', () => {
    const result = buildCompanionSimData({ tuningType: 'buff', xml: '<I c="Buff" i="buff" s="1" />' })
    expect(result.kind).toBe('skipped')
    const nonAscii = buildCompanionSimData({ tuningType: 'buff', xml: '<I c="Buff" i="buff" n="Café" s="1" />' })
    expect(nonAscii.kind).toBe('skipped')
  })

  it('uses only column types the codec writes', () => {
    for (const type of COMPANION_TUNING_TYPES) {
      for (const schema of MEASURED_SIMDATA_SCHEMAS[type]) {
        for (const column of schema.columns) expect(column.type).not.toBe(DataType.CHAR8)
      }
    }
  })
})

describe('buildCompanionSimData: measured child rows and always-set variants', () => {
  const build = (tuningType: CompanionTuningType, xml: string) => {
    const result = buildCompanionSimData({ tuningType, xml })
    if (result.kind !== 'companion') throw new Error(`expected a companion, got ${JSON.stringify(result)}`)
    return result
  }

  it('writes a GameObject as the live two-table shape: the row, then its _components TunableTuple', () => {
    const result = build('object', '<I c="GameObject" i="object" m="objects.game_object" n="sims_helper_chair" s="1" />')
    expect(result.schema).toBe('GameObject')
    expect(result.group).toBe(0x001de602)
    expect(result.dropped).toEqual([])
    expect(decodeSimData(result.data)).toEqual({
      pack: 0,
      schemas: [
        { name: 'GameObject', columns: [{ name: '_components', type: DataType.OBJECT }] },
        { name: 'TunableTuple', columns: [{ name: 'object_relationships', type: DataType.VARIANT }] }
      ],
      tables: [
        { kind: 'object', name: 'sims_helper_chair', schema: 0, rows: [{ _components: { table: 1, row: 0 } }] },
        { kind: 'object', name: null, schema: 1, rows: [{ object_relationships: { ref: null, typeHash: 0xc1a03855 } }] }
      ]
    })
  })

  it('writes every object class with the same child, and drops a set _components instead of converting it', () => {
    const result = build('object', '<I c="Rug" i="object" n="sims_helper_rug" s="1"><U n="_components"><V n="x" t="enabled" /></U></I>')
    expect(result.dropped.map((d) => d.column)).toEqual(['_components'])
    const doc = decodeSimData(result.data)
    expect(doc.schemas.map((s) => s.name)).toEqual(['Rug', 'TunableTuple'])
    expect(doc.tables).toHaveLength(2)
  })

  it('writes a CareerLevel with an empty weekly schedule and pay_type pointing at a one-row INT32 table', () => {
    const result = build('career_level', '<I c="CareerLevel" i="career_level" n="sims_helper_level" s="1"><T n="title">0x10</T></I>')
    expect(result.dropped).toEqual([])
    const doc = decodeSimData(result.data)
    expect(doc.schemas.map((s) => s.name)).toEqual(['CareerLevel', 'TunableWeeklySchedule'])
    const top = doc.tables[0] as SimDataObjectTable
    expect(top.rows[0]!['title']).toBe(0x10)
    const schedule = top.rows[0]!['work_schedule'] as { table: number; row: number }
    expect(doc.tables[schedule.table]).toEqual({ kind: 'object', name: null, schema: 1, rows: [{ schedule_entries: { ref: null, count: 0 } }] })
    const pay = top.rows[0]!['pay_type'] as { ref: { table: number; row: number }; typeHash: number }
    expect(pay.typeHash).toBe(0xded374d3)
    expect(doc.tables[pay.ref.table]).toEqual({ kind: 'raw', name: null, type: DataType.INT32, rows: [0] })
    expect(doc.tables).toHaveLength(3)
  })

  it('reads a pay_type variant only when its t= hashes to the measured type', () => {
    const payOf = (inner: string) => {
      const result = build('career_level', `<I c="CareerLevel" i="career_level" n="sims_helper_level" s="1">${inner}</I>`)
      const doc = decodeSimData(result.data)
      const pay = (doc.tables[0] as SimDataObjectTable).rows[0]!['pay_type'] as { ref: { table: number } }
      return { dropped: result.dropped.map((d) => d.column), value: doc.tables[pay.ref.table]!.rows[0] }
    }
    expect(payOf('<V n="pay_type" t="other"><T n="other">5</T></V>')).toEqual({ dropped: ['pay_type'], value: 0 })
    expect(payOf('<T n="pay_type">5</T>')).toEqual({ dropped: ['pay_type'], value: 0 })
  })

  it('writes a HouseholdReward description as an enabled variant over a one-row LOCKEY table, from the XML when set', () => {
    const descriptionOf = (inner: string) => {
      const result = build('reward', `<I c="HouseholdReward" i="reward" n="sims_helper_reward" s="1">${inner}</I>`)
      const doc = decodeSimData(result.data)
      expect(doc.schemas.map((s) => s.name)).toEqual(['HouseholdReward'])
      const v = (doc.tables[0] as SimDataObjectTable).rows[0]!['reward_description'] as { ref: { table: number; row: number }; typeHash: number }
      expect(v.typeHash).toBe(0xf8cbbf4c)
      expect(v.ref.row).toBe(0)
      const raw = doc.tables[v.ref.table]!
      expect(raw.kind === 'raw' && raw.type).toBe(DataType.LOCKEY)
      return { dropped: result.dropped.map((d) => d.column), value: raw.rows[0], tables: doc.tables.length }
    }
    expect(descriptionOf('')).toEqual({ dropped: [], value: 0, tables: 2 })
    expect(descriptionOf('<V n="reward_description" t="enabled"><T n="enabled">0x1234ABCD<!--Text--></T></V>')).toEqual({
      dropped: [],
      value: 0x1234abcd,
      tables: 2
    })
    expect(descriptionOf('<V n="reward_description" t="enabled"><T n="enabled">0x1FFFFFFFF</T></V>')).toEqual({
      dropped: ['reward_description'],
      value: 0,
      tables: 2
    })
    expect(descriptionOf('<V n="reward_description" t="disabled" />')).toEqual({ dropped: ['reward_description'], value: 0, tables: 2 })
    expect(descriptionOf('<V n="reward_description" t="enabled"><T n="enabled">1</T><T n="enabled">2</T></V>')).toEqual({
      dropped: ['reward_description'],
      value: 0,
      tables: 2
    })
  })

  it('writes a Commodity with zeroed arrow data and distress threshold child rows', () => {
    const result = build('statistic', '<I c="Commodity" i="statistic" n="sims_helper_cozy" s="1"><T n="visible">True</T></I>')
    expect(result.dropped).toEqual([])
    const doc = decodeSimData(result.data)
    expect(doc.schemas.map((s) => s.name)).toEqual(['Commodity', 'TunableArrowData', 'TunableDistressThreshold'])
    const row = (doc.tables[0] as SimDataObjectTable).rows[0]!
    expect(row['visible']).toBe(true)
    const arrows = row['arrow_data'] as { table: number }
    expect((doc.tables[arrows.table] as SimDataObjectTable).rows).toEqual([
      {
        negative_double_arrow: 0,
        negative_single_arrow: 0,
        negative_triple_arrow: 0,
        positive_double_arrow: 0,
        positive_single_arrow: 0,
        positive_triple_arrow: 0
      }
    ])
    const distress = row['ui_visible_distress_threshold'] as { table: number }
    expect((doc.tables[distress.table] as SimDataObjectTable).rows).toEqual([{ comparison: 0n, threshold_value: 0 }])
    expect(doc.tables).toHaveLength(3)
  })

  it.each<[CompanionTuningType, string, number]>([
    ['recipe', 'Recipe', 0x0097f8c8],
    ['recipe', 'PaintingRecipe', 0x0097f8c8],
    ['recipe', 'MusicRecipe', 0x0097f8c8],
    ['recipe', 'PaintByReferenceRecipe', 0x0097f8c8],
    ['snippet', 'ScenarioOutcome', 0x00f216e1],
    ['snippet', 'ScenarioTag', 0x00f216e1]
  ])('writes a scalar-only %s %s row', (tuningType, cls, group) => {
    const result = build(tuningType, `<I c="${cls}" i="${tuningType}" n="sims_helper_x" s="1" />`)
    expect(result).toMatchObject({ schema: cls, group, dropped: [] })
    const doc = decodeSimData(result.data)
    expect(doc.tables).toHaveLength(1)
    expect(doc.schemas.map((s) => s.name)).toEqual([cls])
  })

  it('writes a recipe name and price from the XML', () => {
    const xml = '<I c="Recipe" i="recipe" n="sims_helper_stew" s="1"><T n="name">0xABCD</T><T n="_retail_price">25</T></I>'
    const row = (decodeSimData(build('recipe', xml).data).tables[0] as SimDataObjectTable).rows[0]!
    expect(row).toMatchObject({ name: 0xabcd, _retail_price: 25, recipe_tags: { ref: null, count: 0 }, thumbnail_geo_state: '' })
  })

  it.each([['snippet', 'Scenario'], ['snippet', 'ScenarioPhase'], ['snippet', 'ScenarioRole'], ['snippet', 'DisplaySnippet']] as const)(
    'has no measured schema for %s %s',
    (tuningType, cls) => {
      expect(buildCompanionSimData({ tuningType, xml: `<I c="${cls}" i="${tuningType}" n="sims_helper_x" s="1" />` }).kind).toBe('skipped')
    }
  )
})

// @vitest-environment node
import { describe, expect, it } from 'vitest'
import { DataType, decodeSimData, layoutSchema, simDataGroup, type SimDataObjectTable } from '../simdata/index.ts'
import {
  buildCompanionSimData,
  COMPANION_TUNING_TYPES,
  EMPTY_VARIANT_TYPE_HASH,
  MEASURED_SIMDATA_SCHEMAS,
  type CompanionTuningType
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
    expect(checked).toBe(56)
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
    ['object', 'GameObject'],
    ['statistic', 'Commodity'],
    ['mood', 'Mood'],
    ['career_level', 'CareerLevel'],
    ['reward', 'HouseholdReward'],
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

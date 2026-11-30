// @vitest-environment node
import { describe, expect, it } from 'vitest'
import { isThemePackTuningName, isValidThemePackInstance, makeThemePackTuningSeed, themePackTuningInstance } from './ids.ts'
import { fnv32, fnv64HighBit } from '../../maker/pack.ts'
import { THEMEPACK_ID_RANGES, themePackIdWidth, type ThemePackTuningType } from '../../../shared/themepack.ts'

const seed = makeThemePackTuningSeed('cozy-cabin', 'cozy', 'cozy_cabin:trait_cozy')

describe('makeThemePackTuningSeed', () => {
  it('builds simshelper:pack:<packId>:<tuningId>:<tuningName>', () => {
    expect(seed).toBe('simshelper:pack:cozy-cabin:cozy:cozy_cabin:trait_cozy')
  })

  it.each([
    ['Cozy', 'cozy', 'n'],
    ['cozy', 'strings', 'n'],
    ['cozy', 'Bad Id', 'n'],
    ['cozy', 'cozy', ''],
    ['cozy', 'cozy', ' padded'],
    ['cozy', 'cozy', 'café'],
    ['cozy', 'cozy', 'tab\there'],
    ['cozy', 'cozy', 'quote"d'],
    ['cozy', 'cozy', 'a&b']
  ])('refuses pack %j, tuning %j, name %j', (packId, tuningId, name) => {
    expect(() => makeThemePackTuningSeed(packId, tuningId, name)).toThrow()
  })

  it('accepts printable names with inner spaces and refuses overlong ones', () => {
    expect(isThemePackTuningName('my cozy trait')).toBe(true)
    expect(isThemePackTuningName('x'.repeat(128))).toBe(true)
    expect(isThemePackTuningName('x'.repeat(129))).toBe(false)
  })
})

describe('themePackTuningInstance', () => {
  it('uses fnv64 with bit 63 for a 64-bit buff', () => {
    const id = themePackTuningInstance(seed, 'buff', 'Buff')
    expect(id).toBe(fnv64HighBit(seed))
    expect(id >= THEMEPACK_ID_RANGES[64].min).toBe(true)
  })

  it.each<[ThemePackTuningType, string]>([
    ['trait', 'Trait'],
    ['reward', 'SimReward'],
    ['aspiration', 'Aspiration'],
    ['relbit', 'RelationshipBit'],
    // 32-bit classes narrow a 64-bit type.
    ['statistic', 'ZoneDirectorEventListener'],
    ['snippet', 'Preference']
  ])('uses fnv32 with bit 31 for %s %s', (tuningType, cls) => {
    expect(themePackIdWidth(tuningType, cls)).toBe(32)
    const id = themePackTuningInstance(seed, tuningType, cls)
    expect(id).toBe(BigInt((fnv32(seed) | 0x80000000) >>> 0))
    expect(id >= 0x80000000n && id <= 0xffffffffn).toBe(true)
  })

  it('uses 31 bits with bit 30 set and bit 31 clear for a developmental milestone', () => {
    const id = themePackTuningInstance(seed, 'developmental_milestone', 'DevelopmentalMilestone')
    expect(id).toBe(BigInt(((fnv32(seed) & 0x3fffffff) | 0x40000000) >>> 0))
    expect(id >= 0x40000000n && id <= 0x7fffffffn).toBe(true)
    // The class alone narrows a 64-bit type to 31 bits.
    expect(themePackIdWidth('object', 'DevelopmentalMilestone')).toBe(31)
  })

  it('stays in range across many seeds', () => {
    for (let k = 0; k < 500; k += 1) {
      const s = makeThemePackTuningSeed('pack', `t${k}`, `name_${k}`)
      expect(isValidThemePackInstance(themePackTuningInstance(s, 'trait', 'Trait'), 'trait', 'Trait')).toBe(true)
      expect(isValidThemePackInstance(themePackTuningInstance(s, 'buff', 'Buff'), 'buff', 'Buff')).toBe(true)
      const m = themePackTuningInstance(s, 'developmental_milestone', 'DevelopmentalMilestone')
      expect(isValidThemePackInstance(m, 'developmental_milestone', 'DevelopmentalMilestone')).toBe(true)
    }
  })

  it('throws for an unadmitted type or a non-ASCII seed', () => {
    expect(() => themePackTuningInstance(seed, 'venue' as ThemePackTuningType, 'Venue')).toThrow()
    expect(() => themePackTuningInstance('café', 'buff', 'Buff')).toThrow()
  })
})

describe('isValidThemePackInstance', () => {
  it.each<[bigint, ThemePackTuningType, string, boolean]>([
    [0x8000000000000000n, 'buff', 'Buff', true],
    [0xffffffffffffffffn, 'buff', 'Buff', true],
    [0x7fffffffffffffffn, 'buff', 'Buff', false],
    [0x80000000n, 'trait', 'Trait', true],
    [0xffffffffn, 'trait', 'Trait', true],
    [0x7fffffffn, 'trait', 'Trait', false],
    [0x100000000n, 'trait', 'Trait', false],
    [0x8000000000000000n, 'trait', 'Trait', false],
    [0x80000000n, 'buff', 'AspirationGig', true],
    [0x40000000n, 'developmental_milestone', 'DevelopmentalMilestone', true],
    [0x7fffffffn, 'developmental_milestone', 'DevelopmentalMilestone', true],
    [0x3fffffffn, 'developmental_milestone', 'DevelopmentalMilestone', false],
    [0x80000000n, 'developmental_milestone', 'DevelopmentalMilestone', false],
    [0x83bfdn, 'buff', 'Buff', false]
  ])('%s for %s %s is %s', (instance, tuningType, cls, ok) => {
    expect(isValidThemePackInstance(instance, tuningType, cls)).toBe(ok)
  })

  it('is false instead of throwing on bad input', () => {
    expect(isValidThemePackInstance(1 as unknown as bigint, 'buff', 'Buff')).toBe(false)
    expect(isValidThemePackInstance(0x8000000000000000n, 'venue' as ThemePackTuningType, 'Venue')).toBe(false)
    expect(isValidThemePackInstance(0x8000000000000000n, 'constructor' as ThemePackTuningType, 'X')).toBe(false)
    expect(isValidThemePackInstance(0x8000000000000000n, 'buff', 'not a class')).toBe(false)
  })
})

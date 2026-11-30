// @vitest-environment node
import { describe, expect, it } from 'vitest'
import { fnv32, fnv64HighBit } from '../../maker/pack.ts'
import { isPackObjectId, objectStringKeyNames, packObjectInstance, packObjectSeed, packStringKey } from './seeds.ts'

describe('pack object seeds', () => {
  it('builds simshelper:pack:<packId>:<objectId>:<rest>', () => {
    expect(packObjectSeed('cozy', 'lamp', 'modl')).toBe('simshelper:pack:cozy:lamp:modl')
    expect(packObjectSeed('cozy', 'lamp', 'obj', 'Ivory 2')).toBe('simshelper:pack:cozy:lamp:obj:Ivory 2')
  })

  it('refuses bad ids, the strings owner and non-ASCII parts', () => {
    expect(() => packObjectSeed('Cozy', 'lamp', 'modl')).toThrow(/packId/)
    expect(() => packObjectSeed('cozy', 'strings', 'modl')).toThrow(/objectId/)
    expect(() => packObjectSeed('cozy', 'lamp', '')).toThrow(/part/)
    expect(() => packObjectSeed('cozy', 'lamp', 'obj', 'café')).toThrow(/suffix/)
    expect(isPackObjectId('strings')).toBe(false)
    expect(isPackObjectId('lamp-2')).toBe(true)
  })

  it('derives instances with fnv64HighBit and only from pack seeds', () => {
    const seed = packObjectSeed('cozy', 'lamp', 'modl')
    expect(packObjectInstance(seed)).toBe(fnv64HighBit(seed))
    expect(packObjectInstance(seed) >= 1n << 63n).toBe(true)
    expect(() => packObjectInstance('simshelper:studio3d:lamp:modl')).toThrow()
  })

  it('keys pack strings under the strings owner', () => {
    expect(packStringKey('cozy', 'lamp:title')).toBe(fnv32('simshelper:pack:cozy:strings:lamp:title'))
    expect(objectStringKeyNames('lamp')).toEqual({ title: 'lamp:title', description: 'lamp:description' })
  })
})

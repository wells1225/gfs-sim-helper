// @vitest-environment node
import { describe, expect, it } from 'vitest'
import { fnv64HighBit } from '../../maker/pack.ts'
import { THEMEPACK_CAPS, THEMEPACK_OBJECT_TYPES as T } from '../../../shared/themepack.ts'
import { decodeCobj, decodeObjd } from '../../studio3d/package/decode.ts'
import { shippedDonorProfile } from '../../studio3d/package/templates/donors-1128.ts'
import { compilePackObject, type CompiledPackObject, type PackObjectInput, type PackObjectIssueCode } from './compile.ts'
import { packStringKey } from './seeds.ts'
import { chairInput, lampInput, PACK_ID, swatch } from './test-fixtures.ts'

function compiled(input: PackObjectInput): CompiledPackObject {
  const result = compilePackObject(input)
  if (!result.ok) throw new Error(`compile refused: ${result.issues.map((i) => `${i.code}: ${i.detail}`).join('; ')}`)
  return result.object
}

function refusal(input: PackObjectInput): PackObjectIssueCode[] {
  const result = compilePackObject(input)
  if (result.ok) throw new Error('compile did not refuse')
  return result.issues.map((i) => i.code)
}

const ofType = (object: CompiledPackObject, type: number) => object.resources.filter((r) => r.entry.type === type)

describe('compilePackObject resources', () => {
  it('seeds every resource under the pack and object, with fnv64HighBit instances and exact byte lengths', () => {
    for (const object of [compiled(lampInput()), compiled(chairInput())]) {
      const id = object.objectEntry.id
      for (const { resource, entry } of object.resources) {
        expect(entry.owner).toBe(id)
        expect(entry.nameSeed.startsWith(`simshelper:pack:${PACK_ID}:${id}:`)).toBe(true)
        expect(entry.nameSeed).toMatch(/^[\x20-\x7e]+$/)
        expect(entry.instance).toBe(fnv64HighBit(entry.nameSeed))
        expect(entry.byteLength).toBe(resource.data.length)
        expect([entry.type, entry.group, entry.instance]).toEqual([resource.type, resource.group, resource.instance])
      }
    }
  })

  it('gives a lamp exactly one LITE in group 0 at its MODL instance, with the MODL seed', () => {
    const lamp = compiled(lampInput())
    const lites = ofType(lamp, T.LITE)
    const modl = ofType(lamp, T.MODL)
    expect(lites).toHaveLength(1)
    expect(modl).toHaveLength(1)
    expect(lites[0]!.entry.group).toBe(0)
    expect(lites[0]!.entry.instance).toBe(lamp.modlInstance)
    expect(modl[0]!.entry.instance).toBe(lamp.modlInstance)
    expect(lites[0]!.entry.nameSeed).toBe(modl[0]!.entry.nameSeed)
    expect(lamp.objectEntry.isLamp).toBe(true)
  })

  it('gives a non-lamp no LITE, even on a donor that has a light', () => {
    expect(ofType(compiled(chairInput()), T.LITE)).toHaveLength(0)
    const unlit = compiled(lampInput({ isLamp: false }))
    expect(ofType(unlit, T.LITE)).toHaveLength(0)
    expect(unlit.objectEntry.isLamp).toBe(false)
  })

  it('emits one OBJD and COBJ per swatch and one stats entry per DST and per LOD', () => {
    const chair = compiled(chairInput())
    expect(ofType(chair, T.OBJD)).toHaveLength(3)
    expect(ofType(chair, T.COBJ)).toHaveLength(3)
    expect(ofType(chair, T.MLOD)).toHaveLength(3)
    // Three diffuse maps and the one normal map every color shares.
    expect(ofType(chair, T.DST)).toHaveLength(4)
    expect(chair.objectEntry.textures).toHaveLength(4)
    expect(chair.objectEntry.textures).toContainEqual({ width: 8, height: 8, fourCC: 'DST5' })
    expect(chair.objectEntry.meshes.map((m) => m.lod)).toEqual([0, 1, 2])
    expect(chair.objectEntry.meshes.every((m) => m.vertices === 24 && m.triangles === 12)).toBe(true)
    const variants = ofType(chair, T.OBJD).map((r) => {
      const mv = decodeObjd(r.resource.data).byName.MaterialVariant
      return mv?.kind === 'string' ? mv.text : ''
    })
    expect(new Set(variants).size).toBe(3)
  })

  it('returns catalog strings whose keys are the COBJ name and description hashes', () => {
    const chair = compiled(chairInput())
    const title = packStringKey(PACK_ID, 'chair:title')
    const description = packStringKey(PACK_ID, 'chair:description')
    expect(chair.strings).toEqual([
      { key: title, text: 'Garden Chair' },
      { key: description, text: 'A painted chair for the patio.' }
    ])
    for (const cobj of ofType(chair, T.COBJ)) {
      const decoded = decodeCobj(cobj.resource.data)
      expect([decoded.common.nameHash, decoded.common.descriptionHash]).toEqual([title, description])
    }
    const groups = new Set(ofType(chair, T.COBJ).map((r) => decodeCobj(r.resource.data).catalogGroup))
    expect(groups.size).toBe(1)
  })

  it('lists the donor keys it references, the donor tuning included', () => {
    const lamp = compiled(lampInput())
    const donor = shippedDonorProfile('lamp')
    expect(lamp.donorKeys).toContainEqual(donor.rigKey)
    expect(lamp.donorKeys).toContainEqual(donor.footprintKey)
    expect(lamp.donorKeys).toContainEqual({ type: 0xb61de6b4, group: 0, instance: donor.tuningId })
    expect(lamp.donorKeys.some((k) => k.type === 0 && k.instance === 0n)).toBe(false)
  })
})

describe('seed isolation', () => {
  it('never shares a seed, an instance or a key between two objects of one pack, even with the same inputs', () => {
    const a = compiled(chairInput({ objectId: 'chair-a' }))
    const b = compiled(chairInput({ objectId: 'chair-b' }))
    const seedsA = new Set(a.resources.map((r) => r.entry.nameSeed))
    const instancesA = new Set(a.resources.map((r) => r.entry.instance))
    for (const r of b.resources) {
      expect(seedsA.has(r.entry.nameSeed)).toBe(false)
      expect(instancesA.has(r.entry.instance)).toBe(false)
    }
    expect(a.modlInstance).not.toBe(b.modlInstance)
    const keysA = new Set(a.strings.map((s) => s.key))
    expect(b.strings.some((s) => keysA.has(s.key))).toBe(false)
  })

  it('gives the same object id in another pack its own seeds', () => {
    const a = compiled(lampInput())
    const b = compiled(lampInput({ packId: 'other-pack' }))
    expect(a.modlInstance).not.toBe(b.modlInstance)
    expect(b.resources.every((r) => r.entry.nameSeed.startsWith('simshelper:pack:other-pack:lamp:'))).toBe(true)
  })
})

describe('OBJD tuning link', () => {
  const objdTuning = (object: CompiledPackObject): { name: string; id: bigint }[] =>
    ofType(object, T.OBJD).map((r) => {
      const d = decodeObjd(r.resource.data)
      const name = d.byName.Tuning
      const id = d.byName.TuningID
      return { name: name?.kind === 'string' ? name.text : '', id: id?.kind === 'u64' ? id.value : -1n }
    })

  it("writes the pack tuning's name and ID into every color's OBJD", () => {
    const customTuning = { name: 'simshelper_tp2golden_chair_object', id: 0x8badf00ddeadbeefn }
    const links = objdTuning(compiled(chairInput({ customTuning })))
    expect(links).toHaveLength(3)
    for (const link of links) expect(link).toEqual(customTuning)
  })

  it("keeps the donor's tuning when no pack tuning is linked", () => {
    const donor = shippedDonorProfile('dining-chair')
    for (const link of objdTuning(compiled(chairInput()))) expect(link).toEqual({ name: donor.tuningName, id: donor.tuningId })
  })
})

describe('swatch caps', () => {
  const colors = (n: number) => Array.from({ length: n }, (_, i) => swatch(`c${i}`, [i * 20, 100, 200 - i * 10, 255]))

  it('compiles up to maxSwatchesPerObject colors', () => {
    const chair = compiled(chairInput({ swatches: colors(THEMEPACK_CAPS.maxSwatchesPerObject) }))
    expect(ofType(chair, T.OBJD)).toHaveLength(8)
    expect(ofType(chair, T.DST)).toHaveLength(8)
  })

  it('refuses no colors and one past the cap', () => {
    expect(refusal(chairInput({ swatches: [] }))).toEqual(['swatch-cap'])
    expect(refusal(chairInput({ swatches: colors(THEMEPACK_CAPS.maxSwatchesPerObject + 1) }))).toEqual(['swatch-cap'])
  })

  it('refuses two colors with one name', () => {
    expect(refusal(chairInput({ swatches: [swatch('sage', [1, 2, 3, 255]), swatch('SAGE', [4, 5, 6, 255])] }))).toContain('bad-swatches')
  })
})

describe('invalid input', () => {
  const lamp = lampInput()
  const cases: [string, PackObjectInput, PackObjectIssueCode][] = [
    ['a bad pack id', lampInput({ packId: 'Bad Pack' }), 'bad-pack-id'],
    ['an empty pack id', lampInput({ packId: '' }), 'bad-pack-id'],
    ['the reserved strings object id', lampInput({ objectId: 'strings' }), 'bad-object-id'],
    ['an object id with capitals', lampInput({ objectId: 'Lamp' }), 'bad-object-id'],
    ['an object id with a colon', lampInput({ objectId: 'lamp:1' }), 'bad-object-id'],
    ['an unknown category', lampInput({ category: 'kitchen' as 'decor' }), 'bad-category'],
    ['a category the donor does not have', lampInput({ category: 'seating' }), 'category-mismatch'],
    ['a lamp on a donor with no light', chairInput({ isLamp: true }), 'lamp-light'],
    ['a non-ASCII custom tuning name', chairInput({ customTuning: { name: 'café_chair', id: 0x8000000000000001n } }), 'custom-tuning'],
    ['an empty custom tuning name', chairInput({ customTuning: { name: '', id: 0x8000000000000001n } }), 'custom-tuning'],
    ['a zero custom tuning id', chairInput({ customTuning: { name: 'chair', id: 0n } }), 'custom-tuning'],
    ['a custom tuning id past 64 bits', chairInput({ customTuning: { name: 'chair', id: 1n << 64n } }), 'custom-tuning'],
    ['an empty title', lampInput({ title: ' ' }), 'bad-text'],
    ['a negative price', lampInput({ price: -1 }), 'bad-price'],
    ['no LOD 0', lampInput({ lods: lamp.lods.filter((l) => l.lod !== 0) }), 'bad-lods'],
    [
      'LOD 0 over the decor triangle cap',
      lampInput({ lods: [{ ...lamp.lods[0]!, indices: new Uint16Array(3 * (THEMEPACK_CAPS.maxLod0TrianglesDecor + 1)) }] }),
      'poly-cap'
    ],
    [
      'a texture wider than 1024',
      lampInput({ swatches: [swatch('wide', [1, 2, 3, 255], { diffuse: { width: 2048, height: 1, rgba: new Uint8Array(2048 * 4) } })] }),
      'texture-cap'
    ],
    ['a placeholder donor', lampInput({ donor: { ...lamp.donor, isPlaceholder: true } }), 'bad-donor']
  ]

  it.each(cases)('refuses %s', (_, input, code) => {
    const result = compilePackObject(input)
    expect(result.ok).toBe(false)
    if (!result.ok) {
      expect(result.why).toBe('invalid-input')
      expect(result.issues.map((i) => i.code)).toContain(code)
      for (const issue of result.issues) expect(issue.detail.length).toBeGreaterThan(0)
    }
  })

  it('reports every problem at once', () => {
    const codes = refusal(lampInput({ packId: 'BAD', objectId: 'strings', category: 'seating', price: -5 }))
    expect(codes).toEqual(expect.arrayContaining(['bad-pack-id', 'bad-object-id', 'category-mismatch', 'bad-price']))
  })
})

describe('encode errors', () => {
  it('returns encode-error instead of throwing when an encoder refuses', () => {
    // A transparent diffuse forced to DST1 passes validation but the DST encoder refuses it.
    const clear = swatch('clear', [10, 20, 30, 0], { diffuseFormat: 'DST1' })
    const result = compilePackObject(lampInput({ swatches: [clear] }))
    expect(result.ok).toBe(false)
    if (!result.ok) {
      expect(result.why).toBe('encode-error')
      expect(result.issues.map((i) => i.code)).toEqual(['encode-error'])
    }
  })

  it('refuses unreadable input without throwing', () => {
    const result = compilePackObject({ ...lampInput(), swatches: undefined } as unknown as PackObjectInput)
    expect(result.ok).toBe(false)
    if (!result.ok) expect(result.why).toBe('invalid-input')
  })
})

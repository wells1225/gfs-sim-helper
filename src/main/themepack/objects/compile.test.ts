// @vitest-environment node
import { describe, expect, it } from 'vitest'
import { fnv32, fnv64Bit62, fnv64HighBit } from '../../maker/pack.ts'
import { THEMEPACK_CAPS, THEMEPACK_OBJECT_TYPES as T } from '../../../shared/themepack.ts'
import {
  decodeCobj,
  decodeMatdChunk,
  decodeMlodChunk,
  decodeMtstChunk,
  decodeObjd,
  decodeRcol,
  findRefChunk,
  liveRenderProblems,
  resolveMlod
} from '../../studio3d/package/decode.ts'
import { MTST_SWATCH_STATE } from '../../studio3d/package/swatch.ts'
import { MATD_PARAM_HASHES } from '../../studio3d/package/types.ts'
import { shippedDonorProfile } from '../../studio3d/package/templates/donors-1128.ts'
import { compilePackObject, type CompiledPackObject, type PackObjectInput, type PackObjectIssueCode } from './compile.ts'
import { packCatalogObjectInstance, packStringKey } from './seeds.ts'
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
  it('seeds every resource under the pack and object, with fnv64HighBit instances (OBJD/COBJ: fnv64Bit62) and exact byte lengths', () => {
    for (const object of [compiled(lampInput()), compiled(chairInput())]) {
      const id = object.objectEntry.id
      for (const { resource, entry } of object.resources) {
        expect(entry.owner).toBe(id)
        expect(entry.nameSeed.startsWith(`simshelper:pack:${PACK_ID}:${id}:`)).toBe(true)
        expect(entry.nameSeed).toMatch(/^[\x20-\x7e]+$/)
        const catalog = entry.type === T.OBJD || entry.type === T.COBJ
        expect(entry.instance).toBe(catalog ? fnv64Bit62(entry.nameSeed) : fnv64HighBit(entry.nameSeed))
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

describe('multi-color MLOD (swatch.ts encodeSwatchMlod)', () => {
  // The game's own object MLOD layout (swatch.ts, live-checked 2026-11-29): [MLOD, VRTF, VBUF, IBUF, MTST, MATD 0..k-1].
  it("points every LOD's mesh at one MTST whose entry i reaches color i's MATD, diffuse and normal", () => {
    // Two colors share one normal map and the third has none, so each MATD carries only its own maps.
    const shared = chairInput().swatches[0]!.normal!
    const swatches = [
      swatch('sage', [150, 180, 140, 255], { normal: shared }),
      swatch('rose', [220, 160, 170, 255], { normal: shared }),
      swatch('cream', [245, 235, 215, 255])
    ]
    const chair = compiled(chairInput({ swatches }))
    const tgi = (k: { type: number; group: number; instance: bigint }): string => `${k.type >>> 0}:${k.group >>> 0}:${k.instance}`
    const dsts = new Set(ofType(chair, T.DST).map((r) => tgi(r.entry)))
    const variants = ofType(chair, T.OBJD).map((r) => {
      const mv = decodeObjd(r.resource.data).byName.MaterialVariant
      return mv?.kind === 'string' ? mv.text : ''
    })
    const diffuseOf = (name: string): string =>
      tgi(ofType(chair, T.DST).find((r) => r.entry.nameSeed === `simshelper:pack:${PACK_ID}:chair:dst-diffuse:${name}`)!.entry)
    const normal = ofType(chair, T.DST).find((r) => r.entry.nameSeed.includes(':dst-normal:'))!

    const mlods = ofType(chair, T.MLOD)
    expect(mlods).toHaveLength(3)
    const swatchByHash = new Map(variants.map((v, i) => [fnv32(v), { sw: swatches[i]!, origIndex: i }]))
    const expectedVariants = [0, ...variants.map((v) => fnv32(v)).sort((a, b) => (a >>> 0) - (b >>> 0))]
    for (const mlod of mlods) {
      const rcol = decodeRcol(mlod.resource.data)
      // Chunk 5 = variant-0 default MATD, 6..8 = sorted swatch MATDs, 9 = untagged scaleOffset MATD.
      expect(rcol.chunks.map((c) => c.tag)).toEqual(['MLOD', 'VRTF', 'VBUF', 'IBUF', 'MTST', 'MATD', 'MATD', 'MATD', 'MATD', 'MATD'])
      const mesh = decodeMlodChunk(rcol.chunks[0]!.data).meshes[0]!
      const mtstHit = findRefChunk(rcol, mesh.material, 0, ['MTST'])
      expect(mtstHit?.rule).toBe('both')
      expect(mtstHit?.chunk.index).toBe(4)
      expect(mtstHit?.chunk.key.group).not.toBe(0)
      const mtst = decodeMtstChunk(mtstHit!.chunk.data)
      expect(mtst.defaultMaterial).toBe(0)
      expect(mtst.trailingBytes).toBe(0)
      expect(mtst.entries).toHaveLength(4)
      expect(mtst.entries.map((e) => e.materialVariant)).toEqual(expectedVariants)
      mtst.entries.forEach((entry, i) => {
        expect(entry.state).toBe(MTST_SWATCH_STATE)
        const hit = findRefChunk(rcol, entry.material, 4, ['MATD'])
        expect(hit === null ? null : hit.chunk.index).toBe(5 + i)
        expect(hit!.rule === 's4pi' || hit!.rule === 'ambiguous').toBe(true)
        const matd = decodeMatdChunk(hit!.chunk.data)
        const target = entry.materialVariant === 0 ? { sw: swatches[0]!, origIndex: 0 } : swatchByHash.get(entry.materialVariant!)!
        expect(matd.diffuseMap !== null && tgi(matd.diffuseMap)).toBe(diffuseOf(target.sw.name))
        expect(matd.diffuseMap !== null && dsts.has(tgi(matd.diffuseMap))).toBe(true)
        if (target.origIndex < 2) expect(matd.normalMap !== null && tgi(matd.normalMap)).toBe(tgi(normal.entry))
        else expect(matd.normalMap).toBeNull()
        expect(matd.specularMap).toBeNull()
      })
    }
  })

  it('points a one-color object straight at its MATD, with no MTST', () => {
    const lamp = compiled(lampInput())
    for (const mlod of ofType(lamp, T.MLOD)) expect(decodeRcol(mlod.resource.data).chunks.some((c) => c.tag === 'MTST')).toBe(false)
  })
})

// Live Sims 4 1.129.39.1030 (ClientDeltaBuild0): OBJD/COBJ at group 0 with a bit-63 instance do not resolve, a mesh with
// no scaleOffset MATD draws nothing, and a material with no UVScales draws one flat color.
describe('live 1.129 render fixes (Theme Pack objects)', () => {
  const threeColors = () => [
    swatch('sage', [150, 180, 140, 255]),
    swatch('rose', [220, 160, 170, 255]),
    swatch('cream', [245, 235, 215, 255])
  ]
  // Live 1.129 swatch test: group 0x80000000 with bit 63 set placed the first swatch's texture for every chip; group 0
  // with bit 63 clear and bit 62 set switched cleanly. Only OBJD and COBJ change; MODL, MLOD, DST and LITE keep bit 63.
  it('puts every OBJD and COBJ in group 0 at its bit-62 catalog instance, and keeps bit 63 on the rest', () => {
    for (const object of [compiled(lampInput()), compiled(chairInput({ swatches: threeColors() }))]) {
      const keyed = [...ofType(object, T.OBJD), ...ofType(object, T.COBJ)]
      expect(keyed.length).toBeGreaterThan(0)
      for (const r of keyed) {
        expect(r.entry.group).toBe(0)
        expect(r.entry.instance).toBe(packCatalogObjectInstance(r.entry.nameSeed))
        expect(r.entry.instance >= 0x4000000000000000n && r.entry.instance <= 0x7fffffffffffffffn).toBe(true)
      }
      for (const type of [T.MODL, T.MLOD, T.DST]) {
        for (const r of ofType(object, type)) expect(r.entry.instance >= 0x8000000000000000n).toBe(true)
      }
    }
  })

  it('gives every LOD mesh a scaleOffset MATD and every material MATD UVScales, for one color and for several', () => {
    for (const object of [compiled(lampInput()), compiled(chairInput({ swatches: threeColors() }))]) {
      for (const mlod of ofType(object, T.MLOD)) {
        const rcol = decodeRcol(mlod.resource.data)
        const resolved = resolveMlod(rcol, 0)
        const mesh = resolved.meshes[0]!
        expect(mesh.problems).toEqual([])
        expect(mesh.refRules.scaleOffset).toBe('both')
        expect(mesh.scaleOffset?.matdChunkIndex).toBe(rcol.chunks.length - 1)
        expect(liveRenderProblems(mesh)).toEqual([])
        for (const chunk of rcol.chunks.slice(4, -1)) {
          if (chunk.tag !== 'MATD') continue
          const matd = decodeMatdChunk(chunk.data)
          expect(matd.parameters.some((p) => p.fieldHash === MATD_PARAM_HASHES.UVScales)).toBe(true)
          expect(matd.unknown2).toBe(matd.parameters.reduce((sum, p) => sum + p.count * 4, 0))
        }
      }
    }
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

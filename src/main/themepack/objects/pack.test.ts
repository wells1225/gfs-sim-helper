// @vitest-environment node
// The golden multi-object pack: a lamp (decor, one color) and a chair (seating, three colors, linked to its own object
// tuning), packed with one shared English STBL, decoded again, and admitted by Fable's admitThemePack. The admission
// input is built from the decoded bytes, the way TP-5 will build it.
import { describe, expect, it } from 'vitest'
import { encodeStbl, fnv32, fnv64HighBit, packDbpf, stblInstanceId, type DbpfResourceInput } from '../../maker/pack.ts'
import {
  THEMEPACK_CAPS,
  THEMEPACK_OBJECT_TYPES as T,
  THEMEPACK_STBL_GROUP,
  THEMEPACK_STBL_TYPE,
  THEMEPACK_SIMDATA_TYPE,
  THEMEPACK_TUNING_TYPES,
  type ThemePackAdmitInput,
  type ThemePackKey,
  type ThemePackMeshStats,
  type ThemePackObjectEntry,
  type ThemePackResourceEntry,
  type ThemePackTextureStats,
  type ThemePackTuningEntry
} from '../../../shared/themepack.ts'
import { admitThemePack } from '../admit.ts'
import { decodeMatdChunk, decodeMtstChunk, decodePackage, decodeStbl, findRefChunk, type DecodedPackage } from '../../studio3d/package/decode.ts'
import { MTST_SWATCH_STATE } from '../../studio3d/package/swatch.ts'
import { compilePackObject, type CompiledPackObject, type PackObjectInput } from './compile.ts'
import { chairInput, flatImage, lampInput, PACK_ID, swatch } from './test-fixtures.ts'

const keyOf = (k: { type: number; group: number; instance: bigint }): string => `${k.type >>> 0}:${k.group >>> 0}:${k.instance}`

function compiled(input: PackObjectInput): CompiledPackObject {
  const result = compilePackObject(input)
  if (!result.ok) throw new Error(`compile refused: ${result.issues.map((i) => `${i.code}: ${i.detail}`).join('; ')}`)
  return result.object
}

// Stand-in for TP-3's object tuning: the chair's own `object` tuning and its SimData, as raw bytes with real keys.
const TUNING_ID = 'chair-tuning'
const TUNING_SEED = `simshelper:pack:${PACK_ID}:${TUNING_ID}:object`
const TUNING_NAME = 'simshelper_tp2golden_chair_object'
const TUNING_INSTANCE = fnv64HighBit(TUNING_SEED)

interface GoldenPack {
  objects: CompiledPackObject[]
  bytes: Uint8Array
  decoded: DecodedPackage
  input: ThemePackAdmitInput
}

function buildGoldenPack(
  options: { drop?: (entry: ThemePackResourceEntry) => boolean; chair?: Partial<PackObjectInput> } = {}
): GoldenPack {
  const lamp = compiled(lampInput())
  const chair = compiled(chairInput({ customTuning: { name: TUNING_NAME, id: TUNING_INSTANCE }, ...options.chair }))
  const objects = [lamp, chair]

  const all: { resource: DbpfResourceInput; entry: ThemePackResourceEntry }[] = objects.flatMap((o) => [...o.resources])
  const tuningType = THEMEPACK_TUNING_TYPES.object
  const xml = `<?xml version="1.0" encoding="utf-8"?><I c="Chair" i="object" m="objects.game_object" n="${TUNING_NAME}" s="${TUNING_INSTANCE}" />`
  const tuningData = new TextEncoder().encode(xml)
  const simData = new TextEncoder().encode('DATA (stand-in)')
  all.push(
    {
      resource: { type: tuningType.typeId, group: 0, instance: TUNING_INSTANCE, data: tuningData },
      entry: { type: tuningType.typeId, group: 0, instance: TUNING_INSTANCE, byteLength: tuningData.length, nameSeed: TUNING_SEED, owner: TUNING_ID }
    },
    {
      resource: { type: THEMEPACK_SIMDATA_TYPE, group: tuningType.simDataGroup, instance: TUNING_INSTANCE, data: simData },
      entry: { type: THEMEPACK_SIMDATA_TYPE, group: tuningType.simDataGroup, instance: TUNING_INSTANCE, byteLength: simData.length, nameSeed: TUNING_SEED, owner: TUNING_ID }
    }
  )

  // The pack's one shared English STBL holds every object's catalog strings.
  const stblSeed = `simshelper:pack:${PACK_ID}:strings:main`
  const stblInstance = stblInstanceId(stblSeed, 0x00)
  const stblData = encodeStbl(objects.flatMap((o) => [...o.strings]))
  all.push({
    resource: { type: THEMEPACK_STBL_TYPE, group: THEMEPACK_STBL_GROUP, instance: stblInstance, data: stblData },
    entry: { type: THEMEPACK_STBL_TYPE, group: THEMEPACK_STBL_GROUP, instance: stblInstance, byteLength: stblData.length, nameSeed: stblSeed, owner: 'strings', stblLocale: 0x00 }
  })

  const kept = all.filter((r) => options.drop?.(r.entry) !== true)
  const bytes = packDbpf(kept.map((r) => r.resource))
  const decoded = decodePackage(bytes)

  // Everything below comes from the decoded bytes; only the seed and owner are looked up by key.
  const meta = new Map(kept.map((r) => [keyOf(r.entry), r.entry]))
  // The compiler emits MLODs in LOD order, the same order as its `meshes`.
  const lodByMlodKey = new Map(
    objects.flatMap((o) => o.resources.filter((r) => r.entry.type === T.MLOD).map((r, i) => [keyOf(r.entry), o.objectEntry.meshes[i]!.lod] as const))
  )
  const resources: ThemePackResourceEntry[] = decoded.resources.map(({ entry }) => {
    const m = meta.get(keyOf(entry))
    if (m === undefined) throw new Error('decoded a key nobody wrote')
    return {
      type: entry.type,
      group: entry.group,
      instance: entry.instance,
      byteLength: entry.data.length,
      nameSeed: m.nameSeed,
      owner: m.owner,
      ...(m.stblLocale !== undefined ? { stblLocale: m.stblLocale } : {})
    }
  })
  const objectEntries: ThemePackObjectEntry[] = objects.map((o) => {
    const mine = decoded.resources.filter((r) => meta.get(keyOf(r.entry))?.owner === o.objectEntry.id)
    const textures: ThemePackTextureStats[] = []
    const meshes: ThemePackMeshStats[] = []
    for (const r of mine) {
      if (r.decoded.kind === 'DST') {
        const h = r.decoded.value.header
        textures.push({ width: h.dwWidth, height: h.dwHeight, fourCC: h.fourCC })
      } else if (r.decoded.kind === 'MLOD') {
        const lod = lodByMlodKey.get(keyOf(r.entry)) ?? -1
        let vertices = 0
        let triangles = 0
        for (const m of r.decoded.value.lod.meshes) {
          vertices += m.vertexCount
          triangles += m.primitiveCount
        }
        meshes.push({ lod, vertices, triangles })
      }
    }
    return { ...o.objectEntry, textures, meshes }
  })
  const tunings: ThemePackTuningEntry[] = [{ id: TUNING_ID, tuningType: 'object', tuningClass: 'Chair' }]
  const donorKeys: ThemePackKey[] = objects.flatMap((o) => [...o.donorKeys])
  return {
    objects,
    bytes,
    decoded,
    input: { packId: PACK_ID, packageBytes: bytes.length, resources, objects: objectEntries, tunings, donorKeys }
  }
}

describe('golden Theme Pack: lamp + chair + object tuning + shared STBL', () => {
  const pack = buildGoldenPack()

  it('is allowed by admitThemePack on its decoded bytes', () => {
    expect(admitThemePack(pack.input)).toEqual({ allowed: true })
  })

  it('decodes every object resource cleanly, with the stats and byte lengths the compiler reported', () => {
    expect(pack.decoded.resources.filter((r) => r.decoded.kind === 'error')).toEqual([])
    for (const [i, o] of pack.objects.entries()) {
      const fromBytes = pack.input.objects[i]!
      expect(fromBytes.textures).toEqual(o.objectEntry.textures)
      expect([...fromBytes.meshes].sort((a, b) => a.lod - b.lod)).toEqual(o.objectEntry.meshes)
      for (const { entry } of o.resources) {
        const got = pack.input.resources.find((r) => keyOf(r) === keyOf(entry))
        expect(got?.byteLength).toBe(entry.byteLength)
      }
    }
  })

  it('keeps the lamp LITE at the lamp MODL instance in group 0 and gives the chair none', () => {
    const lites = pack.decoded.resources.filter((r) => r.entry.type === T.LITE)
    expect(lites).toHaveLength(1)
    expect(lites[0]!.entry.group).toBe(0)
    expect(lites[0]!.entry.instance).toBe(pack.objects[0]!.modlInstance)
    expect(lites[0]!.decoded.kind).toBe('LITE')
  })

  it('holds every catalog string in the one shared STBL under the COBJ hashes', () => {
    const stbls = pack.decoded.resources.filter((r) => r.decoded.kind === 'STBL')
    expect(stbls).toHaveLength(1)
    const stbl = stbls[0]!.decoded
    if (stbl.kind !== 'STBL') throw new Error('not an STBL')
    const texts = new Map(stbl.value.entries.map((e) => [e.key, e.text]))
    for (const r of pack.decoded.resources) {
      if (r.decoded.kind !== 'COBJ') continue
      expect(texts.has(r.decoded.value.common.nameHash)).toBe(true)
      expect(texts.has(r.decoded.value.common.descriptionHash)).toBe(true)
    }
    expect(decodeStbl(stbls[0]!.entry.data).entries).toHaveLength(4)
  })

  it("links the chair's OBJDs to the pack's own object tuning", () => {
    const chairObjds = pack.decoded.resources.filter(
      (r) => r.decoded.kind === 'OBJD' && pack.objects[1]!.resources.some((c) => keyOf(c.entry) === keyOf(r.entry))
    )
    expect(chairObjds).toHaveLength(3)
    for (const r of chairObjds) {
      if (r.decoded.kind !== 'OBJD') continue
      const { Tuning, TuningID } = r.decoded.value.byName
      expect(Tuning).toEqual({ kind: 'string', text: TUNING_NAME })
      expect(TuningID?.kind === 'u64' ? TuningID.value : undefined).toBe(TUNING_INSTANCE)
    }
  })

  it("routes each chair color through the MTST to its own MATD and DST, matching its OBJD's MaterialVariant", () => {
    const chair = pack.objects[1]!
    const packedDsts = new Set(pack.decoded.resources.filter((r) => r.entry.type === T.DST).map((r) => keyOf(r.entry)))
    const variants = chair.resources
      .filter((r) => r.entry.type === T.OBJD)
      .map((r) => {
        const d = pack.decoded.resources.find((x) => keyOf(x.entry) === keyOf(r.entry))!.decoded
        const mv = d.kind === 'OBJD' ? d.value.byName.MaterialVariant : undefined
        return mv?.kind === 'string' ? mv.text : ''
      })
    const mlods = pack.decoded.resources.filter((r) => r.decoded.kind === 'MLOD' && r.entry.instance === chair.modlInstance)
    expect(mlods).toHaveLength(3)
    for (const r of mlods) {
      if (r.decoded.kind !== 'MLOD') continue
      const { rcol, lod } = r.decoded.value
      for (const mesh of lod.meshes) {
        expect(mesh.problems).toEqual([])
        for (const field of ['vertexFormat', 'vertexBuffer', 'indexBuffer', 'material'] as const) expect(mesh.refRules[field]).toBe('both')
        const raw = lod.mlod.meshes[mesh.meshIndex]!.material
        const mtstHit = findRefChunk(rcol, raw, lod.chunkIndex, ['MTST'])
        expect(mtstHit?.rule).toBe('both')
        expect(mtstHit?.chunk.key.group).not.toBe(0)
        const mtst = decodeMtstChunk(mtstHit!.chunk.data)
        expect(mtst.defaultMaterial).toBe(0)
        const expectedVariants = [0, ...variants.map((v) => fnv32(v)).sort((a, b) => (a >>> 0) - (b >>> 0))]
        expect(mtst.entries).toHaveLength(4)
        expect(mtst.entries.map((e) => e.materialVariant)).toEqual(expectedVariants)
        mtst.entries.forEach((entry, i) => {
          expect(entry.state).toBe(MTST_SWATCH_STATE)
          const hit = findRefChunk(rcol, entry.material, mtstHit!.chunk.index, ['MATD'])
          expect(hit?.chunk.index).toBe(5 + i)
          const matd = decodeMatdChunk(hit!.chunk.data)
          expect(matd.diffuseMap).not.toBeNull()
          expect(packedDsts.has(keyOf(matd.diffuseMap!))).toBe(true)
          expect(matd.normalMap).not.toBeNull()
          expect(packedDsts.has(keyOf(matd.normalMap!))).toBe(true)
        })
        // Each color has its own diffuse map (variant-0 default shares swatch 0's); all three share the one normal map.
        const diffuse = new Set(mtst.entries.map((e) => keyOf(decodeMatdChunk(findRefChunk(rcol, e.material, mtstHit!.chunk.index, ['MATD'])!.chunk.data).diffuseMap!)))
        expect(diffuse.size).toBe(3)
      }
    }
  })

  it('is denied when the lamp loses its LITE', () => {
    const broken = buildGoldenPack({ drop: (e) => e.type === T.LITE })
    const verdict = admitThemePack(broken.input)
    expect(verdict.allowed).toBe(false)
    if (!verdict.allowed) expect(verdict.denials.map((d) => d.code)).toEqual(['object-lite'])
  })

  it('is denied when a compiled object reuses a donor key', () => {
    const lampModl = pack.objects[0]!.resources.find((r) => r.entry.type === T.MODL)!.entry
    const verdict = admitThemePack({ ...pack.input, donorKeys: [...pack.input.donorKeys!, { type: lampModl.type, group: 0, instance: lampModl.instance }] })
    expect(verdict.allowed).toBe(false)
    if (!verdict.allowed) expect(verdict.denials.every((d) => d.code === 'donor-collision')).toBe(true)
  })
})

describe('Theme Pack at the per-object caps', () => {
  it('admits a chair with 8 colors, each with its own diffuse, normal and specular map (24 DSTs)', () => {
    const n = THEMEPACK_CAPS.maxSwatchesPerObject
    const swatches = Array.from({ length: n }, (_, i) =>
      swatch(`c${i}`, [i * 30, 90, 200 - i * 20, 255], {
        normal: flatImage([120 + i, 128, 255, 255]),
        specular: flatImage([10 * i, 10 * i, 10 * i, 255])
      })
    )
    const pack = buildGoldenPack({ chair: { swatches } })
    const chair = pack.input.objects[1]!
    expect(chair.textures).toHaveLength(THEMEPACK_CAPS.maxTexturesPerObject)
    expect(pack.objects[1]!.resources.filter((r) => r.entry.type === T.OBJD)).toHaveLength(n)
    expect(admitThemePack(pack.input)).toEqual({ allowed: true })
  })
})

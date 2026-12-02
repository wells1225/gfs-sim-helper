// @vitest-environment node
import { describe, expect, it } from 'vitest'
import { encodeCobj } from './cobj.ts'
import { decodeCobj, decodeMatdChunk, decodeMtstChunk, decodeRcol, resolveMlod } from './decode.ts'
import { K1_DECOR_DONOR_PROFILE, buildCubeGeometry } from './k1-cube.ts'
import { encodeObjd, encodeObjdKeyList } from './objd.ts'
import {
  computeMeshBounds,
  delayedExternalRef,
  encodeIbufChunk,
  encodeMatdChunk,
  encodeMlodResource,
  encodeModlResource,
  encodeMtstChunk,
  encodeScaleOffsetMatdChunk,
  privateChunkRef
} from './rcol.ts'
import { shippedDonorProfile } from './templates/donors-1128.ts'
import { fnv64Bit62, makeStudio3dSeed, studio3dCatalogInstance, studio3dInstance } from './hash.ts'
import { MATD_PARAM_HASHES, MTST_STATE_HASHES, RESOURCE_TYPES, SHADER_HASHES, VRTF_FORMAT, VRTF_USAGE } from './types.ts'

describe('OBJD, COBJ, and RCOL encoders against studio3d-formats.md byte fixtures', () => {
  it('matches the hand-built OBJD key list bytes in studio3d-formats.md §3.3', () => {
    const encoded = encodeObjdKeyList([
      { type: 0x01661233, group: 0x00000000, instance: 0x1122334455667788n }
    ])
    expect(Array.from(encoded)).toEqual([
      0x04, 0x00, 0x00, 0x00,
      0x44, 0x33, 0x22, 0x11,
      0x88, 0x77, 0x66, 0x55,
      0x33, 0x12, 0x66, 0x01,
      0x00, 0x00, 0x00, 0x00
    ])
  })

  it('encodes private and delayed chunk refs per studio3d-formats.md §5.2', () => {
    expect(privateChunkRef(1)).toBe(0x10000001)
    expect(privateChunkRef(2)).toBe(0x10000002)
    expect(privateChunkRef(3)).toBe(0x10000003)
    expect(privateChunkRef(4)).toBe(0x10000004)
    expect(delayedExternalRef(0)).toBe(0x30000001)
    expect(delayedExternalRef(2)).toBe(0x30000003)
  })

  it('encodes delta-compressed 16-bit IBUF indices accurately', () => {
    const indices = new Uint16Array([0, 1, 2, 0, 2, 3])
    const buf = encodeIbufChunk(indices, 4, { version: 0x101, flags: 0x1 })
    const v = new DataView(buf.buffer)
    expect(String.fromCharCode(...buf.subarray(0, 4))).toBe('IBUF')
    expect(v.getUint32(8, true)).toBe(0x1)
    // Deltas: 0-0=0, 1-0=1, 2-1=1, 0-2=-2, 2-0=2, 3-2=1
    const deltas = Array.from({ length: 6 }, (_, i) => v.getInt16(16 + i * 2, true))
    expect(deltas).toEqual([0, 1, 1, -2, 2, 1])
  })

  it('encodes OBJD v2 container with property table at the end', () => {
    const bytes = encodeObjd({
      name: 'k1_cube_gold',
      tuning: 'object_sculpture_table',
      tuningId: 14965n,
      rig: [K1_DECOR_DONOR_PROFILE.rigKey],
      slot: [K1_DECOR_DONOR_PROFILE.slotKey],
      model: [{ type: RESOURCE_TYPES.MODL, group: 0, instance: 0x8000000000001234n }],
      footprint: [K1_DECOR_DONOR_PROFILE.footprintKey],
      components: [0x11223344],
      materialVariant: 'k1_cube_gold',
      unknown1: 0,
      simoleonPrice: 50,
      positiveEnvironmentScore: 1.0,
      negativeEnvironmentScore: 0.0,
      thumbnailGeometryState: 0,
      unknown2: 0,
      unknown3: 0n,
      unknown4: []
    })
    const v = new DataView(bytes.buffer)
    expect(v.getUint16(0, true)).toBe(2)
    const tablePos = v.getUint32(2, true)
    expect(tablePos).toBeGreaterThan(6)
    const count = v.getUint16(tablePos, true)
    expect(tablePos + 2 + count * 8).toBe(bytes.length)
  })

  it('preserves explicitly provided empty OBJD list properties instead of dropping them', () => {
    const withEmpty = encodeObjd({
      name: 'k1_cube_gold',
      tuning: 'placeholder_k1_tuning',
      tuningId: 0n,
      rig: [K1_DECOR_DONOR_PROFILE.rigKey],
      slot: [K1_DECOR_DONOR_PROFILE.slotKey],
      model: [{ type: RESOURCE_TYPES.MODL, group: 0, instance: 0x8000000000001234n }],
      footprint: [K1_DECOR_DONOR_PROFILE.footprintKey],
      components: [],
      materialVariant: 'k1_cube_gold',
      unknown1: 0,
      simoleonPrice: 50,
      positiveEnvironmentScore: 1.0,
      negativeEnvironmentScore: 0.0,
      thumbnailGeometryState: 0,
      unknown2: 0,
      environmentScoreEmotionTags: [],
      environmentScoreEmotionTags32: [],
      environmentScores: [],
      unknown3: 0n,
      unknown4: []
    })
    const withoutOptional = encodeObjd({
      name: 'k1_cube_gold',
      tuning: 'placeholder_k1_tuning',
      tuningId: 0n,
      rig: [K1_DECOR_DONOR_PROFILE.rigKey],
      slot: [K1_DECOR_DONOR_PROFILE.slotKey],
      model: [{ type: RESOURCE_TYPES.MODL, group: 0, instance: 0x8000000000001234n }],
      footprint: [K1_DECOR_DONOR_PROFILE.footprintKey],
      components: [],
      materialVariant: 'k1_cube_gold',
      unknown1: 0,
      simoleonPrice: 50,
      positiveEnvironmentScore: 1.0,
      negativeEnvironmentScore: 0.0,
      thumbnailGeometryState: 0,
      unknown2: 0,
      unknown3: 0n
    })
    const countA = new DataView(withEmpty.buffer).getUint16(new DataView(withEmpty.buffer).getUint32(2, true), true)
    const countB = new DataView(withoutOptional.buffer).getUint16(new DataView(withoutOptional.buffer).getUint32(2, true), true)
    expect(countA).toBe(countB + 4)
  })

  it('encodes COBJ with version-gated branches (0x19 / common 0x0b)', () => {
    const bytes = encodeCobj({
      config: K1_DECOR_DONOR_PROFILE.cobj,
      nameHash: 0x12345678,
      descriptionHash: 0x9abcdef0,
      price: 50,
      catalogGroup: 0x8000000000009999n,
      colors: [0xffeec040],
      swatchColorsSortPriority: 0
    })
    const v = new DataView(bytes.buffer)
    expect(v.getUint32(0, true)).toBe(0x19)
    expect(v.getUint32(4, true)).toBe(0x0b)
    expect(v.getUint32(8, true)).toBe(0x12345678)
    expect(v.getUint32(12, true)).toBe(0x9abcdef0)
    expect(v.getUint32(16, true)).toBe(50)
  })

  it('writes the live ClientDeltaBuild0 COBJ layout (0x1A, aural 5) so the decoder reads it with nothing left over', () => {
    const config = { ...K1_DECOR_DONOR_PROFILE.cobj, version: 0x1a, commonBlockVersion: 11, auralPropertiesVersion: 5 }
    const input = { config, nameHash: 1, descriptionHash: 2, price: 50, catalogGroup: 0x8000000000009999n, colors: [0xffeec040], swatchColorsSortPriority: 0 }
    const live = encodeCobj(input)
    const older = encodeCobj({ ...input, config: { ...config, version: 0x19, auralPropertiesVersion: 2 } })
    expect(live.length - older.length).toBe(2 + 16)
    const decoded = decodeCobj(live)
    expect(decoded.trailingBytes).toBe(0)
    expect(decoded).toMatchObject({ version: 0x1a, auralPropertiesVersion: 5, auralV5Extra: 0, colors: [0xffeec040] })
    expect(decoded.v1aTrailer).toEqual(new Uint8Array(16))
  })

  it('encodes MATD (MTRL and MTNF), MTST, MLOD, and MODL RCOL containers with 4-byte aligned chunks', () => {
    const diffuseKey = { type: RESOURCE_TYPES.DST, group: 0, instance: 0x800000000000aaaan }
    const matdMtrl = encodeMatdChunk({
      version: 0x103,
      materialNameHash: 0x11111111,
      shaderHash: SHADER_HASHES.Phong,
      paramBlockTag: 'MTRL',
      params: [{ fieldHash: MATD_PARAM_HASHES.DiffuseMap, kind: 'texture', key: diffuseKey }]
    })
    expect(String.fromCharCode(...matdMtrl.subarray(0, 4))).toBe('MATD')
    expect(String.fromCharCode(...matdMtrl.subarray(28, 32))).toBe('MTRL')

    const matdMtnf = encodeMatdChunk({
      version: 0x103,
      materialNameHash: 0x11111111,
      shaderHash: SHADER_HASHES.Phong,
      paramBlockTag: 'MTNF',
      params: [{ fieldHash: MATD_PARAM_HASHES.DiffuseMap, kind: 'texture', key: diffuseKey }]
    })
    expect(String.fromCharCode(...matdMtnf.subarray(28, 32))).toBe('MTNF')

    const mtst = encodeMtstChunk({
      version: 0x300,
      nameHash: 0x22222222,
      defaultMaterialRef: privateChunkRef(5),
      entries: [{ materialRef: privateChunkRef(5), state: MTST_STATE_HASHES.Default, materialVariant: 0x33333333 }]
    })
    expect(String.fromCharCode(...mtst.subarray(0, 4))).toBe('MTST')
    expect(mtst.length).toBe(20 + 12)

    const geom = buildCubeGeometry(0.5)
    const bounds = computeMeshBounds(geom.positions)
    const mlodKey = { type: RESOURCE_TYPES.MLOD, group: 0, instance: 0x800000000000bbbbn }
    const mlod = encodeMlodResource({
      mlodKey,
      meshNameHash: 0x44444444,
      materialNameHash: 0x55555555,
      mesh: { lod: 0, ...geom },
      bounds,
      diffuseKey,
      rcol: K1_DECOR_DONOR_PROFILE.rcol
    })
    const mlodView = new DataView(mlod.buffer)
    expect(mlodView.getInt32(4, true)).toBe(1) // publicChunks
    expect(mlodView.getInt32(12, true)).toBe(0) // externalCount
    // MLOD, VRTF, VBUF, IBUF, MATD, then the untagged scaleOffset MATD every live 1.129 mesh points at.
    expect(mlodView.getInt32(16, true)).toBe(6)

    const modlKey = { type: RESOURCE_TYPES.MODL, group: 0, instance: 0x800000000000bbbbn }
    const modl = encodeModlResource({
      modlKey,
      bounds,
      lods: [{ lod: 0, mlodKey }],
      rcol: K1_DECOR_DONOR_PROFILE.rcol
    })
    const modlView = new DataView(modl.buffer)
    expect(modlView.getInt32(12, true)).toBe(1) // externalCount
    expect(modlView.getInt32(16, true)).toBe(1) // internalCount
  })
})

// Live Sims 4 1.129.39.1030 (ClientDeltaBuild0) measurements behind these fixes: every one of 12,446 live object MLOD
// meshes (shadow meshes aside) has a scaleOffset ref to an untagged MATD, 12,445 of them carry UVScales in their material
// MATD, and all 47,150 live MTRL MATDs store unknown2 = the parameter value byte count. A live game test showed a mesh
// with no scaleOffset MATD draws nothing, and a material with no UVScales draws one flat color.
describe('live 1.129 render fixes: RCOL encoders', () => {
  const diffuseKey = { type: RESOURCE_TYPES.DST, group: 0, instance: 0x800000000000aaaan }
  const mlodKey = { type: RESOURCE_TYPES.MLOD, group: 0, instance: 0x800000000000bbbbn }
  const geom = buildCubeGeometry(0.5)
  const valueBytes = (matd: ReturnType<typeof decodeMatdChunk>): number =>
    matd.parameters.reduce((sum, p) => sum + p.count * 4, 0)
  const floatParam = (matd: ReturnType<typeof decodeMatdChunk>, hash: number): number[] | null => {
    const p = matd.parameters.find((x) => x.fieldHash === hash)
    return p !== undefined && p.value.kind === 'float' ? p.value.values : null
  }

  it('names the live scaleOffset and UV parameter hashes (fnv32 of the lowercase names)', () => {
    expect(MATD_PARAM_HASHES.PosOffset).toBe(0x790ebf2c)
    expect(MATD_PARAM_HASHES.PosScale).toBe(0x487648e5)
    expect(MATD_PARAM_HASHES.UVOffset).toBe(0x57582869)
    expect(MATD_PARAM_HASHES.UVScale).toBe(0x159ba53e)
    expect(MATD_PARAM_HASHES.Diffuse).toBe(0x637daa05)
    expect(MATD_PARAM_HASHES.UVScales).toBe(0x420520e9)
  })

  it('writes MTRL unknown2 as the value byte count unless one is given', () => {
    const matd = decodeMatdChunk(
      encodeMatdChunk({
        version: 0x103,
        materialNameHash: 1,
        shaderHash: SHADER_HASHES.Phong,
        paramBlockTag: 'MTRL',
        params: [
          { fieldHash: MATD_PARAM_HASHES.DiffuseMap, kind: 'texture', key: diffuseKey },
          { fieldHash: MATD_PARAM_HASHES.UVScales, kind: 'float', values: [1, 1, 0, 0] }
        ]
      })
    )
    expect(matd.unknown2).toBe(32)
    expect(matd.unknown2).toBe(valueBytes(matd))
    const given = decodeMatdChunk(
      encodeMatdChunk({ version: 0x103, materialNameHash: 1, shaderHash: 0, paramBlockTag: 'MTRL', unknown2: 7, params: [] })
    )
    expect(given.unknown2).toBe(7)
  })

  it('encodes the untagged scaleOffset MATD the way every live mesh has it', () => {
    const rcol = K1_DECOR_DONOR_PROFILE.rcol
    const matd = decodeMatdChunk(encodeScaleOffsetMatdChunk(rcol))
    expect(matd.version).toBe(rcol.matdVersion)
    expect(matd.materialNameHash).toBe(0)
    expect(matd.shaderHash).toBe(0)
    expect(matd.isVideoSurface).toBe(0)
    expect(matd.isPaintingSurface).toBe(0)
    expect(matd.blockTag).toBe(rcol.matdTag)
    expect(matd.unknown1).toBe(0)
    expect(matd.unknown2).toBe(64)
    expect(matd.unknown3).toBe(0)
    expect(matd.parameters.map((p) => [p.fieldHash, p.dataType, p.count])).toEqual([
      [MATD_PARAM_HASHES.PosOffset, 1, 4],
      [MATD_PARAM_HASHES.PosScale, 1, 4],
      [MATD_PARAM_HASHES.UVOffset, 1, 4],
      [MATD_PARAM_HASHES.UVScale, 1, 4]
    ])
    expect(floatParam(matd, MATD_PARAM_HASHES.PosOffset)).toEqual([0, 0, 0, 0])
    expect(floatParam(matd, MATD_PARAM_HASHES.PosScale)).toEqual([1, 1, 1, 1])
    expect(floatParam(matd, MATD_PARAM_HASHES.UVOffset)).toEqual([0, 0, 0, 0])
    expect(floatParam(matd, MATD_PARAM_HASHES.UVScale)).toEqual([1, 1, 1, 1])
  })

  for (const swatchCount of [1, 2, 5]) {
    it(`puts the scaleOffset MATD last and points the mesh at it under both readings (${swatchCount} color(s))`, () => {
      const rcol = shippedDonorProfile('lamp').rcol
      const swatchMaterials =
        swatchCount > 1
          ? Array.from({ length: swatchCount }, (_, i) => ({
              materialNameHash: 0x100 + i,
              variantHash: 0x200 + i,
              stateHash: 0,
              diffuseKey: { ...diffuseKey, instance: diffuseKey.instance + BigInt(i) }
            }))
          : undefined
      const bytes = encodeMlodResource({
        mlodKey,
        meshNameHash: 0x44444444,
        materialNameHash: 0x55555555,
        mesh: { lod: 0, ...geom },
        bounds: computeMeshBounds(geom.positions),
        diffuseKey,
        rcol,
        ...(swatchMaterials !== undefined ? { swatchMaterials } : {})
      })
      const decoded = decodeRcol(bytes)
      const materialTags = swatchCount > 1 ? ['MTST', ...Array<string>(swatchCount + 1).fill('MATD')] : ['MATD']
      expect(decoded.chunks.map((c) => c.tag)).toEqual(['MLOD', 'VRTF', 'VBUF', 'IBUF', ...materialTags, 'MATD'])
      const last = decoded.chunks[decoded.chunks.length - 1]!
      expect(last.key).toEqual({ type: RESOURCE_TYPES.MATD, group: rcol.chunkKeyGroup, instance: 0n })

      const resolved = resolveMlod(decoded, 0)
      const mesh = resolved.meshes[0]!
      expect(mesh.problems).toEqual([])
      expect(resolved.mlod.meshes[0]!.scaleOffset).toBe(privateChunkRef(last.index))
      expect(mesh.refRules.scaleOffset).toBe('both')
      expect(mesh.scaleOffset?.matdChunkIndex).toBe(last.index)
      expect(floatParam(mesh.scaleOffset!.matd, MATD_PARAM_HASHES.PosScale)).toEqual([1, 1, 1, 1])

      // Every material MATD carries the universal live Phong shader constants, UVScales, and unknown2 = value byte count.
      const materialMatds = decoded.chunks.slice(4, decoded.chunks.length - 1).filter((c) => c.tag === 'MATD')
      expect(materialMatds).toHaveLength(swatchCount > 1 ? swatchCount + 1 : 1)
      for (const chunk of materialMatds) {
        const matd = decodeMatdChunk(chunk.data)
        expect(floatParam(matd, MATD_PARAM_HASHES.UVScales)).toEqual([1, 1, 0, 0])
        expect(floatParam(matd, MATD_PARAM_HASHES.Diffuse)).toEqual([1, 1, 1, 1])
        expect(floatParam(matd, MATD_PARAM_HASHES.Specular)).toEqual([0.5, 0.5, 0.5])
        expect(floatParam(matd, MATD_PARAM_HASHES.Shininess)).toEqual([20])
        expect(matd.parameters.length).toBeGreaterThanOrEqual(22)
        expect(matd.unknown2).toBe(valueBytes(matd))
      }
      if (swatchCount > 1) {
        // Live Round Y: a non-zero MTST default hangs the world load; every live MTST writes 0,
        // carries a non-zero chunk-key group, starts with a variant-0 default entry, and sorts ascending by variant.
        expect(decoded.chunks[4]!.key.group).not.toBe(0)
        const mtst = decodeMtstChunk(decoded.chunks[4]!.data)
        expect(mtst.defaultMaterial).toBe(0)
        expect(mtst.entries).toHaveLength(swatchCount + 1)
        expect(mtst.entries[0]!.materialVariant).toBe(0)
        expect(mtst.entries[0]!.state).toBe(0)
        const variants = mtst.entries.map((e) => e.materialVariant!)
        for (let i = 1; i < variants.length; i += 1) {
          expect(variants[i]!).toBeGreaterThan(variants[i - 1]!)
        }
      }
    })
  }

  it('sorts multi-swatch MTST entries ascending by unsigned variant hash with a leading variant-0 default (Run 4 lamp order)', () => {
    const rcol = shippedDonorProfile('lamp').rcol
    // Exact Run 4 reverse-sorted hashes where unsorted binary search missed both Original and Sage.
    const reverseSwatches = [
      { materialNameHash: 0x101, variantHash: 0xff4f0a6c, stateHash: 0, diffuseKey: { ...diffuseKey, instance: diffuseKey.instance + 1n } },
      { materialNameHash: 0x102, variantHash: 0x4abafad5, stateHash: 0, diffuseKey: { ...diffuseKey, instance: diffuseKey.instance + 2n } },
      { materialNameHash: 0x103, variantHash: 0x3b54573d, stateHash: 0, diffuseKey: { ...diffuseKey, instance: diffuseKey.instance + 3n } }
    ]
    const bytes = encodeMlodResource({
      mlodKey,
      meshNameHash: 0x44444444,
      materialNameHash: 0x55555555,
      mtstNameHash: 0x2f631e8b,
      mesh: { lod: 0, ...geom },
      bounds: computeMeshBounds(geom.positions),
      diffuseKey,
      rcol,
      swatchMaterials: reverseSwatches
    })
    const decoded = decodeRcol(bytes)
    const mtst = decodeMtstChunk(decoded.chunks[4]!.data)
    expect(mtst.entries.map((e) => e.materialVariant)).toEqual([0, 0x3b54573d, 0x4abafad5, 0xff4f0a6c])
    // Entry 0 (variant 0) points to its own MATD chunk (5) matching swatch 0's diffuse and the MTST nameHash.
    const defaultMatd = decodeMatdChunk(decoded.chunks[5]!.data)
    expect(defaultMatd.materialNameHash).toBe(0x2f631e8b)
    expect(defaultMatd.diffuseMap?.instance).toBe(reverseSwatches[0]!.diffuseKey.instance)
    // Sorted entries point to chunks 6, 7, 8 matching Sage, Blush, Original diffuses respectively.
    expect(decodeMatdChunk(decoded.chunks[6]!.data).diffuseMap?.instance).toBe(reverseSwatches[2]!.diffuseKey.instance)
    expect(decodeMatdChunk(decoded.chunks[7]!.data).diffuseMap?.instance).toBe(reverseSwatches[1]!.diffuseKey.instance)
    expect(decodeMatdChunk(decoded.chunks[8]!.data).diffuseMap?.instance).toBe(reverseSwatches[0]!.diffuseKey.instance)
  })

  it('encodes VRTF/VBUF normals as EA UByte4N [128 + round(n*127), w=128] at stride 24 and includes C45A5F41/449A3A67', () => {
    const rcol = shippedDonorProfile('side-table').rcol
    const bytes = encodeMlodResource({
      mlodKey,
      meshNameHash: 0x44444444,
      materialNameHash: 0x55555555,
      mesh: {
        lod: 0,
        positions: new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 0, 1, 0, -1, 0, 1, 1, 0]),
        normals: new Float32Array([0, 1, 0, 1, 0, 0, -1, 0, 0, 0, 0, 1, 0, -1, 0, 3, 4, 0]),
        uvs: new Float32Array([0.1, 0.2, 0.3, 0.4, 0.5, 0.6, 0.7, 0.8, 0.9, 1.0, 0.5, 0.5]),
        indices: new Uint16Array([0, 1, 2, 2, 3, 4, 3, 4, 5])
      },
      bounds: { min: [0, -1, 0], max: [1, 1, 1] },
      diffuseKey,
      rcol
    })
    const decoded = decodeRcol(bytes)
    const mesh = resolveMlod(decoded, 0).meshes[0]!
    expect(mesh.problems).toEqual([])
    expect(mesh.vrtf?.stride).toBe(24)
    expect(mesh.vrtf?.elements.map((e) => [e.usage, e.format, e.offset])).toEqual([
      [VRTF_USAGE.Position, VRTF_FORMAT.Float3, 0],
      [VRTF_USAGE.Normal, VRTF_FORMAT.UByte4N, 12],
      [VRTF_USAGE.UV, VRTF_FORMAT.Float2, 16]
    ])
    expect(mesh.vertices?.normalEncoding).toBe('ubyte4')
    expect(Array.from(mesh.vertices?.normalBytes ?? [])).toEqual([
      128, 255, 128, 128,
      255, 128, 128, 128,
      1, 128, 128, 128,
      128, 128, 255, 128,
      128, 1, 128, 128,
      204, 230, 128, 128 // (3, 4, 0) normalized to (0.6, 0.8, 0) -> 128 + round(0.6*127)=204, 128 + round(0.8*127)=230
    ])
    const matd = mesh.material!.matd
    expect(floatParam(matd, 0xc45a5f41)).toEqual([0])
    const p449a = matd.parameters.find((p) => p.fieldHash === 0x449a3a67)
    expect(p449a?.value).toEqual({ kind: 'int', values: [0] })
    expect(matd.parameters.length).toBe(24)
    expect(matd.unknown2).toBe(valueBytes(matd))
  })
})

describe('live 1.129 swatch fix: OBJD and COBJ group', () => {
  // Live 1.129 swatch test: group 0x80000000 with a bit-63 instance placed the first swatch's texture for every chip;
  // group 0 with a bit-63-clear, bit-62-set instance switched cleanly.
  it('keeps OBJD and COBJ in group 0', () => {
    expect(K1_DECOR_DONOR_PROFILE.rcol.groups.objd).toBe(0)
    expect(K1_DECOR_DONOR_PROFILE.rcol.groups.cobj).toBe(0)
    for (const archetype of ['lamp', 'dining-chair', 'rug'] as const) {
      const groups = shippedDonorProfile(archetype).rcol.groups
      expect(groups.objd).toBe(0)
      expect(groups.cobj).toBe(0)
    }
  })

  it('derives Studio 3D catalog instances with bit 63 clear and bit 62 set, only from Studio 3D seeds', () => {
    const seed = makeStudio3dSeed('p1', 'obj', 'original')
    const id = studio3dCatalogInstance(seed)
    expect(id).toBe(fnv64Bit62(seed))
    expect(id >= 0x4000000000000000n && id <= 0x7fffffffffffffffn).toBe(true)
    expect(id & 0x3fffffffffffffffn).toBe(studio3dInstance(seed) & 0x3fffffffffffffffn)
    expect(() => studio3dCatalogInstance('simshelper:pack:cozy:lamp:obj')).toThrow()
  })
})

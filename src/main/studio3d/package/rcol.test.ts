// @vitest-environment node
import { describe, expect, it } from 'vitest'
import { encodeCobj } from './cobj.ts'
import { decodeCobj } from './decode.ts'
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
  privateChunkRef
} from './rcol.ts'
import { MATD_PARAM_HASHES, MTST_STATE_HASHES, RESOURCE_TYPES, SHADER_HASHES } from './types.ts'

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
    expect(mlodView.getInt32(16, true)).toBe(5) // MLOD, VRTF, VBUF, IBUF, MATD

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

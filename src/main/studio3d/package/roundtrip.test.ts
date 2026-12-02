// @vitest-environment node
import { describe, expect, it } from 'vitest'
import { compileObjectPackage } from './compile.ts'
import { decodeRcol, decodePackage, liveRenderProblems, resolveMlod, sameKey } from './decode.ts'
import { parseDonorProfileJson } from './donor-json.ts'
import { encodeGlb, parseGlb } from './glb.ts'
import {
  buildCubeGeometry,
  buildGoldenCubeTexture,
  createGoldenCubeInput,
  K1_DECOR_DONOR_PROFILE
} from './k1-cube.ts'
import { computeMeshBounds, encodeMlodResource } from './rcol.ts'
import { type DonorProfile, type LiteLight, MATD_PARAM_HASHES, type MeshLodInput, RESOURCE_TYPES, type RgbaImage } from './types.ts'

const MEASURED_TEST_DONOR: DonorProfile = {
  ...K1_DECOR_DONOR_PROFILE,
  id: 'test-measured-decor',
  isPlaceholder: false,
  rigKey: { type: RESOURCE_TYPES.RIG, group: 0, instance: 0x0000000011110001n },
  slotKey: { type: RESOURCE_TYPES.RSLT, group: 0, instance: 0x0000000011110002n },
  footprintKey: { type: RESOURCE_TYPES.FTPT, group: 0, instance: 0x0000000011110003n },
  tuningName: 'test_decor_tuning',
  tuningId: 0x0000000000001234n
}

function makeDummyMesh(triangleCount: number): Omit<MeshLodInput, 'lod'> {
  const vertices = Math.min(triangleCount + 2, 65_000)
  const positions = new Float32Array(vertices * 3)
  const normals = new Float32Array(vertices * 3)
  const uvs = new Float32Array(vertices * 2)
  for (let v = 0; v < vertices; v += 1) {
    const t = v / Math.max(1, vertices - 1)
    positions[v * 3] = (t - 0.5) * 0.4
    positions[v * 3 + 1] = t * 0.4
    positions[v * 3 + 2] = 0
    normals[v * 3 + 2] = 1
    uvs[v * 2] = t
    uvs[v * 2 + 1] = t
  }
  const indices = new Uint16Array(triangleCount * 3)
  for (let i = 0; i < triangleCount; i += 1) {
    indices[i * 3] = 0
    indices[i * 3 + 1] = 1 + (i % (vertices - 2))
    indices[i * 3 + 2] = 2 + (i % (vertices - 2))
  }
  return { positions, normals, uvs, indices }
}

describe('Neon encoder + Fable admitPackage + Opus independent decoder cross-validation', () => {
  it('refuses placeholder donor profiles unless allowPlaceholderDonor is explicitly enabled', () => {
    const refused = compileObjectPackage(createGoldenCubeInput())
    expect(refused.ok).toBe(false)
    if (!refused.ok) {
      expect(refused.reasons.join(' ')).toMatch(/placeholder/i)
    }

    const allowed = compileObjectPackage({ ...createGoldenCubeInput(), allowPlaceholderDonor: true })
    expect(allowed.ok).toBe(true)
  })

  it('round-trips the Spike K1 Golden Cube across every resource, vertex, index, ref, and DST1 pixel', () => {
    const input = createGoldenCubeInput({ donor: MEASURED_TEST_DONOR })
    const compiled = compileObjectPackage(input)
    expect(compiled.ok).toBe(true)
    if (!compiled.ok) return

    // 1 DST + 3 MLODs + 1 MODL + 1 STBL + 1 OBJD + 1 COBJ = 8 resources
    expect(compiled.stats.resourceCount).toBe(8)
    expect(compiled.stats.lods).toEqual([
      { lod: 0, vertices: 24, triangles: 12 },
      { lod: 1, vertices: 24, triangles: 12 },
      { lod: 2, vertices: 24, triangles: 12 }
    ])

    const decoded = decodePackage(compiled.bytes)
    expect(decoded.dbpf.majorVersion).toBe(2)
    expect(decoded.dbpf.minorVersion).toBe(1)
    expect(decoded.dbpf.entries.length).toBe(8)
    expect(decoded.resources.filter((r) => r.decoded.kind === 'error')).toEqual([])

    const objdRes = decoded.resources.find((r) => r.decoded.kind === 'OBJD')
    const cobjRes = decoded.resources.find((r) => r.decoded.kind === 'COBJ')
    const stblRes = decoded.resources.find((r) => r.decoded.kind === 'STBL')
    const modlRes = decoded.resources.find((r) => r.decoded.kind === 'MODL')
    const mlodResources = decoded.resources.filter((r) => r.decoded.kind === 'MLOD')
    const dstRes = decoded.resources.find((r) => r.decoded.kind === 'DST')

    expect(objdRes).toBeDefined()
    expect(cobjRes).toBeDefined()
    expect(stblRes).toBeDefined()
    expect(modlRes).toBeDefined()
    expect(mlodResources.length).toBe(3)
    expect(dstRes).toBeDefined()

    // OBJD <-> COBJ share high-bit instance ID
    expect(objdRes!.entry.instance).toBe(cobjRes!.entry.instance)
    // Live 1.129 swatch test: the catalog instance (OBJD/COBJ) has bit 63 clear and bit 62 set.
    expect(objdRes!.entry.instance & 0xc000000000000000n).toBe(0x4000000000000000n)

    // STBL verification
    if (stblRes!.decoded.kind !== 'STBL') throw new Error('expected STBL')
    const stblByKey = new Map(stblRes!.decoded.value.entries.map((e) => [e.key, e.text]))
    expect(stblRes!.decoded.value.version).toBe(5)

    // COBJ verification (zero trailing bytes, links to STBL)
    if (cobjRes!.decoded.kind !== 'COBJ') throw new Error('expected COBJ')
    const cobj = cobjRes!.decoded.value
    expect(cobj.trailingBytes).toBe(0)
    expect(cobj.version).toBe(0x19)
    expect(cobj.common.price).toBe(50)
    expect(cobj.colors).toEqual([0xffeec040])
    expect(stblByKey.get(cobj.common.nameHash)).toBe('Golden Cube (K1)')
    expect(stblByKey.get(cobj.common.descriptionHash)).toBe('Sims Helper 3D Creator Spike K1 test cube.')

    // OBJD verification
    if (objdRes!.decoded.kind !== 'OBJD') throw new Error('expected OBJD')
    const objd = objdRes!.decoded.value
    expect(objd.version).toBe(2)
    expect(objd.unknownPropertyIds).toEqual([])
    expect(objd.byName.Name).toEqual({ kind: 'string', text: 'k1-golden-cube_gold' })
    expect(objd.byName.Tuning).toEqual({ kind: 'string', text: MEASURED_TEST_DONOR.tuningName })
    expect(objd.byName.TuningID?.kind).toBe('u64')
    if (objd.byName.TuningID?.kind === 'u64') {
      expect(objd.byName.TuningID.value).toBe(MEASURED_TEST_DONOR.tuningId)
    }
    expect(objd.byName.SimoleonPrice).toEqual({ kind: 'number', value: 50 })
    expect(objd.byName.IsBaby).toEqual({ kind: 'number', value: 0 })
    if (objd.byName.Model?.kind === 'keys') {
      expect(sameKey(objd.byName.Model.keys[0]!, modlRes!.entry)).toBe(true)
    }
    if (objd.byName.Rig?.kind === 'keys') {
      expect(sameKey(objd.byName.Rig.keys[0]!, MEASURED_TEST_DONOR.rigKey)).toBe(true)
    }
    if (objd.byName.Slot?.kind === 'keys') {
      expect(sameKey(objd.byName.Slot.keys[0]!, MEASURED_TEST_DONOR.slotKey)).toBe(true)
    }
    if (objd.byName.Footprint?.kind === 'keys') {
      expect(sameKey(objd.byName.Footprint.keys[0]!, MEASURED_TEST_DONOR.footprintKey)).toBe(true)
    }

    // MODL external LOD targets resolve to all 3 MLOD entries
    if (modlRes!.decoded.kind !== 'MODL') throw new Error('expected MODL')
    const modl = modlRes!.decoded.value
    expect(modl.lods.length).toBe(3)
    for (let lodIdx = 0; lodIdx < 3; lodIdx += 1) {
      const target = modl.lods[lodIdx]!.target
      expect(target.kind).toBe('external')
      if (target.kind === 'external') {
        expect(target.entryIndex).not.toBeNull()
        expect(decoded.resources[target.entryIndex!]!.entry.type).toBe(RESOURCE_TYPES.MLOD)
      }
    }

    // Every MLOD resolves all chunk refs via rule 'both' and matches geometry bit-for-bit
    const expectedGeom = buildCubeGeometry(0.5)
    for (const mlodRes of mlodResources) {
      if (mlodRes.decoded.kind !== 'MLOD') throw new Error('expected MLOD')
      const mesh = mlodRes.decoded.value.lod.meshes[0]!
      expect(mesh.problems).toEqual([])
      expect(mesh.refRules).toEqual({
        vertexFormat: 'both',
        vertexBuffer: 'both',
        indexBuffer: 'both',
        material: 'both',
        scaleOffset: 'both'
      })
      expect(mesh.vertexCount).toBe(24)
      expect(mesh.primitiveCount).toBe(12)
      expect(Array.from(mesh.positions!)).toEqual(Array.from(expectedGeom.positions))
      expect(mesh.vertices?.normalEncoding).toBe('ubyte4')
      for (let i = 0; i < expectedGeom.normals.length; i += 1) {
        expect(Math.abs(mesh.normals![i]! - expectedGeom.normals[i]!)).toBeLessThan(0.01)
      }
      expect(Array.from(mesh.uvs!)).toEqual(Array.from(expectedGeom.uvs))
      expect(Array.from(mesh.indices!)).toEqual(Array.from(expectedGeom.indices))
      expect(mesh.material?.via).toBe('MATD')
      expect(sameKey(mesh.material!.diffuseMap!, dstRes!.entry)).toBe(true)
    }

    // DST1 texture decodes cleanly across all 8 mips and matches Golden Cube pixels closely
    if (dstRes!.decoded.kind !== 'DST') throw new Error('expected DST')
    const dst = dstRes!.decoded.value
    expect(dst.header.fourCC).toBe('DST1')
    expect(dst.header.dwWidth).toBe(128)
    expect(dst.header.dwHeight).toBe(128)
    expect(dst.trailingBytes).toBe(0)
    expect(dst.mips.length).toBe(8)

    const expectedTex = buildGoldenCubeTexture(128)
    const mip0 = dst.mips[0]!
    let totalAbsErr = 0
    let maxChannelErr = 0
    for (let i = 0; i < expectedTex.rgba.length; i += 4) {
      for (let c = 0; c < 3; c += 1) {
        const err = Math.abs(mip0.rgba[i + c]! - expectedTex.rgba[i + c]!)
        totalAbsErr += err
        if (err > maxChannelErr) maxChannelErr = err
      }
      expect(mip0.rgba[i + 3]).toBe(255)
    }
    expect(totalAbsErr / (128 * 128 * 3)).toBeLessThan(3.5)
    expect(maxChannelErr).toBeLessThan(48)
  })

  it('rejects multi-swatch compilation until PR 3D-9 confirms MTST chunk-ref rules in K1', () => {
    const base = createGoldenCubeInput({ donor: MEASURED_TEST_DONOR })
    const multi = compileObjectPackage({
      ...base,
      swatches: [
        { name: 'gold', colorArgb: 0xffeec040, diffuse: buildGoldenCubeTexture(16) },
        { name: 'silver', colorArgb: 0xffcccccc, diffuse: buildGoldenCubeTexture(16) }
      ]
    })
    expect(multi.ok).toBe(false)
    if (!multi.ok) {
      expect(multi.reasons.join(' ')).toMatch(/1 swatch|3D-9/i)
    }
  })

  it('compiles and independently decodes DST5 translucent diffuse and normal maps with rule=both refs', () => {
    const geom = buildCubeGeometry(0.4)
    const translucent: RgbaImage = {
      width: 16,
      height: 16,
      rgba: Uint8Array.from({ length: 16 * 16 * 4 }, (_, i) => {
        const ch = i % 4
        if (ch === 0) return 60
        if (ch === 1) return 140
        if (ch === 2) return 220
        return ((i >> 2) % 16) * 17
      })
    }
    const flatNormal: RgbaImage = {
      width: 16,
      height: 16,
      rgba: Uint8Array.from({ length: 16 * 16 * 4 }, (_, i) => {
        const ch = i % 4
        return ch === 0 ? 128 : ch === 1 ? 128 : 255
      })
    }

    const compiled = compileObjectPackage({
      projectId: 'glass-cube',
      title: 'Glass Cube',
      description: 'Translucent diffuse + normal map.',
      price: 120,
      lods: [{ lod: 0, ...geom }],
      swatches: [{ name: 'glass', colorArgb: 0x803c8cdc, diffuse: translucent, normal: flatNormal }],
      donor: MEASURED_TEST_DONOR
    })
    expect(compiled.ok).toBe(true)
    if (!compiled.ok) return

    const decoded = decodePackage(compiled.bytes)
    expect(decoded.resources.filter((r) => r.decoded.kind === 'error')).toEqual([])
    const dsts = decoded.resources.filter((r) => r.decoded.kind === 'DST')
    expect(dsts.length).toBe(2)

    const mlod = decoded.resources.find((r) => r.decoded.kind === 'MLOD')!
    if (mlod.decoded.kind !== 'MLOD') throw new Error('expected MLOD')
    const mesh = mlod.decoded.value.lod.meshes[0]!
    expect(mesh.problems).toEqual([])
    expect(mesh.refRules).toEqual({
      vertexFormat: 'both',
      vertexBuffer: 'both',
      indexBuffer: 'both',
      material: 'both',
      scaleOffset: 'both'
    })
    expect(mesh.material?.via).toBe('MATD')
    expect(mesh.material?.normalMap).not.toBeNull()

    const glassDst = dsts.find(
      (r) =>
        r.decoded.kind === 'DST' &&
        r.decoded.value.header.fourCC === 'DST5' &&
        r.decoded.value.mips[0]!.rgba[3]! < 30
    )
    expect(glassDst).toBeDefined()
    if (glassDst && glassDst.decoded.kind === 'DST') {
      const decodedAlpha = glassDst.decoded.value.mips[0]!.rgba
      let maxAlphaErr = 0
      for (let p = 0; p < 16 * 16; p += 1) {
        const err = Math.abs(decodedAlpha[p * 4 + 3]! - translucent.rgba[p * 4 + 3]!)
        if (err > maxAlphaErr) maxAlphaErr = err
      }
      expect(maxAlphaErr).toBeLessThanOrEqual(8)
    }
  })

  it('compiles a GLB mesh with embedded PNG texture end-to-end and decodes cleanly', () => {
    const geom = buildCubeGeometry(0.5)
    const tex = buildGoldenCubeTexture(32)
    const glbBytes = encodeGlb({ ...geom, texture: tex })
    const parsed = parseGlb(glbBytes)

    const compiled = compileObjectPackage({
      projectId: 'glb-roundtrip',
      title: 'GLB Cube',
      description: 'Compiled from GLB',
      price: 75,
      lods: [
        {
          lod: 0,
          positions: parsed.positions,
          normals: parsed.normals,
          uvs: parsed.uvs,
          indices: parsed.indices
        }
      ],
      swatches: [{ name: 'main', colorArgb: 0xffeec040, diffuse: parsed.texture! }],
      donor: MEASURED_TEST_DONOR
    })
    expect(compiled.ok).toBe(true)
    if (!compiled.ok) return

    const decoded = decodePackage(compiled.bytes)
    expect(decoded.resources.filter((r) => r.decoded.kind === 'error')).toEqual([])
    const mlod = decoded.resources.find((r) => r.decoded.kind === 'MLOD')!
    if (mlod.decoded.kind === 'MLOD') {
      expect(mlod.decoded.value.lod.meshes[0]!.vertexCount).toBe(24)
      expect(mlod.decoded.value.lod.meshes[0]!.primitiveCount).toBe(12)
    }
  })

  it('validates donor JSON strictly (requires donor keys, supports envelope, rejects unknown keys)', () => {
    // Reject unknown top-level keys (prevents silently falling back to placeholders!)
    expect(() =>
      parseDonorProfileJson(JSON.stringify({ entryCount: 8, objds: [], cobjs: [] }))
    ).toThrow(/unknown|donorProfile|rigKey/i)

    // Reject missing required donor keys
    expect(() =>
      parseDonorProfileJson(JSON.stringify({ id: 'incomplete', tuningName: 'x' }))
    ).toThrow(/rigKey|required/i)

    // Reject non-zero OBJD/COBJ catalog groups early at parse time
    const validBase = {
      id: 'bad-group-donor',
      tuningName: 'object_sculpture_vase',
      tuningId: '0x0000000000004321',
      rigKey: { type: '0x8eaf13de', group: '0x00000000', instance: '0x0000000012345678' },
      slotKey: { type: '0xd3044521', group: '0x00000000', instance: '0x0000000012345679' },
      footprintKey: { type: '0xd382bf57', group: '0x00000000', instance: '0x000000001234567a' }
    }
    expect(() =>
      parseDonorProfileJson(JSON.stringify({ ...validBase, rcol: { groups: { objd: 0x80000000 } } }))
    ).toThrow(/rcol\.groups\.objd/i)
    expect(() =>
      parseDonorProfileJson(JSON.stringify({ ...validBase, rcol: { groups: { cobj: 0x80000000 } } }))
    ).toThrow(/rcol\.groups\.cobj/i)

    // Accept full measured donor JSON with custom envelope
    const customDonor = parseDonorProfileJson(
      JSON.stringify({
        id: 'measured-vase',
        gameVersion: '1.112.481.1030',
        tuningName: 'object_sculpture_vase',
        tuningId: '0x0000000000004321',
        rigKey: { type: '0x8eaf13de', group: '0x00000000', instance: '0x0000000012345678' },
        slotKey: { type: '0xd3044521', group: '0x00000000', instance: '0x0000000012345679' },
        footprintKey: { type: '0xd382bf57', group: '0x00000000', instance: '0x000000001234567a' },
        envelope: { min: [-1.0, 0.0, -1.0], max: [1.0, 2.0, 1.0] },
        rcol: { matdTag: 'MTNF', vrtfFormatCodes: { positionFloat3: 2, normalFloat3: 2, uvFloat2: 1 } }
      })
    )
    expect(customDonor.isPlaceholder).toBe(false)
    expect(customDonor.envelope.max).toEqual([1.0, 2.0, 1.0])

    const compiled = compileObjectPackage(createGoldenCubeInput({ donor: customDonor, sizeMeters: 1.5 }))
    expect(compiled.ok).toBe(true)
    if (!compiled.ok) return

    const decoded = decodePackage(compiled.bytes)
    const objd = decoded.resources.find((r) => r.decoded.kind === 'OBJD')!
    if (objd.decoded.kind === 'OBJD') {
      expect(objd.decoded.value.byName.Tuning).toEqual({ kind: 'string', text: 'object_sculpture_vase' })
      if (objd.decoded.value.byName.TuningID?.kind === 'u64') {
        expect(objd.decoded.value.byName.TuningID.value).toBe(0x4321n)
      }
    }
    const mlod = decoded.resources.find((r) => r.decoded.kind === 'MLOD')!
    if (mlod.decoded.kind === 'MLOD') {
      expect(mlod.decoded.value.lod.meshes[0]!.material?.matd.blockTag).toBe('MTNF')
    }
  })

  it('enforces triangle caps, texture caps, envelope bounds, distinct MLOD groups, and ASCII names', () => {
    const base = createGoldenCubeInput({ donor: MEASURED_TEST_DONOR })

    const overDecor = compileObjectPackage({
      ...base,
      lods: [{ lod: 0, ...makeDummyMesh(6001) }]
    })
    expect(overDecor.ok).toBe(false)
    if (!overDecor.ok) expect(overDecor.reasons.join(' ')).toMatch(/6000/)

    const seatingDonor = { ...MEASURED_TEST_DONOR, archetypeCategory: 'seating' as const }
    const okSeating = compileObjectPackage({
      ...base,
      donor: seatingDonor,
      lods: [{ lod: 0, ...makeDummyMesh(8000) }]
    })
    expect(okSeating.ok).toBe(true)

    const overSeating = compileObjectPackage({
      ...base,
      donor: seatingDonor,
      lods: [{ lod: 0, ...makeDummyMesh(10001) }]
    })
    expect(overSeating.ok).toBe(false)

    const overLod1 = compileObjectPackage({
      ...base,
      lods: [base.lods[0]!, { lod: 1, ...makeDummyMesh(2501) }]
    })
    expect(overLod1.ok).toBe(false)

    const overLod2 = compileObjectPackage({
      ...base,
      lods: [base.lods[0]!, { lod: 2, ...makeDummyMesh(801) }]
    })
    expect(overLod2.ok).toBe(false)

    const outOfEnvelope = compileObjectPackage({
      ...base,
      lods: [{ lod: 0, ...buildCubeGeometry(2.5) }]
    })
    expect(outOfEnvelope.ok).toBe(false)
    if (!outOfEnvelope.ok) expect(outOfEnvelope.reasons.join(' ')).toMatch(/envelope/)

    const dupMlodGroups = compileObjectPackage({
      ...base,
      donor: {
        ...MEASURED_TEST_DONOR,
        rcol: {
          ...MEASURED_TEST_DONOR.rcol,
          groups: { ...MEASURED_TEST_DONOR.rcol.groups, mlodByLod: [0, 0, 1] }
        }
      }
    })
    expect(dupMlodGroups.ok).toBe(false)
    if (!dupMlodGroups.ok) expect(dupMlodGroups.reasons.join(' ')).toMatch(/mlodByLod|group/i)

    const nonAscii = compileObjectPackage({
      ...base,
      projectId: 'café-cube'
    })
    expect(nonAscii.ok).toBe(false)
  })
})

describe('a lamp carries its own light (LITE)', () => {
  const LIGHT: LiteLight = {
    type: 5,
    position: [0, 0.25, 0],
    color: [1, 0.75, 0.5],
    intensity: 100,
    falloff: [0.125, 4, 0.25],
    mode: 0,
    tint: [1, 1, 1, 1],
    shape: [0, 1, 0, 40, 1, 55, 0.375, 0.375, 0.25, 0],
    flags: 0
  }
  const lampInput = () => {
    const base = createGoldenCubeInput()
    return { ...base, allowPlaceholderDonor: true, donor: { ...base.donor, light: { version: 8, referenceTop: 0.5, lights: [LIGHT] } } }
  }

  it('emits one LITE at group 0 and the MODL instance, with the light scaled to the object’s top', () => {
    const input = lampInput()
    const compiled = compileObjectPackage(input)
    if (!compiled.ok) throw new Error(compiled.reasons.join('; '))
    const decoded = decodePackage(compiled.bytes)
    expect(decoded.resources.filter((r) => r.decoded.kind === 'error')).toEqual([])
    const lites = decoded.resources.filter((r) => r.entry.type === RESOURCE_TYPES.LITE)
    const modl = decoded.resources.find((r) => r.entry.type === RESOURCE_TYPES.MODL)!
    expect(lites).toHaveLength(1)
    expect(lites[0]!.entry.group).toBe(0)
    expect(lites[0]!.entry.instance).toBe(modl.entry.instance)
    const lite = lites[0]!.decoded
    if (lite.kind !== 'LITE') throw new Error('expected a decoded LITE')
    expect(lite.value.recordCount).toBe(0)
    expect(lite.value.lights).toHaveLength(1)
    const top = compiled.stats.bounds.max[1]
    expect(lite.value.lights[0]!.position[1]).toBeCloseTo((0.25 * top) / 0.5, 5)
    expect(lite.value.lights[0]!.color).toEqual([...LIGHT.color])
    const plain = compileObjectPackage({ ...createGoldenCubeInput(), allowPlaceholderDonor: true })
    if (!plain.ok) throw new Error(plain.reasons.join('; '))
    expect(compiled.stats.resourceCount).toBe(plain.stats.resourceCount + 1)
  })

  it('emits no LITE for an object whose donor has no light', () => {
    const compiled = compileObjectPackage({ ...createGoldenCubeInput(), allowPlaceholderDonor: true })
    if (!compiled.ok) throw new Error(compiled.reasons.join('; '))
    expect(compiled.resources.some((r) => r.type === RESOURCE_TYPES.LITE)).toBe(false)
  })

  it('refuses a lamp whose light cannot be written', () => {
    const input = lampInput()
    const refused = compileObjectPackage({ ...input, donor: { ...input.donor, light: { ...input.donor.light, lights: [] } } })
    expect(refused.ok).toBe(false)
  })
})

// Live Sims 4 1.129.39.1030 measurements (ClientDeltaBuild0): OBJD and COBJ at group 0 with a bit-63 instance do not
// resolve, a mesh with no scaleOffset MATD draws nothing, and a material with no UVScales draws one flat color.
describe('live 1.129 render fixes: compileObjectPackage', () => {
  it('writes OBJD and COBJ in group 0 with bit-62 catalog instances, and every MLOD with a scaleOffset MATD and UVScales', () => {
    const compiled = compileObjectPackage(createGoldenCubeInput({ donor: MEASURED_TEST_DONOR }))
    expect(compiled.ok, compiled.ok ? '' : compiled.reasons.join('\n')).toBe(true)
    if (!compiled.ok) return
    const decoded = decodePackage(compiled.bytes)
    for (const type of [RESOURCE_TYPES.OBJD, RESOURCE_TYPES.COBJ]) {
      const entries = decoded.resources.filter((r) => r.entry.type === type)
      expect(entries).toHaveLength(1)
      // Live 1.129 swatch test: group 0, bit 63 clear and bit 62 set (studio3dCatalogInstance).
      expect(entries[0]!.entry.group).toBe(0)
      const instance = entries[0]!.entry.instance
      expect(instance >= 0x4000000000000000n && instance <= 0x7fffffffffffffffn).toBe(true)
    }
    // Everything else keeps bit 63 set.
    for (const r of decoded.resources) {
      if (r.entry.type === RESOURCE_TYPES.OBJD || r.entry.type === RESOURCE_TYPES.COBJ) continue
      if (r.entry.type === RESOURCE_TYPES.STBL) continue
      expect(r.entry.instance >= 0x8000000000000000n).toBe(true)
    }
    let mlods = 0
    for (const res of decoded.resources) {
      if (res.decoded.kind !== 'MLOD') continue
      mlods += 1
      const mesh = res.decoded.value.lod.meshes[0]!
      expect(liveRenderProblems(mesh)).toEqual([])
      expect(mesh.scaleOffset?.matdChunkIndex).toBe(5)
    }
    expect(mlods).toBe(3)
  })

  it('names each live render problem on a mesh that lacks it', () => {
    const geom = buildCubeGeometry(0.5)
    const rcol = MEASURED_TEST_DONOR.rcol
    const bytes = encodeMlodResource({
      mlodKey: { type: RESOURCE_TYPES.MLOD, group: 0, instance: 0x800000000000bbbbn },
      meshNameHash: 1,
      materialNameHash: 2,
      mesh: { lod: 0, ...geom },
      bounds: computeMeshBounds(geom.positions),
      diffuseKey: { type: RESOURCE_TYPES.DST, group: 0, instance: 0x800000000000aaaan },
      rcol
    })
    const mesh = resolveMlod(decodeRcol(bytes), 0).meshes[0]!
    expect(liveRenderProblems(mesh)).toEqual([])

    expect(liveRenderProblems({ ...mesh, scaleOffset: null }).join('\n')).toMatch(/scaleOffset/)
    const so = mesh.scaleOffset!
    const noPosScale = { ...so, matd: { ...so.matd, parameters: so.matd.parameters.filter((p) => p.fieldHash !== MATD_PARAM_HASHES.PosScale) } }
    expect(liveRenderProblems({ ...mesh, scaleOffset: noPosScale }).join('\n')).toMatch(/PosScale/)

    const mat = mesh.material!
    const noUvScales = { ...mat, matd: { ...mat.matd, parameters: mat.matd.parameters.filter((p) => p.fieldHash !== MATD_PARAM_HASHES.UVScales) } }
    expect(liveRenderProblems({ ...mesh, material: noUvScales }).join('\n')).toMatch(/UVScales/)
    const noDiffuse = { ...mat, matd: { ...mat.matd, parameters: mat.matd.parameters.filter((p) => p.fieldHash !== MATD_PARAM_HASHES.Diffuse) } }
    expect(liveRenderProblems({ ...mesh, material: noDiffuse }).join('\n')).toMatch(/Diffuse/)
    const noSpecular = { ...mat, matd: { ...mat.matd, parameters: mat.matd.parameters.filter((p) => p.fieldHash !== MATD_PARAM_HASHES.Specular) } }
    expect(liveRenderProblems({ ...mesh, material: noSpecular }).join('\n')).toMatch(/Specular/)
    const noShininess = { ...mat, matd: { ...mat.matd, parameters: mat.matd.parameters.filter((p) => p.fieldHash !== MATD_PARAM_HASHES.Shininess) } }
    expect(liveRenderProblems({ ...mesh, material: noShininess }).join('\n')).toMatch(/Shininess/)
    const zeroUnknown2 = { ...mat, matd: { ...mat.matd, unknown2: 0 } }
    expect(liveRenderProblems({ ...mesh, material: zeroUnknown2 }).join('\n')).toMatch(/unknown2/)
  })
})

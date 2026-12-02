// @vitest-environment node
import { describe, expect, it } from 'vitest'
import { decodePackage, type DecodedPackage, type ResolvedMesh } from '../../src/main/studio3d/package/decode.ts'
import {
  compileObjectPackage,
  createGoldenCubeInput,
  MESH_FLAGS,
  parseDonorProfileJson,
  VRTF_FORMAT
} from '../../src/main/studio3d/package/index.ts'
import { measureDecodedPackage, measureDonorPackage } from './measure-donor.ts'

const SHADOW_SHADER = 0x0badf00d

function goldenCube(): DecodedPackage {
  const compiled = compileObjectPackage({ ...createGoldenCubeInput(), allowPlaceholderDonor: true })
  if (!compiled.ok) throw new Error('golden cube did not compile')
  return decodePackage(compiled.bytes)
}

/**
 * Reshapes the golden cube's LOD0 the way real EA objects (ClientFullBuild object_sculpture) are laid out:
 * meshes[0] is a 2-triangle drop-shadow quad, meshes[1] is the main mesh in packed VRTF v2
 * (Short4 position, UByte4N normal, Short2 UV). Synthetic: built from the measured layout, not EA bytes.
 */
function eaLayout(options: { shadowFlag: boolean }): DecodedPackage {
  const decoded = goldenCube()
  const mlod = decoded.resources.find((r) => r.decoded.kind === 'MLOD')!
  if (mlod.decoded.kind !== 'MLOD') throw new Error('no MLOD')
  const main = mlod.decoded.value.lod.meshes[0]!
  const shadow: ResolvedMesh = {
    ...main,
    meshIndex: 0,
    meshFlags: options.shadowFlag ? MESH_FLAGS.DropShadow : 0,
    vertexCount: 4,
    primitiveCount: 2,
    material: main.material ? { ...main.material, shaderHash: SHADOW_SHADER } : null,
    vrtf: {
      ...main.vrtf!,
      version: 2,
      stride: options.shadowFlag ? 8 : 20,
      elements: options.shadowFlag
        ? [{ usage: 0, usageIndex: 0, format: VRTF_FORMAT.Short4_DropShadow, offset: 0, measuredWidth: 8, formatWidth: 8 }]
        : [
            { usage: 0, usageIndex: 0, format: VRTF_FORMAT.Float3, offset: 0, measuredWidth: 12, formatWidth: 12 },
            { usage: 2, usageIndex: 0, format: VRTF_FORMAT.Float2, offset: 12, measuredWidth: 8, formatWidth: 8 }
          ]
    }
  }
  const packedMain: ResolvedMesh = {
    ...main,
    meshIndex: 1,
    meshFlags: MESH_FLAGS.Pickable | MESH_FLAGS.ShadowCaster,
    vertexCount: 812,
    primitiveCount: 1204,
    vrtf: {
      ...main.vrtf!,
      version: 2,
      stride: 16,
      elements: [
        { usage: 0, usageIndex: 0, format: VRTF_FORMAT.Short4, offset: 0, measuredWidth: 8, formatWidth: 8 },
        { usage: 1, usageIndex: 0, format: VRTF_FORMAT.UByte4N, offset: 8, measuredWidth: 4, formatWidth: 4 },
        { usage: 2, usageIndex: 0, format: VRTF_FORMAT.Short2, offset: 12, measuredWidth: 4, formatWidth: 4 }
      ]
    }
  }
  mlod.decoded.value.lod.meshes = [shadow, packedMain]
  return decoded
}

describe('scripts/studio3d/measure-donor', () => {
  it('measures structural numbers from a compiled package with zero raw byte buffers and feeds parseDonorProfileJson', () => {
    const compiled = compileObjectPackage({ ...createGoldenCubeInput(), allowPlaceholderDonor: true })
    expect(compiled.ok).toBe(true)
    if (!compiled.ok) return

    const report = measureDonorPackage(compiled.bytes)
    expect(report.errors).toEqual([])
    expect(report.entryCount).toBe(8)
    expect(report.objds.length).toBe(1)
    expect(report.cobjs.length).toBe(1)
    expect(report.modls.length).toBe(1)
    expect(report.mlods.length).toBe(3)
    expect(report.textures.length).toBe(1)

    // Verify VRTF offset-gap widths are measured accurately (Pos Float3@0, Normal UByte4N@12, UV Float2@16)
    const lod0 = report.mlods[0]!
    expect(lod0.meshes[0]!.vrtf?.stride).toBe(24)
    expect(lod0.meshes[0]!.vrtf?.elements.map((e) => e.measuredWidth)).toEqual([12, 4, 8])

    // Verify JSON serialization succeeds cleanly (no raw BigInts or Uint8Arrays leaked)
    const serialized = JSON.stringify(report)
    expect(serialized.length).toBeGreaterThan(200)
    expect(serialized).not.toContain('Uint8Array')

    // Verify parseDonorProfileJson accepts the real measure-donor JSON output and extracts its measured keys!
    const parsed = parseDonorProfileJson(serialized)
    expect(parsed.isPlaceholder).toBe(false)
    expect(parsed.rigKey.instance).toBe(1n)
    expect(parsed.slotKey.instance).toBe(2n)
    expect(parsed.footprintKey.instance).toBe(3n)
    expect(parsed.envelope.max[1]).toBeCloseTo(0.5, 4)
  })

  it.each([
    ['the DropShadow flag and Short4_DropShadow position', true],
    ['only its 2-triangle quad shape', false]
  ])('measures EA meshes[1], not the drop-shadow quad at meshes[0] found by %s', (_label, shadowFlag) => {
    const report = measureDecodedPackage(eaLayout({ shadowFlag }))
    const lod0 = report.mlods[0]!
    expect(lod0.primaryMeshIndex).toBe(1)
    expect(lod0.meshes.map((m) => m.role)).toEqual(['shadow', 'primary'])
    expect(lod0.meshes[1]!.vertexEncoding).toEqual({ position: 'short4', normal: 'ubyte4', uv: 'short2', packed: true })

    const rcol = report.donorProfile!.rcol!
    expect(rcol.meshFlags).toBe('0x00000050')
    expect(rcol.shaderHash).not.toBe('0x0badf00d')
    expect(rcol.vrtfVersion).toBe(2)
    // Packed EA codes never label the float data the compiler writes.
    expect(rcol).not.toHaveProperty('vrtfFormatCodes')

    const parsed = parseDonorProfileJson(JSON.stringify(report))
    expect(parsed.rcol.meshFlags).toBe(MESH_FLAGS.Pickable | MESH_FLAGS.ShadowCaster)
    expect(parsed.rcol.shaderHash).not.toBe(SHADOW_SHADER)
    expect(parsed.rcol.vrtfFormatCodes).toEqual({
      positionFloat3: VRTF_FORMAT.Float3,
      normalFloat3: VRTF_FORMAT.Float3,
      uvFloat2: VRTF_FORMAT.Float2
    })
  })

  it('keeps float format codes for a float-VRTF primary mesh', () => {
    const decoded = goldenCube()
    const mlodRes = decoded.resources.find((r) => r.decoded.kind === 'MLOD')!
    if (mlodRes.decoded.kind !== 'MLOD') throw new Error('no MLOD')
    const primary = mlodRes.decoded.value.lod.meshes[0]!
    primary.vrtf = {
      ...primary.vrtf!,
      stride: 32,
      elements: [
        { usage: 0, usageIndex: 0, format: VRTF_FORMAT.Float3, offset: 0, measuredWidth: 12, formatWidth: 12 },
        { usage: 1, usageIndex: 0, format: VRTF_FORMAT.Float3, offset: 12, measuredWidth: 12, formatWidth: 12 },
        { usage: 2, usageIndex: 0, format: VRTF_FORMAT.Float2, offset: 24, measuredWidth: 8, formatWidth: 8 }
      ]
    }
    primary.vertices = { ...primary.vertices!, normalEncoding: 'float3' }
    const report = measureDecodedPackage(decoded)
    expect(report.mlods[0]!.primaryMeshIndex).toBe(0)
    expect(report.mlods[0]!.meshes[0]!.vertexEncoding).toEqual({ position: 'float3', normal: 'float3', uv: 'float2', packed: false })
    expect(report.donorProfile!.rcol!.vrtfFormatCodes).toEqual({
      positionFloat3: VRTF_FORMAT.Float3,
      normalFloat3: VRTF_FORMAT.Float3,
      uvFloat2: VRTF_FORMAT.Float2
    })
  })

  function lod0Meshes(decoded: DecodedPackage): ResolvedMesh[] {
    const mlod = decoded.resources.find((r) => r.decoded.kind === 'MLOD')!
    if (mlod.decoded.kind !== 'MLOD') throw new Error('no MLOD')
    return mlod.decoded.value.lod.meshes
  }

  it.each([
    ['the DropShadow flag', { meshFlags: MESH_FLAGS.DropShadow }],
    ['the Short4_DropShadow position format', { format: VRTF_FORMAT.Short4_DropShadow }]
  ])('treats a large shadow mesh as shadow from %s alone', (_label, mark) => {
    const decoded = eaLayout({ shadowFlag: false })
    const meshes = lod0Meshes(decoded)
    const shadow = meshes[0]!
    // Larger than a quad, so only the named signal can mark it.
    shadow.primitiveCount = 3000
    shadow.vertexCount = 1600
    shadow.meshFlags = 'meshFlags' in mark ? mark.meshFlags : 0
    if ('format' in mark) {
      shadow.vrtf = {
        ...shadow.vrtf!,
        stride: 8,
        elements: [{ usage: 0, usageIndex: 0, format: mark.format, offset: 0, measuredWidth: 8, formatWidth: 8 }]
      }
    }
    const report = measureDecodedPackage(decoded)
    expect(report.mlods[0]!.primaryMeshIndex).toBe(1)
    expect(report.mlods[0]!.meshes.map((m) => m.role)).toEqual(['shadow', 'primary'])
  })

  // EA's shadow LODs in ClientDeltaBuild0 (v070-spikes.md §1.3 item 4): meshFlags 0x1810, no VRTF, and VBUF/IBUF
  // refs onto shadow buffer chunks, so the decoder has no vertex format for them. Synthetic, from the measured numbers.
  it('never labels a shadow-LOD mesh (meshFlags 0x1810, no VRTF) as primary, however big it is', () => {
    const decoded = eaLayout({ shadowFlag: false })
    const meshes = lod0Meshes(decoded)
    const shadowLod: ResolvedMesh = { ...meshes[1]!, meshIndex: 0, meshFlags: 0x1810, primitiveCount: 5000, vertexCount: 4000, vrtf: null }
    meshes.splice(0, 2, shadowLod)
    const shadowOnly = measureDecodedPackage(decoded)
    expect(shadowOnly.mlods[0]!.primaryMeshIndex).toBeNull()
    expect(shadowOnly.mlods[0]!.meshes.map((m) => m.role)).toEqual(['shadow'])

    const mixed = eaLayout({ shadowFlag: false })
    const mixedMeshes = lod0Meshes(mixed)
    mixedMeshes[0] = { ...mixedMeshes[1]!, meshIndex: 0, meshFlags: 0x1810, primitiveCount: 5000, vertexCount: 4000, vrtf: null }
    const report = measureDecodedPackage(mixed)
    expect(report.mlods[0]!.primaryMeshIndex).toBe(1)
    expect(report.mlods[0]!.meshes.map((m) => m.role)).toEqual(['shadow', 'primary'])
  })

  it('keeps a mesh whose VRTF ref failed to resolve as a (broken) primary, not shadow', () => {
    const decoded = goldenCube()
    const meshes = lod0Meshes(decoded)
    meshes[0] = { ...meshes[0]!, vrtf: null, problems: ['vertexFormat ref 0x10000004 does not land on a VRTF chunk'] }
    expect(measureDecodedPackage(decoded).mlods[0]!.primaryMeshIndex).toBe(0)

    const thrown = goldenCube()
    lod0Meshes(thrown)[0] = { ...lod0Meshes(thrown)[0]!, vrtf: null, problems: ['VRTF: truncated'] }
    expect(measureDecodedPackage(thrown).mlods[0]!.primaryMeshIndex).toBe(0)
  })

  it('keeps a 2-triangle object mesh (a rug) as primary beside a larger shadow-LOD mesh', () => {
    const decoded = goldenCube()
    const meshes = lod0Meshes(decoded)
    const rug: ResolvedMesh = { ...meshes[0]!, meshIndex: 1, vertexCount: 4, primitiveCount: 2 }
    const shadowLod: ResolvedMesh = { ...meshes[0]!, meshIndex: 0, meshFlags: 0x1810, primitiveCount: 400, vertexCount: 300, vrtf: null, problems: [] }
    meshes.splice(0, meshes.length, shadowLod, rug)
    const report = measureDecodedPackage(decoded)
    expect(report.mlods[0]!.primaryMeshIndex).toBe(1)
    expect(report.mlods[0]!.meshes.map((m) => m.role)).toEqual(['shadow', 'primary'])
  })

  it('reports no primary mesh for a shadow-only MLOD and takes no mesh fields from it', () => {
    const decoded = eaLayout({ shadowFlag: true })
    const meshes = lod0Meshes(decoded)
    meshes.splice(1, 1)
    const report = measureDecodedPackage(decoded)
    expect(report.mlods[0]!.primaryMeshIndex).toBeNull()
    expect(report.mlods[0]!.meshes.map((m) => m.role)).toEqual(['shadow'])
    expect(report.donorProfile!.rcol).not.toHaveProperty('meshFlags')
    expect(report.donorProfile!.rcol).not.toHaveProperty('shaderHash')
  })

  it('reads UV channel 0, not a later UV channel listed first', () => {
    const decoded = goldenCube()
    const main = lod0Meshes(decoded)[0]!
    main.vrtf = {
      ...main.vrtf!,
      stride: 40,
      elements: [
        { usage: 0, usageIndex: 0, format: VRTF_FORMAT.Float3, offset: 0, measuredWidth: 12, formatWidth: 12 },
        { usage: 1, usageIndex: 0, format: VRTF_FORMAT.Float3, offset: 12, measuredWidth: 12, formatWidth: 12 },
        { usage: 2, usageIndex: 1, format: VRTF_FORMAT.Float2, offset: 24, measuredWidth: 8, formatWidth: 8 },
        { usage: 2, usageIndex: 0, format: VRTF_FORMAT.Short2, offset: 32, measuredWidth: 8, formatWidth: 4 }
      ]
    }
    main.vrtf.elements[3]!.measuredWidth = 4
    main.vrtf.stride = 36
    const report = measureDecodedPackage(decoded)
    expect(report.mlods[0]!.meshes[0]!.vertexEncoding.uv).toBe('short2')
    expect(report.donorProfile!.rcol).not.toHaveProperty('vrtfFormatCodes')
  })
})

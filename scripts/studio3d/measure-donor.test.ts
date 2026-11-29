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

    // Verify VRTF offset-gap widths are measured accurately
    const lod0 = report.mlods[0]!
    expect(lod0.meshes[0]!.vrtf?.stride).toBe(32)
    expect(lod0.meshes[0]!.vrtf?.elements.map((e) => e.measuredWidth)).toEqual([12, 12, 8])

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
    const report = measureDecodedPackage(goldenCube())
    expect(report.mlods[0]!.primaryMeshIndex).toBe(0)
    expect(report.mlods[0]!.meshes[0]!.vertexEncoding).toEqual({ position: 'float3', normal: 'float3', uv: 'float2', packed: false })
    expect(report.donorProfile!.rcol!.vrtfFormatCodes).toEqual({
      positionFloat3: VRTF_FORMAT.Float3,
      normalFloat3: VRTF_FORMAT.Float3,
      uvFloat2: VRTF_FORMAT.Float2
    })
  })
})

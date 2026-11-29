// @vitest-environment node
import { describe, expect, it } from 'vitest'
import {
  compileObjectPackage,
  createGoldenCubeInput,
  parseDonorProfileJson
} from '../../src/main/studio3d/package/index.ts'
import { measureDonorPackage } from './measure-donor.ts'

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
})

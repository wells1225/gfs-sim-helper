// @vitest-environment node
import { describe, expect, it } from 'vitest'
import { compileObjectPackage, decodePackage, isBoundsWithinEnvelope, RESOURCE_TYPES } from '../package/index.ts'
import {
  averageArgb,
  buildPictureGeometry,
  fitTexture,
  isInstallable,
  PICTURE_TEMPLATES,
  pictureCompileInput,
  shippedDonorFor,
  type PictureArchetype
} from './templates.ts'

function solid(width: number, height: number, rgb: [number, number, number]) {
  const rgba = new Uint8Array(width * height * 4)
  for (let i = 0; i < width * height; i += 1) rgba.set([...rgb, 255], i * 4)
  return { width, height, rgba }
}

function triangleNormal(positions: Float32Array, a: number, b: number, c: number): number[] {
  const p = (k: number) => [positions[k * 3]!, positions[k * 3 + 1]!, positions[k * 3 + 2]!]
  const [pa, pb, pc] = [p(a), p(b), p(c)]
  const ab = pb.map((v, i) => v - pa[i]!)
  const ac = pc.map((v, i) => v - pa[i]!)
  return [ab[1]! * ac[2]! - ab[2]! * ac[1]!, ab[2]! * ac[0]! - ab[0]! * ac[2]!, ab[0]! * ac[1]! - ab[1]! * ac[0]!]
}

describe('picture geometry', () => {
  it.each<PictureArchetype>(['wall-painting', 'rug'])('%s is a closed 12-triangle box wound outward, inside its envelope', (archetype) => {
    const g = buildPictureGeometry(archetype, { width: 1600, height: 900 })
    expect(g.positions.length).toBe(24 * 3)
    expect(g.indices.length).toBe(36)
    for (let t = 0; t < 12; t += 1) {
      const [a, b, c] = [g.indices[t * 3]!, g.indices[t * 3 + 1]!, g.indices[t * 3 + 2]!]
      const n = triangleNormal(g.positions, a, b, c)
      const stated = [g.normals[a * 3]!, g.normals[a * 3 + 1]!, g.normals[a * 3 + 2]!]
      expect(n[0]! * stated[0]! + n[1]! * stated[1]! + n[2]! * stated[2]!).toBeGreaterThan(0)
    }
    for (const value of g.uvs) {
      expect(value).toBeGreaterThanOrEqual(0)
      expect(value).toBeLessThanOrEqual(1)
    }
    expect(isBoundsWithinEnvelope(g.bounds, PICTURE_TEMPLATES[archetype].donor.envelope)).toBe(true)
  })

  it('keeps her picture shape: a wide painting is 0.8 m wide, a tall one 0.8 m tall', () => {
    const wide = buildPictureGeometry('wall-painting', { width: 1600, height: 800 })
    expect(wide.bounds.max[0] - wide.bounds.min[0]).toBeCloseTo(0.8, 5)
    expect(wide.bounds.max[1] - wide.bounds.min[1]).toBeCloseTo(0.4, 5)
    expect(wide.bounds.max[2] - wide.bounds.min[2]).toBeCloseTo(0.03, 5)
    const tall = buildPictureGeometry('wall-painting', { width: 500, height: 1000 })
    expect(tall.bounds.max[1] - tall.bounds.min[1]).toBeCloseTo(0.8, 5)
    expect(tall.bounds.max[0] - tall.bounds.min[0]).toBeCloseTo(0.4, 5)
  })

  it('lays a rug flat on the floor', () => {
    const rug = buildPictureGeometry('rug', { width: 2, height: 1 })
    expect(rug.bounds.min[1]).toBe(0)
    expect(rug.bounds.max[1]).toBeCloseTo(0.01, 5)
    expect(rug.bounds.max[0] - rug.bounds.min[0]).toBeCloseTo(2, 5)
    expect(rug.bounds.max[2] - rug.bounds.min[2]).toBeCloseTo(1, 5)
  })
})

describe('texture fitting', () => {
  it('resamples to power-of-two sides between 4 and 1024, fully opaque', () => {
    const fitted = fitTexture(solid(1000, 300, [10, 200, 30]))
    expect([fitted.width, fitted.height]).toEqual([1024, 256])
    expect(fitted.rgba.slice(0, 4)).toEqual(new Uint8Array([10, 200, 30, 255]))
    expect(fitTexture(solid(1, 1, [0, 0, 0]))).toMatchObject({ width: 4, height: 4 })
  })

  it('averages the swatch chip color', () => {
    expect(averageArgb(solid(4, 4, [0x12, 0x34, 0x56]))).toBe(0xff123456)
  })
})

describe('donors', () => {
  it('ships both archetypes as placeholders until their donors are measured, so neither installs', () => {
    expect(isInstallable(shippedDonorFor('wall-painting'))).toBe(false)
    expect(isInstallable(shippedDonorFor('rug'))).toBe(false)
  })

  it('carries the format versions measured on 1.129.39.1030', () => {
    for (const archetype of ['wall-painting', 'rug'] as const) {
      const { cobj, rcol, gameVersion } = shippedDonorFor(archetype)
      expect(gameVersion).toBe('1.129.39.1030')
      expect([cobj.version, cobj.commonBlockVersion, cobj.auralPropertiesVersion]).toEqual([0x18, 9, 2])
      expect([rcol.modlVersion, rcol.mlodVersion, rcol.ibufVersion, rcol.matdVersion, rcol.matdTag]).toEqual([0x300, 0x205, 2, 0x103, 'MTRL'])
    }
  })

  it('refuses to compile with a placeholder donor', () => {
    const input = pictureCompileInput({
      projectId: 's3-20261129-120000-abcd',
      title: 'Beach Day',
      archetype: 'wall-painting',
      aspect: { width: 4, height: 3 },
      texture: fitTexture(solid(64, 48, [200, 100, 50])),
      donor: shippedDonorFor('wall-painting')
    })
    const result = compileObjectPackage(input)
    expect(result.ok).toBe(false)
  })

  it.each<PictureArchetype>(['wall-painting', 'rug'])('%s compiles (placeholder allowed in tests) and decodes back to the same mesh', (archetype) => {
    const input = pictureCompileInput({
      projectId: 's3-20261129-120000-abcd',
      title: 'Beach Day',
      archetype,
      aspect: { width: 4, height: 3 },
      texture: fitTexture(solid(64, 48, [200, 100, 50])),
      donor: shippedDonorFor(archetype)
    })
    const result = compileObjectPackage({ ...input, allowPlaceholderDonor: true })
    if (!result.ok) throw new Error(result.reasons.join('; '))
    const decoded = decodePackage(result.bytes)
    expect(decoded.resources.filter((r) => r.decoded.kind === 'error')).toEqual([])
    const types = decoded.resources.map((r) => r.entry.type)
    expect(types).toContain(RESOURCE_TYPES.OBJD)
    expect(types).toContain(RESOURCE_TYPES.MODL)
    expect(result.stats.lods.map((l) => l.triangles)).toEqual([12, 12, 12])
    expect(result.stats.lods[0]!.vertices).toBe(24)
    const lod0 = decoded.resources.find((r) => r.decoded.kind === 'MLOD' && r.entry.group === input.donor.rcol.groups.mlodByLod[0])
    if (lod0?.decoded.kind !== 'MLOD') throw new Error('no LOD0 MLOD')
    const mesh = lod0.decoded.value.lod.meshes[0]!
    expect(mesh.problems).toEqual([])
    const built = input.lods[0]!
    expect(Array.from(mesh.positions!)).toEqual(Array.from(built.positions))
    expect(Array.from(mesh.uvs!).map((v) => Math.round(v * 1000) / 1000)).toEqual(Array.from(built.uvs).map((v) => Math.round(v * 1000) / 1000))
    expect(Array.from(mesh.indices!)).toEqual(Array.from(built.indices))
  })
})

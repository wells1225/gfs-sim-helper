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

  it('keeps her picture shape: a wide painting is 1.2 m wide, a tall one 1.2 m tall, both within the measured donor', () => {
    const wide = buildPictureGeometry('wall-painting', { width: 1600, height: 800 })
    expect(wide.bounds.max[0] - wide.bounds.min[0]).toBeCloseTo(1.2, 5)
    expect(wide.bounds.max[1] - wide.bounds.min[1]).toBeCloseTo(0.6, 5)
    expect(wide.bounds.max[2] - wide.bounds.min[2]).toBeCloseTo(0.03, 5)
    expect((wide.bounds.max[1] + wide.bounds.min[1]) / 2).toBeCloseTo(0.75, 5)
    const tall = buildPictureGeometry('wall-painting', { width: 500, height: 1000 })
    expect(tall.bounds.max[1] - tall.bounds.min[1]).toBeCloseTo(1.2, 5)
    expect(tall.bounds.max[0] - tall.bounds.min[0]).toBeCloseTo(0.6, 5)
    expect(isBoundsWithinEnvelope(tall.bounds, PICTURE_TEMPLATES['wall-painting'].donor.envelope)).toBe(true)
  })

  it('lays a rug flat on the floor, inside the measured 1.85 m donor rug', () => {
    const rug = buildPictureGeometry('rug', { width: 2, height: 1 })
    expect(rug.bounds.min[1]).toBe(0)
    expect(rug.bounds.max[1]).toBeCloseTo(0.005, 5)
    expect(rug.bounds.max[0] - rug.bounds.min[0]).toBeCloseTo(1.8, 5)
    expect(rug.bounds.max[2] - rug.bounds.min[2]).toBeCloseTo(0.9, 5)
    const square = buildPictureGeometry('rug', { width: 1, height: 1 })
    expect(isBoundsWithinEnvelope(square.bounds, PICTURE_TEMPLATES.rug.donor.envelope)).toBe(true)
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
  it('ships both archetypes as measured, live-checked donors, so both install; a placeholder never does', () => {
    expect(isInstallable(shippedDonorFor('wall-painting'))).toBe(true)
    expect(isInstallable(shippedDonorFor('rug'))).toBe(true)
    expect(isInstallable({ ...shippedDonorFor('rug'), isPlaceholder: true })).toBe(false)
  })

  it('carries the format versions measured on 1.128.90.1030 (live ClientDeltaBuild0)', () => {
    for (const archetype of ['wall-painting', 'rug'] as const) {
      const { cobj, rcol, gameVersion } = shippedDonorFor(archetype)
      expect(gameVersion).toBe('1.128.90.1030')
      expect([cobj.version, cobj.commonBlockVersion, cobj.auralPropertiesVersion]).toEqual([0x1a, 11, 5])
      expect([rcol.modlVersion, rcol.mlodVersion, rcol.ibufVersion, rcol.matdVersion, rcol.matdTag]).toEqual([0x300, 0x205, 2, 0x103, 'MTRL'])
    }
  })

  it('uses the measured base-game donors (donors-1128.ts) for keys, tuning, shader and envelope', () => {
    const painting = shippedDonorFor('wall-painting')
    expect(painting.tuningName).toBe('object_painting')
    expect(painting.tuningId).toBe(0x3a69n)
    expect(painting.rigKey).toEqual({ type: 0x8eaf13de, group: 0, instance: 0xde6f093068c5c614n })
    expect(painting.slotKey).toEqual({ type: 0, group: 0, instance: 0n })
    expect(painting.footprintKey).toEqual({ type: 0xd382bf57, group: 0, instance: 0xde6f093068c5c614n })
    expect(painting.rcol.shaderHash).toBe(0xb9105a6d)
    expect(painting.rcol.meshFlags).toBe(0x1850)
    expect([painting.cobj.placementFlagsHigh, painting.cobj.placementFlagsLow]).toEqual([0x4000, 6])
    expect(painting.cobj.tags).toHaveLength(19)
    expect(painting.components).toHaveLength(7)
    expect(painting.envelope).toEqual({ min: [-0.7143, -0.1585, 0], max: [0.7143, 1.6556, 0.0681] })
    const rug = shippedDonorFor('rug')
    expect(rug.tuningName).toBe('object_rug')
    expect(rug.tuningId).toBe(0x3a6en)
    expect(rug.slotKey).toEqual({ type: 0xd3044521, group: 0, instance: 0x67980e6e0dc13db6n })
    expect(rug.rcol.shaderHash).toBe(0x2a72b9a1)
    expect(rug.rcol.meshFlags).toBe(0x1840)
    expect(rug.objdUnknown2).toBe(1)
    expect(rug.components).toHaveLength(8)
    expect(rug.envelope).toEqual({ min: [-0.925, 0, -0.925], max: [0.925, 0.006, 0.925] })
  })

  it('refuses to compile with a placeholder donor', () => {
    const input = pictureCompileInput({
      projectId: 's3-20261129-120000-abcd',
      title: 'Beach Day',
      archetype: 'wall-painting',
      aspect: { width: 4, height: 3 },
      texture: fitTexture(solid(64, 48, [200, 100, 50])),
      donor: { ...shippedDonorFor('wall-painting'), isPlaceholder: true }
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

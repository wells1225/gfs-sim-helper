// Test inputs for the pack object compiler: a lamp and a dining chair on the measured 1.128 donors, with small boxes
// fitted inside each donor's envelope and tiny flat textures. Imported only by the tests in this folder.
import { buildCubeGeometry } from '../../studio3d/package/k1-cube.ts'
import { shippedDonorProfile } from '../../studio3d/package/templates/donors-1128.ts'
import type { BoundingBox3D, MeshLodInput, RgbaImage, SwatchCompileInput } from '../../studio3d/package/types.ts'
import type { PackObjectInput } from './compile.ts'

export const PACK_ID = 'tp2-golden'

export function flatImage(rgba: readonly [number, number, number, number], size = 8): RgbaImage {
  const out = new Uint8Array(size * size * 4)
  for (let i = 0; i < size * size; i += 1) out.set(rgba, i * 4)
  return { width: size, height: size, rgba: out }
}

/** A 12-triangle box filling 80% of `envelope` across and 80% of its height from the floor (or its bottom). */
export function boxInside(envelope: BoundingBox3D, lod: 0 | 1 | 2): MeshLodInput {
  const cube = buildCubeGeometry(1) // x, z in [-0.5, 0.5], y in [0, 1]
  const positions = new Float32Array(cube.positions.length)
  const floor = Math.max(envelope.min[1], 0)
  for (let i = 0; i < cube.positions.length; i += 3) {
    for (const axis of [0, 2] as const) {
      const mid = (envelope.min[axis] + envelope.max[axis]) / 2
      positions[i + axis] = mid + cube.positions[i + axis]! * (envelope.max[axis] - envelope.min[axis]) * 0.8
    }
    positions[i + 1] = floor + cube.positions[i + 1]! * (envelope.max[1] - floor) * 0.8
  }
  return { lod, name: `box_lod${lod}`, positions, normals: cube.normals, uvs: cube.uvs, indices: cube.indices }
}

export function swatch(name: string, rgba: readonly [number, number, number, number], extra: Partial<SwatchCompileInput> = {}): SwatchCompileInput {
  const argb = ((rgba[3] << 24) | (rgba[0] << 16) | (rgba[1] << 8) | rgba[2]) >>> 0
  return { name, colorArgb: argb, diffuse: flatImage(rgba), diffuseFormat: 'DST1', ...extra }
}

export function lampInput(overrides: Partial<PackObjectInput> = {}): PackObjectInput {
  const donor = shippedDonorProfile('lamp')
  return {
    packId: PACK_ID,
    objectId: 'lamp',
    category: 'decor',
    isLamp: true,
    title: 'Moon Lamp',
    description: 'A soft lamp for the reading nook.',
    price: 120,
    lods: [boxInside(donor.envelope, 0), boxInside(donor.envelope, 1)],
    swatches: [swatch('ivory', [240, 232, 210, 255])],
    donor,
    ...overrides
  }
}

/** A dining chair with three colors; every color shares one normal map, so it packs 3 diffuse DSTs and 1 normal. */
export function chairInput(overrides: Partial<PackObjectInput> = {}): PackObjectInput {
  const donor = shippedDonorProfile('dining-chair')
  const normal = flatImage([128, 128, 255, 255])
  return {
    packId: PACK_ID,
    objectId: 'chair',
    category: 'seating',
    isLamp: false,
    title: 'Garden Chair',
    description: 'A painted chair for the patio.',
    price: 180,
    lods: [boxInside(donor.envelope, 0), boxInside(donor.envelope, 1), boxInside(donor.envelope, 2)],
    swatches: [
      swatch('sage', [150, 180, 140, 255], { normal }),
      swatch('rose', [220, 160, 170, 255], { normal }),
      swatch('cream', [245, 235, 215, 255], { normal })
    ],
    donor,
    ...overrides
  }
}

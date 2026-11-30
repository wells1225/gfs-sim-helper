// @vitest-environment node
import { describe, expect, it } from 'vitest'
import { buildCubeGeometry } from '../package/k1-cube.ts'
import type { MeshLodInput } from '../package/types.ts'
import { BLENDER_ARCHETYPES } from './archetypes.ts'
import {
  checkContactPlane,
  checkGroundingAndSize,
  checkKeepOutBoxes,
  checkNormalsAndWinding,
  checkSurfaceSlots,
  checkUvBounds,
  measureContactPlaneHeight,
  triangleIntersectsAabb
} from './geometry-checks.ts'

/** Builds a simple axis-aligned box mesh in Y-up coords with outward CCW winding and valid UVs. */
function makeBox(min: [number, number, number], max: [number, number, number]): Omit<MeshLodInput, 'lod'> {
  const [x0, y0, z0] = min
  const [x1, y1, z1] = max
  const faces: {
    normal: [number, number, number]
    corners: [[number, number, number], [number, number, number], [number, number, number], [number, number, number]]
  }[] = [
    { normal: [0, 0, 1], corners: [[x0, y1, z1], [x0, y0, z1], [x1, y0, z1], [x1, y1, z1]] },
    { normal: [0, 0, -1], corners: [[x1, y1, z0], [x1, y0, z0], [x0, y0, z0], [x0, y1, z0]] },
    { normal: [1, 0, 0], corners: [[x1, y1, z1], [x1, y0, z1], [x1, y0, z0], [x1, y1, z0]] },
    { normal: [-1, 0, 0], corners: [[x0, y1, z0], [x0, y0, z0], [x0, y0, z1], [x0, y1, z1]] },
    { normal: [0, 1, 0], corners: [[x0, y1, z0], [x0, y1, z1], [x1, y1, z1], [x1, y1, z0]] },
    { normal: [0, -1, 0], corners: [[x0, y0, z1], [x0, y0, z0], [x1, y0, z0], [x1, y0, z1]] }
  ]
  const uvs2d: [[number, number], [number, number], [number, number], [number, number]] = [
    [0, 0],
    [0, 1],
    [1, 1],
    [1, 0]
  ]
  const positions = new Float32Array(24 * 3)
  const normals = new Float32Array(24 * 3)
  const uvs = new Float32Array(24 * 2)
  const indices = new Uint32Array(12 * 3)
  for (let f = 0; f < 6; f += 1) {
    const face = faces[f]!
    const base = f * 4
    for (let c = 0; c < 4; c += 1) {
      const v = base + c
      positions.set(face.corners[c]!, v * 3)
      normals.set(face.normal, v * 3)
      uvs.set(uvs2d[c]!, v * 2)
    }
    indices.set([base, base + 1, base + 2, base, base + 2, base + 3], f * 6)
  }
  return { positions, normals, uvs, indices }
}

function mergeParts(parts: readonly Omit<MeshLodInput, 'lod'>[]): MeshLodInput {
  const totalPos = parts.reduce((sum, p) => sum + p.positions.length, 0)
  const totalUv = parts.reduce((sum, p) => sum + p.uvs.length, 0)
  const totalIdx = parts.reduce((sum, p) => sum + p.indices.length, 0)
  const positions = new Float32Array(totalPos)
  const normals = new Float32Array(totalPos)
  const uvs = new Float32Array(totalUv)
  const indices = new Uint32Array(totalIdx)
  let pOff = 0
  let uOff = 0
  let iOff = 0
  let vBase = 0
  for (const p of parts) {
    positions.set(p.positions, pOff)
    normals.set(p.normals, pOff)
    uvs.set(p.uvs, uOff)
    for (let i = 0; i < p.indices.length; i += 1) {
      indices[iOff + i] = vBase + p.indices[i]!
    }
    pOff += p.positions.length
    uOff += p.uvs.length
    iOff += p.indices.length
    vBase += p.positions.length / 3
  }
  return { lod: 0, positions, normals, uvs, indices }
}

function buildValidDiningChair(): MeshLodInput {
  // Seat pan top at the measured seat height, 4 legs down to y = 0, backrest behind z = -0.16 (clears the sitting
  // keep-out z in [-0.06, 0.22]).
  const seat = BLENDER_ARCHETYPES['dining-chair'].contactPlane!.targetHeight
  return mergeParts([
    makeBox([-0.22, seat - 0.05, -0.22], [0.22, seat, 0.22]),
    makeBox([-0.22, seat, -0.22], [0.22, 0.92, -0.16]),
    makeBox([-0.21, 0.0, -0.21], [-0.16, seat - 0.05, -0.16]),
    makeBox([0.16, 0.0, -0.21], [0.21, seat - 0.05, -0.16]),
    makeBox([-0.21, 0.0, 0.16], [-0.16, seat - 0.05, 0.21]),
    makeBox([0.16, 0.0, 0.16], [0.21, seat - 0.05, 0.21])
  ])
}

describe('independent TS geometry checks', () => {
  it('validates clean UVs and rejects out-of-range, all-zero, or NaN UVs', () => {
    const cube = buildCubeGeometry(0.4)
    expect(checkUvBounds(cube.uvs, cube.indices, 0)).toBeNull()

    const outOfRange = Float32Array.from(cube.uvs)
    outOfRange[0] = 1.5
    expect(checkUvBounds(outOfRange, cube.indices, 0)?.kind).toBe('invalid')

    const nanUv = Float32Array.from(cube.uvs)
    nanUv[1] = Number.NaN
    expect(checkUvBounds(nanUv, cube.indices, 0)?.kind).toBe('invalid')

    // All-zero UVs (as filled by parseGlb when TEXCOORD_0 is missing) must be rejected.
    const zeroUvs = new Float32Array(cube.uvs.length)
    expect(checkUvBounds(zeroUvs, cube.indices, 0)?.detail).toContain('UV area')
  })

  it('validates outward CCW normals and catches inverted winding, partial flips, inside-out shells, or non-unit normals', () => {
    const cube: MeshLodInput = { lod: 0, ...buildCubeGeometry(0.4) }
    expect(checkNormalsAndWinding(cube)).toBeNull()

    // Flip winding of every triangle while keeping outward normals -> inverted!
    const flippedIdx = Uint32Array.from(cube.indices)
    for (let i = 0; i < flippedIdx.length; i += 3) {
      const tmp = flippedIdx[i + 1]!
      flippedIdx[i + 1] = flippedIdx[i + 2]!
      flippedIdx[i + 2] = tmp
    }
    expect(checkNormalsAndWinding({ ...cube, indices: flippedIdx })?.detail).toContain('inverted')

    // Flip winding of 2 of 6 faces (33% flipped) -> must fail (> 5% cap)!
    const partialFlippedIdx = Uint32Array.from(cube.indices)
    for (let i = 0; i < 12; i += 3) {
      const tmp = partialFlippedIdx[i + 1]!
      partialFlippedIdx[i + 1] = partialFlippedIdx[i + 2]!
      partialFlippedIdx[i + 2] = tmp
    }
    expect(checkNormalsAndWinding({ ...cube, indices: partialFlippedIdx })?.detail).toContain('inverted')

    // Inside-out cube: BOTH winding AND normals negated -> closed signed volume < 0 -> must fail!
    const negatedNorms = Float32Array.from(cube.normals, (n) => -n)
    expect(checkNormalsAndWinding({ ...cube, indices: flippedIdx, normals: negatedNorms })?.detail).toContain('inside-out')

    const badNorm = Float32Array.from(cube.normals)
    badNorm[0] = 0
    badNorm[1] = 0
    badNorm[2] = 0
    expect(checkNormalsAndWinding({ ...cube, normals: badNorm })?.detail).toContain('unit-length')
  })

  it('catches floating meshes and meshes smaller than minimum dimensions', () => {
    expect(
      checkGroundingAndSize({ min: [-0.2, 0, -0.2], max: [0.2, 0.4, 0.2] }, [0.05, 0.05, 0.05], 0.015)
    ).toBeNull()

    const floating = checkGroundingAndSize({ min: [-0.2, 0.12, -0.2], max: [0.2, 0.52, 0.2] }, [0.05, 0.05, 0.05], 0.015)
    expect(floating?.kind).toBe('invalid')

    const tiny = checkGroundingAndSize({ min: [-0.005, 0, -0.005], max: [0.005, 0.01, 0.005] }, [0.05, 0.05, 0.05], 0.015)
    expect(tiny?.kind).toBe('does-not-fit')
    expect(tiny?.reason).toBe('too-small')
  })

  it('accepts a valid dining chair and rejects wrong seat height or keep-out intrusion', () => {
    const spec = BLENDER_ARCHETYPES['dining-chair']
    const chair = buildValidDiningChair()
    const measured = measureContactPlaneHeight(chair, spec.contactPlane!)
    expect(measured).not.toBeNull()
    expect(measured!.height).toBeCloseTo(0.481, 3)
    expect(checkContactPlane(chair, spec.contactPlane!)).toBeNull()
    expect(checkKeepOutBoxes(chair, spec.keepOutBoxes)).toBeNull()

    // Raise seat by 4 cm -> fails tolerance check.
    const highSeatChair = mergeParts([
      makeBox([-0.22, 0.47, -0.22], [0.22, 0.52, 0.22]),
      makeBox([-0.22, 0.52, -0.22], [0.22, 0.95, -0.16])
    ])
    expect(checkContactPlane(highSeatChair, spec.contactPlane!)?.reason).toBe('contact-height-mismatch')

    // Put a solid post directly in the sitting area above the seat -> keep-out catches it!
    const blockedChair = mergeParts([
      chair,
      makeBox([-0.05, 0.481, 0.0], [0.05, 0.85, 0.1])
    ])
    expect(checkKeepOutBoxes(blockedChair, spec.keepOutBoxes)?.reason).toBe('keep-out-intrusion')
  })

  it('SAT triangle-AABB test catches a triangle piercing a keep-out box with zero vertices inside', () => {
    // Large diagonal triangle with vertices well outside [-0.1, 0.1]^3 that slices right through the origin.
    const hit = triangleIntersectsAabb(
      [-1, 0, -1],
      [1, 0, -1],
      [0, 0, 1],
      [-0.1, -0.1, -0.1],
      [0.1, 0.1, 0.1]
    )
    expect(hit).toBe(true)

    const miss = triangleIntersectsAabb(
      [-1, 0.5, -1],
      [1, 0.5, -1],
      [0, 0.5, 1],
      [-0.1, -0.1, -0.1],
      [0.1, 0.1, 0.1]
    )
    expect(miss).toBe(false)
  })

  it('verifies surface slot coverage on side tables and rejects hollow centers', () => {
    const spec = BLENDER_ARCHETYPES['side-table']
    const solidTop = mergeParts([makeBox([-0.3, 0.7, -0.3], [0.3, 0.741, 0.3])])
    expect(checkSurfaceSlots(solidTop, spec.slots)).toBeNull()

    // Only a rim around x in [0.15, 0.3], missing center slot (0, 0.741, 0).
    const hollow = mergeParts([makeBox([0.15, 0.7, -0.3], [0.3, 0.741, 0.3])])
    expect(checkSurfaceSlots(hollow, spec.slots)?.reason).toBe('slot-unsupported')
  })

  it('rejects a 25-degree sloped ramp spanning 0.35 m to 0.55 m as a flat seat', () => {
    const spec = BLENDER_ARCHETYPES['dining-chair']
    // Build a 20-strip ramp from y=0.35 to y=0.55 over z in [-0.22, 0.22] (~24.4 deg slope, 1 cm per strip).
    const strips = 20
    const positions: number[] = []
    const normals: number[] = []
    const uvs: number[] = []
    const indices: number[] = []
    for (let s = 0; s < strips; s += 1) {
      const t0 = s / strips
      const t1 = (s + 1) / strips
      const z0 = -0.22 + 0.44 * t0
      const z1 = -0.22 + 0.44 * t1
      const y0 = 0.35 + 0.2 * t0
      const y1 = 0.35 + 0.2 * t1
      const base = s * 4
      // CCW upward-tilted quad (cross product points +Y/+Z, ny ~ 0.91 >= 0.85, spanning 0.35..0.55 m)
      positions.push(-0.22, y0, z0, 0.22, y0, z0, 0.22, y1, z1, -0.22, y1, z1)
      const ny = 0.44 / Math.hypot(0.44, 0.2)
      const nz = -0.2 / Math.hypot(0.44, 0.2)
      for (let k = 0; k < 4; k += 1) {
        normals.push(0, ny, nz)
        uvs.push(k === 1 || k === 2 ? 1 : 0, k >= 2 ? 1 : 0)
      }
      indices.push(base, base + 2, base + 1, base, base + 3, base + 2)
    }
    const ramp: MeshLodInput = {
      lod: 0,
      positions: Float32Array.from(positions),
      normals: Float32Array.from(normals),
      uvs: Float32Array.from(uvs),
      indices: Uint32Array.from(indices)
    }
    expect(measureContactPlaneHeight(ramp, spec.contactPlane!)).toBeNull()
  })
})

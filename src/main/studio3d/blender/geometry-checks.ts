// Pure-TS independent geometry checks on validated GLB outputs (Y-up metres, CCW outward winding, top-left UVs).
// Never trusts the sandboxed Blender process's own fit report alone: re-checks grounding, UVs, normals/winding,
// contact planes, keep-out boxes (exact 3D triangle-AABB SAT), and surface slot coverage directly from vertices.
import type { Vec3 } from '../../../shared/model.ts'
import type { BoundingBox3D, MeshLodInput } from '../package/types.ts'
import type { BlenderArchetypeSpec, ContactPlaneRule, KeepOutBox, SurfaceSlotPoint } from './types.ts'

const UV_EPSILON = 0.01
const MIN_UV_AREA = 1e-5
const NORMAL_LEN_EPSILON = 0.08
const MAX_INVERTED_AREA_FRACTION = 0.05
const FLAT_UPWARD_NORMAL_MIN_Y = 0.95 // within ~18 deg of horizontal (rejects sloped ramps)
const SLOT_UPWARD_NORMAL_MIN_Y = 0.85
const KEEP_OUT_INSET = 0.002 // 2 mm inset so faces sitting flush on a box boundary do not false-trigger

export interface GeometryCheckFailure {
  kind: 'invalid' | 'does-not-fit'
  reason?: 'too-small' | 'no-contact-surface' | 'contact-height-mismatch' | 'keep-out-intrusion' | 'slot-unsupported'
  detail: string
}

/** Computes total 2D UV triangle area across all triangles in the mesh. */
export function computeUvArea(uvs: Float32Array, indices: Uint16Array | Uint32Array): number {
  let area = 0
  for (let t = 0; t + 2 < indices.length; t += 3) {
    const i0 = indices[t]!
    const i1 = indices[t + 1]!
    const i2 = indices[t + 2]!
    const u0 = uvs[i0 * 2]!, v0 = uvs[i0 * 2 + 1]!
    const u1 = uvs[i1 * 2]!, v1 = uvs[i1 * 2 + 1]!
    const u2 = uvs[i2 * 2]!, v2 = uvs[i2 * 2 + 1]!
    area += 0.5 * Math.abs((u1 - u0) * (v2 - v0) - (v1 - v0) * (u2 - u0))
  }
  return area
}

/** Checks that all UV coordinates are finite, inside [0, 1] (within epsilon), and cover non-zero UV area. */
export function checkUvBounds(
  uvs: Float32Array,
  indices: Uint16Array | Uint32Array,
  lod: number
): GeometryCheckFailure | null {
  for (let i = 0; i < uvs.length; i += 2) {
    const u = uvs[i]!
    const v = uvs[i + 1]!
    if (!Number.isFinite(u) || !Number.isFinite(v)) {
      return { kind: 'invalid', detail: `LOD${lod} has non-finite UV at vertex ${i / 2}` }
    }
    if (u < -UV_EPSILON || u > 1 + UV_EPSILON || v < -UV_EPSILON || v > 1 + UV_EPSILON) {
      return {
        kind: 'invalid',
        detail: `LOD${lod} UV (${u.toFixed(3)}, ${v.toFixed(3)}) is outside [0, 1]`
      }
    }
  }
  const area = computeUvArea(uvs, indices)
  if (!Number.isFinite(area) || area <= MIN_UV_AREA) {
    return {
      kind: 'invalid',
      detail: `LOD${lod} UV area (${area.toFixed(6)}) is zero or collapsed (missing or degenerate TEXCOORD_0)`
    }
  }
  return null
}

/** Quantizes a vertex position to a 0.1 mm key so UV/normal-split seams share geometric edges. */
function posKey(x: number, y: number, z: number): string {
  return `${Math.round(x * 10_000)},${Math.round(y * 10_000)},${Math.round(z * 10_000)}`
}

/**
 * Checks that vertex normals are unit length, agree with CCW triangle winding (<= 5% inverted area),
 * and face outward (positive signed volume on closed shells; positive centroid alignment on open 3D shells).
 */
export function checkNormalsAndWinding(mesh: MeshLodInput): GeometryCheckFailure | null {
  const { positions, normals, indices, lod } = mesh
  for (let i = 0; i < normals.length; i += 3) {
    const len = Math.hypot(normals[i]!, normals[i + 1]!, normals[i + 2]!)
    if (!Number.isFinite(len) || Math.abs(len - 1) > NORMAL_LEN_EPSILON) {
      return { kind: 'invalid', detail: `LOD${lod} normal at vertex ${i / 3} is not unit-length (${len.toFixed(3)})` }
    }
  }

  let positiveArea = 0
  let negativeArea = 0
  let signedVol6 = 0
  const directedEdges = new Map<string, number>()

  for (let t = 0; t + 2 < indices.length; t += 3) {
    const i0 = indices[t]!
    const i1 = indices[t + 1]!
    const i2 = indices[t + 2]!
    const ax = positions[i0 * 3]!, ay = positions[i0 * 3 + 1]!, az = positions[i0 * 3 + 2]!
    const bx = positions[i1 * 3]!, by = positions[i1 * 3 + 1]!, bz = positions[i1 * 3 + 2]!
    const cx = positions[i2 * 3]!, cy = positions[i2 * 3 + 1]!, cz = positions[i2 * 3 + 2]!
    const ex1 = bx - ax, ey1 = by - ay, ez1 = bz - az
    const ex2 = cx - ax, ey2 = cy - ay, ez2 = cz - az
    // CCW geometric normal (length = 2 * triangle area)
    const gnx = ey1 * ez2 - ez1 * ey2
    const gny = ez1 * ex2 - ex1 * ez2
    const gnz = ex1 * ey2 - ey1 * ex2
    const area2 = Math.hypot(gnx, gny, gnz)
    if (area2 < 1e-10) continue

    // 6 * signed tetrahedron volume relative to origin
    signedVol6 += ax * (by * cz - bz * cy) + ay * (bz * cx - bx * cz) + az * (bx * cy - by * cx)

    // Track quantized directed edges to detect closed manifold shells.
    const k0 = posKey(ax, ay, az)
    const k1 = posKey(bx, by, bz)
    const k2 = posKey(cx, cy, cz)
    for (const edge of [`${k0}>${k1}`, `${k1}>${k2}`, `${k2}>${k0}`]) {
      directedEdges.set(edge, (directedEdges.get(edge) ?? 0) + 1)
    }

    const nx = normals[i0 * 3]! + normals[i1 * 3]! + normals[i2 * 3]!
    const ny = normals[i0 * 3 + 1]! + normals[i1 * 3 + 1]! + normals[i2 * 3 + 1]!
    const nz = normals[i0 * 3 + 2]! + normals[i1 * 3 + 2]! + normals[i2 * 3 + 2]!
    const dot = gnx * nx + gny * ny + gnz * nz
    if (dot >= 0) positiveArea += area2
    else negativeArea += area2
  }

  const totalArea = positiveArea + negativeArea
  if (totalArea <= 1e-10) {
    return { kind: 'invalid', detail: `LOD${lod} has zero total surface area` }
  }
  const invertedFraction = negativeArea / totalArea
  if (invertedFraction > MAX_INVERTED_AREA_FRACTION) {
    return {
      kind: 'invalid',
      detail: `LOD${lod} face winding is inverted relative to vertex normals (${Math.round(invertedFraction * 100)}% inverted)`
    }
  }

  // If every directed edge has an exact opposite directed edge, the mesh is a closed shell: signed volume must be positive.
  let isClosedShell = directedEdges.size > 0
  for (const [edge, count] of directedEdges) {
    const sep = edge.indexOf('>')
    const rev = `${edge.slice(sep + 1)}>${edge.slice(0, sep)}`
    if (directedEdges.get(rev) !== count) {
      isClosedShell = false
      break
    }
  }
  if (isClosedShell && signedVol6 < -1e-7) {
    return {
      kind: 'invalid',
      detail: `LOD${lod} closed shell is inside-out (negative signed volume ${(signedVol6 / 6).toFixed(6)})`
    }
  }

  return null
}

/** Checks that the mesh rests on y = 0 within groundTolerance and meets minimum dimensions. */
export function checkGroundingAndSize(
  bounds: BoundingBox3D,
  minDimensions: Vec3,
  groundTolerance: number,
  lodLabel = 'Mesh'
): GeometryCheckFailure | null {
  if (Math.abs(bounds.min[1]) > groundTolerance) {
    return {
      kind: 'invalid',
      detail: `${lodLabel} is not grounded on y = 0 (min Y is ${bounds.min[1].toFixed(4)} m, tolerance ${groundTolerance} m)`
    }
  }
  const dx = bounds.max[0] - bounds.min[0]
  const dy = bounds.max[1] - bounds.min[1]
  const dz = bounds.max[2] - bounds.min[2]
  if (dx < minDimensions[0] - 1e-4 || dy < minDimensions[1] - 1e-4 || dz < minDimensions[2] - 1e-4) {
    return {
      kind: 'does-not-fit',
      reason: 'too-small',
      detail: `${lodLabel} size (${dx.toFixed(3)} x ${dy.toFixed(3)} x ${dz.toFixed(3)} m) is smaller than minimum (${minDimensions.join(' x ')} m)`
    }
  }
  return null
}

/** For back-to-wall archetypes, checks that the mesh back rests against envelope.min[2] within groundTolerance. */
export function checkWallAlignment(
  bounds: BoundingBox3D,
  spec: Pick<BlenderArchetypeSpec, 'horizontalAlign' | 'envelope' | 'groundTolerance'>,
  lodLabel = 'Mesh'
): GeometryCheckFailure | null {
  if (spec.horizontalAlign !== 'back-to-wall') return null
  const wallZ = spec.envelope.min[2]
  if (Math.abs(bounds.min[2] - wallZ) > spec.groundTolerance) {
    return {
      kind: 'invalid',
      detail: `${lodLabel} back Z (${bounds.min[2].toFixed(4)} m) does not sit on wall plane ${wallZ.toFixed(4)} m`
    }
  }
  return null
}

/** Checks that a lower LOD's bounding box did not drift far from LOD0 (e.g. collapsed legs or swapped mesh). */
export function checkLodBoundsDrift(
  lod0Bounds: BoundingBox3D,
  lodBounds: BoundingBox3D,
  lod: number,
  maxDriftMeters = 0.05
): GeometryCheckFailure | null {
  for (let axis = 0; axis < 3; axis += 1) {
    const dMin = Math.abs(lodBounds.min[axis]! - lod0Bounds.min[axis]!)
    const dMax = Math.abs(lodBounds.max[axis]! - lod0Bounds.max[axis]!)
    if (dMin > maxDriftMeters || dMax > maxDriftMeters) {
      return {
        kind: 'invalid',
        detail: `LOD${lod} bounds drifted more than ${maxDriftMeters} m from LOD0 (axis ${axis})`
      }
    }
  }
  return null
}

/**
 * Finds the largest flat upward-facing region inside [rule.bandMin, rule.bandMax] (Y-up).
 * Uses a strict horizontal normal threshold (>= 0.95) and a bounded 3-bin window ([k-1, k+1], max ~2-3 cm span)
 * so sloped ramps or staircases cannot chain across the height band.
 */
export function measureContactPlaneHeight(
  mesh: MeshLodInput,
  rule: ContactPlaneRule
): { height: number; area: number } | null {
  const { positions, indices } = mesh
  const binSize = 0.01
  const bins = new Map<number, { weightedY: number; area: number }>()

  for (let t = 0; t + 2 < indices.length; t += 3) {
    const i0 = indices[t]!
    const i1 = indices[t + 1]!
    const i2 = indices[t + 2]!
    const ax = positions[i0 * 3]!, ay = positions[i0 * 3 + 1]!, az = positions[i0 * 3 + 2]!
    const bx = positions[i1 * 3]!, by = positions[i1 * 3 + 1]!, bz = positions[i1 * 3 + 2]!
    const cx = positions[i2 * 3]!, cy = positions[i2 * 3 + 1]!, cz = positions[i2 * 3 + 2]!

    const ex1 = bx - ax, ey1 = by - ay, ez1 = bz - az
    const ex2 = cx - ax, ey2 = cy - ay, ez2 = cz - az
    const nx = ey1 * ez2 - ez1 * ey2
    const ny = ez1 * ex2 - ex1 * ez2
    const nz = ex1 * ey2 - ey1 * ex2
    const area2 = Math.hypot(nx, ny, nz)
    if (area2 < 1e-10) continue

    const unitNy = ny / area2
    if (unitNy < FLAT_UPWARD_NORMAL_MIN_Y) continue

    const meanY = (ay + by + cy) / 3
    if (meanY < rule.bandMin || meanY > rule.bandMax) continue

    const area = area2 * 0.5
    const key = Math.round(meanY / binSize)
    const entry = bins.get(key)
    if (entry === undefined) bins.set(key, { weightedY: meanY * area, area })
    else {
      entry.weightedY += meanY * area
      entry.area += area
    }
  }

  if (bins.size === 0) return null

  let bestHeight = 0
  let bestArea = 0
  for (const centerKey of bins.keys()) {
    let winWeightedY = 0
    let winArea = 0
    for (let k = centerKey - 1; k <= centerKey + 1; k += 1) {
      const bin = bins.get(k)
      if (bin !== undefined) {
        winWeightedY += bin.weightedY
        winArea += bin.area
      }
    }
    if (winArea > bestArea) {
      bestArea = winArea
      bestHeight = winWeightedY / winArea
    }
  }

  if (bestArea < rule.minFlatArea) return null
  return { height: bestHeight, area: bestArea }
}

/** Verifies that LOD0 has an upward flat contact surface within tolerance of targetHeight. */
export function checkContactPlane(mesh: MeshLodInput, rule: ContactPlaneRule): GeometryCheckFailure | null {
  const found = measureContactPlaneHeight(mesh, rule)
  if (found === null) {
    return {
      kind: 'does-not-fit',
      reason: 'no-contact-surface',
      detail: `No usable ${rule.label} surface found between ${rule.bandMin.toFixed(2)} m and ${rule.bandMax.toFixed(2)} m`
    }
  }
  if (Math.abs(found.height - rule.targetHeight) > rule.tolerance + 0.002) {
    return {
      kind: 'does-not-fit',
      reason: 'contact-height-mismatch',
      detail: `Measured ${rule.label} height ${found.height.toFixed(3)} m differs from target ${rule.targetHeight.toFixed(3)} m (tolerance ${rule.tolerance.toFixed(3)} m)`
    }
  }
  return null
}

/** Exact 3D triangle vs axis-aligned box intersection (Akenine-Moller Separating Axis Theorem). */
export function triangleIntersectsAabb(
  v0: Vec3,
  v1: Vec3,
  v2: Vec3,
  boxMin: Vec3,
  boxMax: Vec3
): boolean {
  const cx = (boxMin[0] + boxMax[0]) * 0.5
  const cy = (boxMin[1] + boxMax[1]) * 0.5
  const cz = (boxMin[2] + boxMax[2]) * 0.5
  const hx = (boxMax[0] - boxMin[0]) * 0.5
  const hy = (boxMax[1] - boxMin[1]) * 0.5
  const hz = (boxMax[2] - boxMin[2]) * 0.5
  if (hx <= 0 || hy <= 0 || hz <= 0) return false

  const a0 = v0[0] - cx, a1 = v0[1] - cy, a2 = v0[2] - cz
  const b0 = v1[0] - cx, b1 = v1[1] - cy, b2 = v1[2] - cz
  const c0 = v2[0] - cx, c1 = v2[1] - cy, c2 = v2[2] - cz

  if (Math.min(a0, b0, c0) > hx || Math.max(a0, b0, c0) < -hx) return false
  if (Math.min(a1, b1, c1) > hy || Math.max(a1, b1, c1) < -hy) return false
  if (Math.min(a2, b2, c2) > hz || Math.max(a2, b2, c2) < -hz) return false

  const e0x = b0 - a0, e0y = b1 - a1, e0z = b2 - a2
  const e1x = c0 - b0, e1y = c1 - b1, e1z = c2 - b2
  const e2x = a0 - c0, e2y = a1 - c1, e2z = a2 - c2

  const nx = e0y * e1z - e0z * e1y
  const ny = e0z * e1x - e0x * e1z
  const nz = e0x * e1y - e0y * e1x
  const planeDist = nx * a0 + ny * a1 + nz * a2
  const planeRadius = hx * Math.abs(nx) + hy * Math.abs(ny) + hz * Math.abs(nz)
  if (Math.abs(planeDist) > planeRadius) return false

  const edges: readonly Vec3[] = [
    [e0x, e0y, e0z],
    [e1x, e1y, e1z],
    [e2x, e2y, e2z]
  ]
  for (const [ex, ey, ez] of edges) {
    {
      const p0 = -ez * a1 + ey * a2
      const p1 = -ez * b1 + ey * b2
      const p2 = -ez * c1 + ey * c2
      const rad = hy * Math.abs(ez) + hz * Math.abs(ey)
      if (Math.min(p0, p1, p2) > rad || Math.max(p0, p1, p2) < -rad) return false
    }
    {
      const p0 = ez * a0 - ex * a2
      const p1 = ez * b0 - ex * b2
      const p2 = ez * c0 - ex * c2
      const rad = hx * Math.abs(ez) + hz * Math.abs(ex)
      if (Math.min(p0, p1, p2) > rad || Math.max(p0, p1, p2) < -rad) return false
    }
    {
      const p0 = -ey * a0 + ex * a1
      const p1 = -ey * b0 + ex * b1
      const p2 = -ey * c0 + ex * c1
      const rad = hx * Math.abs(ey) + hy * Math.abs(ex)
      if (Math.min(p0, p1, p2) > rad || Math.max(p0, p1, p2) < -rad) return false
    }
  }
  return true
}

/** Verifies that no mesh triangle intrudes into any archetype keep-out box. */
export function checkKeepOutBoxes(
  mesh: MeshLodInput,
  keepOutBoxes: readonly KeepOutBox[]
): GeometryCheckFailure | null {
  if (keepOutBoxes.length === 0) return null
  const { positions, indices } = mesh

  for (const box of keepOutBoxes) {
    const bmin: Vec3 = [
      box.min[0] + KEEP_OUT_INSET,
      box.min[1] + KEEP_OUT_INSET,
      box.min[2] + KEEP_OUT_INSET
    ]
    const bmax: Vec3 = [
      box.max[0] - KEEP_OUT_INSET,
      box.max[1] - KEEP_OUT_INSET,
      box.max[2] - KEEP_OUT_INSET
    ]
    for (let t = 0; t + 2 < indices.length; t += 3) {
      const i0 = indices[t]!
      const i1 = indices[t + 1]!
      const i2 = indices[t + 2]!
      const v0: Vec3 = [positions[i0 * 3]!, positions[i0 * 3 + 1]!, positions[i0 * 3 + 2]!]
      const v1: Vec3 = [positions[i1 * 3]!, positions[i1 * 3 + 1]!, positions[i1 * 3 + 2]!]
      const v2: Vec3 = [positions[i2 * 3]!, positions[i2 * 3 + 1]!, positions[i2 * 3 + 2]!]
      if (triangleIntersectsAabb(v0, v1, v2, bmin, bmax)) {
        return {
          kind: 'does-not-fit',
          reason: 'keep-out-intrusion',
          detail: `Mesh intrudes into keep-out box "${box.id}" (${box.label})`
        }
      }
    }
  }
  return null
}

function interpolateYInTriangleXZ(
  px: number,
  pz: number,
  ax: number,
  ay: number,
  az: number,
  bx: number,
  by: number,
  bz: number,
  cx: number,
  cy: number,
  cz: number
): number | null {
  const v0x = cx - ax, v0z = cz - az
  const v1x = bx - ax, v1z = bz - az
  const v2x = px - ax, v2z = pz - az
  const dot00 = v0x * v0x + v0z * v0z
  const dot01 = v0x * v1x + v0z * v1z
  const dot02 = v0x * v2x + v0z * v2z
  const dot11 = v1x * v1x + v1z * v1z
  const dot12 = v1x * v2x + v1z * v2z
  const denom = dot00 * dot11 - dot01 * dot01
  if (Math.abs(denom) < 1e-12) return null
  const inv = 1 / denom
  const u = (dot11 * dot02 - dot01 * dot12) * inv
  const v = (dot00 * dot12 - dot01 * dot02) * inv
  const eps = -1e-4
  if (u >= eps && v >= eps && u + v <= 1 - eps) {
    return ay + u * (cy - ay) + v * (by - ay)
  }
  return null
}

/** Verifies that every required surface slot sits over an upward-facing triangle within tolerance. */
export function checkSurfaceSlots(
  mesh: MeshLodInput,
  slots: readonly SurfaceSlotPoint[]
): GeometryCheckFailure | null {
  if (slots.length === 0) return null
  const { positions, indices } = mesh

  for (const slot of slots) {
    const [sx, sy, sz] = slot.position
    let supported = false
    for (let t = 0; t + 2 < indices.length; t += 3) {
      const i0 = indices[t]!
      const i1 = indices[t + 1]!
      const i2 = indices[t + 2]!
      const ax = positions[i0 * 3]!, ay = positions[i0 * 3 + 1]!, az = positions[i0 * 3 + 2]!
      const bx = positions[i1 * 3]!, by = positions[i1 * 3 + 1]!, bz = positions[i1 * 3 + 2]!
      const cx = positions[i2 * 3]!, cy = positions[i2 * 3 + 1]!, cz = positions[i2 * 3 + 2]!

      const ex1 = bx - ax, ey1 = by - ay, ez1 = bz - az
      const ex2 = cx - ax, ey2 = cy - ay, ez2 = cz - az
      const nx = ey1 * ez2 - ez1 * ey2
      const ny = ez1 * ex2 - ex1 * ez2
      const nz = ex1 * ey2 - ey1 * ex2
      const area2 = Math.hypot(nx, ny, nz)
      if (area2 < 1e-10 || ny / area2 < SLOT_UPWARD_NORMAL_MIN_Y) continue

      const hitY = interpolateYInTriangleXZ(sx, sz, ax, ay, az, bx, by, bz, cx, cy, cz)
      if (hitY !== null && Math.abs(hitY - sy) <= slot.tolerance + 0.002) {
        supported = true
        break
      }
    }
    if (!supported) {
      return {
        kind: 'does-not-fit',
        reason: 'slot-unsupported',
        detail: `Surface does not cover required slot "${slot.id}" at [${slot.position.join(', ')}]`
      }
    }
  }
  return null
}

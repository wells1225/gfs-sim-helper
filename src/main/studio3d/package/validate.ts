import { isPrintableAscii } from './hash.ts'
import { computeMeshBounds } from './rcol.ts'
import {
  type BoundingBox3D,
  COMPILER_CAPS,
  type CompileObjectInput,
  type MeshLodInput,
  type TGIKey
} from './types.ts'

export interface ValidationIssue {
  code:
    | 'bad-project-id'
    | 'bad-text'
    | 'bad-price'
    | 'bad-lods'
    | 'poly-cap'
    | 'vertex-cap'
    | 'bad-indices'
    | 'bounds-outside-envelope'
    | 'bad-swatches'
    | 'texture-cap'
    | 'bad-donor'
  detail: string
}

const ENVELOPE_EPSILON = 1e-4

export function maxTrianglesForLod(lod: 0 | 1 | 2, category: 'decor' | 'seating'): number {
  if (lod === 0) {
    return category === 'seating' ? COMPILER_CAPS.maxLod0TrianglesSeating : COMPILER_CAPS.maxLod0TrianglesDecor
  }
  if (lod === 1) return COMPILER_CAPS.maxLod1Triangles
  return COMPILER_CAPS.maxLod2Triangles
}

export function isBoundsWithinEnvelope(bounds: BoundingBox3D, envelope: BoundingBox3D): boolean {
  for (let axis = 0; axis < 3; axis += 1) {
    if (bounds.min[axis]! < envelope.min[axis]! - ENVELOPE_EPSILON) return false
    if (bounds.max[axis]! > envelope.max[axis]! + ENVELOPE_EPSILON) return false
  }
  return true
}

export function validateMeshLod(
  mesh: MeshLodInput,
  category: 'decor' | 'seating',
  envelope: BoundingBox3D
): { issues: ValidationIssue[]; bounds: BoundingBox3D | null; vertices: number; triangles: number } {
  const issues: ValidationIssue[] = []
  if (mesh.name !== undefined && !isPrintableAscii(mesh.name)) {
    issues.push({ code: 'bad-lods', detail: `LOD${mesh.lod} mesh name must be printable ASCII` })
  }
  if (mesh.positions.length === 0 || mesh.positions.length % 3 !== 0) {
    issues.push({ code: 'bad-lods', detail: `LOD${mesh.lod} positions must be a non-empty multiple of 3 floats` })
    return { issues, bounds: null, vertices: 0, triangles: 0 }
  }
  const vertices = mesh.positions.length / 3
  if (vertices > COMPILER_CAPS.maxVerticesPerLod) {
    issues.push({
      code: 'vertex-cap',
      detail: `LOD${mesh.lod} has ${vertices} vertices (max ${COMPILER_CAPS.maxVerticesPerLod})`
    })
  }
  if (mesh.normals.length !== vertices * 3) {
    issues.push({ code: 'bad-lods', detail: `LOD${mesh.lod} normals length does not match vertex count` })
  }
  if (mesh.uvs.length !== vertices * 2) {
    issues.push({ code: 'bad-lods', detail: `LOD${mesh.lod} uvs length does not match vertex count` })
  }

  for (let i = 0; i < mesh.normals.length; i += 1) {
    if (!Number.isFinite(mesh.normals[i]!)) {
      issues.push({ code: 'bad-lods', detail: `LOD${mesh.lod} contains non-finite normal at index ${i}` })
      break
    }
  }
  for (let i = 0; i < mesh.uvs.length; i += 1) {
    if (!Number.isFinite(mesh.uvs[i]!)) {
      issues.push({ code: 'bad-lods', detail: `LOD${mesh.lod} contains non-finite UV at index ${i}` })
      break
    }
  }

  const indexCount = mesh.indices.length
  if (indexCount === 0 || indexCount % 3 !== 0) {
    issues.push({ code: 'bad-indices', detail: `LOD${mesh.lod} index count ${indexCount} must be a positive multiple of 3` })
  }
  const triangles = Math.floor(indexCount / 3)
  const cap = maxTrianglesForLod(mesh.lod, category)
  if (triangles > cap) {
    issues.push({
      code: 'poly-cap',
      detail: `LOD${mesh.lod} has ${triangles} triangles, exceeding cap ${cap} for ${category}`
    })
  }
  for (let i = 0; i < indexCount; i += 1) {
    const idx = mesh.indices[i]!
    if (!Number.isInteger(idx) || idx < 0 || idx >= vertices) {
      issues.push({
        code: 'bad-indices',
        detail: `LOD${mesh.lod} index[${i}] = ${idx} is outside 0..${vertices - 1}`
      })
      break
    }
  }

  let bounds: BoundingBox3D | null = null
  try {
    bounds = computeMeshBounds(mesh.positions)
    if (!isBoundsWithinEnvelope(bounds, envelope)) {
      issues.push({
        code: 'bounds-outside-envelope',
        detail: `LOD${mesh.lod} bounds [${bounds.min.join(', ')}]..[${bounds.max.join(', ')}] exceed donor envelope [${envelope.min.join(', ')}]..[${envelope.max.join(', ')}]`
      })
    }
  } catch (err) {
    issues.push({ code: 'bad-lods', detail: err instanceof Error ? err.message : String(err) })
  }

  return { issues, bounds, vertices, triangles }
}

/** Layer 2 pre-write invariant validation (plan §3.2 & studio3d-formats.md §10). */
export function validateCompileInput(input: CompileObjectInput): ValidationIssue[] {
  const issues: ValidationIssue[] = []

  if (!isPrintableAscii(input.projectId)) {
    issues.push({ code: 'bad-project-id', detail: 'projectId must be non-empty printable ASCII' })
  }
  if (typeof input.title !== 'string' || input.title.trim().length === 0) {
    issues.push({ code: 'bad-text', detail: 'title must be a non-empty string' })
  }
  if (typeof input.description !== 'string') {
    issues.push({ code: 'bad-text', detail: 'description must be a string' })
  }
  if (!Number.isInteger(input.price) || input.price < 0 || input.price > 0xffffffff) {
    issues.push({ code: 'bad-price', detail: `price ${String(input.price)} must be a uint32 integer` })
  }

  if (input.donor.isPlaceholder === true && input.allowPlaceholderDonor !== true) {
    issues.push({
      code: 'bad-donor',
      detail:
        'DonorProfile uses unmeasured K1 placeholder keys; pass a measured donor JSON (from scripts/studio3d/measure-donor.ts) or allowPlaceholderDonor: true for tests'
    })
  }

  if (!isPrintableAscii(input.donor.tuningName)) {
    issues.push({ code: 'bad-donor', detail: 'donor.tuningName must be non-empty printable ASCII' })
  }

  if (input.lods.length === 0) {
    issues.push({ code: 'bad-lods', detail: 'At least LOD0 is required' })
  }
  const seenLods = new Set<number>()
  const seenMlodGroups = new Set<number>()
  for (const lod of input.lods) {
    if (lod.lod !== 0 && lod.lod !== 1 && lod.lod !== 2) {
      issues.push({ code: 'bad-lods', detail: `Invalid LOD level: ${String(lod.lod)}` })
      continue
    }
    if (seenLods.has(lod.lod)) {
      issues.push({ code: 'bad-lods', detail: `Duplicate LOD level: ${lod.lod}` })
      continue
    }
    seenLods.add(lod.lod)
    const mlodGroup = input.donor.rcol.groups.mlodByLod[lod.lod]
    if (seenMlodGroups.has(mlodGroup)) {
      issues.push({
        code: 'bad-donor',
        detail: `donor.rcol.groups.mlodByLod has duplicate group 0x${mlodGroup.toString(16)} for LOD${lod.lod}`
      })
    }
    seenMlodGroups.add(mlodGroup)
    const checked = validateMeshLod(lod, input.donor.archetypeCategory, input.donor.envelope)
    issues.push(...checked.issues)
  }
  if (!seenLods.has(0)) {
    issues.push({ code: 'bad-lods', detail: 'LOD0 is required' })
  }

  // PR 3D-3 emits a single direct MATD (no MTST) so chunk refs satisfy both s4pi and p2g until K1 confirms MTST rules.
  if (input.swatches.length !== 1) {
    issues.push({
      code: 'bad-swatches',
      detail: `PR 3D-3 supports 1 swatch (direct MATD ref); got ${input.swatches.length}. Multi-swatch MTST ships in PR 3D-9 after K1.`
    })
  }

  const seenSwatchNames = new Set<string>()
  for (let i = 0; i < input.swatches.length; i += 1) {
    const sw = input.swatches[i]!
    if (!isPrintableAscii(sw.name)) {
      issues.push({ code: 'bad-swatches', detail: `Swatch[${i}].name must be non-empty printable ASCII` })
    } else {
      const lower = sw.name.toLowerCase()
      if (seenSwatchNames.has(lower)) {
        issues.push({ code: 'bad-swatches', detail: `Duplicate swatch name "${sw.name}"` })
      }
      seenSwatchNames.add(lower)
    }

    const checkTex = (tex: { width: number; height: number; rgba: Uint8Array } | undefined, label: string): void => {
      if (tex === undefined) return
      if (
        !Number.isInteger(tex.width) ||
        tex.width < 1 ||
        tex.width > COMPILER_CAPS.maxTextureWidth ||
        !Number.isInteger(tex.height) ||
        tex.height < 1 ||
        tex.height > COMPILER_CAPS.maxTextureHeight
      ) {
        issues.push({
          code: 'texture-cap',
          detail: `${label} dimensions ${tex.width}x${tex.height} exceed ${COMPILER_CAPS.maxTextureWidth}x${COMPILER_CAPS.maxTextureHeight}`
        })
      } else if (tex.rgba.length !== tex.width * tex.height * 4) {
        issues.push({
          code: 'texture-cap',
          detail: `${label} RGBA buffer length ${tex.rgba.length} does not match ${tex.width}x${tex.height}x4`
        })
      }
    }

    checkTex(sw.diffuse, `swatch[${i}].diffuse`)
    checkTex(sw.normal, `swatch[${i}].normal`)
    checkTex(sw.specular, `swatch[${i}].specular`)
  }

  return issues
}

/** Collects all donor keys referenced by a DonorProfile (for collision checks). */
export function collectDonorKeys(donor: CompileObjectInput['donor']): TGIKey[] {
  const keys: TGIKey[] = [donor.rigKey, donor.slotKey, donor.footprintKey]
  if (donor.cobj.fallbackObjectKey.instance !== 0n || donor.cobj.fallbackObjectKey.type !== 0) {
    keys.push(donor.cobj.fallbackObjectKey)
  }
  for (const style of donor.cobj.productStyles) {
    keys.push(style)
  }
  return keys
}

// What a Modular builder creation (PR 3D-13) compiles with: the donor of its kind, its catalog price and text, and
// the fit check every LOD passes before it is saved. The furniture kinds use PR 3D-10's measured templates; the decor
// and plant kinds use PR 3D-8's measured donors laid over the K1 base. Every donor is still a placeholder until Tyler
// finishes measuring it and checks it in the game, so the compiler refuses them and nothing reaches Mods yet.
import { BLENDER_ARCHETYPES } from '../blender/archetypes.ts'
import { checkGroundingAndSize, checkLodBoundsDrift } from '../blender/geometry-checks.ts'
import { DESCRIBE_DONORS, isDescribeArchetype } from '../engine/templates.ts'
import { K1_DECOR_DONOR_PROFILE } from '../package/k1-cube.ts'
import { checkFurnitureFit, FURNITURE_TEMPLATES, isFurnitureArchetype } from '../package/templates/furniture.ts'
import type { BoundingBox3D, CompileObjectInput, DonorProfile, MeshLodInput, SwatchCompileInput } from '../package/types.ts'
import { validateMeshLod } from '../package/validate.ts'
import { buildModularMesh, type ModularArchetype, type ModularDesign } from '../../../renderer/studio3d/builder/kit.ts'

const DECOR_PRICE: Readonly<Record<Exclude<ModularArchetype, 'side-table' | 'lamp' | 'dining-chair' | 'armchair'>, number>> = {
  'tabletop-decor': 45,
  'table-plant': 60,
  'floor-plant': 90
}

const DESCRIPTION = 'Made with the Sims Helper builder.'

/** The donor a builder creation of this kind compiles with. */
export function modularDonor(archetype: ModularArchetype): DonorProfile {
  if (isFurnitureArchetype(archetype)) return FURNITURE_TEMPLATES[archetype].donor
  const measured = DESCRIBE_DONORS[archetype]
  const base = K1_DECOR_DONOR_PROFILE
  return {
    ...base,
    id: `${measured.donor}@${measured.gameVersion}`,
    gameVersion: measured.gameVersion,
    isPlaceholder: true,
    archetypeCategory: 'decor',
    rigKey: measured.rigKey,
    slotKey: measured.slotKey,
    footprintKey: measured.footprintKey,
    tuningName: measured.tuningName,
    tuningId: measured.tuningId,
    cobj: { ...base.cobj, ...measured.cobj },
    envelope: {
      min: [...measured.envelopeModl.min],
      max: [...measured.envelopeModl.max]
    }
  }
}

export function modularPrice(archetype: ModularArchetype): number {
  return isFurnitureArchetype(archetype) ? FURNITURE_TEMPLATES[archetype].price : DECOR_PRICE[archetype]
}

/** LOD0, LOD1 and LOD2 of her design, in the compiler's shape. */
export function modularLods(design: ModularDesign): MeshLodInput[] {
  return ([0, 1, 2] as const).map((lod) => {
    const mesh = buildModularMesh(design, lod)
    return {
      lod,
      name: `modular_lod${lod}`,
      positions: mesh.positions,
      normals: mesh.normals,
      uvs: mesh.uvs,
      indices: mesh.indices
    }
  })
}

export type ModularFit = { ok: true } | { ok: false; message: string; detail: string }

/** The compiler's own fit rules for this kind, on every LOD. */
export function checkModularFit(archetype: ModularArchetype, lods: readonly MeshLodInput[]): ModularFit {
  if (isFurnitureArchetype(archetype)) {
    const fit = checkFurnitureFit(archetype, lods)
    return fit.ok ? fit : { ok: false, message: fit.message, detail: fit.detail }
  }
  if (!isDescribeArchetype(archetype)) return { ok: false, message: 'Unknown kind', detail: archetype }
  const spec = BLENDER_ARCHETYPES[archetype]
  const donor = modularDonor(archetype)
  const refuse = (detail: string): ModularFit => ({
    ok: false,
    message: spec.doesNotFitMessage,
    detail
  })
  let lod0: BoundingBox3D | null = null
  for (const lod of lods) {
    const checked = validateMeshLod(lod, 'decor', donor.envelope)
    if (checked.issues.length > 0 || checked.bounds === null) return refuse(checked.issues[0]?.detail ?? `LOD${lod.lod} is empty`)
    const ground = checkGroundingAndSize(checked.bounds, spec.minDimensions, spec.groundTolerance, `LOD${lod.lod}`)
    if (ground !== null) return refuse(ground.detail)
    if (lod.lod === 0) lod0 = checked.bounds
    else if (lod0 !== null) {
      const drift = checkLodBoundsDrift(lod0, checked.bounds, lod.lod)
      if (drift !== null) return refuse(drift.detail)
    }
  }
  return lod0 === null ? refuse('LOD0 is missing') : { ok: true }
}

export function modularCompileInput(options: {
  projectId: string
  title: string
  archetype: ModularArchetype
  lods: readonly MeshLodInput[]
  swatch: SwatchCompileInput
  donor?: DonorProfile
  description?: string
}): CompileObjectInput {
  return {
    projectId: options.projectId,
    title: options.title,
    description: options.description ?? DESCRIPTION,
    price: modularPrice(options.archetype),
    lods: options.lods,
    swatches: [options.swatch],
    donor: options.donor ?? modularDonor(options.archetype)
  }
}

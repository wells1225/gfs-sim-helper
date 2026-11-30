// Side table, lamp, dining chair and armchair templates (PR 3D-10): which donor each borrows its rig, slots,
// footprint and tuning from, its catalog price and text, and the physical rules a creation must meet before it is
// compiled. The physical rules (envelope, seat or top plane, keep-out boxes, slots) have one home,
// BLENDER_ARCHETYPES, so the Blender fit and this check never disagree.
import { BLENDER_ARCHETYPES } from '../../blender/archetypes.ts'
import {
  checkContactPlane,
  checkGroundingAndSize,
  checkKeepOutBoxes,
  checkLodBoundsDrift,
  checkSurfaceSlots
} from '../../blender/geometry-checks.ts'
import type { BlenderArchetypeSpec, FitRefusalReason } from '../../blender/types.ts'
import type { CompileObjectInput, DonorProfile, MeshLodInput, SwatchCompileInput } from '../types.ts'
import { validateMeshLod } from '../validate.ts'
import { type FurnitureArchetype, MEASURED_DONORS, type MeasuredDonor, measuredDonorProfile } from './donors-1128.ts'

export interface FurnitureTemplate {
  archetype: FurnitureArchetype
  measured: MeasuredDonor
  price: number
  description: string
  /** Envelope, contact plane, keep-out boxes and slots. */
  fit: BlenderArchetypeSpec
  donor: DonorProfile
}

function template(archetype: FurnitureArchetype, price: number, description: string): FurnitureTemplate {
  const fit = BLENDER_ARCHETYPES[archetype]
  return { archetype, measured: MEASURED_DONORS[archetype], price, description, fit, donor: measuredDonorProfile(archetype, fit.envelope) }
}

export const FURNITURE_TEMPLATES: Readonly<Record<FurnitureArchetype, FurnitureTemplate>> = {
  'side-table': template('side-table', 150, 'A side table made with Sims Helper.'),
  lamp: template('lamp', 120, 'A table lamp made with Sims Helper.'),
  'dining-chair': template('dining-chair', 180, 'A dining chair made with Sims Helper.'),
  armchair: template('armchair', 350, 'An armchair made with Sims Helper.')
}

export function isFurnitureArchetype(value: unknown): value is FurnitureArchetype {
  return typeof value === 'string' && Object.hasOwn(FURNITURE_TEMPLATES, value)
}

export type FurnitureFitResult =
  | { ok: true }
  | { ok: false; reason: FitRefusalReason | 'invalid-mesh'; message: string; detail: string }

/**
 * Checks finished LODs against the template before compiling: every LOD inside the envelope, on the floor and close to
 * LOD0's bounds; LOD0's
 * seat or top within 1 cm of the donor's height, nothing in the keep-out boxes, and the top under every slot.
 * A refusal carries the archetype's plain suggestion, e.g. "This doesn't fit as a dining chair, try Armchair or Decor."
 */
export function checkFurnitureFit(archetype: FurnitureArchetype, lods: readonly MeshLodInput[]): FurnitureFitResult {
  const { fit, donor } = FURNITURE_TEMPLATES[archetype]
  const refuse = (reason: FitRefusalReason | 'invalid-mesh', detail: string): FurnitureFitResult => ({
    ok: false,
    reason,
    message: fit.doesNotFitMessage,
    detail
  })

  const lod0 = lods.find((lod) => lod.lod === 0)
  if (lod0 === undefined) return refuse('empty-mesh', 'LOD0 is missing')

  const bounds = new Map<number, NonNullable<ReturnType<typeof validateMeshLod>['bounds']>>()
  for (const lod of lods) {
    const checked = validateMeshLod(lod, donor.archetypeCategory, donor.envelope)
    const first = checked.issues[0]
    if (first !== undefined || checked.bounds === null) {
      return refuse(first?.code === 'bounds-outside-envelope' ? 'exceeds-envelope' : 'invalid-mesh', first?.detail ?? `LOD${lod.lod} is empty`)
    }
    const ground = checkGroundingAndSize(checked.bounds, fit.minDimensions, fit.groundTolerance, `LOD${lod.lod}`)
    if (ground !== null) return refuse(ground.reason ?? 'invalid-mesh', ground.detail)
    bounds.set(lod.lod, checked.bounds)
  }
  for (const [lod, lower] of bounds) {
    const drift = lod === 0 ? null : checkLodBoundsDrift(bounds.get(0)!, lower, lod)
    if (drift !== null) return refuse('invalid-mesh', drift.detail)
  }

  const contact = fit.contactPlane === null ? null : checkContactPlane(lod0, fit.contactPlane)
  if (contact !== null) return refuse(contact.reason ?? 'contact-height-mismatch', contact.detail)

  const keepOut = checkKeepOutBoxes(lod0, fit.keepOutBoxes)
  if (keepOut !== null) return refuse('keep-out-intrusion', keepOut.detail)

  const slots = checkSurfaceSlots(lod0, fit.slots)
  if (slots !== null) return refuse('slot-unsupported', slots.detail)

  return { ok: true }
}

/** Everything compileObjectPackage needs for one furniture creation. */
export function furnitureCompileInput(options: {
  projectId: string
  title: string
  archetype: FurnitureArchetype
  lods: readonly MeshLodInput[]
  swatches: readonly SwatchCompileInput[]
  donor?: DonorProfile
}): CompileObjectInput {
  const t = FURNITURE_TEMPLATES[options.archetype]
  return {
    projectId: options.projectId,
    title: options.title,
    description: t.description,
    price: t.price,
    lods: options.lods,
    swatches: options.swatches,
    donor: options.donor ?? t.donor
  }
}

import type { Studio3dArchetype } from '../../../shared/model.ts'
import type { ArchetypeOverrides, BlenderArchetypeSpec } from './types.ts'

/**
 * Default physical fit rules per Studio 3D archetype (Y-up metres, grounded on y = 0, +Z front).
 * PR 3D-10 may override envelope, contactPlane, keepOutBoxes and slots with donor-measured constants.
 */
export const BLENDER_ARCHETYPES: Readonly<Record<Studio3dArchetype, BlenderArchetypeSpec>> = {
  'wall-painting': {
    archetype: 'wall-painting',
    label: 'Wall Painting',
    category: 'decor',
    envelope: { min: [-0.75, 0.0, -0.15], max: [0.75, 1.5, 0.15] },
    minDimensions: [0.08, 0.08, 0.005],
    groundTolerance: 0.015,
    horizontalAlign: 'back-to-wall',
    contactPlane: null,
    keepOutBoxes: [],
    slots: [],
    doesNotFitMessage: "This doesn't fit as a wall painting. Try Tabletop Decor or Rug instead."
  },
  rug: {
    archetype: 'rug',
    label: 'Rug',
    category: 'decor',
    envelope: { min: [-1.5, 0.0, -1.5], max: [1.5, 0.08, 1.5] },
    minDimensions: [0.25, 0.001, 0.25],
    groundTolerance: 0.01,
    horizontalAlign: 'center',
    contactPlane: null,
    keepOutBoxes: [],
    slots: [],
    doesNotFitMessage: "This doesn't fit as a rug. Try Tabletop Decor or Floor Plant instead."
  },
  'tabletop-decor': {
    archetype: 'tabletop-decor',
    label: 'Tabletop Decor',
    category: 'decor',
    envelope: { min: [-0.25, 0.0, -0.25], max: [0.25, 0.55, 0.25] },
    minDimensions: [0.02, 0.02, 0.02],
    groundTolerance: 0.015,
    horizontalAlign: 'center',
    contactPlane: null,
    keepOutBoxes: [],
    slots: [],
    doesNotFitMessage: "This doesn't fit as tabletop decor. Try Floor Plant or Side Table instead."
  },
  'table-plant': {
    archetype: 'table-plant',
    label: 'Table Plant',
    category: 'decor',
    envelope: { min: [-0.25, 0.0, -0.25], max: [0.25, 0.65, 0.25] },
    minDimensions: [0.03, 0.04, 0.03],
    groundTolerance: 0.015,
    horizontalAlign: 'center',
    contactPlane: null,
    keepOutBoxes: [],
    slots: [],
    doesNotFitMessage: "This doesn't fit as a table plant. Try Floor Plant or Tabletop Decor instead."
  },
  'floor-plant': {
    archetype: 'floor-plant',
    label: 'Floor Plant',
    category: 'decor',
    envelope: { min: [-0.5, 0.0, -0.5], max: [0.5, 2.2, 0.5] },
    minDimensions: [0.08, 0.15, 0.08],
    groundTolerance: 0.015,
    horizontalAlign: 'center',
    contactPlane: null,
    keepOutBoxes: [],
    slots: [],
    doesNotFitMessage: "This doesn't fit as a floor plant. Try Tabletop Decor or Lamp instead."
  },
  'side-table': {
    archetype: 'side-table',
    label: 'Side Table',
    category: 'decor',
    envelope: { min: [-0.5, 0.0, -0.5], max: [0.5, 0.9, 0.5] },
    minDimensions: [0.2, 0.3, 0.2],
    groundTolerance: 0.015,
    horizontalAlign: 'center',
    contactPlane: {
      label: 'table top',
      targetHeight: 0.65,
      bandMin: 0.45,
      bandMax: 0.85,
      minFlatArea: 0.06,
      maxCorrectionRatio: 0.1,
      tolerance: 0.01
    },
    keepOutBoxes: [],
    slots: [{ id: 'top-center', position: [0.0, 0.65, 0.0], tolerance: 0.015 }],
    doesNotFitMessage: "This doesn't fit as a side table. Try Tabletop Decor or Floor Plant instead."
  },
  lamp: {
    archetype: 'lamp',
    label: 'Lamp',
    category: 'decor',
    envelope: { min: [-0.3, 0.0, -0.3], max: [0.3, 0.85, 0.3] },
    minDimensions: [0.05, 0.1, 0.05],
    groundTolerance: 0.015,
    horizontalAlign: 'center',
    contactPlane: null,
    keepOutBoxes: [],
    slots: [],
    doesNotFitMessage: "This doesn't fit as a lamp. Try Tabletop Decor or Floor Plant instead."
  },
  'dining-chair': {
    archetype: 'dining-chair',
    label: 'Dining Chair',
    category: 'seating',
    envelope: { min: [-0.45, 0.0, -0.45], max: [0.45, 1.15, 0.45] },
    minDimensions: [0.3, 0.55, 0.3],
    groundTolerance: 0.015,
    horizontalAlign: 'center',
    contactPlane: {
      label: 'seat',
      targetHeight: 0.45,
      bandMin: 0.3,
      bandMax: 0.6,
      minFlatArea: 0.06,
      maxCorrectionRatio: 0.1,
      tolerance: 0.01
    },
    keepOutBoxes: [
      {
        id: 'sitting-volume',
        label: 'sitting area above the seat',
        min: [-0.16, 0.5, -0.06],
        max: [0.16, 0.95, 0.22]
      }
    ],
    slots: [],
    doesNotFitMessage: "This doesn't fit as a dining chair, try Armchair or Decor."
  },
  armchair: {
    archetype: 'armchair',
    label: 'Armchair',
    category: 'seating',
    envelope: { min: [-0.6, 0.0, -0.6], max: [0.6, 1.25, 0.6] },
    minDimensions: [0.45, 0.55, 0.45],
    groundTolerance: 0.015,
    horizontalAlign: 'center',
    contactPlane: {
      label: 'seat',
      targetHeight: 0.45,
      bandMin: 0.3,
      bandMax: 0.6,
      minFlatArea: 0.09,
      maxCorrectionRatio: 0.1,
      tolerance: 0.01
    },
    keepOutBoxes: [
      {
        id: 'sitting-volume',
        label: 'sitting area above the seat',
        min: [-0.18, 0.5, -0.06],
        max: [0.18, 0.95, 0.26]
      }
    ],
    slots: [],
    doesNotFitMessage: "This doesn't fit as an armchair, try Dining Chair or Decor."
  }
}

export function resolveArchetypeSpec(
  archetype: Studio3dArchetype,
  overrides?: ArchetypeOverrides
): BlenderArchetypeSpec {
  const base = BLENDER_ARCHETYPES[archetype]
  const spec: BlenderArchetypeSpec =
    overrides === undefined
      ? base
      : {
          ...base,
          envelope: overrides.envelope ?? base.envelope,
          minDimensions: overrides.minDimensions ?? base.minDimensions,
          groundTolerance: overrides.groundTolerance ?? base.groundTolerance,
          horizontalAlign: overrides.horizontalAlign ?? base.horizontalAlign,
          contactPlane: overrides.contactPlane !== undefined ? overrides.contactPlane : base.contactPlane,
          keepOutBoxes: overrides.keepOutBoxes ?? base.keepOutBoxes,
          slots: overrides.slots ?? base.slots,
          doesNotFitMessage: overrides.doesNotFitMessage ?? base.doesNotFitMessage
        }

  // Ensure every keep-out box is thicker than twice the 2 mm inset so checks are never silently disabled.
  for (const box of spec.keepOutBoxes) {
    for (let axis = 0; axis < 3; axis += 1) {
      if (box.max[axis]! - box.min[axis]! <= 0.004) {
        throw new Error(`Keep-out box "${box.id}" must be thicker than 4 mm on every axis`)
      }
    }
  }
  return spec
}

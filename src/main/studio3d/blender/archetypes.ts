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
  // The four below follow the base-game donors measured on game 1.128.90.1030 (ClientFullBuild0.package, numbers
  // only): x and z come from each donor's MODL bounds, y gets stated headroom over the donor's height so the 1 cm
  // contact tolerance and small trims still fit. The donor templates in package/templates/ use the same envelopes.
  'side-table': {
    archetype: 'side-table',
    label: 'Side Table',
    category: 'decor',
    // Donor tableEndQA1x1_01_country01: x ±0.423, y 0..0.741 (its top is its highest point), z -0.36..0.333.
    envelope: { min: [-0.423, 0.0, -0.36], max: [0.423, 0.77, 0.333] },
    minDimensions: [0.2, 0.3, 0.2],
    groundTolerance: 0.015,
    horizontalAlign: 'center',
    contactPlane: {
      label: 'table top',
      targetHeight: 0.741,
      bandMin: 0.55,
      bandMax: 0.85,
      minFlatArea: 0.06,
      maxCorrectionRatio: 0.1,
      tolerance: 0.01
    },
    // Ours, not measured: room for a Sim's knees at the front under the top. A closed cabinet front fails it.
    keepOutBoxes: [
      {
        id: 'knee-room',
        label: 'knee room under the table top',
        min: [-0.2, 0.15, 0.12],
        max: [0.2, 0.6, 0.3]
      }
    ],
    slots: [{ id: 'top-center', position: [0.0, 0.741, 0.0], tolerance: 0.015 }],
    doesNotFitMessage: "This doesn't fit as a side table. Try Tabletop Decor or Floor Plant instead."
  },
  lamp: {
    archetype: 'lamp',
    label: 'Lamp',
    category: 'decor',
    // Donor lightTableQA_01_set1: x and z ±0.207, y 0..0.675. The donor's light sits near its top.
    envelope: { min: [-0.207, 0.0, -0.207], max: [0.207, 0.72, 0.207] },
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
    // Donor sitDiningQA_01_country01: x -0.369..0.374, y 0..1.088, z -0.35..0.386, seat at 0.481.
    envelope: { min: [-0.369, 0.0, -0.35], max: [0.374, 1.12, 0.386] },
    minDimensions: [0.3, 0.55, 0.3],
    groundTolerance: 0.015,
    horizontalAlign: 'center',
    contactPlane: {
      label: 'seat',
      targetHeight: 0.481,
      bandMin: 0.33,
      bandMax: 0.63,
      minFlatArea: 0.06,
      maxCorrectionRatio: 0.1,
      tolerance: 0.01
    },
    keepOutBoxes: [
      {
        id: 'sitting-volume',
        label: 'sitting area above the seat',
        min: [-0.16, 0.531, -0.06],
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
    // Donor sitLivingQA_01_country01: x -0.444..0.443, y 0..1.083, z -0.452..0.347, seat at 0.425.
    envelope: { min: [-0.444, 0.0, -0.452], max: [0.443, 1.12, 0.347] },
    minDimensions: [0.45, 0.55, 0.45],
    groundTolerance: 0.015,
    horizontalAlign: 'center',
    contactPlane: {
      label: 'seat',
      targetHeight: 0.425,
      bandMin: 0.28,
      bandMax: 0.58,
      minFlatArea: 0.09,
      maxCorrectionRatio: 0.1,
      tolerance: 0.01
    },
    keepOutBoxes: [
      {
        id: 'sitting-volume',
        label: 'sitting area above the seat',
        min: [-0.18, 0.475, -0.06],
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

// Types for the Theme Pack planner (TP-4, plan §2 and §3). The planner turns her idea into a manifest, the tuning
// XML for every tuning in it, an optional script, and what Studio 3D needs to make each object. It never packs,
// admits or installs anything: TP-5 does that from what is returned here.
import type { MakerBudgetSummary } from '../../../shared/model.ts'
import type { ThemePackObjectCategory, ThemePackTuningType } from '../../../shared/themepack.ts'
import type { ThemePackTuningInput } from '../tuning/compile.ts'

/** The pack manifest, field for field as plan §3 freezes it. TP-5's store keeps exactly this shape. */
export interface ThemePackManifest {
  format: 1
  packId: string
  title: string
  objects: { id: string; template: string; category: 'decor' | 'seating'; isLamp: boolean; swatches: number; tuningId?: string }[]
  tunings: { id: string; tuningType: ThemePackTuningType; tuningClass: string; name: string }[]
  strings: { key: string; text: string }[]
  script?: { file: string }
}

/** The Studio 3D templates a pack object may use. Anything else is refused. */
export const THEMEPACK_TEMPLATES = [
  'wall-painting',
  'rug',
  'tabletop-decor',
  'table-plant',
  'floor-plant',
  'side-table',
  'lamp',
  'dining-chair',
  'armchair'
] as const

export type ThemePackTemplate = (typeof THEMEPACK_TEMPLATES)[number]

/** Category and lamp flag follow from the template, so the model never chooses them. */
export const THEMEPACK_TEMPLATE_INFO: Readonly<Record<ThemePackTemplate, { category: ThemePackObjectCategory; isLamp: boolean }>> = {
  'wall-painting': { category: 'decor', isLamp: false },
  rug: { category: 'decor', isLamp: false },
  'tabletop-decor': { category: 'decor', isLamp: false },
  'table-plant': { category: 'decor', isLamp: false },
  'floor-plant': { category: 'decor', isLamp: false },
  'side-table': { category: 'decor', isLamp: false },
  lamp: { category: 'decor', isLamp: true },
  'dining-chair': { category: 'seating', isLamp: false },
  armchair: { category: 'seating', isLamp: false }
}

/** What TP-5 and Studio 3D need to make one object of the pack. */
export interface ThemePackObjectSpec {
  id: string
  template: ThemePackTemplate
  category: ThemePackObjectCategory
  isLamp: boolean
  swatches: number
  tuningId?: string
  /** Catalog title and description; they go into the shared STBL under `<id>:title` and `<id>:description`. */
  title: string
  description: string
  /** Simoleons. */
  price: number
  /** What Studio 3D's Describe it is asked to make. */
  prompt: string
}

/** A tuning as the outline names it, with the one-line job the item call is given. */
export interface ThemePackTuningSpec {
  id: string
  tuningType: ThemePackTuningType
  tuningClass: string
  name: string
  summary: string
  /** The pack's string keys this tuning shows; their hashes go first in its item call. */
  usesStrings: string[]
  /** Ids of the pack's other tunings this tuning points at; their instance ids go first in its item call. */
  usesTunings: string[]
}

/** The outline call's reply after every check passed. */
export interface ThemePackOutline {
  title: string
  objects: ThemePackObjectSpec[]
  tunings: ThemePackTuningSpec[]
  strings: { key: string; text: string }[]
  /** Present only when the pack needs a script; what the script call is asked to do. */
  scriptSummary?: string
}

export interface ThemePackPlanWarning {
  code: 'simdata-dropped' | 'simdata-skipped'
  tuningId: string
  /** For `simdata-dropped`: the SimData column left empty. */
  column?: string
  detail: string
}

export interface ThemePackPlannedScript {
  /** The `.ts4script` file name; the manifest's `script.file`. */
  file: string
  /** The one Python module's path inside the `.ts4script`. */
  path: string
  source: string
}

export interface ThemePackPlan {
  manifest: ThemePackManifest
  /** One per manifest tuning, in manifest order; each passed the safety validator and compiles. */
  tunings: ThemePackTuningInput[]
  script?: ThemePackPlannedScript
  objectSpecs: ThemePackObjectSpec[]
  /** What this plan was charged, in cents, over every paid call it made. */
  spentCents: number
  warnings: ThemePackPlanWarning[]
}

/** Which paid call a result is about: 'outline', 'tuning:<id>', 'script', or 'check' for the final compile check. */
export type ThemePackPlanStage = string

export type ThemePackRefusal = 'empty' | 'too-long' | 'needs-3d-or-cas'
export type ThemePackAskTylerReason = 'monthly-cap-reached' | 'per-pack-cap-reached' | 'no-key'
export type ThemePackPlanFailure =
  | 'invalid-output'
  | 'safety-blocked'
  | 'cut-off'
  | 'key-rejected'
  | 'declined'
  | 'offline'
  | 'budget-damaged'
  | 'error'

export type ThemePackPlanResult =
  | { status: 'planned'; plan: ThemePackPlan; budget: MakerBudgetSummary | null }
  | { status: 'refused'; why: ThemePackRefusal; message: string }
  | {
      status: 'ask-tyler'
      why: ThemePackAskTylerReason
      message: string
      stage: ThemePackPlanStage
      spentCents: number
      budget: MakerBudgetSummary | null
    }
  | {
      status: 'failed'
      why: ThemePackPlanFailure
      /** Plain English for her. */
      message: string
      /** What exactly went wrong, for logs. */
      detail: string
      stage: ThemePackPlanStage
      spentCents: number
      budget: MakerBudgetSummary | null
    }
  | { status: 'cancelled'; stage: ThemePackPlanStage; spentCents: number; budget: MakerBudgetSummary | null }

export type ThemePackEligibility =
  | { kind: 'ok' }
  | { kind: 'refused'; why: ThemePackRefusal; message: string }
  | { kind: 'ask-tyler'; why: Exclude<ThemePackAskTylerReason, 'no-key'>; message: string }

export interface ThemePackPlanPreview {
  packId: string
  /** Her idea as it will be sent: redacted and bounded. Empty when it was refused before that. */
  request: string
  eligibility: ThemePackEligibility
  /** The most the outline call can cost. */
  outlineMaxCents: number
  /** The most one tuning call can cost. */
  tuningMaxCents: number
  /** The most the script call can cost, when the pack needs one. */
  scriptMaxCents: number
  packCapCents: number
  /** Already charged to this pack, pending reservations included. */
  packSpentCents: number
  monthlyRemainingCents: number
  /** How many tuning calls still fit under both caps after the outline call, each counted at its most. */
  tuningCallsAffordable: number
}

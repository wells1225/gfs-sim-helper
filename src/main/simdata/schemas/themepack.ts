// Theme Pack view of the measured SimData schemas. The schemas themselves live once, in
// `maker/simdata-gen.ts` MEASURED_SIMDATA_SCHEMAS; this file only decides, per admitted tuning type and class,
// whether a companion can be encoded, and applies `themePackSimDataRule` to that answer. The SimData group always
// comes from THEMEPACK_TUNING_TYPES (fnv24 of the canonical `i=` name), never from `simdata/hash.ts`, so the five
// admitted types that hash.ts does not list (developmental_milestone, interaction, action, and so on) still resolve.
import {
  buildCompanionSimData,
  MEASURED_SIMDATA_SCHEMAS,
  type CompanionTuningType,
  type DroppedTunable,
  type MeasuredColumn,
  type MeasuredSchema
} from '../../maker/simdata-gen.ts'
import { DataType } from '../types.ts'
import {
  THEMEPACK_CLASS_PATTERN,
  THEMEPACK_TUNING_TYPES,
  themePackSimDataRule,
  type ThemePackSimDataRule,
  type ThemePackTuningType
} from '../../../shared/themepack.ts'

/** Why a tuning gets no companion SimData. Stable: tests and callers key on these, never on `reason`. */
export type ThemePackSimDataGap =
  /** The tuning type is not one `THEMEPACK_TUNING_TYPES` admits. */
  | 'unadmitted-type'
  /** The class is not a `THEMEPACK_CLASS_PATTERN` name. */
  | 'bad-class'
  /** The rule for this type and class is 'never'. */
  | 'never'
  /** No schema was measured for this type and class. */
  | 'no-measured-schema'
  /** The measured schema has a column every live row fills (OBJECT, or a VARIANT with no measured unset hash). */
  | 'always-filled-column'
  /** The schema is encodable but the XML could not be turned into a row (unreadable, or no printable ASCII `n=`). */
  | 'unreadable-tuning'

export type ThemePackSimDataSchema =
  | {
      status: 'encodable'
      rule: ThemePackSimDataRule
      /** `THEMEPACK_TUNING_TYPES[type].simDataGroup`. */
      group: number
      schema: MeasuredSchema
    }
  | {
      status: 'unencodable'
      rule: ThemePackSimDataRule | undefined
      gap: Exclude<ThemePackSimDataGap, 'unreadable-tuning'>
      /** The blocking column, for `always-filled-column`. */
      column?: string
      reason: string
    }

const isAdmittedType = (tuningType: unknown): tuningType is ThemePackTuningType =>
  typeof tuningType === 'string' && Object.hasOwn(THEMEPACK_TUNING_TYPES, tuningType)

/** The key into MEASURED_SIMDATA_SCHEMAS for an admitted type, or undefined when nothing was measured for it. */
function measuredKey(tuningType: ThemePackTuningType): CompanionTuningType | undefined {
  return Object.hasOwn(MEASURED_SIMDATA_SCHEMAS, tuningType) ? (tuningType as CompanionTuningType) : undefined
}

/**
 * A column the live game always fills, which an empty-row encoder cannot write: an OBJECT, or a VARIANT with no
 * measured unset type hash. Same test as `buildCompanionSimData`, kept here so the gap has a stable code.
 */
function alwaysFilledColumn(schema: MeasuredSchema): MeasuredColumn | undefined {
  return schema.columns.find(
    (column) => column.type === DataType.OBJECT || (column.type === DataType.VARIANT && column.emptyVariantHash === undefined)
  )
}

/**
 * Whether a tuning of this admitted type and `c=` class can carry a companion SimData, and under which rule.
 * Never throws: an unadmitted type or a bad class comes back as `unencodable`.
 */
export function getThemePackSimDataSchema(tuningType: ThemePackTuningType, tuningClass: string): ThemePackSimDataSchema {
  if (!isAdmittedType(tuningType)) {
    return { status: 'unencodable', rule: undefined, gap: 'unadmitted-type', reason: `"${String(tuningType)}" is not an admitted Theme Pack tuning type` }
  }
  if (typeof tuningClass !== 'string' || !THEMEPACK_CLASS_PATTERN.test(tuningClass)) {
    return { status: 'unencodable', rule: undefined, gap: 'bad-class', reason: 'the tuning class is not a class name' }
  }
  const rule = themePackSimDataRule(tuningType, tuningClass)
  if (rule === 'never') {
    return { status: 'unencodable', rule, gap: 'never', reason: `a ${tuningType} tuning never has SimData` }
  }
  const key = measuredKey(tuningType)
  const schema = key === undefined ? undefined : MEASURED_SIMDATA_SCHEMAS[key].find((entry) => entry.name === tuningClass)
  if (schema === undefined) {
    return {
      status: 'unencodable',
      rule,
      gap: 'no-measured-schema',
      reason: `no measured SimData schema for ${tuningType} class "${tuningClass}"`
    }
  }
  const blocking = alwaysFilledColumn(schema)
  if (blocking !== undefined) {
    return {
      status: 'unencodable',
      rule,
      gap: 'always-filled-column',
      column: `${schema.name}.${blocking.name}`,
      reason: `${schema.name}.${blocking.name} is always filled in the live game, and the SimData encoder cannot fill it`
    }
  }
  return { status: 'encodable', rule, group: THEMEPACK_TUNING_TYPES[tuningType].simDataGroup, schema }
}

export type ThemePackSimDataResult =
  | { kind: 'companion'; rule: ThemePackSimDataRule; schema: string; group: number; data: Uint8Array; dropped: DroppedTunable[] }
  /** No companion, and that is allowed: the rule is 'never', or it is 'optional' and nothing could be encoded. */
  | { kind: 'skipped'; rule: ThemePackSimDataRule | undefined; gap: ThemePackSimDataGap; reason: string }
  /** No companion, and the rule is 'required' (or the type or class is bad): the tuning must not ship. */
  | { kind: 'error'; rule: ThemePackSimDataRule | undefined; gap: ThemePackSimDataGap; column?: string; reason: string }

/**
 * The companion SimData for one tuning's final XML (after its `s=` is set), honoring `themePackSimDataRule`:
 * 'required' yields bytes or an error, 'optional' yields bytes or a skip, 'never' always skips. Never throws.
 * The XML's `c=` must be `tuningClass`; the compiler checks that before calling.
 */
export function buildThemePackSimData(input: { tuningType: ThemePackTuningType; tuningClass: string; xml: string }): ThemePackSimDataResult {
  const found = getThemePackSimDataSchema(input.tuningType, input.tuningClass)
  if (found.status === 'unencodable') {
    const { rule, gap, reason } = found
    if (gap === 'unadmitted-type' || gap === 'bad-class' || rule === 'required') {
      return found.column === undefined ? { kind: 'error', rule, gap, reason } : { kind: 'error', rule, gap, column: found.column, reason }
    }
    return { kind: 'skipped', rule, gap, reason }
  }
  const key = measuredKey(input.tuningType)!
  let built: ReturnType<typeof buildCompanionSimData>
  try {
    built = buildCompanionSimData({ tuningType: key, xml: input.xml })
  } catch (err) {
    built = { kind: 'skipped', reason: `the SimData encoder failed: ${err instanceof Error ? err.message : String(err)}` }
  }
  if (built.kind === 'skipped') {
    // The schema is encodable, so the builder could only skip on the XML itself (or a class that is not the one
    // asked for). Under 'required' that is an error, never a quiet skip.
    const result = { rule: found.rule, gap: 'unreadable-tuning' as const, reason: built.reason }
    return found.rule === 'required' ? { kind: 'error', ...result } : { kind: 'skipped', ...result }
  }
  if (built.schema !== found.schema.name) {
    return { kind: 'error', rule: found.rule, gap: 'unreadable-tuning', reason: `the XML class "${built.schema}" is not "${input.tuningClass}"` }
  }
  return { kind: 'companion', rule: found.rule, schema: built.schema, group: found.group, data: built.data, dropped: built.dropped }
}

export interface ThemePackSchemaSupport {
  tuningType: ThemePackTuningType
  /** The type's own rule; some classes of an 'optional' type are 'required' (THEMEPACK_SIMDATA_REQUIRED_CLASSES). */
  typeRule: ThemePackSimDataRule
  simDataGroup: number
  classes: {
    tuningClass: string
    rule: ThemePackSimDataRule
    schemaHash: number
    encodable: boolean
    /** The always-filled column that blocks encoding, when `encodable` is false. */
    blockedBy?: string
  }[]
}

/**
 * Every admitted tuning type with each measured class it has, whether that class can be encoded, and its rule.
 * Types with no measured schema list no classes. Read-only; the measured schemas are not copied.
 */
export function listThemePackSupportedSchemas(): ThemePackSchemaSupport[] {
  return (Object.keys(THEMEPACK_TUNING_TYPES) as ThemePackTuningType[]).map((tuningType) => {
    const info = THEMEPACK_TUNING_TYPES[tuningType]
    const key = measuredKey(tuningType)
    const measured = key === undefined ? [] : MEASURED_SIMDATA_SCHEMAS[key]
    return {
      tuningType,
      typeRule: info.simData,
      simDataGroup: info.simDataGroup,
      classes: measured.map((schema) => {
        const blocking = alwaysFilledColumn(schema)
        const base = { tuningClass: schema.name, rule: themePackSimDataRule(tuningType, schema.name), schemaHash: schema.hash }
        return blocking === undefined
          ? { ...base, encodable: true }
          : { ...base, encodable: false, blockedBy: `${schema.name}.${blocking.name}` }
      })
    }
  })
}

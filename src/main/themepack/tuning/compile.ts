// Compiles a Theme Pack's tuning XML into tuning resources and their companion SimData (plan §2, §4.2, §4.4 rules
// 26-31). Every instance comes from the tuning's seed at the width its type and class need, the XML's `s=` is set to
// it, the final XML passes the Mod Maker safety validator, and SimData follows `themePackSimDataRule`. It never
// throws and returns every problem it finds; nothing is emitted unless every tuning compiled.
import type { DbpfResourceInput } from '../../maker/pack.ts'
import { validateTuningXmlFiles, type SafetyViolation } from '../../maker/safety-validator.ts'
import { buildThemePackSimData, type ThemePackSimDataGap } from '../../simdata/schemas/themepack.ts'
import {
  THEMEPACK_CLASS_PATTERN,
  THEMEPACK_ID_PATTERN,
  THEMEPACK_SIMDATA_TYPE,
  THEMEPACK_STRINGS_OWNER,
  THEMEPACK_TUNING_GROUPS,
  THEMEPACK_TUNING_TYPES,
  type ThemePackResourceEntry,
  type ThemePackTuningEntry,
  type ThemePackTuningType
} from '../../../shared/themepack.ts'
import { isThemePackTuningName, isThemePackTuningType, makeThemePackTuningSeed, themePackTuningInstance } from './ids.ts'
import { readTuningRoot, setRootInstance } from './root.ts'

/**
 * Tuning XML files per pack. The Mod Maker safety validator's cap (`safety-validator.ts` XML_FILES_AT_MOST), kept
 * at 50 until Tyler decides G3 (plan §1). The admission cap of 256 is an upper bound, not this one.
 */
export const THEMEPACK_TUNING_XML_CAP = 50

export interface ThemePackTuningInput {
  /** Unique across the pack's objects and tunings; the seed's owner. */
  id: string
  tuningType: ThemePackTuningType
  /** Must equal the XML root's `c=`. */
  tuningClass: string
  /** The manifest's name for the tuning. When given, the XML root's `n=` must equal it. */
  name?: string
  xml: string
}

export type ThemePackTuningErrorCode =
  | 'internal'
  | 'pack-id'
  | 'tuning-list'
  | 'too-many-tunings'
  | 'tuning-group'
  | 'tuning-entry'
  | 'tuning-id'
  | 'duplicate-tuning-id'
  | 'tuning-type'
  | 'tuning-class'
  | 'tuning-name'
  | 'xml-unsafe'
  | 'xml-root'
  | 'xml-mismatch'
  | 'instance-collision'
  | 'simdata-required'

export interface ThemePackTuningError {
  code: ThemePackTuningErrorCode
  /** 'pack' or 'tunings[i]'. */
  at: string
  detail: string
  /** For `simdata-required`: why no companion could be built. */
  simDataGap?: ThemePackSimDataGap
}

export interface CompiledThemePackResource {
  resource: DbpfResourceInput
  entry: ThemePackResourceEntry
}

export interface ResolvedThemePackTuning {
  /** The XML root's `n=`; an object tuning's name goes into its OBJD `Tuning` field (spikes §3.1). */
  name: string
  instance: bigint
  tuningType: ThemePackTuningType
  tuningClass: string
  nameSeed: string
}

export type ThemePackTuningCompileResult =
  | {
      ok: true
      /** Per tuning in input order: its XML, then its SimData when it has one. */
      resources: CompiledThemePackResource[]
      tuningEntries: ThemePackTuningEntry[]
      /** By tuning id. A Map, so an id such as "constructor" never meets an object prototype. */
      resolvedIds: ReadonlyMap<string, ResolvedThemePackTuning>
      /** Tunables the XML set that the SimData row leaves empty. */
      dropped: { tuningId: string; column: string; reason: string }[]
      /** Tunings with no SimData where none is required. */
      skipped: { tuningId: string; gap: ThemePackSimDataGap; reason: string }[]
    }
  | { ok: false; errors: ThemePackTuningError[] }

const UTF8 = new TextEncoder()
const pathOf = (index: number): string => `tunings/tuning-${index}.xml`

/** Puts each safety violation on the tuning whose synthetic path it names, or on the pack. */
function reportViolations(violations: readonly SafetyViolation[], count: number, errors: ThemePackTuningError[], when: string): void {
  for (const v of violations) {
    let at = 'pack'
    for (let i = 0; i < count; i += 1) if (v.file === pathOf(i)) at = `tunings[${i}]`
    errors.push({ code: 'xml-unsafe', at, detail: `${when}: ${v.code}${v.line === null ? '' : ` (line ${v.line})`}: ${v.detail}` })
  }
}

interface Checked {
  index: number
  at: string
  input: ThemePackTuningInput
}

/** Field checks on every entry; returns the entries that passed. */
function checkEntries(tunings: readonly unknown[], errors: ThemePackTuningError[]): Checked[] {
  const checked: Checked[] = []
  const ids = new Set<string>()
  tunings.forEach((raw, index) => {
    const at = `tunings[${index}]`
    if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) {
      errors.push({ code: 'tuning-entry', at, detail: 'is not a tuning entry' })
      return
    }
    const { id, tuningType, tuningClass, name, xml } = raw as Record<string, unknown>
    let ok = true
    const fail = (code: ThemePackTuningErrorCode, detail: string): void => {
      errors.push({ code, at, detail })
      ok = false
    }
    if (typeof id !== 'string' || !THEMEPACK_ID_PATTERN.test(id) || id === THEMEPACK_STRINGS_OWNER) {
      fail('tuning-id', `id is not a lowercase slug, or is the reserved "${THEMEPACK_STRINGS_OWNER}"`)
    } else if (ids.has(id)) {
      fail('duplicate-tuning-id', `id "${id}" is used by another tuning`)
    } else {
      ids.add(id)
    }
    if (!isThemePackTuningType(tuningType)) fail('tuning-type', 'tuningType is not an admitted Theme Pack tuning type')
    if (typeof tuningClass !== 'string' || !THEMEPACK_CLASS_PATTERN.test(tuningClass)) fail('tuning-class', 'tuningClass is not a class name')
    if (name !== undefined && !isThemePackTuningName(name)) fail('tuning-name', 'name is not a printable ASCII tuning name')
    if (typeof xml !== 'string') fail('tuning-entry', 'xml is not text')
    if (ok) checked.push({ index, at, input: raw as unknown as ThemePackTuningInput })
  })
  return checked
}

interface Rewritten {
  checked: Checked
  name: string
  nameSeed: string
  instance: bigint
  xml: string
}

/** Rules for the root tag, the seed, the instance and the `s=` rewrite of one tuning. */
function rewriteTuning(packId: string, checked: Checked, errors: ThemePackTuningError[]): Rewritten | undefined {
  const { at, input } = checked
  const fail = (code: ThemePackTuningErrorCode, detail: string): undefined => {
    errors.push({ code, at, detail })
    return undefined
  }
  const read = readTuningRoot(input.xml)
  if (!read.ok) return fail('xml-root', read.reason)
  const { root } = read
  if (root.tag !== 'I') return fail('xml-root', `the root is <${root.tag}>, not <I>`)
  const i = root.attrs.get('i')?.value
  const c = root.attrs.get('c')?.value
  const n = root.attrs.get('n')?.value
  if (i !== input.tuningType) return fail('xml-mismatch', `the root i= is not "${input.tuningType}"`)
  if (c !== input.tuningClass) return fail('xml-mismatch', `the root c= is not "${input.tuningClass}"`)
  if (!isThemePackTuningName(n)) return fail('tuning-name', 'the root n= is missing or is not a printable ASCII tuning name')
  if (input.name !== undefined && n !== input.name) return fail('xml-mismatch', `the root n= is not "${input.name}"`)

  const nameSeed = makeThemePackTuningSeed(packId, input.id, n)
  const instance = themePackTuningInstance(nameSeed, input.tuningType, input.tuningClass)
  const xml = setRootInstance(input.xml, root, instance)

  // Read the result back: what ships must say exactly what was computed.
  const again = readTuningRoot(xml)
  const attr = (key: string): string | undefined => (again.ok ? again.root.attrs.get(key)?.value : undefined)
  if (!again.ok || again.root.tag !== 'I' || attr('i') !== i || attr('c') !== c || attr('n') !== n || attr('s') !== instance.toString(10)) {
    return fail('internal', 'the rewritten root does not read back as computed')
  }
  return { checked, name: n, nameSeed, instance, xml }
}

/**
 * Compiles a pack's tunings. On success every tuning has its XML resource (`THEMEPACK_TUNING_TYPES[type].typeId`,
 * `tuningGroup`, its seed's instance) and, where its rule allows one and a measured schema encodes it, a SimData
 * resource in its type's SimData group at the same instance and seed. A 'required' companion that cannot be built
 * fails the whole compile.
 */
export function compileThemePackTunings(input: {
  packId: string
  tunings: readonly ThemePackTuningInput[]
  /** 0x00000000 (default) or 0x80000000; both load (plan §4.3 #4). */
  tuningGroup?: number
  compress?: boolean
}): ThemePackTuningCompileResult {
  const errors: ThemePackTuningError[] = []
  try {
    const { packId, tunings, compress } = input
    const tuningGroup = input.tuningGroup ?? 0x00000000
    if (typeof packId !== 'string' || !THEMEPACK_ID_PATTERN.test(packId)) {
      errors.push({ code: 'pack-id', at: 'pack', detail: 'packId is not a lowercase slug' })
    }
    if (!THEMEPACK_TUNING_GROUPS.includes(tuningGroup)) {
      errors.push({ code: 'tuning-group', at: 'pack', detail: 'tuningGroup must be 0x00000000 or 0x80000000' })
    }
    if (!Array.isArray(tunings) || tunings.length === 0) {
      errors.push({ code: 'tuning-list', at: 'pack', detail: 'tunings must be a non-empty list' })
      return { ok: false, errors }
    }
    if (tunings.length > THEMEPACK_TUNING_XML_CAP) {
      errors.push({ code: 'too-many-tunings', at: 'pack', detail: `a pack holds at most ${THEMEPACK_TUNING_XML_CAP} tuning XML files` })
      return { ok: false, errors }
    }

    const checked = checkEntries(tunings, errors)
    if (errors.length > 0) return { ok: false, errors }

    // The XML as given must be safe before its root is read.
    const before = validateTuningXmlFiles(checked.map((c) => ({ path: pathOf(c.index), xml: c.input.xml })))
    if (!before.ok) reportViolations(before.violations, tunings.length, errors, 'the XML')
    if (errors.length > 0) return { ok: false, errors }

    const rewritten: Rewritten[] = []
    const keys = new Map<string, string>()
    for (const c of checked) {
      const done = rewriteTuning(packId, c, errors)
      if (done === undefined) continue
      // No two tunings share an instance, even of different types: their SimData would share one type and one
      // instance, which admission denies as a duplicate key whatever the groups (plan §4.3 #4, rule 10).
      const key = done.instance.toString(10)
      const other = keys.get(key)
      if (other !== undefined) {
        errors.push({ code: 'instance-collision', at: c.at, detail: `its instance is the same as ${other}'s` })
        continue
      }
      keys.set(key, c.at)
      rewritten.push(done)
    }
    if (errors.length > 0) return { ok: false, errors }

    // The XML that ships must be safe too.
    const after = validateTuningXmlFiles(rewritten.map((r) => ({ path: pathOf(r.checked.index), xml: r.xml })))
    if (!after.ok) reportViolations(after.violations, tunings.length, errors, 'the rewritten XML')
    if (errors.length > 0) return { ok: false, errors }

    const resources: CompiledThemePackResource[] = []
    const tuningEntries: ThemePackTuningEntry[] = []
    const resolvedIds = new Map<string, ResolvedThemePackTuning>()
    const dropped: { tuningId: string; column: string; reason: string }[] = []
    const skipped: { tuningId: string; gap: ThemePackSimDataGap; reason: string }[] = []

    for (const r of rewritten) {
      const { id, tuningType, tuningClass } = r.checked.input
      const owner = id
      const xmlData = UTF8.encode(r.xml)
      resources.push({
        resource: { type: THEMEPACK_TUNING_TYPES[tuningType].typeId, group: tuningGroup, instance: r.instance, data: xmlData, compress },
        entry: {
          type: THEMEPACK_TUNING_TYPES[tuningType].typeId,
          group: tuningGroup,
          instance: r.instance,
          byteLength: xmlData.length,
          nameSeed: r.nameSeed,
          owner
        }
      })

      const sim = buildThemePackSimData({ tuningType, tuningClass, xml: r.xml })
      if (sim.kind === 'error') {
        errors.push({ code: 'simdata-required', at: r.checked.at, detail: sim.reason, simDataGap: sim.gap })
      } else if (sim.kind === 'skipped') {
        skipped.push({ tuningId: id, gap: sim.gap, reason: sim.reason })
      } else {
        resources.push({
          resource: { type: THEMEPACK_SIMDATA_TYPE, group: sim.group, instance: r.instance, data: sim.data, compress },
          entry: {
            type: THEMEPACK_SIMDATA_TYPE,
            group: sim.group,
            instance: r.instance,
            byteLength: sim.data.length,
            nameSeed: r.nameSeed,
            owner
          }
        })
        for (const d of sim.dropped) dropped.push({ tuningId: id, column: d.column, reason: d.reason })
      }

      tuningEntries.push({ id, tuningType, tuningClass })
      resolvedIds.set(id, { name: r.name, instance: r.instance, tuningType, tuningClass, nameSeed: r.nameSeed })
    }
    if (errors.length > 0) return { ok: false, errors }
    return { ok: true, resources, tuningEntries, resolvedIds, dropped, skipped }
  } catch (err) {
    errors.push({ code: 'internal', at: 'pack', detail: err instanceof Error ? err.message : String(err) })
    return { ok: false, errors }
  }
}

// Builds one Theme Pack (plan §2, TP-5): its tunings (TP-3) first, so an object can name its own object tuning, then
// each object (TP-2), then ONE shared STBL for every catalog and manifest string, all packed by packDbpf into one
// .package. The bytes are then decoded again and admitThemePack runs on what was decoded, never on what the compilers
// meant to write (plan §2, §7). A denial stops the build with nothing written. An optional .ts4script goes through the
// Mod Maker safety validator unchanged. Pure: it reads and writes no file; the store saves what it returns.
import { encodeStbl, packDbpf, packTs4Script, stblInstanceId, type DbpfResourceInput, type StblEntry } from '../maker/pack.ts'
import type { PythonFileInput, SafetyViolation } from '../maker/safety-validator.ts'
import {
  THEMEPACK_NAMESPACE_PREFIX,
  THEMEPACK_OBJECT_TYPES,
  THEMEPACK_SIMDATA_TYPE,
  THEMEPACK_STBL_GROUP,
  THEMEPACK_STBL_TYPE,
  THEMEPACK_STRINGS_OWNER,
  type ThemePackAdmitInput,
  type ThemePackDenial,
  type ThemePackKey,
  type ThemePackMeshStats,
  type ThemePackObjectEntry,
  type ThemePackResourceEntry,
  type ThemePackTextureStats
} from '../../shared/themepack.ts'
import { decodePackage, type DecodedPackage } from '../studio3d/package/decode.ts'
import type { DonorProfile, MeshLodInput, SwatchCompileInput } from '../studio3d/package/types.ts'
import { admitThemePack } from './admit.ts'
import { compilePackObject, objectStringKeyNames, packStringKey, type CompiledPackObject, type PackCustomTuning } from './objects/index.ts'
import { checkThemePackManifest, sha256Hex, type ThemePackArtifact, type ThemePackManifest } from './store.ts'
import { compileThemePackTunings, type ThemePackTuningInput } from './tuning/compile.ts'

/** The seed name of the pack's one shared string table: `simshelper:pack:<packId>:strings:main`. */
export const THEMEPACK_STBL_SEED_NAME = 'main'

/** What one object of the manifest is made of. Its category, lamp flag and color count come from the manifest. */
export interface ThemePackObjectSource {
  id: string
  title: string
  description: string
  price: number
  lods: readonly MeshLodInput[]
  swatches: readonly SwatchCompileInput[]
  donor: DonorProfile
  /** Tests only: compile with an unmeasured placeholder donor. */
  allowPlaceholderDonor?: boolean
}

export interface ThemePackLocaleStrings {
  /** The STBL locale byte, 1..255 (English, 0x00, is always built from the manifest). */
  locale: number
  /** Keys are manifest string keys or `<objectId>:title` / `<objectId>:description`. */
  strings: readonly { key: string; text: string }[]
}

export interface ThemePackBuildInput {
  manifest: ThemePackManifest
  /** One per manifest object, by id. */
  objects: readonly ThemePackObjectSource[]
  /** One per manifest tuning, by id: its XML. */
  tunings: readonly { id: string; xml: string }[]
  /** Optional more locales of the shared STBL, each with the same seed and its own locale byte. */
  locales?: readonly ThemePackLocaleStrings[]
  /** The Python files of the manifest's one .ts4script, when it has one. */
  scriptFiles?: readonly PythonFileInput[]
  /** Base-game keys the pack must never reuse, on top of each object's donor keys. */
  donorKeys?: readonly ThemePackKey[]
  /** Whether packDbpf may zlib-compress resources (default true). */
  compress?: boolean
}

export type ThemePackBuildWhy =
  | 'invalid-manifest'
  | 'invalid-input'
  | 'tuning-error'
  | 'object-error'
  | 'string-collision'
  | 'script-unsafe'
  | 'pack-error'
  | 'decode-error'
  | 'admit-denied'

export interface ThemePackBuildIssue {
  at: string
  detail: string
  code?: string
}

export interface ThemePackBuildWarning {
  code: 'simdata-dropped' | 'simdata-skipped'
  tuningId: string
  /** The SimData column left empty, for 'simdata-dropped'. */
  column?: string
  detail: string
}

export interface ThemePackBuildStats {
  packageBytes: number
  resources: number
  objects: number
  tunings: number
  simData: number
  /** Entries in the English STBL. */
  strings: number
  /** STBL locales, English included. */
  locales: number
  hasScript: boolean
}

export type ThemePackBuildResult =
  | {
      ok: true
      manifest: ThemePackManifest
      /** `<packId>.package`, then the .ts4script when there is one: ready for store.saveBuild / writeArtifacts. */
      artifacts: ThemePackArtifact[]
      /** SHA-256 of the .package. */
      sha256: string
      stats: ThemePackBuildStats
      /** SimData tunables left empty or companions skipped. They never block a build (Tyler, 2026-11-30). */
      warnings: ThemePackBuildWarning[]
    }
  | { ok: false; why: Exclude<ThemePackBuildWhy, 'admit-denied' | 'script-unsafe'>; issues: ThemePackBuildIssue[] }
  | { ok: false; why: 'script-unsafe'; issues: ThemePackBuildIssue[]; violations: readonly SafetyViolation[] }
  | { ok: false; why: 'admit-denied'; denials: readonly ThemePackDenial[] }

interface Written {
  resource: DbpfResourceInput
  entry: ThemePackResourceEntry
}

const keyOf = (k: { type: number; group: number; instance: bigint }): string => `${k.type >>> 0}:${k.group >>> 0}:${k.instance}`
const errorText = (err: unknown): string => (err instanceof Error ? err.message : String(err))

/** The seed of the pack's one shared STBL. Every locale uses it; only the locale byte in the instance differs. */
export function themePackStblSeed(packId: string): string {
  return `${THEMEPACK_NAMESPACE_PREFIX}${packId}:${THEMEPACK_STRINGS_OWNER}:${THEMEPACK_STBL_SEED_NAME}`
}

/** The sources line up with the manifest one for one, by id. */
function checkSources(manifest: ThemePackManifest, input: ThemePackBuildInput): ThemePackBuildIssue[] {
  const issues: ThemePackBuildIssue[] = []
  const objects = Array.isArray(input.objects) ? input.objects : []
  const tunings = Array.isArray(input.tunings) ? input.tunings : []
  if (objects.length !== manifest.objects.length) issues.push({ at: 'objects', detail: 'there must be one object source per manifest object' })
  if (tunings.length !== manifest.tunings.length) issues.push({ at: 'tunings', detail: 'there must be one tuning XML per manifest tuning' })
  manifest.objects.forEach((object, i) => {
    const found = objects.filter((o) => o?.id === object.id)
    if (found.length !== 1) return void issues.push({ at: `objects[${i}]`, detail: `object "${object.id}" needs exactly one source` })
    const swatches = found[0]!.swatches
    if (!Array.isArray(swatches) || swatches.length !== object.swatches) {
      issues.push({ at: `objects[${i}]`, detail: `object "${object.id}" has ${object.swatches} colors in the manifest` })
    }
  })
  manifest.tunings.forEach((tuning, i) => {
    const found = tunings.filter((t) => t?.id === tuning.id)
    if (found.length !== 1 || typeof found[0]!.xml !== 'string') issues.push({ at: `tunings[${i}]`, detail: `tuning "${tuning.id}" needs exactly one XML` })
  })
  if ((manifest.script === undefined) !== (input.scriptFiles === undefined || input.scriptFiles.length === 0)) {
    issues.push({ at: 'script', detail: 'script files are given exactly when the manifest names a script' })
  }
  return issues
}

/**
 * Builds the English STBL and any more locales, all on one seed. Every key is checked for a collision, by hash, with
 * every other key in its table.
 */
function buildStrings(
  manifest: ThemePackManifest,
  objects: readonly CompiledPackObject[],
  locales: readonly ThemePackLocaleStrings[]
): { ok: true; written: Written[]; englishCount: number } | { ok: false; why: 'string-collision' | 'invalid-input'; issues: ThemePackBuildIssue[] } {
  const { packId } = manifest
  const issues: ThemePackBuildIssue[] = []
  const english = new Map<number, { text: string; from: string }>()
  const add = (key: number, text: string, from: string): void => {
    const other = english.get(key)
    if (other !== undefined) issues.push({ at: from, detail: `its string key 0x${key.toString(16)} is the same as ${other.from}'s` })
    else english.set(key, { text, from })
  }
  for (const [i, object] of objects.entries()) for (const s of object.strings) add(s.key, s.text, `objects[${i}]`)
  manifest.strings.forEach((s, i) => add(packStringKey(packId, s.key), s.text, `strings[${i}]`))
  if (issues.length > 0) return { ok: false, why: 'string-collision', issues }

  // The key names another locale may use, by hash.
  const known = new Set<number>(english.keys())
  const keyFor = (name: string): number | null => {
    try {
      const key = packStringKey(packId, name)
      return known.has(key) ? key : null
    } catch {
      return null
    }
  }
  for (const object of manifest.objects) {
    const names = objectStringKeyNames(object.id)
    if (keyFor(names.title) === null || keyFor(names.description) === null) issues.push({ at: 'strings', detail: `object "${object.id}" has no catalog text` })
  }

  const seed = themePackStblSeed(packId)
  const table = (locale: number, entries: readonly StblEntry[]): Written => {
    const instance = stblInstanceId(seed, locale)
    const data = encodeStbl(entries)
    return {
      resource: { type: THEMEPACK_STBL_TYPE, group: THEMEPACK_STBL_GROUP, instance, data },
      entry: { type: THEMEPACK_STBL_TYPE, group: THEMEPACK_STBL_GROUP, instance, byteLength: data.length, nameSeed: seed, owner: THEMEPACK_STRINGS_OWNER, stblLocale: locale }
    }
  }
  const written: Written[] = [table(0x00, [...english.entries()].map(([key, v]) => ({ key, text: v.text })))]

  const seenLocales = new Set<number>()
  locales.forEach((loc, i) => {
    const at = `locales[${i}]`
    if (typeof loc !== 'object' || loc === null || !Number.isInteger(loc.locale) || loc.locale < 1 || loc.locale > 0xff || !Array.isArray(loc.strings)) {
      return void issues.push({ at, detail: 'a locale is a byte 1..255 with a list of strings' })
    }
    if (seenLocales.has(loc.locale)) return void issues.push({ at, detail: `locale ${loc.locale} is given twice` })
    seenLocales.add(loc.locale)
    const entries = new Map<number, string>()
    for (const s of loc.strings) {
      const key = typeof s?.key === 'string' ? keyFor(s.key) : null
      if (key === null || typeof s.text !== 'string') return void issues.push({ at, detail: 'every key must be one the English table has' })
      if (entries.has(key)) return void issues.push({ at, detail: `key "${s.key}" is given twice` })
      entries.set(key, s.text)
    }
    written.push(table(loc.locale, [...entries].map(([key, text]) => ({ key, text }))))
  })
  if (issues.length > 0) return { ok: false, why: 'invalid-input', issues }
  return { ok: true, written, englishCount: english.size }
}

/**
 * The admission input, read from the decoded bytes. Type, group, instance and size are the decoded entry's; only the
 * seed and owner are looked up by key in what was written. Each object gets one `textures` entry per decoded DST and
 * one `meshes` entry per decoded MLOD, whose LOD is the one its MODL names for it (via the donor's LOD ids). An MLOD
 * no MODL of its object names gets LOD -1, which admission denies.
 */
function admitInputFromDecoded(
  manifest: ThemePackManifest,
  packageBytes: number,
  decoded: DecodedPackage,
  written: readonly Written[],
  donors: ReadonlyMap<string, DonorProfile>,
  donorKeys: readonly ThemePackKey[]
): { ok: true; input: ThemePackAdmitInput } | { ok: false; issues: ThemePackBuildIssue[] } {
  const issues: ThemePackBuildIssue[] = []
  const meta = new Map(written.map((w) => [keyOf(w.entry), w.entry]))
  if (decoded.resources.length !== written.length) {
    issues.push({ at: 'pack', detail: `decoded ${decoded.resources.length} resources, but ${written.length} were written` })
  }
  const resources: ThemePackResourceEntry[] = []
  const seen = new Set<string>()
  for (const r of decoded.resources) {
    const key = keyOf(r.entry)
    if (r.decoded.kind === 'error') issues.push({ at: `resources[${r.index}]`, detail: `${r.decoded.type} did not decode: ${r.decoded.message}` })
    const m = meta.get(key)
    if (m === undefined || seen.has(key)) {
      issues.push({ at: `resources[${r.index}]`, detail: 'decoded a resource nobody wrote' })
      continue
    }
    seen.add(key)
    resources.push({
      type: r.entry.type,
      group: r.entry.group,
      instance: r.entry.instance,
      byteLength: r.entry.data.length,
      nameSeed: m.nameSeed,
      owner: m.owner,
      ...(m.stblLocale !== undefined ? { stblLocale: m.stblLocale } : {})
    })
  }
  if (issues.length > 0) return { ok: false, issues }

  const ownerOf = (k: { type: number; group: number; instance: bigint }): string | undefined => meta.get(keyOf(k))?.owner
  const objects: ThemePackObjectEntry[] = manifest.objects.map((object) => {
    const mine = decoded.resources.filter((r) => ownerOf(r.entry) === object.id)
    const lodIds = donors.get(object.id)!.rcol.lodIds
    const lodOfMlod = new Map<string, number>()
    for (const r of mine) {
      if (r.decoded.kind !== 'MODL') continue
      for (const { lod, target } of r.decoded.value.lods) {
        if (target.kind !== 'external' || target.key.type !== THEMEPACK_OBJECT_TYPES.MLOD) continue
        lodOfMlod.set(keyOf(target.key), lodIds.indexOf(lod.lodId))
      }
    }
    const meshes: ThemePackMeshStats[] = []
    const textures: ThemePackTextureStats[] = []
    for (const r of mine) {
      if (r.decoded.kind === 'DST') {
        const h = r.decoded.value.header
        textures.push({ width: h.dwWidth, height: h.dwHeight, fourCC: h.fourCC })
      } else if (r.decoded.kind === 'MLOD') {
        let vertices = 0
        let triangles = 0
        for (const mesh of r.decoded.value.lod.meshes) {
          vertices += mesh.vertexCount
          triangles += mesh.primitiveCount
        }
        meshes.push({ lod: lodOfMlod.get(keyOf(r.entry)) ?? -1, vertices, triangles })
      }
    }
    return { id: object.id, category: object.category, isLamp: object.isLamp, meshes, textures }
  })

  return {
    ok: true,
    input: {
      packId: manifest.packId,
      packageBytes,
      resources,
      objects,
      tunings: manifest.tunings.map(({ id, tuningType, tuningClass }) => ({ id, tuningType, tuningClass })),
      donorKeys
    }
  }
}

/** Builds and admits one Theme Pack. Never throws and never writes; a refusal says why. */
export function buildThemePack(input: ThemePackBuildInput): ThemePackBuildResult {
  try {
    return build(input)
  } catch (err) {
    return { ok: false, why: 'pack-error', issues: [{ at: 'pack', detail: errorText(err) }] }
  }
}

function build(input: ThemePackBuildInput): ThemePackBuildResult {
  if (typeof input !== 'object' || input === null) return { ok: false, why: 'invalid-input', issues: [{ at: 'input', detail: 'is not a build request' }] }
  const checked = checkThemePackManifest(input.manifest)
  if (!checked.ok) return { ok: false, why: 'invalid-manifest', issues: checked.issues }
  const manifest = checked.manifest
  const { packId } = manifest
  const sourceIssues = checkSources(manifest, input)
  if (sourceIssues.length > 0) return { ok: false, why: 'invalid-input', issues: sourceIssues }

  const written: Written[] = []
  const warnings: ThemePackBuildWarning[] = []

  // 1. Tunings first: an object that names its own tuning needs that tuning's name and instance.
  const resolved = new Map<string, PackCustomTuning>()
  let simData = 0
  if (manifest.tunings.length > 0) {
    const tunings: ThemePackTuningInput[] = manifest.tunings.map((t) => ({
      id: t.id,
      tuningType: t.tuningType,
      tuningClass: t.tuningClass,
      name: t.name,
      xml: input.tunings.find((x) => x.id === t.id)!.xml
    }))
    const compiled = compileThemePackTunings({ packId, tunings, ...(input.compress !== undefined ? { compress: input.compress } : {}) })
    if (!compiled.ok) return { ok: false, why: 'tuning-error', issues: compiled.errors.map((e) => ({ at: e.at, detail: e.detail, code: e.code })) }
    for (const r of compiled.resources) {
      written.push(r)
      if (r.entry.type === THEMEPACK_SIMDATA_TYPE) simData += 1
    }
    for (const [id, t] of compiled.resolvedIds) resolved.set(id, { name: t.name, id: t.instance })
    for (const d of compiled.dropped) warnings.push({ code: 'simdata-dropped', tuningId: d.tuningId, column: d.column, detail: d.reason })
    for (const s of compiled.skipped) warnings.push({ code: 'simdata-skipped', tuningId: s.tuningId, detail: s.reason })
  }

  // 2. Objects, each linked to its own object tuning when the manifest says so.
  const objects: CompiledPackObject[] = []
  const donors = new Map<string, DonorProfile>()
  const objectIssues: ThemePackBuildIssue[] = []
  manifest.objects.forEach((object, i) => {
    const source = input.objects.find((o) => o.id === object.id)!
    let customTuning: PackCustomTuning | undefined
    if (object.tuningId !== undefined) {
      customTuning = resolved.get(object.tuningId)
      if (customTuning === undefined) return void objectIssues.push({ at: `objects[${i}]`, detail: `tuning "${object.tuningId}" did not compile` })
    }
    const result = compilePackObject({
      packId,
      objectId: object.id,
      category: object.category,
      isLamp: object.isLamp,
      title: source.title,
      description: source.description,
      price: source.price,
      lods: source.lods,
      swatches: source.swatches,
      donor: source.donor,
      ...(customTuning !== undefined ? { customTuning } : {}),
      ...(source.allowPlaceholderDonor !== undefined ? { allowPlaceholderDonor: source.allowPlaceholderDonor } : {}),
      ...(input.compress !== undefined ? { compress: input.compress } : {})
    })
    if (!result.ok) {
      for (const issue of result.issues) objectIssues.push({ at: `objects[${i}]`, detail: issue.detail, code: issue.code })
      return
    }
    objects.push(result.object)
    donors.set(object.id, source.donor)
    written.push(...result.object.resources)
  })
  if (objectIssues.length > 0) return { ok: false, why: 'object-error', issues: objectIssues }

  // 3. One shared STBL, English plus any more locales, all on one seed.
  const strings = buildStrings(manifest, objects, input.locales ?? [])
  if (!strings.ok) return { ok: false, why: strings.why, issues: strings.issues }
  written.push(...strings.written)

  // 4. One .package, packed by the one generic writer.
  const keys = new Set<string>()
  for (const w of written) {
    if (keys.has(keyOf(w.entry))) return { ok: false, why: 'pack-error', issues: [{ at: 'pack', detail: `two resources share the key ${keyOf(w.entry)}` }] }
    keys.add(keyOf(w.entry))
  }
  let bytes: Uint8Array
  try {
    bytes = packDbpf(written.map((w) => w.resource))
  } catch (err) {
    return { ok: false, why: 'pack-error', issues: [{ at: 'pack', detail: errorText(err) }] }
  }

  // 5. Decode the bytes again and admit what was decoded.
  let decoded: DecodedPackage
  try {
    decoded = decodePackage(bytes)
  } catch (err) {
    return { ok: false, why: 'decode-error', issues: [{ at: 'pack', detail: errorText(err) }] }
  }
  const donorKeys = new Map<string, ThemePackKey>()
  for (const k of [...objects.flatMap((o) => o.donorKeys), ...(input.donorKeys ?? [])]) donorKeys.set(keyOf(k), k)
  const admitInput = admitInputFromDecoded(manifest, bytes.length, decoded, written, donors, [...donorKeys.values()])
  if (!admitInput.ok) return { ok: false, why: 'decode-error', issues: admitInput.issues }
  const verdict = admitThemePack(admitInput.input)
  if (!verdict.allowed) return { ok: false, why: 'admit-denied', denials: verdict.denials }

  // 6. The optional .ts4script, through the Mod Maker safety validator unchanged.
  const artifacts: ThemePackArtifact[] = [{ name: `${packId}.package`, bytes }]
  if (manifest.script !== undefined) {
    const script = packTs4Script(input.scriptFiles!)
    if (!script.ok) {
      if (script.why === 'safety-blocked') {
        return { ok: false, why: 'script-unsafe', issues: [{ at: 'script', detail: script.detail }], violations: script.violations ?? [] }
      }
      return { ok: false, why: 'pack-error', issues: [{ at: 'script', detail: script.detail }] }
    }
    artifacts.push({ name: manifest.script.file, bytes: script.bytes })
  }

  return {
    ok: true,
    manifest,
    artifacts,
    sha256: sha256Hex(bytes),
    stats: {
      packageBytes: bytes.length,
      resources: decoded.resources.length,
      objects: manifest.objects.length,
      tunings: manifest.tunings.length,
      simData,
      strings: strings.englishCount,
      locales: strings.written.length,
      hasScript: manifest.script !== undefined
    },
    warnings
  }
}

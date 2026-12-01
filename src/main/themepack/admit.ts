// The verdict on whether a compiled Theme Pack may enter Mods. Normative rules: docs/plan/v0.7.0-theme-pack.md §4
// (rule numbers below refer to §4.4). Contract types, caps and deny codes: src/shared/themepack.ts.
//
// Pure, synchronous and fail-closed. It allows only when every rule holds, lists every denial otherwise, and never
// throws: anything it cannot read becomes an `input-unreadable` denial. An array never counts as a pack, an entry, a
// mesh, a texture or a key. No list is walked past its cap: a list over its cap gets one denial first, and only then
// is the walk cut short. Every branch that skips a check is reached only after a denial was already recorded, and a
// final backstop refuses to allow unless each resource's seed-to-instance match was positively verified.
import { fnv32, fnv64Bit62, fnv64HighBit, stblInstanceId } from '../maker/pack.ts'
import {
  THEMEPACK_CAPS,
  THEMEPACK_CLASS_PATTERN,
  THEMEPACK_FORBIDDEN_TYPES,
  THEMEPACK_ID_PATTERN,
  THEMEPACK_ID_RANGES,
  THEMEPACK_NAMESPACE_PREFIX,
  THEMEPACK_OBJECT_TYPES,
  THEMEPACK_SIMDATA_TYPE,
  THEMEPACK_STBL_GROUP,
  THEMEPACK_STBL_TYPE,
  THEMEPACK_STRINGS_OWNER,
  THEMEPACK_TUNING_GROUPS,
  THEMEPACK_TUNING_TYPES,
  themePackIdWidth,
  themePackSimDataRule
} from '../../shared/themepack.ts'
import type {
  ThemePackAdmitInput,
  ThemePackAdmitVerdict,
  ThemePackDenial,
  ThemePackDenyCode,
  ThemePackIdWidth,
  ThemePackTuningType,
  ThemePackTuningTypeInfo
} from '../../shared/themepack.ts'

type Loose = Record<string, unknown>
type Deny = (code: ThemePackDenyCode, at: string, detail: string) => void

const U32_MAX = 0xffffffff
const U64_MAX = 0xffffffffffffffffn
const PRINTABLE_ASCII = /^[\x20-\x7e]*$/
const UNREADABLE = 'the pack description could not be read'

/** §4.1: "an object" is a non-null, non-array object. */
const isObject = (v: unknown): v is Loose => typeof v === 'object' && v !== null && !Array.isArray(v)
const isInt = (v: unknown, min: number, max: number): v is number =>
  typeof v === 'number' && Number.isSafeInteger(v) && v >= min && v <= max
const isU32 = (v: unknown): v is number => isInt(v, 0, U32_MAX)
const isU64 = (v: unknown): v is bigint => typeof v === 'bigint' && v >= 0n && v <= U64_MAX

/**
 * How many entries of a list may be walked (§4.1): never more than its cap, and none when the length is not a
 * count. The caller records the list's denial before it relies on a shortened walk.
 */
const walkLength = (count: unknown, cap: number): number =>
  isInt(count, 0, Number.MAX_SAFE_INTEGER) ? Math.min(count, cap) : 0

/** Describes an untrusted value for a detail line without ever calling its own toString (which could throw). */
function show(v: unknown): string {
  if (typeof v === 'string') return JSON.stringify(v.length > 60 ? `${v.slice(0, 60)}...` : v)
  if (typeof v === 'number' || typeof v === 'boolean' || typeof v === 'bigint') return String(v)
  return v === null ? 'null' : typeof v
}

// ── Type tables. Maps and Sets, so an untrusted name such as "constructor" or "__proto__" never resolves.

interface TuningType {
  name: ThemePackTuningType
  info: ThemePackTuningTypeInfo
}

const OBJECT_TYPE_IDS: ReadonlySet<number> = new Set<number>(Object.values(THEMEPACK_OBJECT_TYPES))
const FORBIDDEN_TYPE_IDS: ReadonlySet<number> = new Set<number>(Object.values(THEMEPACK_FORBIDDEN_TYPES))
const TUNING_TYPES_BY_NAME = new Map<string, TuningType>()
const TUNING_TYPE_IDS = new Set<number>()
for (const [name, info] of Object.entries(THEMEPACK_TUNING_TYPES)) {
  TUNING_TYPES_BY_NAME.set(name, { name: name as ThemePackTuningType, info })
  TUNING_TYPE_IDS.add(info.typeId)
}

type ResourceKind = 'forbidden' | 'unknown' | 'object' | 'stbl' | 'simdata' | 'tuning'

/** Rule 8. Forbidden wins; a type that is not a uint32 is unknown. */
function kindOf(type: unknown): ResourceKind {
  if (!isU32(type)) return 'unknown'
  if (FORBIDDEN_TYPE_IDS.has(type)) return 'forbidden'
  if (OBJECT_TYPE_IDS.has(type)) return 'object'
  if (type === THEMEPACK_STBL_TYPE) return 'stbl'
  if (type === THEMEPACK_SIMDATA_TYPE) return 'simdata'
  return TUNING_TYPE_IDS.has(type) ? 'tuning' : 'unknown'
}

// ── IDs (§4.2)

function expectedId(width: ThemePackIdWidth, seed: string): bigint {
  if (width === 64) return fnv64HighBit(seed)
  if (width === 63) return fnv64Bit62(seed)
  if (width === 32) return BigInt((fnv32(seed) | 0x80000000) >>> 0)
  return BigInt(((fnv32(seed) & 0x3fffffff) | 0x40000000) >>> 0)
}

/**
 * True only when the instance is in its width's range and equals its seed's hash. Out of range is reported alone.
 * `seed` is undefined when the seed already failed rule 12, in which case nothing can be verified.
 */
function verifyId(width: ThemePackIdWidth, instance: bigint, seed: string | undefined, at: string, deny: Deny): boolean {
  const range = THEMEPACK_ID_RANGES[width]
  if (instance < range.min || instance > range.max) {
    deny('instance-width', at, `instance is outside the ${width}-bit custom ID range`)
    return false
  }
  if (seed === undefined) return false
  if (instance !== expectedId(width, seed)) {
    deny('instance-hash', at, `instance is not the ${width}-bit hash of its nameSeed`)
    return false
  }
  return true
}

// ── Parts (objects and tunings) and the resources each owns

/** A resource as its owning part sees it. `type` is a uint32 of a known kind; the rest may still be invalid. */
interface Owned {
  index: number
  kind: ResourceKind
  type: number
  group: unknown
  instance: unknown
  nameSeed: unknown
}

type Part =
  | { kind: 'object' }
  /** `type` is undefined for an unadmitted tuningType; `width` is undefined unless type and class are both good. */
  | { kind: 'tuning'; type: TuningType | undefined; width: ThemePackIdWidth | undefined }

interface ObjectState {
  index: number
  /** Undefined when the id is bad, so the entry can own nothing. */
  id: string | undefined
  /** Undefined when isLamp is not a boolean. */
  isLamp: boolean | undefined
}

interface TuningState {
  index: number
  id: string | undefined
  type: TuningType | undefined
  /** Undefined when the class is bad. */
  tuningClass: string | undefined
}

interface Registry {
  parts: Map<string, Part>
  owned: Map<string, Owned[]>
  ids: Set<string>
}

/** Rule 6. Returns the id when it is usable; the first part to claim an id keeps it. */
function registerPart(id: unknown, part: Part, at: string, registry: Registry, deny: Deny): string | undefined {
  if (typeof id !== 'string' || !THEMEPACK_ID_PATTERN.test(id) || id === THEMEPACK_STRINGS_OWNER) {
    deny('part-id', at, `id ${show(id)} is not a lowercase slug, or is the reserved "${THEMEPACK_STRINGS_OWNER}"`)
    return undefined
  }
  if (registry.ids.has(id)) {
    deny('duplicate-part-id', at, `id ${show(id)} is already used by another object or tuning`)
    return id
  }
  registry.ids.add(id)
  registry.parts.set(id, part)
  registry.owned.set(id, [])
  return id
}

/** The most triangles one LOD may carry; 0 (nothing fits) when the category or LOD is unknown (rules 18, 22). */
function triangleCap(category: unknown, lod: unknown): number {
  if (lod === 1) return THEMEPACK_CAPS.maxLod1Triangles
  if (lod === 2) return THEMEPACK_CAPS.maxLod2Triangles
  if (lod !== 0) return 0
  if (category === 'decor') return THEMEPACK_CAPS.maxLod0TrianglesDecor
  return category === 'seating' ? THEMEPACK_CAPS.maxLod0TrianglesSeating : 0
}

/** Rules 21 and 22. */
function checkMeshes(meshes: readonly unknown[], category: unknown, at: string, deny: Deny): void {
  const length: unknown = meshes.length
  if (!isInt(length, 1, THEMEPACK_CAPS.maxLodsPerObject)) {
    deny('object-lods', at, `meshes must hold 1..${THEMEPACK_CAPS.maxLodsPerObject} LODs`)
  }
  const count = walkLength(length, THEMEPACK_CAPS.maxLodsPerObject)
  const lods = new Set<unknown>()
  for (let m = 0; m < count; m += 1) {
    const mesh: unknown = meshes[m]
    if (!isObject(mesh)) {
      deny('object-mesh', at, `meshes[${m}] is not a mesh entry`)
      continue
    }
    const { lod, vertices, triangles } = mesh
    if (lod !== 0 && lod !== 1 && lod !== 2) deny('object-lods', at, `meshes[${m}] lod must be 0, 1 or 2`)
    else if (lods.has(lod)) deny('object-lods', at, `meshes[${m}] repeats LOD ${lod}`)
    lods.add(lod)
    if (!isInt(vertices, 1, THEMEPACK_CAPS.maxVerticesPerLod)) deny('object-mesh', at, `meshes[${m}] vertices is out of range`)
    if (!isInt(triangles, 1, triangleCap(category, lod))) deny('object-mesh', at, `meshes[${m}] triangles is out of range for its LOD and category`)
  }
  if (!lods.has(0)) deny('object-lods', at, 'meshes must include LOD 0')
}

/** Rule 23. */
function checkTextures(textures: readonly unknown[], at: string, deny: Deny): void {
  const length: unknown = textures.length
  if (!isInt(length, 1, THEMEPACK_CAPS.maxTexturesPerObject)) {
    deny('object-texture', at, `textures must hold 1..${THEMEPACK_CAPS.maxTexturesPerObject} entries`)
  }
  const count = walkLength(length, THEMEPACK_CAPS.maxTexturesPerObject)
  for (let t = 0; t < count; t += 1) {
    const texture: unknown = textures[t]
    if (!isObject(texture)) {
      deny('object-texture', at, `textures[${t}] is not a texture entry`)
      continue
    }
    const { width, height, fourCC } = texture
    if (!isInt(width, 1, THEMEPACK_CAPS.maxTextureWidth)) deny('object-texture', at, `textures[${t}] width is out of range`)
    if (!isInt(height, 1, THEMEPACK_CAPS.maxTextureHeight)) deny('object-texture', at, `textures[${t}] height is out of range`)
    if (fourCC !== 'DST1' && fourCC !== 'DST5') deny('object-texture', at, `textures[${t}] fourCC must be DST1 or DST5`)
  }
}

/** Rules 6, 17, 18, 21-23 for each object entry. */
function checkObjectEntries(objects: readonly unknown[], count: number, registry: Registry, deny: Deny): ObjectState[] {
  const states: ObjectState[] = []
  for (let i = 0; i < count; i += 1) {
    const at = `objects[${i}]`
    const entry: unknown = objects[i]
    if (!isObject(entry)) {
      deny('object-entry', at, 'is not an object entry')
      continue
    }
    const { id, category, isLamp, meshes, textures } = entry
    const partId = registerPart(id, { kind: 'object' }, at, registry, deny)
    if (category !== 'decor' && category !== 'seating') deny('object-category', at, 'category must be decor or seating')
    if (typeof isLamp !== 'boolean') deny('object-entry', at, 'isLamp must be a boolean')
    if (Array.isArray(meshes)) checkMeshes(meshes, category, at, deny)
    else deny('object-entry', at, 'meshes must be a list')
    if (Array.isArray(textures)) checkTextures(textures, at, deny)
    else deny('object-entry', at, 'textures must be a list')
    states.push({ index: i, id: partId, isLamp: typeof isLamp === 'boolean' ? isLamp : undefined })
  }
  return states
}

/** Rules 6 and 26 for each tuning entry. */
function checkTuningEntries(tunings: readonly unknown[], count: number, registry: Registry, deny: Deny): TuningState[] {
  const states: TuningState[] = []
  for (let i = 0; i < count; i += 1) {
    const at = `tunings[${i}]`
    const entry: unknown = tunings[i]
    if (!isObject(entry)) {
      deny('tuning-entry', at, 'is not a tuning entry')
      continue
    }
    const { id, tuningType, tuningClass } = entry
    const type = typeof tuningType === 'string' ? TUNING_TYPES_BY_NAME.get(tuningType) : undefined
    if (type === undefined) deny('tuning-type', at, `tuningType ${show(tuningType)} is not an admitted tuning type`)
    const cls = typeof tuningClass === 'string' && THEMEPACK_CLASS_PATTERN.test(tuningClass) ? tuningClass : undefined
    if (cls === undefined) deny('tuning-class', at, `tuningClass ${show(tuningClass)} is not a class name`)
    const width = type !== undefined && cls !== undefined ? themePackIdWidth(type.name, cls) : undefined
    const partId = registerPart(id, { kind: 'tuning', type, width }, at, registry, deny)
    states.push({ index: i, id: partId, type, tuningClass: cls })
  }
  return states
}

// ── Donor keys (rule 5)

interface Donors {
  /** `type:instance`, for every resource but STBL. */
  anyGroup: Set<string>
  /** `type:group:instance`, for STBL. */
  exact: Set<string>
}

function readDonorKeys(donorKeys: unknown, deny: Deny): Donors {
  const donors: Donors = { anyGroup: new Set(), exact: new Set() }
  if (donorKeys === undefined) return donors
  if (!Array.isArray(donorKeys)) {
    deny('donor-keys', 'pack', 'donorKeys must be a list when given')
    return donors
  }
  const list: readonly unknown[] = donorKeys
  const length: unknown = list.length
  // Over the cap no key is read at all: the pack is already denied, and nothing is walked for a list that long.
  if (!isInt(length, 0, THEMEPACK_CAPS.maxDonorKeys)) {
    deny('donor-keys', 'pack', `donorKeys must hold at most ${THEMEPACK_CAPS.maxDonorKeys} keys`)
    return donors
  }
  const count = walkLength(length, THEMEPACK_CAPS.maxDonorKeys)
  for (let d = 0; d < count; d += 1) {
    const key: unknown = list[d]
    if (!isObject(key)) {
      deny('donor-keys', `donorKeys[${d}]`, 'is not a resource key')
      continue
    }
    const { type, group, instance } = key
    if (isU32(type) && isU32(group) && isU64(instance)) {
      donors.anyGroup.add(`${type}:${instance}`)
      donors.exact.add(`${type}:${group}:${instance}`)
    } else {
      deny('donor-keys', `donorKeys[${d}]`, 'needs a uint32 type and group and a uint64 instance')
    }
  }
  return donors
}

// ── Resources (rules 7-16, 24, 29)

interface StblSeen {
  index: number
  /** Undefined when the locale byte is bad. */
  locale: number | undefined
  nameSeed: unknown
}

/** Returns how many resources had their kind, owner, seed and instance all positively verified. */
function checkResources(
  resources: readonly unknown[],
  count: number,
  packId: string | undefined,
  donors: Donors,
  registry: Registry,
  deny: Deny
): number {
  let verifiedCount = 0
  const seenExact = new Set<string>()
  const seenAnyGroup = new Set<string>()
  const stbls: StblSeen[] = []

  for (let i = 0; i < count; i += 1) {
    const at = `resources[${i}]`
    const resource: unknown = resources[i]
    if (!isObject(resource)) {
      deny('resource-entry', at, 'is not a resource entry')
      continue
    }
    const { type, group, instance, byteLength, nameSeed, owner, stblLocale } = resource

    // Rule 8.
    const kind = kindOf(type)
    if (kind === 'forbidden') deny('forbidden-type', at, `type ${show(type)} would override game content`)
    if (kind === 'unknown') deny('unknown-type', at, `type ${show(type)} is not a Theme Pack resource type`)

    // Rule 9.
    const groupOk = isU32(group)
    if (!groupOk) deny('group', at, 'group is not a uint32')
    const instanceOk = isU64(instance)
    if (!instanceOk) deny('instance', at, 'instance is not a uint64 bigint')
    if (!isInt(byteLength, 0, THEMEPACK_CAPS.maxPackageBytes)) deny('byte-length', at, 'byteLength is out of range')

    // Rules 10 and 11.
    if (isU32(type) && isU64(instance)) {
      const anyGroupKey = `${type}:${instance}`
      const exactKey = isU32(group) ? `${type}:${group}:${instance}` : undefined
      let duplicate = false
      if (exactKey !== undefined) {
        duplicate = seenExact.has(exactKey)
        seenExact.add(exactKey)
      }
      if (kind === 'tuning' || kind === 'simdata') {
        if (seenAnyGroup.has(anyGroupKey)) duplicate = true
        seenAnyGroup.add(anyGroupKey)
      }
      if (duplicate) deny('duplicate-key', at, 'another resource already has this key')
      const collides = kind === 'stbl' ? exactKey !== undefined && donors.exact.has(exactKey) : donors.anyGroup.has(anyGroupKey)
      if (collides) deny('donor-collision', at, 'reuses a base-game donor key')
    }

    // Rule 13.
    let part: Part | 'strings' | undefined
    if (typeof owner === 'string') part = owner === THEMEPACK_STRINGS_OWNER ? 'strings' : registry.parts.get(owner)
    let fits = false
    if (part === undefined) {
      deny('owner', at, `owner ${show(owner)} is not an object, a tuning or "${THEMEPACK_STRINGS_OWNER}"`)
    } else {
      if (part === 'strings') fits = kind === 'stbl'
      else if (part.kind === 'object') fits = kind === 'object'
      else fits = kind === 'simdata' || (kind === 'tuning' && part.type !== undefined && type === part.type.info.typeId)
      if (!fits) deny('owner-type', at, `type ${show(type)} does not belong to owner ${show(owner)}`)
      if (part !== 'strings' && typeof owner === 'string' && isU32(type)) {
        registry.owned.get(owner)?.push({ index: i, kind, type, group, instance, nameSeed })
      }
    }

    // Rule 12 (§4.2). `seed` is set only when the seed is good.
    let seed: string | undefined
    if (packId !== undefined && typeof owner === 'string' && typeof nameSeed === 'string' && PRINTABLE_ASCII.test(nameSeed)) {
      const prefix = `${THEMEPACK_NAMESPACE_PREFIX}${packId}:${owner}:`
      if (nameSeed.startsWith(prefix) && nameSeed.length > prefix.length) seed = nameSeed
    }
    if (seed === undefined) deny('name-seed', at, 'nameSeed is not printable ASCII of the form simshelper:pack:<packId>:<owner>:<rest>')

    // Rules 14, 15, 24, 29: the instance is bound to the seed.
    let verified = false
    // Object catalog resources (OBJD and COBJ) use 63-bit IDs in group 0: live Sims 4 1.129 fails to resolve them at
    // group 0 with bit 63 set, and places the first swatch's texture for every swatch at any other group.
    const isCatalog = kind === 'object' && (type === THEMEPACK_OBJECT_TYPES.OBJD || type === THEMEPACK_OBJECT_TYPES.COBJ)
    const catalogGroupOk = !isCatalog || group === 0
    if (groupOk && !catalogGroupOk) deny('group', at, 'an OBJD or COBJ must be in group 0x00000000')
    if (kind === 'stbl') {
      // Rule 16 counts only string tables owned by `strings`; any other owner was denied `owner` or `owner-type`.
      const counts = part === 'strings'
      if (group !== THEMEPACK_STBL_GROUP) deny('stbl-group', at, 'a string table must be in group 0x80000000')
      const locale: unknown = stblLocale === undefined ? 0x00 : stblLocale
      if (!isInt(locale, 0, 0xff)) {
        deny('stbl-locale', at, 'stblLocale is not a byte')
        if (counts) stbls.push({ index: i, locale: undefined, nameSeed })
      } else {
        if (counts) stbls.push({ index: i, locale, nameSeed })
        if (isU64(instance) && seed !== undefined) {
          if (instance === stblInstanceId(seed, locale)) verified = true
          else deny('instance-hash', at, 'instance is not the string table hash of its nameSeed and locale')
        }
      }
    } else if (isU64(instance)) {
      let width: ThemePackIdWidth | undefined
      if (kind === 'object') width = isCatalog ? 63 : 64
      else if ((kind === 'tuning' || kind === 'simdata') && fits && isObject(part) && part.kind === 'tuning') width = part.width
      if (width !== undefined) verified = verifyId(width, instance, seed, at, deny)
    }
    if (verified && fits && groupOk && catalogGroupOk && instanceOk) verifiedCount += 1
  }

  // Rule 16. `stbls` holds only string tables owned by `strings`.
  if (!stbls.some((s) => s.locale === 0x00)) deny('stbl-missing', 'pack', 'the pack has no English (0x00) string table')
  const locales = new Set<number>()
  const first = stbls[0]
  for (const stbl of stbls) {
    const at = `resources[${stbl.index}]`
    if (stbl.locale !== undefined) {
      if (locales.has(stbl.locale)) deny('stbl-duplicate-locale', at, `a second string table for locale ${stbl.locale}`)
      locales.add(stbl.locale)
    }
    if (first !== undefined && stbl !== first && (typeof stbl.nameSeed !== 'string' || stbl.nameSeed !== first.nameSeed)) {
      deny('stbl-seed', at, 'every string table in a pack must use the same nameSeed')
    }
  }
  return verifiedCount
}

// ── What each part owns (rules 19, 20, 25, 27, 28, 30, 31)

function checkObjectResources(state: ObjectState, mine: readonly Owned[], deny: Deny): void {
  const at = `objects[${state.index}]`
  const ofType = (type: number): Owned[] => mine.filter((r) => r.kind === 'object' && r.type === type)
  const objd = ofType(THEMEPACK_OBJECT_TYPES.OBJD).length
  const cobj = ofType(THEMEPACK_OBJECT_TYPES.COBJ).length
  const mlod = ofType(THEMEPACK_OBJECT_TYPES.MLOD).length
  const dst = ofType(THEMEPACK_OBJECT_TYPES.DST).length
  const modls = ofType(THEMEPACK_OBJECT_TYPES.MODL)
  const lites = ofType(THEMEPACK_OBJECT_TYPES.LITE)

  if (modls.length !== 1 || mlod < 1 || mlod > THEMEPACK_CAPS.maxLodsPerObject || dst < 1 || objd < 1) {
    deny('object-incomplete', at, `needs exactly 1 MODL, 1..${THEMEPACK_CAPS.maxLodsPerObject} MLOD, and at least 1 DST and 1 OBJD`)
  }
  if (objd < 1 || objd > THEMEPACK_CAPS.maxSwatchesPerObject || objd !== cobj) {
    deny('object-swatches', at, `needs 1..${THEMEPACK_CAPS.maxSwatchesPerObject} OBJD with one COBJ each`)
  }
  if (dst > THEMEPACK_CAPS.maxTexturesPerSwatch * objd) {
    deny('object-textures', at, `has more than ${THEMEPACK_CAPS.maxTexturesPerSwatch} DST per swatch`)
  }

  // Rule 25. With a bad isLamp the entry is already denied and neither branch can be judged.
  if (state.isLamp === true) {
    const lite = lites[0]
    const modl = modls[0]
    const ok =
      lites.length === 1 && modls.length === 1 && lite !== undefined && modl !== undefined &&
      lite.group === 0 && isU64(lite.instance) && isU64(modl.instance) && lite.instance === modl.instance
    if (!ok) deny('object-lite', at, 'a lamp needs exactly one LITE, in group 0, at its MODL instance')
  } else if (state.isLamp === false && lites.length > 0) {
    deny('object-lite', at, 'only a lamp may carry a LITE')
  }
}

function checkTuningResources(state: TuningState, type: TuningType, mine: readonly Owned[], deny: Deny): void {
  const at = `tunings[${state.index}]`
  const own = mine.filter((r) => r.kind === 'tuning' && r.type === type.info.typeId)
  const sims = mine.filter((r) => r.kind === 'simdata')

  // Rules 27 and 28.
  if (own.length !== 1) deny('tuning-resource', at, `needs exactly one ${type.name} tuning resource, found ${own.length}`)
  for (const r of own) {
    if (typeof r.group !== 'number' || !THEMEPACK_TUNING_GROUPS.includes(r.group)) {
      deny('tuning-group', `resources[${r.index}]`, 'a tuning must be in group 0x00000000 or 0x80000000')
    }
  }

  // Rule 30. A bad class is already denied; only an 'optional' type's rule depends on the class.
  const rule = state.tuningClass !== undefined ? themePackSimDataRule(type.name, state.tuningClass) : type.info.simData
  if (rule === 'required' && sims.length === 0) deny('simdata-missing', at, `a ${type.name} tuning of this class needs SimData`)
  if (rule === 'never' && sims.length > 0) deny('simdata-unexpected', at, `a ${type.name} tuning never has SimData`)
  else if (sims.length > 1) deny('simdata-unexpected', at, 'a tuning has at most one SimData')

  // Rule 31. Without exactly one tuning resource there is nothing to pair with, so every SimData fails the pair.
  const tuning = own.length === 1 ? own[0] : undefined
  for (const sim of sims) {
    const simAt = `resources[${sim.index}]`
    if (sim.group !== type.info.simDataGroup) deny('simdata-group', simAt, `SimData for ${type.name} must be in that type's SimData group`)
    const paired =
      tuning !== undefined && isU64(sim.instance) && isU64(tuning.instance) && sim.instance === tuning.instance &&
      typeof sim.nameSeed === 'string' && sim.nameSeed === tuning.nameSeed
    if (!paired) deny('simdata-pair', simAt, 'SimData must share its tuning resource instance and nameSeed')
  }
}

// ── The gate

/**
 * The verdict on whether a compiled Theme Pack may enter Mods. Pure and fail-closed: it allows only when every
 * rule of plan §4 holds, lists every denial otherwise, and denies anything it cannot read. It never throws.
 */
export function admitThemePack(input: ThemePackAdmitInput): ThemePackAdmitVerdict {
  const denials: ThemePackDenial[] = []
  const deny: Deny = (code, at, detail) => {
    denials.push({ code, at, detail })
  }
  try {
    const candidate: unknown = input
    if (!isObject(candidate)) {
      return { allowed: false, denials: [{ code: 'input-unreadable', at: 'pack', detail: 'input is not a pack description' }] }
    }
    const { packId, packageBytes, resources, objects, tunings, donorKeys } = candidate

    // Rules 1 and 2.
    const packIdText = typeof packId === 'string' && THEMEPACK_ID_PATTERN.test(packId) ? packId : undefined
    if (packIdText === undefined) deny('pack-id', 'pack', `packId ${show(packId)} is not a lowercase slug`)
    if (!isInt(packageBytes, 1, THEMEPACK_CAPS.maxPackageBytes)) deny('package-bytes', 'pack', 'packageBytes is out of range')

    // Rules 4, 6, 17, 18, 21-23, 26. Each list's length is read once, so the cap check and the loop agree. A list
    // over its cap is denied here, and then only its first `cap` entries are walked.
    const registry: Registry = { parts: new Map(), owned: new Map(), ids: new Set() }
    let objectStates: ObjectState[] = []
    let tuningStates: TuningState[] = []
    const objectCount: unknown = Array.isArray(objects) ? objects.length : undefined
    const tuningCount: unknown = Array.isArray(tunings) ? tunings.length : undefined
    if (!Array.isArray(objects) || !isInt(objectCount, 0, THEMEPACK_CAPS.maxObjects)) {
      deny('object-list', 'pack', `objects must be a list of 0..${THEMEPACK_CAPS.maxObjects} entries`)
    }
    if (Array.isArray(objects)) {
      objectStates = checkObjectEntries(objects, walkLength(objectCount, THEMEPACK_CAPS.maxObjects), registry, deny)
    }
    if (!Array.isArray(tunings) || !isInt(tuningCount, 0, THEMEPACK_CAPS.maxTunings)) {
      deny('tuning-list', 'pack', `tunings must be a list of 0..${THEMEPACK_CAPS.maxTunings} entries`)
    }
    if (Array.isArray(tunings)) {
      tuningStates = checkTuningEntries(tunings, walkLength(tuningCount, THEMEPACK_CAPS.maxTunings), registry, deny)
    }
    if (objectCount === 0 && tuningCount === 0) deny('pack-empty', 'pack', 'the pack has no objects and no tunings')

    // Rule 5.
    const donors = readDonorKeys(donorKeys, deny)

    // Rule 3. With a bad list no resource check runs, including the per-part checks that count resources.
    const resourceCount: unknown = Array.isArray(resources) ? resources.length : undefined
    if (!Array.isArray(resources) || !isInt(resourceCount, 1, THEMEPACK_CAPS.maxResources)) {
      deny('resource-list', 'pack', `resources must be a list of 1..${THEMEPACK_CAPS.maxResources} entries`)
    } else {
      const verified = checkResources(resources, resourceCount, packIdText, donors, registry, deny)
      for (const state of objectStates) {
        if (state.id !== undefined) checkObjectResources(state, registry.owned.get(state.id) ?? [], deny)
      }
      for (const state of tuningStates) {
        if (state.id !== undefined && state.type !== undefined) {
          checkTuningResources(state, state.type, registry.owned.get(state.id) ?? [], deny)
        }
      }
      // Backstop: never allow a pack in which some resource was not positively verified.
      if (denials.length === 0 && verified !== resourceCount) {
        deny('input-unreadable', 'pack', 'a resource could not be verified against its nameSeed')
      }
    }
  } catch {
    denials.push({ code: 'input-unreadable', at: 'pack', detail: UNREADABLE })
  }
  return denials.length === 0 ? { allowed: true } : { allowed: false, denials }
}

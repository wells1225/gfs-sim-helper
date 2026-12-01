// v0.7.0 Theme Pack contract. Frozen with docs/plan/v0.7.0-theme-pack.md; change only by a new contract PR.
// The admission gate that enforces it is src/main/themepack/admit.ts (Fable). Every number here is either
// measured (docs/research/v070-spikes.md), taken from a cited public source, or a contract decision named in §4
// of the plan. src/main/themepack/admit.test.ts cross-checks the hashes and the caps shared with Studio 3D.

// ── Resource types a Theme Pack may carry

/** Resource types for the 3D part of a pack (docs/research/studio3d-formats.md §1, spikes §1.3 #6). */
export const THEMEPACK_OBJECT_TYPES = {
  OBJD: 0xc0db5ae7,
  COBJ: 0x319e4f1d,
  MODL: 0x01661233,
  MLOD: 0x01d10f34,
  DST: 0x00b2d882,
  LITE: 0x03b4c61d
} as const

export const THEMEPACK_STBL_TYPE = 0x220557da
export const THEMEPACK_STBL_GROUP = 0x80000000
export const THEMEPACK_SIMDATA_TYPE = 0x545ac67a

/**
 * Types that would override EA content (footprints, slots, rigs, the combined tuning blob). Always denied, with
 * their own code so a compiler bug that emits one is easy to see.
 */
export const THEMEPACK_FORBIDDEN_TYPES = {
  FTPT: 0xd382bf57,
  RSLT: 0xd3044521,
  RIG: 0x8eaf13de,
  COMBINED_TUNING: 0x62e94d38
} as const

/** Tuning groups the game loads for a base-game pack since patch 1.105.297 (spikes §5.3, s4tk-val TUN_016). */
export const THEMEPACK_TUNING_GROUPS: readonly number[] = [0x00000000, 0x80000000]

// ── Tuning types

/** How many bits a custom tuning instance ID may use. */
export type ThemePackIdWidth = 64 | 63 | 32 | 31

/** Whether a tuning of this type ships its companion SimData. */
export type ThemePackSimDataRule = 'required' | 'optional' | 'never'

export interface ThemePackTuningTypeInfo {
  /** Tuning resource type. Equals fnv32 of the type name, except relbit, which is fnv32("relationshipbit"). */
  typeId: number
  /** SimData group: fnv24 of the canonical `i=` name, never of the type ID (spikes §2.3.1). */
  simDataGroup: number
  simData: ThemePackSimDataRule
  /** Width forced by the type itself; a 32-bit or 31-bit class can narrow a 64-bit type (see classIdWidth). */
  idWidth: ThemePackIdWidth
}

/**
 * The tuning types v0.7.0 admits, keyed by canonical `i=` name. Anything else is denied. Type IDs come from
 * `maker/pack.ts` TUNING_TYPE_IDS or s4tk-models `tuning-resources.ts` @ 4345132f, each cross-checked against
 * fnv32 of its name. SimData rules follow the live 1.128.90.1030 counts (spikes §2.1) and s4tk-val
 * REQUIRED_SIMDATAS @ eb477092.
 */
export const THEMEPACK_TUNING_TYPES = {
  object: { typeId: 0xb61de6b4, simDataGroup: 0x001de602, simData: 'required', idWidth: 64 },
  trait: { typeId: 0xcb5fddc7, simDataGroup: 0x005fdd0c, simData: 'required', idWidth: 32 },
  buff: { typeId: 0x6017e896, simDataGroup: 0x0017e8f6, simData: 'required', idWidth: 64 },
  career: { typeId: 0x73996beb, simDataGroup: 0x00996b98, simData: 'required', idWidth: 64 },
  career_level: { typeId: 0x2c70adf8, simDataGroup: 0x0070add4, simData: 'required', idWidth: 64 },
  career_track: { typeId: 0x48c75ce3, simDataGroup: 0x00c75cab, simData: 'required', idWidth: 64 },
  zone_modifier: { typeId: 0x3c1d8799, simDataGroup: 0x001d87a5, simData: 'required', idWidth: 64 },
  reward: { typeId: 0x6fa49828, simDataGroup: 0x00a49847, simData: 'required', idWidth: 32 },
  aspiration: { typeId: 0x28b64675, simDataGroup: 0x00b6465d, simData: 'optional', idWidth: 32 },
  aspiration_track: { typeId: 0xc020fcad, simDataGroup: 0x0020fc6d, simData: 'required', idWidth: 64 },
  relbit: { typeId: 0x0904df10, simDataGroup: 0x004dfb84, simData: 'required', idWidth: 32 },
  developmental_milestone: { typeId: 0xc5224f94, simDataGroup: 0x00224f51, simData: 'required', idWidth: 31 },
  statistic: { typeId: 0x339bc5bd, simDataGroup: 0x009bc58e, simData: 'optional', idWidth: 64 },
  mood: { typeId: 0xba7b60b8, simDataGroup: 0x007b6002, simData: 'required', idWidth: 64 },
  pie_menu_category: { typeId: 0x03e9d964, simDataGroup: 0x00e9d967, simData: 'required', idWidth: 64 },
  interaction: { typeId: 0xe882d22f, simDataGroup: 0x0082d2c7, simData: 'never', idWidth: 64 },
  action: { typeId: 0x0c772e27, simDataGroup: 0x00772e2b, simData: 'optional', idWidth: 64 },
  snippet: { typeId: 0x7df2169c, simDataGroup: 0x00f216e1, simData: 'optional', idWidth: 64 },
  recipe: { typeId: 0xeb97f823, simDataGroup: 0x0097f8c8, simData: 'optional', idWidth: 64 }
} as const satisfies Record<string, ThemePackTuningTypeInfo>

export type ThemePackTuningType = keyof typeof THEMEPACK_TUNING_TYPES

/** `c=` classes whose instance IDs must fit in 32 bits (s4tk-val BIT_RESTRICTIONS @ eb477092). */
export const THEMEPACK_32_BIT_CLASSES: ReadonlySet<string> = new Set([
  'Trait',
  'Preference',
  'Reward',
  'HouseholdReward',
  'SimReward',
  'RelationshipBit',
  'SocialContextBit',
  'Aspiration',
  'AspirationAssignment',
  'AspirationBasic',
  'AspirationCareer',
  'AspirationGig',
  'AspirationFamilialTrigger',
  'AspirationNotification',
  'AspirationOrganizationTask',
  'AspirationSimInfoPanel',
  'AspirationWhimSet',
  'ObjectivelessWhimSet',
  'TimedAspiration',
  'ZoneDirectorEventListener'
])

/** `c=` classes whose instance IDs must fit in 31 bits (s4tk-val BIT_RESTRICTIONS @ eb477092). */
export const THEMEPACK_31_BIT_CLASSES: ReadonlySet<string> = new Set(['DevelopmentalMilestone'])

/**
 * `type:class` pairs that need SimData even when the type's rule is 'optional' (s4tk-val alwaysClasses @ eb477092,
 * limited to the admitted types).
 */
export const THEMEPACK_SIMDATA_REQUIRED_CLASSES: ReadonlySet<string> = new Set([
  'aspiration:Aspiration',
  'aspiration:AspirationAssignment',
  'aspiration:AspirationCareer',
  'aspiration:AspirationGig',
  'aspiration:AspirationOrganizationTask',
  'aspiration:AspirationSimInfoPanel',
  'aspiration:TimedAspiration',
  'aspiration:ZoneDirectorEventListener',
  'recipe:MusicRecipe',
  'recipe:PaintByReferenceRecipe',
  'recipe:PaintingRecipe',
  'recipe:Recipe',
  'snippet:CurrencyBuck',
  'snippet:DisplaySnippet',
  'snippet:EcoFootprintState',
  'snippet:GlobalPolicy',
  'snippet:HorseCompetition',
  'snippet:HorseCompetitionCategory',
  'snippet:Organization',
  'snippet:Scenario',
  'snippet:ScenarioOutcome',
  'snippet:ScenarioPhase',
  'snippet:ScenarioRole',
  'snippet:ScenarioTag',
  'snippet:Scholarship',
  'snippet:StreetCivicPolicy',
  'snippet:VenueCivicPolicy',
  'statistic:BodyTypeLevelCommodity',
  'statistic:Commodity',
  'statistic:LifeSkillStatistic',
  'statistic:ModifiableStatistic',
  'statistic:RankedStatistic',
  'statistic:Skill',
  'statistic:Statistic'
])

// ── Instance IDs and name seeds

/** Every seed in a pack starts with `simshelper:pack:<packId>:<owner>:`. */
export const THEMEPACK_NAMESPACE_PREFIX = 'simshelper:pack:'

/** The reserved owner of the pack's shared string table. No object or tuning may use this id. */
export const THEMEPACK_STRINGS_OWNER = 'strings'

/** Pack ids, object ids and tuning ids: lowercase ASCII slugs, so seeds hash the same in UTF-8 and UTF-16. */
export const THEMEPACK_ID_PATTERN = /^[a-z0-9][a-z0-9_-]{0,39}$/

/** A tuning `c=` class name. */
export const THEMEPACK_CLASS_PATTERN = /^[A-Za-z][A-Za-z0-9_]{0,63}$/

/**
 * The inclusive range each width's IDs must fall in. Every live base-game gameplay ID is <= 0x83BFD (spikes §2.2),
 * so each range sits wholly above EA's IDs:
 * - 64: bit 63 set (fnv64(seed) | 2^63), as Studio 3D and Mod Maker do today.
 * - 63: bit 63 clear and bit 62 set ((fnv64(seed) & (2^62 - 1)) | 2^62). Object catalog IDs (OBJD and COBJ) only: live
 *   Sims 4 1.129 places the first swatch's texture for every swatch when their OBJD/COBJ have bit 63 set.
 * - 32: bit 31 set ((fnv32(seed) | 0x80000000) >>> 0), as Mod Maker does for traits today.
 * - 31: bit 31 clear and bit 30 set (((fnv32(seed) & 0x3FFFFFFF) | 0x40000000) >>> 0). Contract decision (plan §4.3).
 */
export const THEMEPACK_ID_RANGES: Readonly<Record<ThemePackIdWidth, { min: bigint; max: bigint }>> = {
  64: { min: 0x8000000000000000n, max: 0xffffffffffffffffn },
  63: { min: 0x4000000000000000n, max: 0x7fffffffffffffffn },
  32: { min: 0x80000000n, max: 0xffffffffn },
  31: { min: 0x40000000n, max: 0x7fffffffn }
}

/** The info for an admitted type; throws for any other name, prototype keys included. */
function admittedTypeInfo(tuningType: ThemePackTuningType): ThemePackTuningTypeInfo {
  if (typeof tuningType !== 'string' || !Object.hasOwn(THEMEPACK_TUNING_TYPES, tuningType)) {
    throw new Error(`not an admitted Theme Pack tuning type: ${typeof tuningType === 'string' ? tuningType : typeof tuningType}`)
  }
  return THEMEPACK_TUNING_TYPES[tuningType]
}

/** The width a tuning's ID must use: the narrowest of its type's width and its class's width. */
export function themePackIdWidth(tuningType: ThemePackTuningType, tuningClass: string): ThemePackIdWidth {
  const byType = admittedTypeInfo(tuningType).idWidth
  if (byType === 31 || THEMEPACK_31_BIT_CLASSES.has(tuningClass)) return 31
  if (byType === 32 || THEMEPACK_32_BIT_CLASSES.has(tuningClass)) return 32
  return 64
}

/** Whether this tuning must, may or must not ship a SimData companion. */
export function themePackSimDataRule(tuningType: ThemePackTuningType, tuningClass: string): ThemePackSimDataRule {
  const rule = admittedTypeInfo(tuningType).simData
  if (rule === 'optional' && THEMEPACK_SIMDATA_REQUIRED_CLASSES.has(`${tuningType}:${tuningClass}`)) return 'required'
  return rule
}

// ── Caps

/** Studio 3D's per-object caps carry over unchanged; the pack-wide caps are new (plan §4.4). */
export const THEMEPACK_CAPS = {
  maxResources: 1024,
  maxPackageBytes: 64 * 1024 * 1024,
  maxObjects: 24,
  maxTunings: 256,
  maxSwatchesPerObject: 8,
  maxTexturesPerSwatch: 3,
  /** Entries in one object's `textures` list: maxTexturesPerSwatch × maxSwatchesPerObject. */
  maxTexturesPerObject: 24,
  maxDonorKeys: 4096,
  maxLodsPerObject: 3,
  maxLod0TrianglesDecor: 6_000,
  maxLod0TrianglesSeating: 10_000,
  maxLod1Triangles: 2_500,
  maxLod2Triangles: 800,
  maxVerticesPerLod: 65_535,
  maxTextureWidth: 1024,
  maxTextureHeight: 1024
} as const

export type ThemePackObjectCategory = 'decor' | 'seating'

// ── Admission input (built from the decoded package, never from her request)

export interface ThemePackKey {
  type: number
  group: number
  instance: bigint
}

export interface ThemePackResourceEntry extends ThemePackKey {
  byteLength: number
  /** `simshelper:pack:<packId>:<owner>:<rest>`; the instance is derived from it (plan §4.2). */
  nameSeed: string
  /** An object id, a tuning id, or THEMEPACK_STRINGS_OWNER. */
  owner: string
  /** STBL only: the locale byte in the instance's top byte. Defaults to 0x00 (English). */
  stblLocale?: number
}

export interface ThemePackMeshStats {
  lod: number
  vertices: number
  triangles: number
}

export interface ThemePackTextureStats {
  width: number
  height: number
  fourCC: string
}

export interface ThemePackObjectEntry {
  id: string
  category: ThemePackObjectCategory
  /** A lamp must carry exactly one LITE at its MODL instance; anything else must carry none. */
  isLamp: boolean
  meshes: readonly ThemePackMeshStats[]
  textures: readonly ThemePackTextureStats[]
}

export interface ThemePackTuningEntry {
  id: string
  tuningType: ThemePackTuningType
  /** The tuning root's `c=` class, which can narrow the ID width and make SimData mandatory. */
  tuningClass: string
}

export interface ThemePackAdmitInput {
  packId: string
  packageBytes: number
  resources: readonly ThemePackResourceEntry[]
  objects: readonly ThemePackObjectEntry[]
  tunings: readonly ThemePackTuningEntry[]
  /** Base-game keys the pack must never reuse (donor OBJD, MODL and so on). */
  donorKeys?: readonly ThemePackKey[]
}

// ── Verdict

/** Stable reasons for a denial. Tests and the UI key on the code, never on the detail text. */
export const THEMEPACK_DENY_CODES = [
  'input-unreadable',
  'pack-id',
  'package-bytes',
  'resource-list',
  'object-list',
  'tuning-list',
  'pack-empty',
  'donor-keys',
  'part-id',
  'duplicate-part-id',
  'resource-entry',
  'forbidden-type',
  'unknown-type',
  'group',
  'instance',
  'byte-length',
  'duplicate-key',
  'donor-collision',
  'name-seed',
  'owner',
  'owner-type',
  'instance-width',
  'instance-hash',
  'stbl-group',
  'stbl-locale',
  'stbl-missing',
  'stbl-duplicate-locale',
  'stbl-seed',
  'object-entry',
  'object-category',
  'object-incomplete',
  'object-swatches',
  'object-textures',
  'object-lods',
  'object-mesh',
  'object-texture',
  'object-lite',
  'tuning-entry',
  'tuning-type',
  'tuning-class',
  'tuning-resource',
  'tuning-group',
  'simdata-missing',
  'simdata-unexpected',
  'simdata-group',
  'simdata-pair'
] as const

export type ThemePackDenyCode = (typeof THEMEPACK_DENY_CODES)[number]

export interface ThemePackDenial {
  code: ThemePackDenyCode
  /** Where: 'pack', 'resources[3]', 'objects[1]', 'tunings[0]' or 'donorKeys[2]'. */
  at: string
  /** Plain English for logs; not shown to her and not stable. */
  detail: string
}

export type ThemePackAdmitVerdict = { allowed: true } | { allowed: false; denials: readonly ThemePackDenial[] }

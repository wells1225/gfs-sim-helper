import type { Vec3 } from '../../../shared/model.ts'

/** 128-bit Sims 4 resource key (Type, Group, Instance). */
export interface TGIKey {
  type: number
  group: number
  instance: bigint
}

export interface BoundingBox3D {
  min: Vec3
  max: Vec3
}

/** Resource type IDs from docs/research/studio3d-formats.md §1. */
export const RESOURCE_TYPES = {
  OBJD: 0xc0db5ae7,
  COBJ: 0x319e4f1d,
  MODL: 0x01661233,
  MLOD: 0x01d10f34,
  VRTF: 0x01d0e723,
  VBUF: 0x01d0e6fb,
  IBUF: 0x01d0e70f,
  MATD: 0x01d0e75d,
  MTST: 0x02019972,
  DST: 0x00b2d882,
  FTPT: 0xd382bf57,
  RSLT: 0xd3044521,
  RIG: 0x8eaf13de,
  LITE: 0x03b4c61d,
  STBL: 0x220557da,
  OBJECT_TUNING: 0xb61de6b4
} as const

/**
 * The resource types every compiled Studio 3D .package may carry. Donor resources (FTPT, RSLT, RIG, OBJECT_TUNING) are
 * referenced by key only and never embedded. LITE is not in this set: a lamp carries its own LITE at its own MODL
 * instance (the game keys a lamp's light by MODL instance, docs/research/v070-spikes.md §1.3 #6), and admit.ts allows
 * it only for a light-emitting object.
 */
export const STUDIO3D_ALLOWED_PACKAGE_TYPES: ReadonlySet<number> = new Set([
  RESOURCE_TYPES.OBJD,
  RESOURCE_TYPES.COBJ,
  RESOURCE_TYPES.MODL,
  RESOURCE_TYPES.MLOD,
  RESOURCE_TYPES.DST,
  RESOURCE_TYPES.STBL
])

/** ASCII namespace prefix for every generated instance seed so our IDs stay outside base-game space. */
export const STUDIO3D_NAMESPACE_PREFIX = 'simshelper:studio3d:'

/** Compiler caps from docs/plan/v0.6.0-3d-creator.md §3.1 and docs/research/studio3d-formats.md §5.7. */
export const COMPILER_CAPS = {
  maxLod0TrianglesDecor: 6_000,
  maxLod0TrianglesSeating: 10_000,
  maxLod1Triangles: 2_500,
  maxLod2Triangles: 800,
  maxVerticesPerLod: 65_535,
  maxTextureWidth: 1024,
  maxTextureHeight: 1024,
  maxMipLevels: 16,
  maxSwatches: 32,
  maxResources: 256,
  maxPackageBytes: 32 * 1024 * 1024,
  maxGlbBytes: 25 * 1024 * 1024,
  /** Most light emitters one lamp's LITE may carry (the live game's most is 5; every lamp donor has 1). */
  maxLights: 4
} as const

export type ArchetypeCapCategory = 'decor' | 'seating'

/** OBJD property IDs from docs/research/studio3d-formats.md §3.2. */
export const OBJD_PROP_IDS = {
  Name: 0xe7f07786,
  Tuning: 0x790fa4bc,
  TuningID: 0xb994039b,
  Icon: 0xcaded888,
  Rig: 0xe206ae4f,
  Slot: 0x8a85aff3,
  Model: 0x8d20acc6,
  Footprint: 0x6c737ad8,
  Components: 0xe6e421fb,
  MaterialVariant: 0xecd5a95f,
  Unknown1: 0xac8e1bc0,
  SimoleonPrice: 0xe4f4faa4,
  PositiveEnvironmentScore: 0x7236beea,
  NegativeEnvironmentScore: 0x44fc7512,
  ThumbnailGeometryState: 0x4233f8a0,
  Unknown2: 0xec3712e6,
  EnvironmentScoreEmotionTags: 0x2172aebe,
  EnvironmentScoreEmotionTags_32: 0x2143974c,
  EnvironmentScores: 0xdcd08394,
  Unknown3: 0x52f7f4bc,
  IsBaby: 0xaee67a1c,
  Unknown4: 0xf3936a90
} as const

/** VRTF element usage codes from docs/research/studio3d-formats.md §5.5. */
export const VRTF_USAGE = {
  Position: 0,
  Normal: 1,
  UV: 2,
  BlendIndex: 3,
  BlendWeight: 4,
  Tangent: 5,
  Colour: 6
} as const

/** VRTF format codes (s4pi default enum from §5.5; overridable per donor profile after K1 measurement). */
export const VRTF_FORMAT = {
  Float1: 0,
  Float2: 1,
  Float3: 2,
  Float4: 3,
  UByte4: 4,
  ColorUByte4: 5,
  Short2: 6,
  Short4: 7,
  UByte4N: 8,
  Short2N: 9,
  Short4N: 10,
  UShort2N: 11,
  UShort4N: 12,
  Dec3N: 13,
  UDec3N: 14,
  Float16_2: 15,
  Float16_4: 16,
  Short4_DropShadow: 0xff
} as const

/** MATD shader hashes (fnv32 of shader names, §5.8). */
export const SHADER_HASHES = {
  Phong: 0xb9105a6d,
  SolidPhong: 0x47c6638c,
  Painting: 0xaa495821,
  Rug: 0x2a72b9a1
} as const

/** MATD parameter field hashes (fnv32 of lowercase names, §5.8). */
export const MATD_PARAM_HASHES = {
  DiffuseMap: 0x6cc0fd85,
  NormalMap: 0x6e56548a,
  SpecularMap: 0xad528a60,
  UVScales: 0x420520e9,
  AlphaMap: 0xc3faac4f,
  Diffuse: 0x637daa05,
  Specular: 0x2ce11842,
  Shininess: 0xf755f7ff,
  /** The four float[4] params of the untagged scaleOffset MATD every live 1.129 mesh points at. */
  PosOffset: 0x790ebf2c,
  PosScale: 0x487648e5,
  UVOffset: 0x57582869,
  UVScale: 0x159ba53e
} as const

/** MTST state hashes (§5.9). */
export const MTST_STATE_HASHES = {
  Default: 0x2ea8fb98,
  Dirty: 0xeeab4327,
  VeryDirty: 0x2e5df9bb,
  Burnt: 0xc3867c32,
  Clogged: 0x257fb026
} as const

/** MLOD mesh primitive types (§5.4). */
export const PRIMITIVE_TYPE = {
  PointList: 0,
  LineList: 1,
  LineStrip: 2,
  TriangleList: 3,
  TriangleFan: 4,
  TriangleStrip: 5,
  RectList: 6,
  QuadList: 7,
  DisplayList: 8
} as const

/** MLOD mesh flags (§5.4). */
export const MESH_FLAGS = {
  BasinInterior: 0x01,
  HDExteriorLit: 0x02,
  PortalSide: 0x04,
  DropShadow: 0x08,
  ShadowCaster: 0x10,
  Foundation: 0x20,
  Pickable: 0x40
} as const

export interface RgbaImage {
  width: number
  height: number
  /** width * height * 4 RGBA bytes, top-to-bottom, left-to-right. */
  rgba: Uint8Array
}

export type LodLevel = 0 | 1 | 2

export interface MeshLodInput {
  lod: LodLevel
  /** Optional ASCII mesh name override (hashed to u32 in MLOD). */
  name?: string
  /** Interleaved XYZ floats (3 * vertexCount). */
  positions: Float32Array
  /** Interleaved XYZ unit normals (3 * vertexCount). */
  normals: Float32Array
  /** Interleaved UV coordinates (2 * vertexCount, top-left origin). */
  uvs: Float32Array
  /** Triangle list indices (3 * triangleCount). */
  indices: Uint16Array | Uint32Array
}

export interface SwatchCompileInput {
  /** ASCII variant name (used for OBJD MaterialVariant & seed suffix). */
  name: string
  /** ARGB swatch color chip (0xAARRGGBB). */
  colorArgb: number
  diffuse: RgbaImage
  /** Optional tangent-space normal map (packed as X->A, Y->G into DST5). */
  normal?: RgbaImage
  /** Optional specular map (packed as DST5). */
  specular?: RgbaImage
  /** Optional DST format override for diffuse (defaults to DST1 when opaque, DST5 when any alpha < 255). */
  diffuseFormat?: 'DST1' | 'DST5'
  sortPriority?: number
}

export interface DonorCobjConfig {
  version: number
  commonBlockVersion: number
  auralMaterialsVersion: number
  auralMaterials: readonly [number, number, number]
  auralPropertiesVersion: number
  auralQuality: number
  auralAmbientObject: number
  ambienceFileInstanceId: bigint
  isOverrideAmbience: number
  auralUnknown01: number
  unused: readonly [number, number, number]
  placementFlagsHigh: number
  placementFlagsLow: number
  slotTypeSet: bigint
  slotDecoSize: number
  stateUsage: number
  fenceHeight: number
  isStackable: number
  canItemDepreciate: number
  devCategoryFlags: number
  productStyles: readonly TGIKey[]
  packId: number
  packFlags: number
  tags: readonly number[]
  sellingPoints: readonly { commodity: number; amount: number }[]
  fallbackObjectKey: TGIKey
  variantThumbImageHash: bigint
}

/**
 * One 128-byte light emitter in a LITE chunk (version 8), measured from the structure of the live game's LITE
 * resources (docs/research/v070-spikes.md §1.4 D). Field names past `intensity` are inferred and unverified until K1.
 */
export interface LiteLight {
  /** u32 at 0: light kind (5 on every table-lamp donor). */
  type: number
  /** f32 x3 at 4: metres from the object origin, Y up. */
  position: Vec3
  /** f32 x3 at 16: linear RGB, 0..1. */
  color: Vec3
  /** f32 at 28. */
  intensity: number
  /** f32 x3 at 32 (inferred: falloff / radius values). The u32 at 44 is always 0 and is written as 0. */
  falloff: readonly [number, number, number]
  /** u32 at 48 (0 on every lamp donor). */
  mode: number
  /** f32 x4 at 52 (1 on almost every live light). */
  tint: readonly [number, number, number, number]
  /** f32 x10 at 68 (shape values that change with `type`). */
  shape: readonly [number, number, number, number, number, number, number, number, number, number]
  /** u32 at 108. Bytes 112..127 are always 0 and are written as 0. */
  flags: number
}

/** The lamp light a light-emitting donor gives its custom objects. */
export interface DonorLightConfig {
  /** LITE chunk version (8 on the live 1.128 game). */
  version: number
  /** The donor MODL's top (max Y, metres): each light's Y is scaled by the custom object's top over this. */
  referenceTop: number
  lights: readonly LiteLight[]
}

export interface DonorRcolConfig {
  rcolVersion: number
  modlVersion: number
  /** 20 opaque bytes written in MODL when modlVersion >= 0x300. */
  modlOpaque20: readonly number[]
  mlodVersion: number
  vrtfVersion: number
  vbufVersion: number
  ibufVersion: number
  /** 1 = DifferencedIndices (delta encoding), 0 = raw 16-bit. */
  ibufFlags: number
  matdVersion: number
  matdTag: 'MTRL' | 'MTNF'
  matdUnknown1: number
  /** MTRL unknown2. 0 means the encoder writes the value byte count, as all 47,150 live 1.129 MTRL MATDs do. */
  matdUnknown2: number
  matdUnknown3: number
  isVideoSurface: number
  isPaintingSurface: number
  mtstVersion: number
  shaderHash: number
  meshFlags: number
  /** LOD IDs written in MODL LOD entries for LOD0, LOD1, LOD2. */
  lodIds: readonly [number, number, number]
  /** [minZ, maxZ] switch distances for LOD0, LOD1, LOD2. */
  lodDistances: readonly [readonly [number, number], readonly [number, number], readonly [number, number]]
  /** Format codes for Position(Float3), Normal(Float3), UV(Float2) in VRTF. */
  vrtfFormatCodes: {
    positionFloat3: number
    normalFloat3: number
    uvFloat2: number
  }
  /** Resource group numbers per emitted type (MLOD groups are indexed by LOD 0..2). */
  groups: {
    objd: number
    cobj: number
    modl: number
    mlodByLod: readonly [number, number, number]
    dst: number
    stbl: number
  }
  /** Chunk key group/instance strategy inside RCOLs. */
  chunkKeyGroup: number
}

/**
 * Clean-room donor archetype profile: integer keys, version numbers, flags, and physical envelope only.
 * Contains zero EA resource bytes.
 */
export interface DonorProfile {
  id: string
  gameVersion: string | null
  /** True when donor keys/tuning are unmeasured K1 placeholders (refused by compile unless allowPlaceholderDonor is set). */
  isPlaceholder?: boolean
  archetypeCategory: ArchetypeCapCategory
  rigKey: TGIKey
  slotKey: TGIKey
  footprintKey: TGIKey
  tuningName: string
  tuningId: bigint
  components: readonly number[]
  objdUnknown1: number
  objdUnknown2: number
  objdUnknown3: bigint
  objdUnknown4: readonly number[]
  thumbnailGeometryState: number
  positiveEnvScore: number
  negativeEnvScore: number
  envScoreEmotionTags: readonly number[]
  envScoreEmotionTags32: readonly number[]
  envScores: readonly number[]
  cobj: DonorCobjConfig
  rcol: DonorRcolConfig
  /** Physical bounding envelope in metres that meshes must fit inside. */
  envelope: BoundingBox3D
  /** Present only on a lamp donor: the object then carries its own LITE at its own MODL instance. */
  light?: DonorLightConfig
}

export interface CompileObjectInput {
  /** ASCII project identifier (e.g. 'k1-golden-cube'). */
  projectId: string
  /** Catalog display title (UTF-8, written to STBL). */
  title: string
  /** Catalog description (UTF-8, written to STBL). */
  description: string
  /** Simoleon price (non-negative integer). */
  price: number
  /** Mesh LODs (LOD0 required; LOD1 and LOD2 optional). */
  lods: readonly MeshLodInput[]
  /** Swatches (at least 1). */
  swatches: readonly SwatchCompileInput[]
  donor: DonorProfile
  /** Must be explicitly true to compile with an unmeasured placeholder DonorProfile (tests / K1 dry-run only). */
  allowPlaceholderDonor?: boolean
  /** Whether to zlib-compress resources in the DBPF when smaller (default true). */
  compress?: boolean
}

/** Input passed to Fable's admission verdict (src/main/studio3d/package/admit.ts). */
export interface AdmitResourceEntry {
  type: number
  group: number
  instance: bigint
  byteLength: number
  /** ASCII namespace seed used to derive instance (must start with STUDIO3D_NAMESPACE_PREFIX). */
  nameSeed: string
  /** STBL locale byte when type === RESOURCE_TYPES.STBL (default 0x00). */
  stblLocale?: number
}

export interface AdmitMeshStats {
  lod: LodLevel
  vertices: number
  triangles: number
}

export interface AdmitTextureStats {
  width: number
  height: number
  fourCC: 'DST1' | 'DST5'
}

/** What the independent decoder read from the one LITE in the packed bytes. */
export interface AdmitLightStats {
  lightCount: number
  recordCount: number
}

export interface AdmitPackageInput {
  archetypeCategory: ArchetypeCapCategory
  packageBytes: number
  resources: readonly AdmitResourceEntry[]
  meshes: readonly AdmitMeshStats[]
  textures: readonly AdmitTextureStats[]
  donorKeys?: readonly TGIKey[]
  /** True only when the donor is a lamp (its profile carries a light). Anything but true means no LITE is allowed. */
  emitsLight?: boolean
  /** The decoded LITE's counts; given exactly when the package carries a LITE. */
  light?: AdmitLightStats
}

export type AdmitVerdict =
  | { allowed: true }
  | { allowed: false; reasons: readonly string[] }

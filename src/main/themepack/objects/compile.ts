// The Theme Pack object compiler (TP-2): one custom 3D object of a pack, as resources ready for the pack build (TP-5)
// to put into one .package with the pack's tunings and its one shared STBL.
//
// It reuses Studio 3D's encoders for every byte (DST, MLOD, MODL, OBJD, COBJ, LITE) and changes only what a pack needs:
// - every seed is `simshelper:pack:<packId>:<objectId>:<rest>` and every instance is fnv64HighBit(seed) (plan §4.2),
//   except OBJD and COBJ, which use fnv64Bit62(seed) (live 1.129 swatch switching);
// - it writes no STBL: its catalog title and description come back as `strings` for the pack's one shared STBL;
// - the OBJD can name a tuning of the same pack (plan §3) instead of the donor's.
// It does not pack, decode or admit: TP-5 packs the whole pack, decodes the bytes and runs admitThemePack on them.
import { fnv32, type DbpfResourceInput } from '../../maker/pack.ts'
import {
  THEMEPACK_CAPS,
  THEMEPACK_OBJECT_TYPES,
  THEMEPACK_TUNING_TYPES,
  type ThemePackKey,
  type ThemePackMeshStats,
  type ThemePackObjectCategory,
  type ThemePackObjectEntry,
  type ThemePackResourceEntry,
  type ThemePackTextureStats
} from '../../../shared/themepack.ts'
import { encodeDstImage, packNormalMapRgba } from '../../studio3d/package/bc.ts'
import { encodeCobj } from '../../studio3d/package/cobj.ts'
import { encodeObjd } from '../../studio3d/package/objd.ts'
import { computeMeshBounds, encodeMlodResource, encodeModlResource } from '../../studio3d/package/rcol.ts'
import { encodeSwatchMlod, MULTI_SWATCH_LIVE_CHECKED, type SwatchMaterial } from '../../studio3d/package/swatch.ts'
import type {
  BoundingBox3D,
  DonorProfile,
  LodLevel,
  MeshLodInput,
  RgbaImage,
  SwatchCompileInput,
  TGIKey
} from '../../studio3d/package/types.ts'
import { collectDonorKeys, validateCompileInput, type ValidationIssue } from '../../studio3d/package/validate.ts'
import { packLampLite } from './lite.ts'
import {
  isPackId,
  isPackObjectId,
  isPrintableAsciiText,
  objectStringKeyNames,
  packCatalogObjectInstance,
  packObjectInstance,
  packObjectSeed,
  packStringKey
} from './seeds.ts'

const U64_MAX = 0xffffffffffffffffn

/** An object tuning in the same pack whose name and ID the OBJD carries in place of the donor's (spikes §3.1). */
export interface PackCustomTuning {
  /** The tuning's `n=` name, printable ASCII. */
  name: string
  /** The tuning's instance ID, a non-zero uint64. */
  id: bigint
}

export interface PackObjectInput {
  packId: string
  /** Unique across the pack's objects and tunings; never `strings`. */
  objectId: string
  category: ThemePackObjectCategory
  /** A lamp carries one LITE at its MODL instance and needs a donor with a light; anything else carries none. */
  isLamp: boolean
  /** Catalog title and description (UTF-8), returned as `strings` for the pack's shared STBL. */
  title: string
  description: string
  price: number
  /** LOD 0 required, LOD 1 and 2 optional. */
  lods: readonly MeshLodInput[]
  /** 1..THEMEPACK_CAPS.maxSwatchesPerObject colors, each with up to 3 textures (diffuse, normal, specular). */
  swatches: readonly SwatchCompileInput[]
  donor: DonorProfile
  customTuning?: PackCustomTuning
  /** Tests only: compile with an unmeasured placeholder donor. */
  allowPlaceholderDonor?: boolean
  /** Whether packDbpf may zlib-compress these resources (default true). */
  compress?: boolean
}

export interface PackObjectResource {
  resource: DbpfResourceInput
  entry: ThemePackResourceEntry
}

export interface PackObjectString {
  key: number
  text: string
}

export interface CompiledPackObject {
  resources: readonly PackObjectResource[]
  /** One `meshes` entry per LOD and one `textures` entry per DST emitted, as TP-5's decoder will count them. */
  objectEntry: ThemePackObjectEntry
  /** Catalog title then description. Their keys are the COBJ nameHash and descriptionHash. */
  strings: readonly PackObjectString[]
  /** Base-game keys this object references and must never reuse (donor rig, slot, footprint, styles, tuning). */
  donorKeys: readonly ThemePackKey[]
  bounds: BoundingBox3D
  modlInstance: bigint
}

export type PackObjectIssueCode =
  | ValidationIssue['code']
  | 'bad-pack-id'
  | 'bad-object-id'
  | 'bad-category'
  | 'category-mismatch'
  | 'swatch-cap'
  | 'lamp-light'
  | 'custom-tuning'
  | 'encode-error'

export interface PackObjectIssue {
  code: PackObjectIssueCode
  detail: string
}

export type PackObjectResult =
  | { ok: true; object: CompiledPackObject }
  | { ok: false; why: 'invalid-input' | 'encode-error'; issues: readonly PackObjectIssue[] }

function validatePackObject(input: PackObjectInput): PackObjectIssue[] {
  const issues: PackObjectIssue[] = []
  const seen = new Set<string>()
  const add = (issue: PackObjectIssue): void => {
    const key = `${issue.code}:${issue.detail}`
    if (!seen.has(key)) {
      seen.add(key)
      issues.push(issue)
    }
  }

  if (!isPackId(input.packId)) add({ code: 'bad-pack-id', detail: 'packId must be a lowercase slug (THEMEPACK_ID_PATTERN)' })
  if (!isPackObjectId(input.objectId)) {
    add({ code: 'bad-object-id', detail: 'objectId must be a lowercase slug (THEMEPACK_ID_PATTERN) and not "strings"' })
  }
  if (input.category !== 'decor' && input.category !== 'seating') {
    add({ code: 'bad-category', detail: 'category must be decor or seating' })
  } else if (input.category !== input.donor.archetypeCategory) {
    add({ code: 'category-mismatch', detail: `category ${input.category} differs from the donor's ${input.donor.archetypeCategory}` })
  }
  if (typeof input.isLamp !== 'boolean') add({ code: 'lamp-light', detail: 'isLamp must be a boolean' })
  else if (input.isLamp && input.donor.light === undefined) {
    add({ code: 'lamp-light', detail: 'a lamp needs a donor with a light' })
  }

  const custom = input.customTuning
  if (custom !== undefined) {
    if (!isPrintableAsciiText(custom.name)) add({ code: 'custom-tuning', detail: 'customTuning.name must be non-empty printable ASCII' })
    if (typeof custom.id !== 'bigint' || custom.id <= 0n || custom.id > U64_MAX) {
      add({ code: 'custom-tuning', detail: 'customTuning.id must be a non-zero uint64' })
    }
  }

  const count = input.swatches.length
  if (count < 1 || count > THEMEPACK_CAPS.maxSwatchesPerObject) {
    add({ code: 'swatch-cap', detail: `an object has 1..${THEMEPACK_CAPS.maxSwatchesPerObject} swatches; got ${count}` })
    return issues
  }
  if (count > 1 && input.donor.rcol.mtstVersion < 0x300) {
    add({ code: 'bad-donor', detail: `MTST version 0x${input.donor.rcol.mtstVersion.toString(16)} has no materialVariant field` })
  }
  if (count > 1 && !MULTI_SWATCH_LIVE_CHECKED) add({ code: 'swatch-cap', detail: 'more than one swatch waits on the live check' })

  // Studio 3D's validator checks text, price, donor, LODs and one swatch; run it once per swatch, as swatch.ts does.
  // Its projectId is the object id, already checked above, so a bad id is not reported twice.
  const projectId = isPackObjectId(input.objectId) ? input.objectId : 'object'
  const base = {
    projectId,
    title: input.title,
    description: input.description,
    price: input.price,
    lods: input.lods,
    donor: input.donor,
    ...(input.allowPlaceholderDonor !== undefined ? { allowPlaceholderDonor: input.allowPlaceholderDonor } : {})
  }
  for (const sw of input.swatches) for (const issue of validateCompileInput({ ...base, swatches: [sw] })) add(issue)
  const names = new Set<string>()
  for (const sw of input.swatches) {
    if (typeof sw.name !== 'string') continue
    const lower = sw.name.toLowerCase()
    if (names.has(lower)) add({ code: 'bad-swatches', detail: `Duplicate swatch name "${sw.name}"` })
    names.add(lower)
  }
  return issues
}

function donorKeysOf(donor: DonorProfile): ThemePackKey[] {
  const keys: ThemePackKey[] = collectDonorKeys(donor)
    .filter((k) => k.type !== 0 || k.instance !== 0n)
    .map((k) => ({ type: k.type >>> 0, group: k.group >>> 0, instance: k.instance }))
  keys.push({ type: THEMEPACK_TUNING_TYPES.object.typeId, group: 0, instance: donor.tuningId })
  return keys
}

/** Compiles one object of a Theme Pack into its resources, stats, catalog strings and donor keys. */
export function compilePackObject(input: PackObjectInput): PackObjectResult {
  let issues: PackObjectIssue[]
  try {
    issues = validatePackObject(input)
  } catch (err) {
    issues = [{ code: 'encode-error', detail: `the object could not be read: ${err instanceof Error ? err.message : String(err)}` }]
  }
  if (issues.length > 0) return { ok: false, why: 'invalid-input', issues }

  try {
    const { packId, objectId, donor } = input
    const seed = (part: string, suffix?: string): string => packObjectSeed(packId, objectId, part, suffix)
    const resources: PackObjectResource[] = []
    const textures: ThemePackTextureStats[] = []
    const push = (key: TGIKey, data: Uint8Array, nameSeed: string): void => {
      resources.push({
        resource: { type: key.type, group: key.group, instance: key.instance, data, compress: input.compress },
        entry: { type: key.type, group: key.group, instance: key.instance, byteLength: data.length, nameSeed, owner: objectId }
      })
    }

    // 1. Textures. A color that carries the same normal or specular image as an earlier color shares its DST.
    const dst = (kind: string, name: string, image: RgbaImage, format: 'DST1' | 'DST5' | undefined): TGIKey => {
      const nameSeed = seed(kind, name)
      const key: TGIKey = { type: THEMEPACK_OBJECT_TYPES.DST, group: donor.rcol.groups.dst, instance: packObjectInstance(nameSeed) }
      const encoded = encodeDstImage(image, { format, mipmaps: true })
      push(key, encoded.bytes, nameSeed)
      textures.push({ width: encoded.width, height: encoded.height, fourCC: encoded.format })
      return key
    }
    const sharedNormal = new Map<RgbaImage, TGIKey>()
    const sharedSpecular = new Map<RgbaImage, TGIKey>()
    const shared = (seen: Map<RgbaImage, TGIKey>, image: RgbaImage, make: () => TGIKey): TGIKey => {
      const known = seen.get(image)
      if (known !== undefined) return known
      const key = make()
      seen.set(image, key)
      return key
    }
    const variants = input.swatches.map((sw) => {
      const variantName = `${packId}_${objectId}_${sw.name}`
      const normal = sw.normal
      const specular = sw.specular
      const normalKey = normal === undefined ? undefined : shared(sharedNormal, normal, () => dst('dst-normal', sw.name, packNormalMapRgba(normal), 'DST5'))
      const specularKey = specular === undefined ? undefined : shared(sharedSpecular, specular, () => dst('dst-specular', sw.name, specular, 'DST5'))
      const material: SwatchMaterial = {
        materialNameHash: fnv32(`${packId}_${objectId}_mat_${sw.name}`),
        variantHash: fnv32(variantName),
        diffuseKey: dst('dst-diffuse', sw.name, sw.diffuse, sw.diffuseFormat),
        ...(normalKey !== undefined ? { normalKey } : {}),
        ...(specularKey !== undefined ? { specularKey } : {})
      }
      return { sw, variantName, material }
    })
    if (textures.length > THEMEPACK_CAPS.maxTexturesPerSwatch * variants.length || textures.length > THEMEPACK_CAPS.maxTexturesPerObject) {
      return { ok: false, why: 'invalid-input', issues: [{ code: 'texture-cap', detail: `${textures.length} textures is over the cap` }] }
    }

    // 2. Shared geometry: one MLOD per LOD and one MODL. One color points its mesh straight at its MATD, as Studio 3D
    // does for one color; several colors go through an MTST, with swatch.ts's own encoder.
    const sortedLods = [...input.lods].sort((a, b) => a.lod - b.lod)
    const bounds = computeMeshBounds(sortedLods[0]!.positions)
    const modlSeed = seed('modl')
    const modlKey: TGIKey = { type: THEMEPACK_OBJECT_TYPES.MODL, group: donor.rcol.groups.modl, instance: packObjectInstance(modlSeed) }
    const mtstNameHash = fnv32(`${packId}_${objectId}_mtst`)
    const materials = variants.map((v) => v.material)
    const meshes: ThemePackMeshStats[] = []
    const lodRefs: { lod: LodLevel; mlodKey: TGIKey }[] = []
    for (const mesh of sortedLods) {
      const mlodKey: TGIKey = { type: THEMEPACK_OBJECT_TYPES.MLOD, group: donor.rcol.groups.mlodByLod[mesh.lod], instance: modlKey.instance }
      const meshNameHash = fnv32(mesh.name ?? `${packId}_${objectId}_lod${mesh.lod}`)
      const only = materials.length === 1 ? materials[0]! : undefined
      const data =
        only !== undefined
          ? encodeMlodResource({
              mlodKey,
              meshNameHash,
              materialNameHash: only.materialNameHash,
              mesh,
              bounds: computeMeshBounds(mesh.positions),
              diffuseKey: only.diffuseKey,
              normalKey: only.normalKey,
              specularKey: only.specularKey,
              rcol: donor.rcol
            })
          : encodeSwatchMlod({ mlodKey, meshNameHash, mtstNameHash, mesh, materials, rcol: donor.rcol })
      push(mlodKey, data, modlSeed)
      lodRefs.push({ lod: mesh.lod, mlodKey })
      meshes.push({ lod: mesh.lod, vertices: mesh.positions.length / 3, triangles: mesh.indices.length / 3 })
    }
    push(modlKey, encodeModlResource({ modlKey, bounds, lods: lodRefs, rcol: donor.rcol }), modlSeed)

    // 2b. A lamp's light, shared by every color: at its MODL instance, group 0, with the MODL's seed.
    if (input.isLamp) {
      const lite = packLampLite({ modlKey, modlSeed, rcolVersion: donor.rcol.rcolVersion, light: donor.light!, bounds })
      push(lite.key, lite.data, lite.nameSeed)
    }

    // 3. Catalog text, keyed for the pack's one shared STBL.
    const keyNames = objectStringKeyNames(objectId)
    const nameHash = packStringKey(packId, keyNames.title)
    const descriptionHash = packStringKey(packId, keyNames.description)

    // 4. Per color: an OBJD + COBJ pair on one instance, all colors in one catalog group.
    const catalogGroup = packObjectInstance(seed('catalog-group'))
    const tuning = input.customTuning?.name ?? donor.tuningName
    const tuningId = input.customTuning?.id ?? donor.tuningId
    variants.forEach(({ sw, variantName }, i) => {
      const objSeed = seed('obj', sw.name)
      // OBJD/COBJ only: bit 63 clear, bit 62 set (live 1.129 swatch switching).
      const instance = packCatalogObjectInstance(objSeed)
      const objd = encodeObjd({
        name: variantName,
        tuning,
        tuningId,
        icon: [],
        rig: [donor.rigKey],
        slot: [donor.slotKey],
        model: [modlKey],
        footprint: [donor.footprintKey],
        components: donor.components,
        materialVariant: variantName,
        unknown1: donor.objdUnknown1,
        simoleonPrice: input.price,
        positiveEnvironmentScore: donor.positiveEnvScore,
        negativeEnvironmentScore: donor.negativeEnvScore,
        thumbnailGeometryState: donor.thumbnailGeometryState,
        unknown2: donor.objdUnknown2,
        environmentScoreEmotionTags: donor.envScoreEmotionTags,
        environmentScoreEmotionTags32: donor.envScoreEmotionTags32,
        environmentScores: donor.envScores,
        unknown3: donor.objdUnknown3,
        isBaby: 0,
        unknown4: donor.objdUnknown4
      })
      push({ type: THEMEPACK_OBJECT_TYPES.OBJD, group: donor.rcol.groups.objd, instance }, objd, objSeed)
      const cobj = encodeCobj({
        config: donor.cobj,
        nameHash,
        descriptionHash,
        price: input.price,
        thumbnailHash: 0n,
        catalogGroup,
        colors: [sw.colorArgb >>> 0],
        swatchColorsSortPriority: sw.sortPriority ?? i
      })
      push({ type: THEMEPACK_OBJECT_TYPES.COBJ, group: donor.rcol.groups.cobj, instance }, cobj, objSeed)
    })

    return {
      ok: true,
      object: {
        resources,
        objectEntry: { id: objectId, category: input.category, isLamp: input.isLamp, meshes, textures },
        strings: [
          { key: nameHash, text: input.title },
          { key: descriptionHash, text: input.description }
        ],
        donorKeys: donorKeysOf(donor),
        bounds,
        modlInstance: modlKey.instance
      }
    }
  } catch (err) {
    return { ok: false, why: 'encode-error', issues: [{ code: 'encode-error', detail: err instanceof Error ? err.message : String(err) }] }
  }
}

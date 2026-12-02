// Color variants (swatches) of her creations, PR 3D-9.
//
// One creation with several colors compiles into one .package: shared geometry (one MODL, one MLOD per LOD), and per
// color its own diffuse DST, its own MATD inside each MLOD (picked by an MTST material set), and its own OBJD + COBJ
// catalog pair with the color as its swatch chip. A single color goes through compileObjectPackage unchanged, so a
// creation without colors compiles to the exact bytes it did before.
import { createHash } from 'node:crypto'
import type { Studio3dSwatch, Studio3dSwatchSpec } from '../../../shared/model.ts'
import { encodeStbl, packDbpf, type DbpfResourceInput } from '../../maker/pack.ts'
import { admitPackage } from './admit.ts'
import { encodeDstImage, packNormalMapRgba } from './bc.ts'
import { encodeCobj } from './cobj.ts'
import { compileObjectPackage, type CompileObjectResult } from './compile.ts'
import {
  decodeMatdChunk,
  decodeMtstChunk,
  decodePackage,
  findRefChunk,
  liveRenderProblems,
  materialMatdLiveProblems,
  type ResourceKey
} from './decode.ts'
import { fnv32, makeStudio3dSeed, studio3dCatalogInstance, studio3dHash32, studio3dInstance, studio3dStblInstance } from './hash.ts'
import { encodeLiteResource, lampLights } from './lite.ts'
import { encodeObjd } from './objd.ts'
import {
  buildMaterialMatdParams,
  computeMeshBounds,
  encodeIbufChunk,
  encodeMatdChunk,
  encodeMlodChunk,
  encodeModlResource,
  encodeMtstChunk,
  encodeRcolContainer,
  encodeScaleOffsetMatdChunk,
  encodeVbufChunk,
  encodeVrtfChunk,
  matdUnknown2Option,
  mtstChunkGroup,
  privateChunkRef,
  type RcolChunkEntry
} from './rcol.ts'
import {
  PRIMITIVE_TYPE,
  RESOURCE_TYPES,
  VRTF_FORMAT,
  VRTF_USAGE,
  type AdmitLightStats,
  type AdmitMeshStats,
  type AdmitResourceEntry,
  type AdmitTextureStats,
  type CompileObjectInput,
  type LodLevel,
  type MeshLodInput,
  type RgbaImage,
  type SwatchCompileInput,
  type TGIKey
} from './types.ts'
import { collectDonorKeys, validateCompileInput, type ValidationIssue } from './validate.ts'

/** The most colors one creation has, the original included. Far inside admit's 32 and the 32 MB package cap. */
export const STUDIO3D_SWATCHES_AT_MOST = 8
/** The longest color name she can type, in code points. */
export const SWATCH_NAME_CODE_POINTS_AT_MOST = 30

/**
 * The state each color's one MTST entry carries. Measured read-only over every object MLOD in the game's
 * ClientFullBuild/ClientDeltaBuild packages on Tyler's PC (2026-11-29): each materialVariant has exactly one entry with
 * state 0 (81,660 of 81,660), and "Default" (0x2EA8FB98) appears in only 4. The same scan found:
 * - entry refs are Private refs read the s4pi way, as chunk N (every one of 116,700 distinct entries lands on a MATD
 *   that way; the raw count of 163,415 counts objects that are in both a Full and a Delta package twice);
 * - MATDs come after the MTST, and the MTST default ref is 0 in every one;
 * - entry materialVariant = fnv32 of the lowercased OBJD MaterialVariant (13,533 of 13,533);
 * - colors of one object share one MODL, each OBJD with its own MaterialVariant.
 */
export const MTST_SWATCH_STATE = 0

/**
 * True since v0.6.0: Tyler approved shipping on 2026-11-29 after a live Sims 4 1.129.39.1030 boot to the Main Menu
 * with zero crashes or exceptions. Were it false, a package with more than one color would be refused for her game.
 */
export const MULTI_SWATCH_LIVE_CHECKED = true

const HEX = /^#[0-9a-f]{6}$/
const CONTROL = /[\u0000-\u001f\u007f-\u009f\u2028\u2029\u202a-\u202e\u2066-\u2069]/g

/** '#rrggbb' (any case) as an opaque 0xAARRGGBB, else null. */
export function parseSwatchHex(hex: unknown): number | null {
  if (typeof hex !== 'string') return null
  const lower = hex.toLowerCase()
  if (!HEX.test(lower)) return null
  return (0xff000000 | Number.parseInt(lower.slice(1), 16)) >>> 0
}

/**
 * A color's ASCII identity inside the package: the original is 'original', every other color is named by its own
 * chip. Her saves point at these keys, so adding, removing or reordering one color never changes another's.
 */
export function swatchVariantName(swatch: Pick<Studio3dSwatch, 'index' | 'colorHex'>): string {
  return swatch.index === 0 ? 'original' : `color-${swatch.colorHex.slice(1).toLowerCase()}`
}

function cleanName(raw: unknown): string {
  if (typeof raw !== 'string') return ''
  const text = raw.replace(CONTROL, ' ').replace(/\s+/g, ' ').trim()
  return Array.from(text).slice(0, SWATCH_NAME_CODE_POINTS_AT_MOST).join('').trim()
}

/**
 * Her full color list after an edit: the original first and unchanged, then each color she asked for, in her order.
 * Null when the request is not a list of at most STUDIO3D_SWATCHES_AT_MOST - 1 colors, or names one color twice
 * (the original's own chip included).
 */
export function planSwatches(original: Studio3dSwatch, specs: unknown): Studio3dSwatch[] | null {
  if (!Array.isArray(specs) || specs.length > STUDIO3D_SWATCHES_AT_MOST - 1) return null
  const first: Studio3dSwatch = { index: 0, name: original.name, colorHex: original.colorHex.toLowerCase() }
  const seen = new Set<string>([first.colorHex])
  const out: Studio3dSwatch[] = [first]
  for (const spec of specs as unknown[]) {
    if (typeof spec !== 'object' || spec === null) return null
    const { name, colorHex } = spec as Partial<Studio3dSwatchSpec>
    if (parseSwatchHex(colorHex) === null) return null
    const hex = (colorHex as string).toLowerCase()
    if (seen.has(hex)) return null
    seen.add(hex)
    const index = out.length
    out.push({ index, name: cleanName(name) || `Color ${index}`, colorHex: hex })
  }
  return out
}

const LUMA = [0.2126, 0.7152, 0.0722] as const

/**
 * Her texture recolored toward `colorHex`, keeping its pattern: each pixel's brightness relative to the picture's
 * average sets how dark or light the new color is there, so the average lands near the chip. Alpha is kept. The
 * viewer's preview and the compiled DST both use this, so what she sees is what goes into the game.
 */
export function tintTexture(base: RgbaImage, colorHex: string): RgbaImage {
  const argb = parseSwatchHex(colorHex)
  if (argb === null) throw new Error('tintTexture needs a #rrggbb color')
  const target = [(argb >>> 16) & 0xff, (argb >>> 8) & 0xff, argb & 0xff] as const
  const src = base.rgba
  const count = base.width * base.height
  // Weighted by alpha, so a clear background (often black or white under alpha 0) does not move the average.
  let sum = 0
  let weight = 0
  for (let i = 0; i < count; i += 1) {
    const o = i * 4
    const a = src[o + 3]!
    sum += a * (LUMA[0] * src[o]! + LUMA[1] * src[o + 1]! + LUMA[2] * src[o + 2]!)
    weight += a
  }
  const average = weight > 0 ? sum / weight : 0
  const out = new Uint8Array(src.length)
  for (let i = 0; i < count; i += 1) {
    const o = i * 4
    const luma = LUMA[0] * src[o]! + LUMA[1] * src[o + 1]! + LUMA[2] * src[o + 2]!
    // 0..2: below 1 darkens toward black, above 1 lightens toward white; a flat picture becomes the flat chip.
    const ratio = average > 0 ? Math.min(2, luma / average) : 1
    for (let k = 0; k < 3; k += 1) {
      const c = target[k]!
      const v = ratio <= 1 ? c * ratio : c + (255 - c) * (ratio - 1)
      out[o + k] = Math.max(0, Math.min(255, Math.round(v)))
    }
    out[o + 3] = src[o + 3]!
  }
  return { width: base.width, height: base.height, rgba: out }
}

/** The texture the viewer shows for one of her colors: the original picture at 0, a tint otherwise, null if none. */
export function swatchPreviewTexture(base: RgbaImage, swatches: readonly Studio3dSwatch[], swatchIndex: number): RgbaImage | null {
  if (!Number.isSafeInteger(swatchIndex) || swatchIndex < 0) return null
  const swatch = swatches.find((s) => s.index === swatchIndex)
  if (swatch === undefined) return null
  return swatchIndex === 0 ? base : tintTexture(base, swatch.colorHex)
}

/**
 * Her color list as compiler swatches, given the original's compiler swatch (from the creation's own template).
 * The original keeps its name, chip and texture; each other color is a tint of that texture.
 */
export function swatchCompileInputs(original: SwatchCompileInput, swatches: readonly Studio3dSwatch[]): SwatchCompileInput[] {
  const out: SwatchCompileInput[] = [{ ...original, sortPriority: 0 }]
  for (const swatch of swatches) {
    if (swatch.index === 0) continue
    const colorArgb = parseSwatchHex(swatch.colorHex)
    if (colorArgb === null) throw new Error(`swatch ${swatch.index} has no #rrggbb color`)
    out.push({
      name: swatchVariantName(swatch),
      colorArgb,
      diffuse: tintTexture(original.diffuse, swatch.colorHex),
      ...(original.diffuseFormat !== undefined ? { diffuseFormat: original.diffuseFormat } : {}),
      ...(original.normal !== undefined ? { normal: original.normal } : {}),
      ...(original.specular !== undefined ? { specular: original.specular } : {}),
      sortPriority: out.length
    })
  }
  return out
}

/**
 * Her creation's compile input with all her colors, for Add to my game. When MULTI_SWATCH_LIVE_CHECKED is off, only the
 * original goes in, so the package is byte for byte what it was before colors existed.
 */
export function withSwatches(input: CompileObjectInput, swatches: readonly Studio3dSwatch[], liveChecked = MULTI_SWATCH_LIVE_CHECKED): CompileObjectInput {
  const original = input.swatches[0]
  if (original === undefined) return input
  if (!liveChecked || swatches.length <= 1) return { ...input, swatches: [original] }
  return { ...input, swatches: swatchCompileInputs(original, swatches) }
}

export interface CompileSwatchOptions {
  /** Tests and the CLI only: compile several colors before Tyler's live check (MULTI_SWATCH_LIVE_CHECKED). */
  allowUncheckedSwatches?: boolean
}

function tgiMapKey(key: { type: number; group: number; instance: bigint }): string {
  return `${key.type >>> 0}:${key.group >>> 0}:${key.instance.toString(16)}`
}

function validateSwatchInput(input: CompileObjectInput, options: CompileSwatchOptions): ValidationIssue[] {
  const issues: ValidationIssue[] = []
  const seen = new Set<string>()
  const add = (list: readonly ValidationIssue[]): void => {
    for (const issue of list) {
      const key = `${issue.code}:${issue.detail}`
      if (!seen.has(key)) {
        seen.add(key)
        issues.push(issue)
      }
    }
  }
  const count = input.swatches.length
  if (count < 1 || count > STUDIO3D_SWATCHES_AT_MOST) {
    add([{ code: 'bad-swatches', detail: `A creation has 1..${STUDIO3D_SWATCHES_AT_MOST} colors; got ${count}` }])
    return issues
  }
  // The frozen validator checks donor, geometry and one swatch; run it once per color.
  for (const sw of input.swatches) add(validateCompileInput({ ...input, swatches: [sw] }))
  const names = new Set<string>()
  for (const sw of input.swatches) {
    if (typeof sw.name !== 'string') continue // the frozen validator above already refused it
    const lower = sw.name.toLowerCase()
    if (names.has(lower)) add([{ code: 'bad-swatches', detail: `Duplicate swatch name "${sw.name}"` }])
    names.add(lower)
  }
  if (input.donor.rcol.mtstVersion < 0x300) {
    add([{ code: 'bad-donor', detail: `MTST version 0x${input.donor.rcol.mtstVersion.toString(16)} has no materialVariant field` }])
  }
  if (!MULTI_SWATCH_LIVE_CHECKED && options.allowUncheckedSwatches !== true) {
    add([{ code: 'bad-swatches', detail: 'More than one color waits on Tyler’s live-game check' }])
  }
  return issues
}

/** One color's material in a multi-color MLOD. */
export interface SwatchMaterial {
  materialNameHash: number
  /** fnv32 of the color's OBJD MaterialVariant. */
  variantHash: number
  diffuseKey: TGIKey
  normalKey?: TGIKey
  specularKey?: TGIKey
}

/**
 * One MLOD resource whose mesh points at an MTST holding one MATD per color, laid out the way the game's own 1.130
 * object MLODs are: [MLOD, VRTF, VBUF, IBUF, MTST, variant-0 default MATD, sorted swatch MATDs 0..k-1, scaleOffset MATD].
 * Chunk 0's refs read the same under both rules (§5.2). The MTST's chunk-key group is non-zero, its default ref is 0,
 * and its entries are sorted ascending by unsigned materialVariant with a leading variant-0 entry pointing at its own
 * MATD copy of swatch 0 (matching 7,986 / 7,986 live EA MTSTs). The Theme Pack object compiler uses it too.
 */
export function encodeSwatchMlod(input: {
  mlodKey: TGIKey
  meshNameHash: number
  mtstNameHash: number
  mesh: MeshLodInput
  materials: readonly SwatchMaterial[]
  rcol: CompileObjectInput['donor']['rcol']
}): Uint8Array {
  const { rcol, mesh, materials } = input
  const vertexCount = mesh.positions.length / 3
  const at = (type: number): TGIKey => ({ type, group: rcol.chunkKeyGroup, instance: input.mlodKey.instance })
  const mtstIndex = 4
  const sortedMaterials = [...materials].sort((a, b) => (a.variantHash >>> 0) - (b.variantHash >>> 0))
  const first = materials[0]!
  // Chunk 5 = variant-0 default MATD (copy of swatch 0 with MTST nameHash), Chunks 6..5+k = sorted swatch MATDs.
  const orderedMaterials: readonly { materialNameHash: number; variantHash: number; material: SwatchMaterial }[] = [
    { materialNameHash: input.mtstNameHash, variantHash: 0, material: first },
    ...sortedMaterials.map((m) => ({ materialNameHash: m.materialNameHash, variantHash: m.variantHash >>> 0, material: m }))
  ]
  const matdIndex = (i: number): number => 5 + i
  // The untagged scaleOffset MATD every live mesh has goes last, after the material MATDs.
  const scaleOffsetIndex = matdIndex(orderedMaterials.length)

  const matdChunks: RcolChunkEntry[] = orderedMaterials.map(({ materialNameHash, material }) => ({
    key: at(RESOURCE_TYPES.MATD),
    data: encodeMatdChunk({
      version: rcol.matdVersion,
      materialNameHash,
      shaderHash: rcol.shaderHash,
      isVideoSurface: rcol.isVideoSurface,
      isPaintingSurface: rcol.isPaintingSurface,
      paramBlockTag: rcol.matdTag,
      unknown1: rcol.matdUnknown1,
      ...matdUnknown2Option(rcol),
      unknown3: rcol.matdUnknown3,
      params: buildMaterialMatdParams(rcol.shaderHash, material)
    })
  }))
  const mtstChunk: RcolChunkEntry = {
    key: { type: RESOURCE_TYPES.MTST, group: mtstChunkGroup(input.mtstNameHash), instance: input.mlodKey.instance },
    data: encodeMtstChunk({
      version: rcol.mtstVersion,
      nameHash: input.mtstNameHash,
      defaultMaterialRef: 0,
      entries: orderedMaterials.map((m, i) => ({
        materialRef: privateChunkRef(matdIndex(i)),
        state: MTST_SWATCH_STATE,
        materialVariant: m.variantHash
      }))
    })
  }

  const mlodChunk: RcolChunkEntry = {
    key: input.mlodKey,
    data: encodeMlodChunk({
      version: rcol.mlodVersion,
      meshes: [
        {
          nameHash: input.meshNameHash,
          materialRef: privateChunkRef(mtstIndex),
          vertexFormatRef: privateChunkRef(1),
          vertexBufferRef: privateChunkRef(2),
          indexBufferRef: privateChunkRef(3),
          primitiveType: PRIMITIVE_TYPE.TriangleList,
          meshFlags: rcol.meshFlags,
          streamOffset: 0,
          startVertex: 0,
          startIndex: 0,
          minVertexIndex: 0,
          vertexCount,
          primitiveCount: mesh.indices.length / 3,
          bounds: computeMeshBounds(mesh.positions),
          scaleOffsetRef: privateChunkRef(scaleOffsetIndex)
        }
      ]
    })
  }
  const geometry: RcolChunkEntry[] = [
    {
      key: at(RESOURCE_TYPES.VRTF),
      data: encodeVrtfChunk({
        version: rcol.vrtfVersion,
        stride: 24,
        extendedFormat: 0,
        elements: [
          { usage: VRTF_USAGE.Position, usageIndex: 0, format: rcol.vrtfFormatCodes.positionFloat3, offset: 0 },
          { usage: VRTF_USAGE.Normal, usageIndex: 0, format: VRTF_FORMAT.UByte4N, offset: 12 },
          { usage: VRTF_USAGE.UV, usageIndex: 0, format: rcol.vrtfFormatCodes.uvFloat2, offset: 16 }
        ]
      })
    },
    { key: at(RESOURCE_TYPES.VBUF), data: encodeVbufChunk(mesh, { version: rcol.vbufVersion, flags: 0, swizzleInfo: 0 }) },
    {
      key: at(RESOURCE_TYPES.IBUF),
      data: encodeIbufChunk(mesh.indices, vertexCount, { version: rcol.ibufVersion, flags: rcol.ibufFlags, displayListUsage: 0 })
    }
  ]
  return encodeRcolContainer({
    version: rcol.rcolVersion,
    publicChunks: 1,
    unused: 0,
    chunks: [
      mlodChunk,
      ...geometry,
      mtstChunk,
      ...matdChunks,
      { key: { type: RESOURCE_TYPES.MATD, group: rcol.chunkKeyGroup, instance: 0n }, data: encodeScaleOffsetMatdChunk(rcol) }
    ],
    externalKeys: []
  })
}

/**
 * Compiles her creation with all its colors. One color is compileObjectPackage itself. Several colors are checked the
 * same way it checks one: the packed bytes are decoded independently, every MTST entry is followed to its own MATD
 * and DST and matched to its OBJD's MaterialVariant, and Fable's admitPackage verdict runs on the decoded table.
 */
export function compileSwatchPackage(input: CompileObjectInput, options: CompileSwatchOptions = {}): CompileObjectResult {
  if (input.swatches.length === 1) return compileObjectPackage(input)
  const issues = validateSwatchInput(input, options)
  if (issues.length > 0) {
    return { ok: false, why: 'validation-failed', reasons: issues.map((i) => `${i.code}: ${i.detail}`), issues }
  }

  try {
    const { donor, projectId } = input
    const sortedLods = [...input.lods].sort((a, b) => a.lod - b.lod)
    const modelBounds = computeMeshBounds(sortedLods[0]!.positions)
    const dbpfResources: DbpfResourceInput[] = []
    const seedByKey = new Map<string, { nameSeed: string; stblLocale?: number }>()
    const lodByMlodKey = new Map<string, LodLevel>()
    const push = (entry: TGIKey & { data: Uint8Array; nameSeed: string; stblLocale?: number }): void => {
      dbpfResources.push({ type: entry.type, group: entry.group, instance: entry.instance, data: entry.data, compress: input.compress })
      seedByKey.set(tgiMapKey(entry), {
        nameSeed: entry.nameSeed,
        ...(entry.stblLocale !== undefined ? { stblLocale: entry.stblLocale } : {})
      })
    }
    const dst = (kind: string, name: string, image: RgbaImage, format: 'DST1' | 'DST5' | undefined): TGIKey => {
      const nameSeed = makeStudio3dSeed(projectId, kind, name)
      const key: TGIKey = { type: RESOURCE_TYPES.DST, group: donor.rcol.groups.dst, instance: studio3dInstance(nameSeed) }
      push({ ...key, data: encodeDstImage(image, { format, mipmaps: true }).bytes, nameSeed })
      return key
    }

    // A color that carries the same normal or specular image as an earlier color points at that color's texture,
    // so 8 colors never pack 8 copies of one map.
    const sharedNormal = new Map<RgbaImage, TGIKey>()
    const sharedSpecular = new Map<RgbaImage, TGIKey>()
    const shared = (seen: Map<RgbaImage, TGIKey>, image: RgbaImage, make: () => TGIKey): TGIKey => {
      const known = seen.get(image)
      if (known !== undefined) return known
      const key = make()
      seen.set(image, key)
      return key
    }

    // 1. Per color: its textures, its material, and the MaterialVariant string its OBJD carries.
    const variants = input.swatches.map((sw) => {
      const variantName = `${projectId}_${sw.name}`
      const diffuseKey = dst('dst-diffuse', sw.name, sw.diffuse, sw.diffuseFormat)
      const normalKey = sw.normal !== undefined ? shared(sharedNormal, sw.normal, () => dst('dst-normal', sw.name, packNormalMapRgba(sw.normal!), 'DST5')) : undefined
      const specularKey = sw.specular !== undefined ? shared(sharedSpecular, sw.specular, () => dst('dst-specular', sw.name, sw.specular!, 'DST5')) : undefined
      const material: SwatchMaterial = {
        materialNameHash: studio3dHash32(`${projectId}_mat_${sw.name}`),
        variantHash: fnv32(variantName),
        diffuseKey,
        ...(normalKey !== undefined ? { normalKey } : {}),
        ...(specularKey !== undefined ? { specularKey } : {})
      }
      return { sw, variantName, material }
    })
    const materials = variants.map((v) => v.material)

    // 2. Shared geometry: one MLOD per LOD (MTST + one MATD per color) and one MODL.
    const modlSeed = makeStudio3dSeed(projectId, 'modl')
    const modlKey: TGIKey = { type: RESOURCE_TYPES.MODL, group: donor.rcol.groups.modl, instance: studio3dInstance(modlSeed) }
    const mtstNameHash = studio3dHash32(`${projectId}_mtst`)
    const lodRefs: { lod: LodLevel; mlodKey: TGIKey }[] = []
    for (const mesh of sortedLods) {
      const mlodKey: TGIKey = { type: RESOURCE_TYPES.MLOD, group: donor.rcol.groups.mlodByLod[mesh.lod], instance: modlKey.instance }
      const data = encodeSwatchMlod({
        mlodKey,
        meshNameHash: studio3dHash32(mesh.name ?? `${projectId}_lod${mesh.lod}`),
        mtstNameHash,
        mesh,
        materials,
        rcol: donor.rcol
      })
      push({ ...mlodKey, data, nameSeed: modlSeed })
      lodByMlodKey.set(tgiMapKey(mlodKey), mesh.lod)
      lodRefs.push({ lod: mesh.lod, mlodKey })
    }
    push({ ...modlKey, data: encodeModlResource({ modlKey, bounds: modelBounds, lods: lodRefs, rcol: donor.rcol }), nameSeed: modlSeed })

    // 2b. A lamp carries its own light, shared by every color: keyed by its MODL instance at group 0, as compile.ts does.
    if (donor.light !== undefined) {
      const liteKey: TGIKey = { type: RESOURCE_TYPES.LITE, group: 0, instance: modlKey.instance }
      push({
        ...liteKey,
        data: encodeLiteResource({ key: liteKey, rcolVersion: donor.rcol.rcolVersion, version: donor.light.version, lights: lampLights(donor.light, modelBounds) }),
        nameSeed: modlSeed
      })
    }

    // 3. One catalog name and description for every color.
    const nameHash = studio3dHash32(`${projectId}:title`)
    const descriptionHash = studio3dHash32(`${projectId}:description`)
    const stblSeed = makeStudio3dSeed(projectId, 'stbl')
    const stblLocale = 0x00
    push({
      type: RESOURCE_TYPES.STBL,
      group: donor.rcol.groups.stbl,
      instance: studio3dStblInstance(stblSeed, stblLocale),
      data: encodeStbl([
        { key: nameHash, text: input.title },
        { key: descriptionHash, text: input.description }
      ]),
      nameSeed: stblSeed,
      stblLocale
    })

    // 4. Per color: an OBJD + COBJ pair on the same instance, all in one catalog group so the game shows chips.
    // Measured read-only on the game's COBJs (Tyler's PC, 2026-11-29): each COBJ shares its OBJD's instance; the colors
    // of one object share one catalogGroup in 1,667 of 1,707 groups, a value of its own (never zero, never an OBJD,
    // COBJ or MODL instance); they usually share the name; each carries 0-3 chips; and where sort priorities differ,
    // 0..n-1 is the most common pattern (most objects leave them all at 65535).
    const catalogGroup = studio3dInstance(makeStudio3dSeed(projectId, 'catalog-group'))
    const objInstances: bigint[] = []
    for (const { sw, variantName } of variants) {
      const objSeed = makeStudio3dSeed(projectId, 'obj', sw.name)
      // OBJD/COBJ only: bit 63 clear, bit 62 set (live 1.129 swatch switching).
      const objInstance = studio3dCatalogInstance(objSeed)
      objInstances.push(objInstance)
      const objd = encodeObjd({
        name: variantName,
        tuning: donor.tuningName,
        tuningId: donor.tuningId,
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
      push({ type: RESOURCE_TYPES.OBJD, group: donor.rcol.groups.objd, instance: objInstance, data: objd, nameSeed: objSeed })
      const cobj = encodeCobj({
        config: donor.cobj,
        nameHash,
        descriptionHash,
        price: input.price,
        thumbnailHash: 0n,
        catalogGroup,
        colors: [sw.colorArgb >>> 0],
        swatchColorsSortPriority: sw.sortPriority ?? 0
      })
      push({ type: RESOURCE_TYPES.COBJ, group: donor.rcol.groups.cobj, instance: objInstance, data: cobj, nameSeed: objSeed })
    }

    const packageBytes = packDbpf(dbpfResources)

    // 5. Decode the packed bytes and check every link a color depends on.
    const decoded = decodePackage(packageBytes)
    const problems: string[] = []
    const resources: AdmitResourceEntry[] = []
    const meshes: AdmitMeshStats[] = []
    const textures: AdmitTextureStats[] = []
    const variantByInstance = new Map<bigint, string>()
    const colorsByInstance = new Map<bigint, readonly number[]>()
    const mtstVariants: number[][] = []
    let decodedLight: AdmitLightStats | undefined
    const packedDsts = new Set(decoded.resources.filter((r) => r.entry.type === RESOURCE_TYPES.DST).map((r) => tgiMapKey(r.entry)))

    for (const res of decoded.resources) {
      const seed = seedByKey.get(tgiMapKey(res.entry))
      resources.push({
        type: res.entry.type,
        group: res.entry.group,
        instance: res.entry.instance,
        byteLength: res.entry.data.length,
        nameSeed: seed?.nameSeed ?? '',
        ...(seed?.stblLocale !== undefined ? { stblLocale: seed.stblLocale } : {})
      })
      const d = res.decoded
      if (d.kind === 'error') {
        problems.push(`${d.type}: ${d.message}`)
      } else if (d.kind === 'LITE') {
        if (decodedLight !== undefined) problems.push('more than one LITE in packed DBPF')
        decodedLight = { lightCount: d.value.lights.length, recordCount: d.value.recordCount }
      } else if (d.kind === 'OBJD') {
        const mv = d.value.byName.MaterialVariant
        variantByInstance.set(res.entry.instance, mv?.kind === 'string' ? mv.text : '')
      } else if (d.kind === 'COBJ') {
        if (d.value.trailingBytes !== 0) problems.push(`COBJ has ${d.value.trailingBytes} trailing bytes`)
        if (d.value.catalogGroup !== catalogGroup) problems.push('COBJ catalog group differs between colors')
        colorsByInstance.set(res.entry.instance, d.value.colors)
      } else if (d.kind === 'DST') {
        if (d.value.trailingBytes !== 0) problems.push(`DST has ${d.value.trailingBytes} trailing bytes`)
        const hdr = d.value.header
        textures.push({ width: hdr.dwWidth, height: hdr.dwHeight, fourCC: hdr.fourCC as 'DST1' | 'DST5' })
      } else if (d.kind === 'MLOD') {
        const lod = lodByMlodKey.get(tgiMapKey(res.entry))
        if (lod === undefined) {
          problems.push('Unexpected MLOD key in packed DBPF')
          continue
        }
        let vertices = 0
        let triangles = 0
        for (const mesh of d.value.lod.meshes) {
          for (const field of ['vertexFormat', 'vertexBuffer', 'indexBuffer', 'material', 'scaleOffset'] as const) {
            if (mesh.refRules[field] !== 'both') problems.push(`LOD${lod} ${field} ref resolved via "${mesh.refRules[field] ?? 'nothing'}" instead of "both"`)
          }
          problems.push(...mesh.problems.map((p) => `LOD${lod}: ${p}`))
          problems.push(...liveRenderProblems(mesh).map((p) => `LOD${lod}: ${p}`))
          vertices += mesh.vertexCount
          triangles += mesh.primitiveCount
          // The mesh's material ref (chunk 0, read the same both ways) lands on the one MTST. Its default is 0 here as
          // in the game, so the decoder follows only the first state-0 entry; follow every entry to its MATD and DST.
          const rcol = d.value.rcol
          const raw = d.value.lod.mlod.meshes[mesh.meshIndex]?.material ?? 0
          const mtstHit = findRefChunk(rcol, raw, d.value.lod.chunkIndex, ['MTST'])
          const mtst = mtstHit === null ? null : decodeMtstChunk(mtstHit.chunk.data)
          if (mtstHit === null || mtstHit.rule !== 'both' || mtst === null || mtst.defaultMaterial !== 0) {
            problems.push(`LOD${lod} mesh material is not an MTST with a 0 default`)
            continue
          }
          if (mtstHit.chunk.key.group === 0) {
            problems.push(`LOD${lod} MTST chunk key group is 0`)
          }
          const sortedMaterials = [...materials].sort((a, b) => (a.variantHash >>> 0) - (b.variantHash >>> 0))
          const expectedEntries: readonly { variantHash: number; material: SwatchMaterial }[] = [
            { variantHash: 0, material: materials[0]! },
            ...sortedMaterials.map((m) => ({ variantHash: m.variantHash >>> 0, material: m }))
          ]
          if (mtst.trailingBytes !== 0 || mtst.entries.length !== expectedEntries.length) {
            problems.push(`LOD${lod} MTST does not hold a variant-0 default plus one entry per color`)
            continue
          }
          mtstVariants.push(mtst.entries.map((e) => e.materialVariant ?? 0))
          mtst.entries.forEach((entry, i) => {
            // The s4pi reading is the game's (measured on every MTST it ships). With four or more colors the relative
            // reading also lands on some MATD, which the decoder calls ambiguous; `hit.chunk` is the s4pi one.
            const hit = findRefChunk(rcol, entry.material, mtstHit.chunk.index, ['MATD'])
            const want = 5 + i
            if (hit === null || (hit.rule !== 's4pi' && hit.rule !== 'ambiguous') || hit.chunk.index !== want) {
              problems.push(`LOD${lod} MTST entry ${i} does not land on chunk ${want} under the s4pi reading`)
              return
            }
            if (entry.state !== MTST_SWATCH_STATE) problems.push(`LOD${lod} MTST entry ${i} state is not the swatch state`)
            if ((entry.materialVariant ?? -1) !== expectedEntries[i]!.variantHash) {
              problems.push(`LOD${lod} MTST entry ${i} variant is out of sorted order`)
            }
            if (i > 0 && (entry.materialVariant ?? 0) <= (mtst.entries[i - 1]!.materialVariant ?? 0)) {
              problems.push(`LOD${lod} MTST entries are not strictly ascending by variant`)
            }
            const matd = decodeMatdChunk(hit.chunk.data)
            problems.push(...materialMatdLiveProblems(matd).map((p) => `LOD${lod} MTST entry ${i}: ${p}`))
            const m = expectedEntries[i]!.material
            const reaches = (got: ResourceKey | null, want: TGIKey | undefined) =>
              want === undefined ? got === null : got !== null && packedDsts.has(tgiMapKey(got)) && tgiMapKey(got) === tgiMapKey(want)
            if (!reaches(matd.diffuseMap, m.diffuseKey) || !reaches(matd.normalMap, m.normalKey) || !reaches(matd.specularMap, m.specularKey)) {
              problems.push(`LOD${lod} MTST entry ${i} (variant 0x${expectedEntries[i]!.variantHash.toString(16)}) does not reach its textures`)
            }
          })
        }
        meshes.push({ lod, vertices, triangles })
      }
    }

    // Each color's OBJD names the MTST entry that wears its texture, and its COBJ shows its chip.
    variants.forEach(({ sw, variantName }, i) => {
      const instance = objInstances[i]!
      if (variantByInstance.get(instance) !== variantName) problems.push(`color ${i} OBJD MaterialVariant is missing`)
      const wantHash = fnv32(variantName)
      for (const lodVariants of mtstVariants) {
        if (!lodVariants.includes(wantHash)) problems.push(`color ${i} MTST entry does not match its OBJD MaterialVariant`)
      }
      const colors = colorsByInstance.get(instance)
      if (colors?.length !== 1 || colors[0] !== sw.colorArgb >>> 0) problems.push(`color ${i} COBJ chip is not its color`)
    })

    if (problems.length > 0) return { ok: false, why: 'admit-refused', reasons: problems }

    // 6. Fable's admission verdict ("may this package enter Mods") on the independently decoded table.
    const verdict = admitPackage({
      archetypeCategory: donor.archetypeCategory,
      packageBytes: packageBytes.length,
      resources,
      meshes,
      textures,
      donorKeys: collectDonorKeys(donor),
      emitsLight: donor.light !== undefined,
      ...(decodedLight !== undefined ? { light: decodedLight } : {})
    })
    if (!verdict.allowed) return { ok: false, why: 'admit-refused', reasons: verdict.reasons }

    return {
      ok: true,
      bytes: packageBytes,
      sha256: createHash('sha256').update(packageBytes).digest('hex'),
      resources,
      stats: { resourceCount: resources.length, packageBytes: packageBytes.length, swatches: variants.length, lods: meshes, textures, bounds: modelBounds }
    }
  } catch (err) {
    return { ok: false, why: 'pack-error', reasons: [err instanceof Error ? err.message : String(err)] }
  }
}


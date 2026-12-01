import { fnv64Bit62, fnv64HighBit, isPrintableAscii, STBL_GROUP, stblInstanceId } from './hash.ts'
import { COMPILER_CAPS, RESOURCE_TYPES, STUDIO3D_ALLOWED_PACKAGE_TYPES, STUDIO3D_NAMESPACE_PREFIX } from './types.ts'
import type { AdmitPackageInput, AdmitVerdict } from './types.ts'

type Loose = Record<string, unknown>
const U32_MAX = 0xffffffff
const U64_MAX = 0xffffffffffffffffn
const BIT_63 = 0x8000000000000000n
const BIT_62 = 0x4000000000000000n
const REQUIRED = ['OBJD', 'COBJ', 'MODL', 'MLOD', 'DST', 'STBL'] as const
/** A lamp's LITE: RCOL wrapper (44 bytes) + LITE chunk header (16) + 128 per emitter, and no occluder records. */
const liteByteLength = (lightCount: number): number => 44 + 16 + 128 * lightCount

const isObject = (v: unknown): v is Loose => typeof v === 'object' && v !== null
const isInt = (v: unknown, min: number, max: number): v is number =>
  typeof v === 'number' && Number.isSafeInteger(v) && v >= min && v <= max
const isU64 = (v: unknown): v is bigint => typeof v === 'bigint' && v >= 0n && v <= U64_MAX

/** The most triangles one LOD may carry; 0 (nothing fits) when the category or LOD is unknown. */
function triangleCap(category: unknown, lod: unknown): number {
  if (lod === 1) return COMPILER_CAPS.maxLod1Triangles
  if (lod === 2) return COMPILER_CAPS.maxLod2Triangles
  if (lod !== 0) return 0
  if (category === 'decor') return COMPILER_CAPS.maxLod0TrianglesDecor
  return category === 'seating' ? COMPILER_CAPS.maxLod0TrianglesSeating : 0
}

/**
 * A LITE belongs only to a lamp (emitsLight strictly true). Returns the lamp's emitter count when it is valid, else
 * undefined; `lamp` in checkResources is decided by emitsLight alone, never by this count.
 */
function checkLight(emitsLight: unknown, light: unknown, category: unknown, deny: (reason: string) => void): number | undefined {
  if (emitsLight !== true) {
    if (light !== undefined) deny('light must be absent on an object that does not emit light')
    return undefined
  }
  if (category !== 'decor') deny('a light-emitting object must be decor')
  if (!isObject(light)) { deny('a lamp must give the light counts decoded from its LITE'); return undefined }
  const { lightCount, recordCount } = light
  if (!isInt(recordCount, 0, 0)) deny('light recordCount must be 0: a lamp LITE carries no occluder records')
  if (!isInt(lightCount, 1, COMPILER_CAPS.maxLights)) {
    deny(`light lightCount must be 1..${COMPILER_CAPS.maxLights}`)
    return undefined
  }
  return lightCount
}

function checkResources(
  resources: unknown,
  donorKeys: unknown,
  lamp: boolean,
  lightCount: number | undefined,
  deny: (reason: string) => void
): void {
  if (!Array.isArray(resources) || resources.length === 0 || resources.length > COMPILER_CAPS.maxResources) {
    if (lamp) deny('a lamp must carry exactly one LITE resource')
    return deny(`resources must be a list of 1..${COMPILER_CAPS.maxResources} entries`)
  }
  const donors: { type: unknown; group: unknown; instance: unknown }[] = []
  if (donorKeys !== undefined) {
    const list: readonly unknown[] = Array.isArray(donorKeys) ? donorKeys : []
    if (!Array.isArray(donorKeys)) deny('donorKeys must be a list when given')
    for (let d = 0; d < list.length; d += 1) {
      const key: unknown = list[d]
      if (!isObject(key)) { deny(`donorKeys[${d}] is not a resource key`); continue }
      const { type, group, instance } = key
      if (isInt(type, 0, U32_MAX) && isInt(group, 0, U32_MAX) && isU64(instance)) donors.push({ type, group, instance })
      else deny(`donorKeys[${d}] is not a resource key`)
    }
  }
  const seen = new Set<string>()
  const counts = new Map<number, number>()
  const modlInstances: unknown[] = []
  const lites: { at: string; group: unknown; instance: unknown; byteLength: unknown }[] = []
  for (let i = 0; i < resources.length; i += 1) {
    const at = `resources[${i}]`
    const resource: unknown = resources[i]
    if (!isObject(resource)) { deny(`${at} is not a resource entry`); continue }
    const { type, group, instance, byteLength, nameSeed, stblLocale } = resource
    const typeOk = isInt(type, 0, U32_MAX) && STUDIO3D_ALLOWED_PACKAGE_TYPES.has(type)
    const isStbl = type === RESOURCE_TYPES.STBL
    // LITE is outside the allowlist and never counted: it passes by type only on a lamp, then meets every check below.
    const isLite = type === RESOURCE_TYPES.LITE
    // Catalog resources (OBJD and COBJ) live in group 0 with bit 63 clear and bit 62 set: live Sims 4 1.129 fails to
    // resolve them at group 0 with bit 63 set, and places the first swatch's texture for every swatch at any other group.
    const isCatalog = type === RESOURCE_TYPES.OBJD || type === RESOURCE_TYPES.COBJ
    if (typeOk) counts.set(type, (counts.get(type) ?? 0) + 1)
    else if (!isLite) deny(`${at} type is not an allowed Studio 3D resource type`)
    else if (!lamp) deny(`${at} type LITE is allowed only on a lamp`)
    if (isLite) lites.push({ at, group, instance, byteLength })
    if (type === RESOURCE_TYPES.MODL) modlInstances.push(instance)
    if (!isInt(group, 0, U32_MAX)) deny(`${at} group is not a uint32`)
    if (isCatalog && group !== 0) deny(`${at} catalog group is not 0`)
    if (!isInt(byteLength, 0, COMPILER_CAPS.maxPackageBytes)) deny(`${at} byteLength is out of range`)
    const instanceOk = isU64(instance)
    if (!instanceOk) deny(`${at} instance is not a uint64`)
    else {
      const key = `${String(type)}:${String(group)}:${instance}`
      if (seen.has(key)) deny(`${at} has a duplicate resource key`)
      seen.add(key)
      if (donors.some((d) => d.type === type && d.instance === instance && (!isStbl || d.group === group))) {
        deny(`${at} collides with a donor key`)
      }
      if (isCatalog) {
        if ((instance & BIT_63) !== 0n || (instance & BIT_62) === 0n) {
          deny(`${at} catalog instance does not have bit 63 clear and bit 62 set`)
        }
      } else if (!isStbl && (instance & BIT_63) === 0n) deny(`${at} instance does not have bit 63 set`)
    }
    const seedOk = typeof nameSeed === 'string' && isPrintableAscii(nameSeed) &&
      nameSeed.startsWith(STUDIO3D_NAMESPACE_PREFIX) && nameSeed.length > STUDIO3D_NAMESPACE_PREFIX.length
    if (!seedOk) deny(`${at} nameSeed is not a printable ASCII seed in the Studio 3D namespace`)
    const locale = isStbl ? (stblLocale ?? 0x00) : 0x00
    if (isStbl && group !== STBL_GROUP) deny(`${at} STBL group is not the string table group`)
    if (!isInt(locale, 0, 0xff)) { deny(`${at} stblLocale is not a byte`); continue }
    if (!instanceOk || !seedOk || typeof nameSeed !== 'string') continue
    const expected = isStbl ? stblInstanceId(nameSeed, locale) : isCatalog ? fnv64Bit62(nameSeed) : fnv64HighBit(nameSeed)
    const hashName = isStbl ? 'STBL' : isCatalog ? 'bit-62' : 'high-bit'
    if (instance !== expected) deny(`${at} instance is not the ${hashName} hash of its nameSeed`)
  }
  for (const name of REQUIRED) if (!counts.has(RESOURCE_TYPES[name])) deny(`resources are missing ${name}`)
  const swatches = counts.get(RESOURCE_TYPES.OBJD) ?? 0
  if (swatches < 1 || swatches > COMPILER_CAPS.maxSwatches || swatches !== (counts.get(RESOURCE_TYPES.COBJ) ?? 0)) {
    deny(`swatch count must be 1..${COMPILER_CAPS.maxSwatches} with one COBJ per OBJD`)
  }
  if (!lamp) return
  if (lites.length !== 1) deny('a lamp must carry exactly one LITE resource')
  if (modlInstances.length !== 1) deny('a lamp must carry exactly one MODL for its LITE')
  for (const lite of lites) {
    if (lite.group !== 0) deny(`${lite.at} LITE group is not 0`)
    if (modlInstances.length !== 1 || !isU64(lite.instance) || lite.instance !== modlInstances[0]) {
      deny(`${lite.at} LITE instance is not the MODL instance`)
    }
    if (lightCount === undefined || lite.byteLength !== liteByteLength(lightCount)) {
      deny(`${lite.at} LITE byteLength is not exactly 60 + 128 per light`)
    }
  }
}

function checkMeshes(meshes: unknown, category: unknown, deny: (reason: string) => void): void {
  if (!Array.isArray(meshes) || meshes.length === 0 || meshes.length > 3) return deny('meshes must be a list of 1..3 LODs')
  const lods = new Set<unknown>()
  for (let i = 0; i < meshes.length; i += 1) {
    const mesh: unknown = meshes[i]
    if (!isObject(mesh)) { deny(`meshes[${i}] is not a mesh entry`); continue }
    const { lod, vertices, triangles } = mesh
    if (lod !== 0 && lod !== 1 && lod !== 2) deny(`meshes[${i}] lod must be 0, 1 or 2`)
    else if (lods.has(lod)) deny(`meshes[${i}] is a duplicate LOD ${lod}`)
    lods.add(lod)
    if (!isInt(vertices, 1, COMPILER_CAPS.maxVerticesPerLod)) deny(`meshes[${i}] vertices is out of range`)
    if (!isInt(triangles, 1, triangleCap(category, lod))) deny(`meshes[${i}] triangles is out of range`)
  }
  if (!lods.has(0)) deny('meshes must include LOD 0')
}

function checkTextures(textures: unknown, deny: (reason: string) => void): void {
  if (!Array.isArray(textures) || textures.length === 0) return deny('textures must be a non-empty list')
  for (let i = 0; i < textures.length; i += 1) {
    const texture: unknown = textures[i]
    if (!isObject(texture)) { deny(`textures[${i}] is not a texture entry`); continue }
    const { width, height, fourCC } = texture
    if (!isInt(width, 1, COMPILER_CAPS.maxTextureWidth)) deny(`textures[${i}] width is out of range`)
    if (!isInt(height, 1, COMPILER_CAPS.maxTextureHeight)) deny(`textures[${i}] height is out of range`)
    if (fourCC !== 'DST1' && fourCC !== 'DST5') deny(`textures[${i}] fourCC must be DST1 or DST5`)
  }
}

/**
 * The verdict on whether a compiled Studio 3D package may enter Mods. Pure and fail-closed: it allows only when
 * every invariant holds, lists every reason otherwise, and denies anything it cannot read.
 */
export function admitPackage(input: AdmitPackageInput): AdmitVerdict {
  const reasons: string[] = []
  const deny = (reason: string): void => { reasons.push(reason) }
  try {
    const candidate: unknown = input
    if (!isObject(candidate)) return { allowed: false, reasons: ['input is not a package description'] }
    const { archetypeCategory, packageBytes, resources, meshes, textures, donorKeys, emitsLight, light } = candidate
    if (archetypeCategory !== 'decor' && archetypeCategory !== 'seating') deny('archetypeCategory must be decor or seating')
    if (!isInt(packageBytes, 1, COMPILER_CAPS.maxPackageBytes)) deny('packageBytes is out of range')
    const lightCount = checkLight(emitsLight, light, archetypeCategory, deny)
    checkResources(resources, donorKeys, emitsLight === true, lightCount, deny)
    checkMeshes(meshes, archetypeCategory, deny)
    checkTextures(textures, deny)
  } catch {
    reasons.push('input could not be read')
  }
  return reasons.length === 0 ? { allowed: true } : { allowed: false, reasons }
}

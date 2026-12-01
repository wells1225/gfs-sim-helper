import { createHash } from 'node:crypto'
import { encodeStbl, packDbpf, type DbpfResourceInput } from '../../maker/pack.ts'
import { admitPackage } from './admit.ts'
import { encodeDstImage, packNormalMapRgba } from './bc.ts'
import { encodeCobj } from './cobj.ts'
import { decodePackage, liveRenderProblems } from './decode.ts'
import { makeStudio3dSeed, studio3dCatalogInstance, studio3dHash32, studio3dInstance, studio3dStblInstance } from './hash.ts'
import { encodeLiteResource, lampLights } from './lite.ts'
import { encodeObjd } from './objd.ts'
import { computeMeshBounds, encodeMlodResource, encodeModlResource } from './rcol.ts'
import {
  type AdmitLightStats,
  type AdmitMeshStats,
  type AdmitResourceEntry,
  type AdmitTextureStats,
  type BoundingBox3D,
  type CompileObjectInput,
  type LodLevel,
  RESOURCE_TYPES,
  type TGIKey
} from './types.ts'
import { collectDonorKeys, validateCompileInput, type ValidationIssue } from './validate.ts'

export interface CompiledPackageStats {
  resourceCount: number
  packageBytes: number
  swatches: number
  lods: readonly AdmitMeshStats[]
  textures: readonly AdmitTextureStats[]
  bounds: BoundingBox3D
}

export type CompileObjectResult =
  | {
      ok: true
      bytes: Uint8Array
      sha256: string
      resources: readonly AdmitResourceEntry[]
      stats: CompiledPackageStats
    }
  | {
      ok: false
      why: 'validation-failed' | 'admit-refused' | 'pack-error'
      reasons: readonly string[]
      issues?: readonly ValidationIssue[]
    }

function sha256Hex(bytes: Uint8Array): string {
  return createHash('sha256').update(bytes).digest('hex')
}

function tgiMapKey(key: { type: number; group: number; instance: bigint }): string {
  return `${key.type >>> 0}:${key.group >>> 0}:${key.instance.toString(16)}`
}

/**
 * Compiles a Buy/Build 3D object into a Sims 4 DBPF 2.1 `.package` binary.
 * Verifies the actual packed DBPF bytes through the independent decoder (`decodePackage`)
 * and runs Fable's `admitPackage` verdict on the decoded resource table before returning bytes.
 */
export function compileObjectPackage(input: CompileObjectInput): CompileObjectResult {
  const issues = validateCompileInput(input)
  if (issues.length > 0) {
    return {
      ok: false,
      why: 'validation-failed',
      reasons: issues.map((i) => `${i.code}: ${i.detail}`),
      issues
    }
  }

  try {
    const { donor, projectId } = input
    const sortedLods = [...input.lods].sort((a, b) => a.lod - b.lod)
    const lod0 = sortedLods[0]!
    const modelBounds = computeMeshBounds(lod0.positions)

    const dbpfResources: DbpfResourceInput[] = []
    const seedByKey = new Map<string, { nameSeed: string; stblLocale?: number }>()
    const lodByMlodKey = new Map<string, LodLevel>()

    const pushResource = (entry: {
      type: number
      group: number
      instance: bigint
      data: Uint8Array
      nameSeed: string
      stblLocale?: number
    }): void => {
      dbpfResources.push({
        type: entry.type,
        group: entry.group,
        instance: entry.instance,
        data: entry.data,
        compress: input.compress
      })
      seedByKey.set(tgiMapKey(entry), {
        nameSeed: entry.nameSeed,
        ...(entry.stblLocale !== undefined ? { stblLocale: entry.stblLocale } : {})
      })
    }

    // 1. Encode DST textures for the swatch
    const sw = input.swatches[0]!
    const variantName = `${projectId}_${sw.name}`
    const materialNameHash = studio3dHash32(`${projectId}_mat_${sw.name}`)

    const diffSeed = makeStudio3dSeed(projectId, 'dst-diffuse', sw.name)
    const diffInst = studio3dInstance(diffSeed)
    const diffKey: TGIKey = { type: RESOURCE_TYPES.DST, group: donor.rcol.groups.dst, instance: diffInst }
    const diffEncoded = encodeDstImage(sw.diffuse, { format: sw.diffuseFormat, mipmaps: true })
    pushResource({
      type: diffKey.type,
      group: diffKey.group,
      instance: diffKey.instance,
      data: diffEncoded.bytes,
      nameSeed: diffSeed
    })

    let normalKey: TGIKey | undefined
    if (sw.normal !== undefined) {
      const normSeed = makeStudio3dSeed(projectId, 'dst-normal', sw.name)
      const normInst = studio3dInstance(normSeed)
      normalKey = { type: RESOURCE_TYPES.DST, group: donor.rcol.groups.dst, instance: normInst }
      const normEncoded = encodeDstImage(packNormalMapRgba(sw.normal), { format: 'DST5', mipmaps: true })
      pushResource({
        type: normalKey.type,
        group: normalKey.group,
        instance: normalKey.instance,
        data: normEncoded.bytes,
        nameSeed: normSeed
      })
    }

    let specularKey: TGIKey | undefined
    if (sw.specular !== undefined) {
      const specSeed = makeStudio3dSeed(projectId, 'dst-specular', sw.name)
      const specInst = studio3dInstance(specSeed)
      specularKey = { type: RESOURCE_TYPES.DST, group: donor.rcol.groups.dst, instance: specInst }
      const specEncoded = encodeDstImage(sw.specular, { format: 'DST5', mipmaps: true })
      pushResource({
        type: specularKey.type,
        group: specularKey.group,
        instance: specularKey.instance,
        data: specEncoded.bytes,
        nameSeed: specSeed
      })
    }

    // 2. Encode MLOD per LOD (direct MATD at chunk 4 -> rule 'both') and MODL referencing them
    const modlSeed = makeStudio3dSeed(projectId, 'modl')
    const modlInstance = studio3dInstance(modlSeed)
    const modlKey: TGIKey = {
      type: RESOURCE_TYPES.MODL,
      group: donor.rcol.groups.modl,
      instance: modlInstance
    }

    const lodRefs: { lod: LodLevel; mlodKey: TGIKey }[] = []

    for (const mesh of sortedLods) {
      const mlodGroup = donor.rcol.groups.mlodByLod[mesh.lod]
      const mlodKey: TGIKey = {
        type: RESOURCE_TYPES.MLOD,
        group: mlodGroup,
        instance: modlInstance
      }
      const meshBounds = computeMeshBounds(mesh.positions)
      const meshName = mesh.name ?? `${projectId}_lod${mesh.lod}`
      const mlodBytes = encodeMlodResource({
        mlodKey,
        meshNameHash: studio3dHash32(meshName),
        materialNameHash,
        mesh,
        bounds: meshBounds,
        diffuseKey: diffKey,
        normalKey,
        specularKey,
        rcol: donor.rcol
      })
      pushResource({
        type: mlodKey.type,
        group: mlodKey.group,
        instance: mlodKey.instance,
        data: mlodBytes,
        nameSeed: modlSeed
      })
      lodByMlodKey.set(tgiMapKey(mlodKey), mesh.lod)
      lodRefs.push({ lod: mesh.lod, mlodKey })
    }

    const modlBytes = encodeModlResource({
      modlKey,
      bounds: modelBounds,
      lods: lodRefs,
      rcol: donor.rcol
    })
    pushResource({
      type: modlKey.type,
      group: modlKey.group,
      instance: modlKey.instance,
      data: modlBytes,
      nameSeed: modlSeed
    })

    // 2b. A lamp carries its own light: the game keys a lamp's LITE by its MODL instance at group 0.
    if (donor.light !== undefined) {
      const liteKey: TGIKey = { type: RESOURCE_TYPES.LITE, group: 0, instance: modlInstance }
      pushResource({
        ...liteKey,
        data: encodeLiteResource({
          key: liteKey,
          rcolVersion: donor.rcol.rcolVersion,
          version: donor.light.version,
          lights: lampLights(donor.light, modelBounds)
        }),
        nameSeed: modlSeed
      })
    }

    // 3. Encode STBL (catalog name & description)
    const nameHash = studio3dHash32(`${projectId}:title`)
    const descriptionHash = studio3dHash32(`${projectId}:description`)
    const stblSeed = makeStudio3dSeed(projectId, 'stbl')
    const stblLocale = 0x00
    const stblInstance = studio3dStblInstance(stblSeed, stblLocale)
    const stblBytes = encodeStbl([
      { key: nameHash, text: input.title },
      { key: descriptionHash, text: input.description }
    ])
    pushResource({
      type: RESOURCE_TYPES.STBL,
      group: donor.rcol.groups.stbl,
      instance: stblInstance,
      data: stblBytes,
      nameSeed: stblSeed,
      stblLocale
    })

    // 4. Encode OBJD + COBJ pair (same high-bit instance ID)
    const catalogGroup = studio3dInstance(makeStudio3dSeed(projectId, 'catalog-group'))
    const objSeed = makeStudio3dSeed(projectId, 'obj', sw.name)
    // OBJD/COBJ only: bit 63 clear, bit 62 set (live 1.129 swatch switching).
    const objInstance = studio3dCatalogInstance(objSeed)

    const objdBytes = encodeObjd({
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
    pushResource({
      type: RESOURCE_TYPES.OBJD,
      group: donor.rcol.groups.objd,
      instance: objInstance,
      data: objdBytes,
      nameSeed: objSeed
    })

    const cobjBytes = encodeCobj({
      config: donor.cobj,
      nameHash,
      descriptionHash,
      price: input.price,
      thumbnailHash: 0n,
      catalogGroup,
      colors: [sw.colorArgb >>> 0],
      swatchColorsSortPriority: sw.sortPriority ?? 0
    })
    pushResource({
      type: RESOURCE_TYPES.COBJ,
      group: donor.rcol.groups.cobj,
      instance: objInstance,
      data: cobjBytes,
      nameSeed: objSeed
    })

    // 5. Pack DBPF 2.1 container
    const packageBytes = packDbpf(dbpfResources)

    // 6. Independently decode the ACTUAL packed bytes and build AdmitPackageInput from what is in the DBPF
    const decoded = decodePackage(packageBytes)
    const decodeProblems: string[] = []
    const decodedAdmitResources: AdmitResourceEntry[] = []
    const decodedMeshes: AdmitMeshStats[] = []
    const decodedTextures: AdmitTextureStats[] = []
    let decodedLight: AdmitLightStats | undefined

    for (const res of decoded.resources) {
      const seedInfo = seedByKey.get(tgiMapKey(res.entry))
      decodedAdmitResources.push({
        type: res.entry.type,
        group: res.entry.group,
        instance: res.entry.instance,
        byteLength: res.entry.data.length,
        nameSeed: seedInfo?.nameSeed ?? '',
        ...(seedInfo?.stblLocale !== undefined ? { stblLocale: seedInfo.stblLocale } : {})
      })

      if (res.decoded.kind === 'error') {
        decodeProblems.push(`${res.decoded.type}: ${res.decoded.message}`)
      } else if (res.decoded.kind === 'LITE') {
        if (decodedLight !== undefined) decodeProblems.push('more than one LITE in packed DBPF')
        decodedLight = { lightCount: res.decoded.value.lights.length, recordCount: res.decoded.value.recordCount }
      } else if (res.decoded.kind === 'COBJ' && res.decoded.value.trailingBytes !== 0) {
        decodeProblems.push(`COBJ has ${res.decoded.value.trailingBytes} trailing bytes`)
      } else if (res.decoded.kind === 'DST') {
        const hdr = res.decoded.value.header
        if (res.decoded.value.trailingBytes !== 0) {
          decodeProblems.push(`DST has ${res.decoded.value.trailingBytes} trailing bytes`)
        }
        decodedTextures.push({
          width: hdr.dwWidth,
          height: hdr.dwHeight,
          fourCC: hdr.fourCC as 'DST1' | 'DST5'
        })
      } else if (res.decoded.kind === 'MLOD') {
        const lodLevel = lodByMlodKey.get(tgiMapKey(res.entry))
        if (lodLevel === undefined) {
          decodeProblems.push(`Unexpected MLOD key in packed DBPF`)
          continue
        }
        let totalVerts = 0
        let totalTris = 0
        for (const mesh of res.decoded.value.lod.meshes) {
          if (mesh.problems.length > 0) {
            decodeProblems.push(...mesh.problems.map((p) => `LOD${lodLevel}: ${p}`))
          }
          // What the live 1.129 game needs to draw the mesh: a scaleOffset MATD and a material MATD with UVScales.
          decodeProblems.push(...liveRenderProblems(mesh).map((p) => `LOD${lodLevel}: ${p}`))
          for (const [refField, rule] of Object.entries(mesh.refRules)) {
            if (rule !== 'both') {
              decodeProblems.push(`LOD${lodLevel} ${refField} ref resolved via "${rule}" instead of "both"`)
            }
          }
          totalVerts += mesh.vertexCount
          totalTris += mesh.primitiveCount
        }
        decodedMeshes.push({ lod: lodLevel, vertices: totalVerts, triangles: totalTris })
      }
    }

    if (decodeProblems.length > 0) {
      return {
        ok: false,
        why: 'admit-refused',
        reasons: decodeProblems
      }
    }

    // 7. Run Fable's admission guard ("may this package enter Mods") on the independently decoded bytes
    const verdict = admitPackage({
      archetypeCategory: donor.archetypeCategory,
      packageBytes: packageBytes.length,
      resources: decodedAdmitResources,
      meshes: decodedMeshes,
      textures: decodedTextures,
      donorKeys: collectDonorKeys(donor),
      emitsLight: donor.light !== undefined,
      ...(decodedLight !== undefined ? { light: decodedLight } : {})
    })

    if (!verdict.allowed) {
      return {
        ok: false,
        why: 'admit-refused',
        reasons: verdict.reasons
      }
    }

    return {
      ok: true,
      bytes: packageBytes,
      sha256: sha256Hex(packageBytes),
      resources: decodedAdmitResources,
      stats: {
        resourceCount: decodedAdmitResources.length,
        packageBytes: packageBytes.length,
        swatches: 1,
        lods: decodedMeshes,
        textures: decodedTextures,
        bounds: modelBounds
      }
    }
  } catch (err) {
    return {
      ok: false,
      why: 'pack-error',
      reasons: [err instanceof Error ? err.message : String(err)]
    }
  }
}

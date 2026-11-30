// Owner-run donor measurement script (docs/plan/v0.6.0-3d-creator.md §3.2, docs/research/studio3d-formats.md §11-12).
// Reads a donor .package on Tyler's PC using our independent decoder and prints ONLY structural numbers
// (integer keys, version numbers, VRTF format codes & offset gaps, chunk-ref resolution rules, bounds)
// plus a ready-to-feed `donorProfile` section accepted directly by `parseDonorProfileJson` (`--donor`).
// NEVER outputs raw EA resource bytes.
//
// Usage: node scripts/studio3d/measure-donor.ts <donor.package>
import { readFile } from 'node:fs/promises'
import { resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { decodePackage, type DecodedPackage, type ResolvedMesh } from '../../src/main/studio3d/package/decode.ts'
import { MESH_FLAGS, VRTF_FORMAT } from '../../src/main/studio3d/package/types.ts'

const hex32 = (v: number): string => `0x${(v >>> 0).toString(16).padStart(8, '0')}`
const hex64 = (v: bigint): string => `0x${v.toString(16).padStart(16, '0')}`

function formatKey(key: { type: number; group: number; instance: bigint }) {
  return { type: hex32(key.type), group: hex32(key.group), instance: hex64(key.instance) }
}

const VRTF_USAGE_POSITION = 0
const VRTF_USAGE_NORMAL = 1
const VRTF_USAGE_UV = 2

/**
 * Real EA objects put shadow geometry beside the main mesh: on ClientFullBuild `object_sculpture` meshes[0] is a
 * 2-triangle drop-shadow quad and the object itself is meshes[1]. A mesh counts as shadow when it carries the
 * DropShadow flag, uses the Short4_DropShadow position format, has no vertex format ref at all, or is a quad (<= 2
 * triangles, <= 4 vertices) beside a larger mesh that is not itself shadow. The no-VRTF rule covers EA's shadow LODs in ClientDeltaBuild0
 * (meshFlags 0x1810, VBUF/IBUF refs onto shadow buffer chunks 0x0229684B/0x0229684F, no VRTF): they are often the
 * biggest mesh, and the object's own mesh always has a VRTF (docs/research/v070-spikes.md §1.3 item 4).
 */
function isShadowMesh(mesh: ResolvedMesh, all: readonly ResolvedMesh[]): boolean {
  if (isMarkedShadow(mesh)) return true
  return mesh.primitiveCount <= 2 && mesh.vertexCount <= 4 && all.some((other) => !isMarkedShadow(other) && other.primitiveCount > 2)
}

/**
 * Shadow by its own marks, not by its size. A mesh with no VRTF counts only when it has no VRTF ref at all: one whose
 * ref or VRTF chunk failed to resolve is a broken object mesh, and its problems say so.
 */
function isMarkedShadow(mesh: ResolvedMesh): boolean {
  if ((mesh.meshFlags & MESH_FLAGS.DropShadow) !== 0) return true
  if (mesh.vrtf === null) return !mesh.problems.some((p) => p.startsWith('vertexFormat ') || p.startsWith('VRTF:'))
  return streamElement(mesh, VRTF_USAGE_POSITION)?.format === VRTF_FORMAT.Short4_DropShadow
}

/**
 * Index of the object's own mesh: the non-shadow mesh with the most primitives (the first on a tie), or null when
 * every mesh is shadow geometry (EA's shadow LODs) or there are none.
 */
function primaryMeshIndex(meshes: readonly ResolvedMesh[]): number | null {
  let best: number | null = null
  meshes.forEach((m, i) => {
    if (isShadowMesh(m, meshes)) return
    if (best === null || m.primitiveCount > meshes[best]!.primitiveCount) best = i
  })
  return best
}

/** The element for one stream; UV is channel 0 only, as decode.ts reads it. */
function streamElement<E extends { usage: number; usageIndex: number }>(mesh: { vrtf: { elements: E[] } | null }, usage: number) {
  return mesh.vrtf?.elements.find((e) => e.usage === usage && (usage !== VRTF_USAGE_UV || e.usageIndex === 0))
}

/** How each vertex stream is stored, from the measured element widths (the same widths decode.ts reads). */
function vertexEncoding(mesh: ResolvedMesh) {
  const width = (usage: number) => streamElement(mesh, usage)?.measuredWidth ?? null
  const name = (w: number | null, names: Record<number, string>) => (w === null ? null : (names[w] ?? `width-${w}`))
  const position = name(width(VRTF_USAGE_POSITION), { 12: 'float3', 8: 'short4' })
  const normal = name(width(VRTF_USAGE_NORMAL), { 12: 'float3', 4: 'ubyte4' })
  const uv = name(width(VRTF_USAGE_UV), { 8: 'float2', 4: 'short2' })
  const packed = [position, normal, uv].some((e) => e !== null && !e.startsWith('float'))
  return { position, normal, uv, packed }
}

/** Extracts ONLY numeric measurements and a `donorProfile` ready for `--donor` — zero raw bytes. */
export function measureDecodedPackage(decoded: DecodedPackage) {
  const objds = decoded.resources
    .filter((r) => r.decoded.kind === 'OBJD')
    .map((r) => {
      if (r.decoded.kind !== 'OBJD') return null
      const v = r.decoded.value
      const byName = v.byName
      const keysOf = (prop: keyof typeof byName) => {
        const val = byName[prop]
        return val?.kind === 'keys' ? val.keys.map(formatKey) : []
      }
      const strOf = (prop: keyof typeof byName) => {
        const val = byName[prop]
        return val?.kind === 'string' ? val.text : null
      }
      const numOf = (prop: keyof typeof byName) => {
        const val = byName[prop]
        return val?.kind === 'number' ? val.value : null
      }
      const listOf = (prop: keyof typeof byName) => {
        const val = byName[prop]
        return val?.kind === 'list' ? val.values : null
      }
      const u64Of = (prop: keyof typeof byName) => {
        const val = byName[prop]
        return val?.kind === 'u64'
          ? { le: hex64(val.value), swapped: hex64(val.swapped) }
          : null
      }
      return {
        key: formatKey(r.entry),
        version: v.version,
        propertyIds: v.properties.map((p) => hex32(p.id)),
        unknownPropertyIds: v.unknownPropertyIds.map(hex32),
        tuning: strOf('Tuning'),
        tuningId: u64Of('TuningID'),
        rig: keysOf('Rig'),
        slot: keysOf('Slot'),
        model: keysOf('Model'),
        footprint: keysOf('Footprint'),
        icon: keysOf('Icon'),
        components: listOf('Components'),
        materialVariant: strOf('MaterialVariant'),
        simoleonPrice: numOf('SimoleonPrice'),
        positiveEnvScore: numOf('PositiveEnvironmentScore'),
        negativeEnvScore: numOf('NegativeEnvironmentScore'),
        envScoreEmotionTags: listOf('EnvironmentScoreEmotionTags'),
        envScoreEmotionTags32: listOf('EnvironmentScoreEmotionTags_32'),
        envScores: listOf('EnvironmentScores'),
        thumbnailGeometryState: numOf('ThumbnailGeometryState'),
        unknown1: numOf('Unknown1'),
        unknown2: numOf('Unknown2'),
        unknown3: u64Of('Unknown3'),
        unknown4: listOf('Unknown4')
      }
    })
    .filter((x): x is NonNullable<typeof x> => x !== null)

  const cobjs = decoded.resources
    .filter((r) => r.decoded.kind === 'COBJ')
    .map((r) => {
      if (r.decoded.kind !== 'COBJ') return null
      const v = r.decoded.value
      return {
        key: formatKey(r.entry),
        version: hex32(v.version),
        commonBlockVersion: hex32(v.common.commonBlockVersion),
        trailingBytes: v.trailingBytes,
        auralMaterialsVersion: v.auralMaterialsVersion,
        auralMaterials: v.auralMaterials.map(hex32),
        auralPropertiesVersion: v.auralPropertiesVersion,
        auralQuality: v.auralQuality,
        auralAmbientObject: v.auralAmbientObject,
        ambienceFileInstanceId: v.ambienceFileInstanceId !== null ? hex64(v.ambienceFileInstanceId) : null,
        isOverrideAmbience: v.isOverrideAmbience,
        auralUnknown01: v.unknown01,
        placementFlagsHigh: hex32(v.placementFlagsHigh),
        placementFlagsLow: hex32(v.placementFlagsLow),
        slotTypeSet: hex64(v.slotTypeSet),
        slotDecoSize: v.slotDecoSize,
        catalogGroup: hex64(v.catalogGroup),
        stateUsage: v.stateUsage,
        colorCount: v.colors.length,
        fenceHeight: v.fenceHeight,
        isStackable: v.isStackable,
        canItemDepreciate: v.canItemDepreciate,
        devCategoryFlags: hex32(v.common.devCategoryFlags),
        productStyles: v.common.productStyles.map(formatKey),
        sellingPoints: v.common.sellingPoints,
        packId: v.common.packId,
        packFlags: v.common.packFlags,
        tagWidth: v.common.tagWidth,
        tags: v.common.tags.map(hex32),
        fallbackObjectKey: v.fallbackObjectKey ? formatKey(v.fallbackObjectKey) : null,
        variantThumbImageHash: hex64(v.common.variantThumbImageHash)
      }
    })
    .filter((x): x is NonNullable<typeof x> => x !== null)

  const modls = decoded.resources
    .filter((r) => r.decoded.kind === 'MODL')
    .map((r) => {
      if (r.decoded.kind !== 'MODL') return null
      const v = r.decoded.value
      return {
        key: formatKey(r.entry),
        rcolVersion: v.rcol.version,
        publicChunks: v.rcol.publicChunks,
        internalChunks: v.rcol.chunks.map((c) => ({ index: c.index, tag: c.tag, key: formatKey(c.key) })),
        externalKeys: v.rcol.externalKeys.map(formatKey),
        modlVersion: hex32(v.modl.version),
        modlOpaque20: v.modl.opaque20 ? Array.from(v.modl.opaque20) : null,
        bounds: v.modl.bounds,
        lods: v.lods.map((l) => ({
          lodId: hex32(l.lod.lodId),
          flags: hex32(l.lod.flags),
          minZ: l.lod.minZ,
          maxZ: l.lod.maxZ,
          targetKind: l.target.kind,
          ...(l.target.kind === 'external' ? { externalKey: formatKey(l.target.key) } : {}),
          ...(l.target.kind === 'internal' ? { chunkIndex: l.target.chunkIndex, rule: l.target.rule } : {})
        }))
      }
    })
    .filter((x): x is NonNullable<typeof x> => x !== null)

  const mlods = decoded.resources
    .filter((r) => r.decoded.kind === 'MLOD')
    .map((r) => {
      if (r.decoded.kind !== 'MLOD') return null
      const { rcol, lod } = r.decoded.value
      const primary = primaryMeshIndex(lod.meshes)
      return {
        key: formatKey(r.entry),
        rcolVersion: rcol.version,
        publicChunks: rcol.publicChunks,
        chunkTags: rcol.chunks.map((c) => c.tag),
        mlodVersion: hex32(lod.mlod.version),
        primaryMeshIndex: primary,
        meshes: lod.meshes.map((m, i) => ({
          role: i === primary ? ('primary' as const) : isShadowMesh(m, lod.meshes) ? ('shadow' as const) : ('other' as const),
          vertexEncoding: vertexEncoding(m),
          vertexCount: m.vertexCount,
          primitiveCount: m.primitiveCount,
          primitiveType: m.primitiveType,
          meshFlags: hex32(m.meshFlags),
          bounds: m.bounds,
          refRules: m.refRules,
          vrtf: m.vrtf
            ? {
                version: m.vrtf.version,
                stride: m.vrtf.stride,
                extendedFormat: m.vrtf.extendedFormat,
                elements: m.vrtf.elements.map((e) => ({
                  usage: e.usage,
                  usageIndex: e.usageIndex,
                  format: e.format,
                  offset: e.offset,
                  measuredWidth: e.measuredWidth
                }))
              }
            : null,
          material: m.material
            ? {
                via: m.material.via,
                matdVersion: hex32(m.material.matd.version),
                paramBlockTag: m.material.matd.blockTag,
                matdUnknown1: m.material.matd.unknown1,
                matdUnknown2: m.material.matd.unknown2,
                matdUnknown3: m.material.matd.unknown3,
                shaderHash: hex32(m.material.shaderHash),
                paramHashes: m.material.matd.parameters.map((p) => ({
                  fieldHash: hex32(p.fieldHash),
                  dataType: hex32(p.dataType),
                  count: p.count
                })),
                mtstVersion: m.material.mtst ? hex32(m.material.mtst.version) : null
              }
            : null,
          problems: m.problems
        }))
      }
    })
    .filter((x): x is NonNullable<typeof x> => x !== null)

  const textures = decoded.resources
    .filter((r) => r.decoded.kind === 'DST')
    .map((r) => {
      if (r.decoded.kind !== 'DST') return null
      const v = r.decoded.value
      return {
        key: formatKey(r.entry),
        fourCC: v.header.fourCC,
        width: v.header.dwWidth,
        height: v.header.dwHeight,
        mipCount: v.header.dwMipMapCount,
        flags: hex32(v.header.dwFlags),
        caps: hex32(v.header.dwCaps),
        trailingBytes: v.trailingBytes
      }
    })
    .filter((x): x is NonNullable<typeof x> => x !== null)

  const errors = decoded.resources
    .filter((r) => r.decoded.kind === 'error')
    .map((r) => ({
      key: formatKey(r.entry),
      error: r.decoded.kind === 'error' ? r.decoded.message : ''
    }))

  // Assemble a `donorProfile` section ready for `--donor` when a complete OBJD + COBJ + MODL + MLOD are present.
  const firstObjd = objds[0]
  const firstCobj = cobjs[0]
  const firstModl = modls[0]
  const firstMlod = mlods[0]
  // The object's own mesh, never a drop-shadow quad. Note: this still assumes mlods[0] is the OBJD's LOD0, which holds
  // for a single-object donor package but not for a whole ClientFullBuild file.
  const firstMesh =
    firstMlod !== undefined && firstMlod.primaryMeshIndex !== null ? firstMlod.meshes[firstMlod.primaryMeshIndex] : undefined
  const firstVrtf = firstMesh?.vrtf
  // vrtfFormatCodes label the float streams the compiler writes, so they are taken only from a float donor mesh.
  // A packed (VRTF v2 Short4/UByte4N/Short2) donor leaves them out and the compiler keeps its float defaults.
  const floatEl = (usage: number, w: number) => {
    const e = firstMesh ? streamElement(firstMesh, usage) : undefined
    return e?.measuredWidth === w ? e : undefined
  }
  const posEl = floatEl(VRTF_USAGE_POSITION, 12)
  const normEl = floatEl(VRTF_USAGE_NORMAL, 12)
  const uvEl = floatEl(VRTF_USAGE_UV, 8)

  const donorProfile =
    firstObjd && firstObjd.rig[0] && firstObjd.slot[0] && firstObjd.footprint[0] && firstObjd.tuning && firstObjd.tuningId
      ? {
          id: `measured-${firstObjd.key.instance}`,
          archetypeCategory: 'decor' as const,
          rigKey: firstObjd.rig[0],
          slotKey: firstObjd.slot[0],
          footprintKey: firstObjd.footprint[0],
          tuningName: firstObjd.tuning,
          tuningId: firstObjd.tuningId.le,
          components: firstObjd.components ?? [],
          objdUnknown1: firstObjd.unknown1 ?? 0,
          objdUnknown2: firstObjd.unknown2 ?? 0,
          objdUnknown3: firstObjd.unknown3?.le ?? '0x0000000000000000',
          objdUnknown4: firstObjd.unknown4 ?? [],
          thumbnailGeometryState: firstObjd.thumbnailGeometryState ?? 0,
          positiveEnvScore: firstObjd.positiveEnvScore ?? 1.0,
          negativeEnvScore: firstObjd.negativeEnvScore ?? 0.0,
          envScoreEmotionTags: firstObjd.envScoreEmotionTags ?? [],
          envScoreEmotionTags32: firstObjd.envScoreEmotionTags32 ?? [],
          envScores: firstObjd.envScores ?? [],
          ...(firstModl?.bounds ? { envelope: firstModl.bounds } : {}),
          ...(firstCobj
            ? {
                cobj: {
                  version: firstCobj.version,
                  commonBlockVersion: firstCobj.commonBlockVersion,
                  auralMaterialsVersion: firstCobj.auralMaterialsVersion,
                  auralMaterials: firstCobj.auralMaterials,
                  auralPropertiesVersion: firstCobj.auralPropertiesVersion,
                  auralQuality: firstCobj.auralQuality,
                  ...(firstCobj.auralAmbientObject !== null ? { auralAmbientObject: firstCobj.auralAmbientObject } : {}),
                  ...(firstCobj.ambienceFileInstanceId !== null
                    ? { ambienceFileInstanceId: firstCobj.ambienceFileInstanceId }
                    : {}),
                  ...(firstCobj.isOverrideAmbience !== null ? { isOverrideAmbience: firstCobj.isOverrideAmbience } : {}),
                  ...(firstCobj.auralUnknown01 !== null ? { auralUnknown01: firstCobj.auralUnknown01 } : {}),
                  placementFlagsHigh: firstCobj.placementFlagsHigh,
                  placementFlagsLow: firstCobj.placementFlagsLow,
                  slotTypeSet: firstCobj.slotTypeSet,
                  slotDecoSize: firstCobj.slotDecoSize,
                  stateUsage: firstCobj.stateUsage,
                  fenceHeight: firstCobj.fenceHeight,
                  isStackable: firstCobj.isStackable,
                  canItemDepreciate: firstCobj.canItemDepreciate,
                  devCategoryFlags: firstCobj.devCategoryFlags,
                  productStyles: firstCobj.productStyles,
                  sellingPoints: firstCobj.sellingPoints,
                  ...(firstCobj.packId !== null ? { packId: firstCobj.packId } : {}),
                  ...(firstCobj.packFlags !== null ? { packFlags: firstCobj.packFlags } : {}),
                  tags: firstCobj.tags,
                  ...(firstCobj.fallbackObjectKey !== null ? { fallbackObjectKey: firstCobj.fallbackObjectKey } : {}),
                  variantThumbImageHash: firstCobj.variantThumbImageHash
                }
              }
            : {}),
          ...(firstModl && firstMlod
            ? {
                rcol: {
                  rcolVersion: firstMlod.rcolVersion,
                  modlVersion: firstModl.modlVersion,
                  ...(firstModl.modlOpaque20 !== null ? { modlOpaque20: firstModl.modlOpaque20 } : {}),
                  mlodVersion: firstMlod.mlodVersion,
                  ...(firstVrtf ? { vrtfVersion: firstVrtf.version } : {}),
                  ...(firstMesh?.material
                    ? {
                        matdVersion: firstMesh.material.matdVersion,
                        matdTag: firstMesh.material.paramBlockTag,
                        matdUnknown1: firstMesh.material.matdUnknown1,
                        ...(firstMesh.material.matdUnknown2 !== null ? { matdUnknown2: firstMesh.material.matdUnknown2 } : {}),
                        ...(firstMesh.material.matdUnknown3 !== null ? { matdUnknown3: firstMesh.material.matdUnknown3 } : {}),
                        shaderHash: firstMesh.material.shaderHash,
                        ...(firstMesh.material.mtstVersion !== null ? { mtstVersion: firstMesh.material.mtstVersion } : {})
                      }
                    : {}),
                  ...(firstMesh ? { meshFlags: firstMesh.meshFlags } : {}),
                  ...(posEl && normEl && uvEl
                    ? {
                        vrtfFormatCodes: {
                          positionFloat3: posEl.format,
                          normalFloat3: normEl.format,
                          uvFloat2: uvEl.format
                        }
                      }
                    : {}),
                  groups: {
                    objd: firstObjd.key.group,
                    cobj: firstCobj?.key.group ?? firstObjd.key.group,
                    modl: firstModl.key.group,
                    mlodByLod: [
                      mlods[0]?.key.group ?? '0x00000000',
                      mlods[1]?.key.group ?? '0x00000001',
                      mlods[2]?.key.group ?? '0x00000002'
                    ],
                    dst: textures[0]?.key.group ?? '0x00000000',
                    stbl: '0x80000000'
                  }
                }
              }
            : {})
        }
      : null

  return {
    entryCount: decoded.dbpf.entries.length,
    donorProfile,
    objds,
    cobjs,
    modls,
    mlods,
    textures,
    errors
  }
}

export function measureDonorPackage(bytes: Uint8Array) {
  return measureDecodedPackage(decodePackage(bytes))
}

async function main(): Promise<void> {
  const target = process.argv[2]
  if (!target) {
    console.error('Usage: node scripts/studio3d/measure-donor.ts <donor.package>')
    process.exitCode = 1
    return
  }
  const bytes = new Uint8Array(await readFile(resolve(target)))
  const report = measureDonorPackage(bytes)
  console.log(JSON.stringify(report, null, 2))
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch((err: unknown) => {
    console.error(err instanceof Error ? err.message : String(err))
    process.exitCode = 1
  })
}

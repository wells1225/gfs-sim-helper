import type { Vec3 } from '../../../shared/model.ts'
import { STBL_GROUP } from './hash.ts'
import { K1_DECOR_DONOR_PROFILE } from './k1-cube.ts'
import type { BoundingBox3D, DonorProfile, TGIKey } from './types.ts'

const ALLOWED_TOP_LEVEL_KEYS: ReadonlySet<string> = new Set([
  'id',
  'gameVersion',
  'archetypeCategory',
  'rigKey',
  'slotKey',
  'footprintKey',
  'tuningName',
  'tuningId',
  'components',
  'objdUnknown1',
  'objdUnknown2',
  'objdUnknown3',
  'objdUnknown4',
  'thumbnailGeometryState',
  'positiveEnvScore',
  'negativeEnvScore',
  'envScoreEmotionTags',
  'envScoreEmotionTags32',
  'envScores',
  'cobj',
  'rcol',
  'envelope'
])

function requireBigIntField(value: unknown, label: string): bigint {
  if (typeof value === 'bigint' && value >= 0n && value <= 0xffffffffffffffffn) return value
  if (typeof value === 'number' && Number.isSafeInteger(value) && value >= 0) return BigInt(value)
  if (typeof value === 'string' && /^(?:[0-9]+|0[xX][0-9a-fA-F]+)$/.test(value.trim())) {
    const parsed = BigInt(value.trim())
    if (parsed >= 0n && parsed <= 0xffffffffffffffffn) return parsed
  }
  throw new Error(`Invalid or missing uint64 field ${label}: ${String(value)}`)
}

function parseBigIntField(value: unknown, fallback: bigint, label: string): bigint {
  if (value === undefined) return fallback
  return requireBigIntField(value, label)
}

function requireU32Field(value: unknown, label: string): number {
  if (typeof value === 'number' && Number.isInteger(value) && value >= 0 && value <= 0xffffffff) return value >>> 0
  if (typeof value === 'string' && /^(?:[0-9]+|0[xX][0-9a-fA-F]+)$/.test(value.trim())) {
    const parsed = Number(value.trim())
    if (Number.isInteger(parsed) && parsed >= 0 && parsed <= 0xffffffff) return parsed >>> 0
  }
  throw new Error(`Invalid or missing uint32 field ${label}: ${String(value)}`)
}

function parseU32Field(value: unknown, fallback: number, label: string): number {
  if (value === undefined) return fallback
  return requireU32Field(value, label)
}

function parseU8Field(value: unknown, fallback: number, label: string): number {
  const v = parseU32Field(value, fallback, label)
  if (v > 0xff) throw new Error(`Field ${label} (${v}) exceeds uint8 range 0..255`)
  return v
}

function parseU16Field(value: unknown, fallback: number, label: string): number {
  const v = parseU32Field(value, fallback, label)
  if (v > 0xffff) throw new Error(`Field ${label} (${v}) exceeds uint16 range 0..65535`)
  return v
}

function parseI16Field(value: unknown, fallback: number, label: string): number {
  if (value === undefined) return fallback
  if (typeof value !== 'number' || !Number.isInteger(value) || value < -32768 || value > 32767) {
    throw new Error(`Field ${label} (${String(value)}) must be an int16 (-32768..32767)`)
  }
  return value
}

function parseI32Field(value: unknown, label: string): number {
  if (typeof value !== 'number' || !Number.isInteger(value) || value < -0x80000000 || value > 0x7fffffff) {
    throw new Error(`Field ${label} (${String(value)}) must be an int32`)
  }
  return value
}

function requireTgi(value: unknown, label: string): TGIKey {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    throw new Error(`Required donor key ${label} is missing or not an object`)
  }
  const obj = value as Record<string, unknown>
  return {
    type: requireU32Field(obj.type, `${label}.type`),
    group: requireU32Field(obj.group, `${label}.group`),
    instance: requireBigIntField(obj.instance, `${label}.instance`)
  }
}

function parseOptionalTgi(value: unknown, fallback: TGIKey, label: string): TGIKey {
  if (value === undefined) return fallback
  return requireTgi(value, label)
}

function parseVec3(value: unknown, label: string): Vec3 {
  if (!Array.isArray(value) || value.length !== 3) {
    throw new Error(`Field ${label} must be a 3-number array`)
  }
  const nums = value.map((v, i) => {
    if (typeof v !== 'number' || !Number.isFinite(v)) {
      throw new Error(`Field ${label}[${i}] must be a finite number`)
    }
    return v
  })
  return [nums[0]!, nums[1]!, nums[2]!]
}

function parseEnvelope(value: unknown, fallback: BoundingBox3D): BoundingBox3D {
  if (value === undefined) return fallback
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    throw new Error('envelope must be an object with { min: [x,y,z], max: [x,y,z] }')
  }
  const obj = value as Record<string, unknown>
  const min = parseVec3(obj.min, 'envelope.min')
  const max = parseVec3(obj.max, 'envelope.max')
  for (let a = 0; a < 3; a += 1) {
    if (min[a]! > max[a]!) throw new Error(`envelope.min[${a}] (${min[a]}) > envelope.max[${a}] (${max[a]})`)
  }
  return { min, max }
}

/**
 * Parses a measured donor JSON (either a direct DonorProfile object or the full output of
 * `scripts/studio3d/measure-donor.ts`, which includes a `donorProfile` section) and merges it over `base`.
 * Rejects unknown top-level keys and missing required donor keys so bad inputs never silently fall back
 * to K1 placeholders.
 */
export function parseDonorProfileJson(rawJson: string, base: DonorProfile = K1_DECOR_DONOR_PROFILE): DonorProfile {
  const parsed: unknown = JSON.parse(rawJson)
  if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
    throw new Error('Donor profile JSON must be an object')
  }
  const root = parsed as Record<string, unknown>

  // Unwrap measure-donor.ts report format if `donorProfile` is present.
  let obj: Record<string, unknown>
  if ('donorProfile' in root) {
    if (typeof root.donorProfile !== 'object' || root.donorProfile === null || Array.isArray(root.donorProfile)) {
      throw new Error('measure-donor report has missing or invalid donorProfile (check errors in report)')
    }
    obj = root.donorProfile as Record<string, unknown>
  } else {
    obj = root
  }

  for (const key of Object.keys(obj)) {
    if (!ALLOWED_TOP_LEVEL_KEYS.has(key)) {
      throw new Error(`Unknown donor profile key "${key}" (expected DonorProfile or measure-donor report with donorProfile)`)
    }
  }

  // Required donor identity fields — never silently default to placeholder keys!
  const rigKey = requireTgi(obj.rigKey, 'rigKey')
  const slotKey = requireTgi(obj.slotKey, 'slotKey')
  const footprintKey = requireTgi(obj.footprintKey, 'footprintKey')
  if (typeof obj.tuningName !== 'string' || obj.tuningName.length === 0) {
    throw new Error('Required donor field tuningName must be a non-empty string')
  }
  const tuningId = requireBigIntField(obj.tuningId, 'tuningId')

  const cobjRaw = (obj.cobj === undefined
    ? {}
    : typeof obj.cobj === 'object' && obj.cobj !== null && !Array.isArray(obj.cobj)
      ? obj.cobj
      : (() => {
          throw new Error('cobj must be an object')
        })()) as Record<string, unknown>
  const rcolRaw = (obj.rcol === undefined
    ? {}
    : typeof obj.rcol === 'object' && obj.rcol !== null && !Array.isArray(obj.rcol)
      ? obj.rcol
      : (() => {
          throw new Error('rcol must be an object')
        })()) as Record<string, unknown>
  const vrtfRaw = (rcolRaw.vrtfFormatCodes === undefined
    ? {}
    : typeof rcolRaw.vrtfFormatCodes === 'object' && rcolRaw.vrtfFormatCodes !== null
      ? rcolRaw.vrtfFormatCodes
      : (() => {
          throw new Error('rcol.vrtfFormatCodes must be an object')
        })()) as Record<string, unknown>
  const groupsRaw = (rcolRaw.groups === undefined
    ? {}
    : typeof rcolRaw.groups === 'object' && rcolRaw.groups !== null
      ? rcolRaw.groups
      : (() => {
          throw new Error('rcol.groups must be an object')
        })()) as Record<string, unknown>

  if (
    obj.archetypeCategory !== undefined &&
    obj.archetypeCategory !== 'decor' &&
    obj.archetypeCategory !== 'seating'
  ) {
    throw new Error(`Invalid archetypeCategory: ${String(obj.archetypeCategory)}`)
  }
  const category = obj.archetypeCategory ?? base.archetypeCategory

  const objdGroup = parseU32Field(groupsRaw.objd, base.rcol.groups.objd, 'rcol.groups.objd')
  if (objdGroup !== 0) {
    throw new Error(`rcol.groups.objd must be 0x0, got 0x${objdGroup.toString(16)}`)
  }
  const cobjGroup = parseU32Field(groupsRaw.cobj, base.rcol.groups.cobj, 'rcol.groups.cobj')
  if (cobjGroup !== 0) {
    throw new Error(`rcol.groups.cobj must be 0x0, got 0x${cobjGroup.toString(16)}`)
  }
  const stblGroup = parseU32Field(groupsRaw.stbl, STBL_GROUP, 'rcol.groups.stbl')
  if (stblGroup !== STBL_GROUP) {
    throw new Error(`rcol.groups.stbl must be 0x${STBL_GROUP.toString(16)}, got 0x${stblGroup.toString(16)}`)
  }

  const mlodByLodRaw = groupsRaw.mlodByLod
  let mlodByLod: readonly [number, number, number] = base.rcol.groups.mlodByLod
  if (mlodByLodRaw !== undefined) {
    if (!Array.isArray(mlodByLodRaw) || mlodByLodRaw.length !== 3) {
      throw new Error('rcol.groups.mlodByLod must be a 3-element array')
    }
    mlodByLod = [
      requireU32Field(mlodByLodRaw[0], 'rcol.groups.mlodByLod[0]'),
      requireU32Field(mlodByLodRaw[1], 'rcol.groups.mlodByLod[1]'),
      requireU32Field(mlodByLodRaw[2], 'rcol.groups.mlodByLod[2]')
    ]
  }

  const lodIdsRaw = rcolRaw.lodIds
  let lodIds: readonly [number, number, number] = base.rcol.lodIds
  if (lodIdsRaw !== undefined) {
    if (!Array.isArray(lodIdsRaw) || lodIdsRaw.length !== 3) {
      throw new Error('rcol.lodIds must be a 3-element array')
    }
    lodIds = [
      requireU32Field(lodIdsRaw[0], 'rcol.lodIds[0]'),
      requireU32Field(lodIdsRaw[1], 'rcol.lodIds[1]'),
      requireU32Field(lodIdsRaw[2], 'rcol.lodIds[2]')
    ]
  }

  const auralMaterialsRaw = cobjRaw.auralMaterials
  let auralMaterials: readonly [number, number, number] = base.cobj.auralMaterials
  if (auralMaterialsRaw !== undefined) {
    if (!Array.isArray(auralMaterialsRaw) || auralMaterialsRaw.length !== 3) {
      throw new Error('cobj.auralMaterials must be a 3-element array')
    }
    auralMaterials = [
      requireU32Field(auralMaterialsRaw[0], 'cobj.auralMaterials[0]'),
      requireU32Field(auralMaterialsRaw[1], 'cobj.auralMaterials[1]'),
      requireU32Field(auralMaterialsRaw[2], 'cobj.auralMaterials[2]')
    ]
  }

  if (rcolRaw.matdTag !== undefined && rcolRaw.matdTag !== 'MTRL' && rcolRaw.matdTag !== 'MTNF') {
    throw new Error(`rcol.matdTag must be "MTRL" or "MTNF", got ${String(rcolRaw.matdTag)}`)
  }
  const matdTag = rcolRaw.matdTag ?? base.rcol.matdTag

  const parseArrayOf = <T>(raw: unknown, fallback: readonly T[], label: string, mapper: (v: unknown, i: number) => T): readonly T[] => {
    if (raw === undefined) return fallback
    if (!Array.isArray(raw)) throw new Error(`${label} must be an array`)
    return raw.map((v, i) => mapper(v, i))
  }

  const envScores = parseArrayOf(obj.envScores, base.envScores, 'envScores', (v, i) => {
    if (typeof v !== 'number' || !Number.isFinite(v)) {
      throw new Error(`envScores[${i}] must be a finite number`)
    }
    return v
  })

  const sellingPoints = parseArrayOf(cobjRaw.sellingPoints, base.cobj.sellingPoints, 'cobj.sellingPoints', (v, i) => {
    if (typeof v !== 'object' || v === null || Array.isArray(v)) {
      throw new Error(`cobj.sellingPoints[${i}] must be an object`)
    }
    const sp = v as Record<string, unknown>
    return {
      commodity: parseU16Field(sp.commodity, -1, `cobj.sellingPoints[${i}].commodity`),
      amount: parseI32Field(sp.amount, `cobj.sellingPoints[${i}].amount`)
    }
  })

  const productStyles = parseArrayOf(cobjRaw.productStyles, base.cobj.productStyles, 'cobj.productStyles', (v, i) =>
    requireTgi(v, `cobj.productStyles[${i}]`)
  )

  return {
    id: typeof obj.id === 'string' && obj.id.length > 0 ? obj.id : 'measured-donor',
    gameVersion: typeof obj.gameVersion === 'string' ? obj.gameVersion : base.gameVersion,
    isPlaceholder: false,
    archetypeCategory: category,
    rigKey,
    slotKey,
    footprintKey,
    tuningName: obj.tuningName,
    tuningId,
    components: parseArrayOf(obj.components, base.components, 'components', (v, i) =>
      requireU32Field(v, `components[${i}]`)
    ),
    objdUnknown1: parseU8Field(obj.objdUnknown1, base.objdUnknown1, 'objdUnknown1'),
    objdUnknown2: parseU8Field(obj.objdUnknown2, base.objdUnknown2, 'objdUnknown2'),
    objdUnknown3: parseBigIntField(obj.objdUnknown3, base.objdUnknown3, 'objdUnknown3'),
    objdUnknown4: parseArrayOf(obj.objdUnknown4, base.objdUnknown4, 'objdUnknown4', (v, i) =>
      parseU8Field(v, 0, `objdUnknown4[${i}]`)
    ),
    thumbnailGeometryState: parseU32Field(
      obj.thumbnailGeometryState,
      base.thumbnailGeometryState,
      'thumbnailGeometryState'
    ),
    positiveEnvScore: typeof obj.positiveEnvScore === 'number' && Number.isFinite(obj.positiveEnvScore)
      ? obj.positiveEnvScore
      : base.positiveEnvScore,
    negativeEnvScore: typeof obj.negativeEnvScore === 'number' && Number.isFinite(obj.negativeEnvScore)
      ? obj.negativeEnvScore
      : base.negativeEnvScore,
    envScoreEmotionTags: parseArrayOf(obj.envScoreEmotionTags, base.envScoreEmotionTags, 'envScoreEmotionTags', (v, i) =>
      parseU16Field(v, 0, `envScoreEmotionTags[${i}]`)
    ),
    envScoreEmotionTags32: parseArrayOf(
      obj.envScoreEmotionTags32,
      base.envScoreEmotionTags32,
      'envScoreEmotionTags32',
      (v, i) => requireU32Field(v, `envScoreEmotionTags32[${i}]`)
    ),
    envScores,
    cobj: {
      ...base.cobj,
      version: parseU32Field(cobjRaw.version, base.cobj.version, 'cobj.version'),
      commonBlockVersion: parseU32Field(cobjRaw.commonBlockVersion, base.cobj.commonBlockVersion, 'cobj.commonBlockVersion'),
      auralMaterialsVersion: parseU32Field(
        cobjRaw.auralMaterialsVersion,
        base.cobj.auralMaterialsVersion,
        'cobj.auralMaterialsVersion'
      ),
      auralMaterials,
      auralPropertiesVersion: parseU32Field(
        cobjRaw.auralPropertiesVersion,
        base.cobj.auralPropertiesVersion,
        'cobj.auralPropertiesVersion'
      ),
      auralQuality: parseU32Field(cobjRaw.auralQuality, base.cobj.auralQuality, 'cobj.auralQuality'),
      auralAmbientObject: parseU32Field(cobjRaw.auralAmbientObject, base.cobj.auralAmbientObject, 'cobj.auralAmbientObject'),
      ambienceFileInstanceId: parseBigIntField(
        cobjRaw.ambienceFileInstanceId,
        base.cobj.ambienceFileInstanceId,
        'cobj.ambienceFileInstanceId'
      ),
      isOverrideAmbience: parseU8Field(cobjRaw.isOverrideAmbience, base.cobj.isOverrideAmbience, 'cobj.isOverrideAmbience'),
      auralUnknown01: parseU8Field(cobjRaw.auralUnknown01, base.cobj.auralUnknown01, 'cobj.auralUnknown01'),
      placementFlagsHigh: parseU32Field(cobjRaw.placementFlagsHigh, base.cobj.placementFlagsHigh, 'cobj.placementFlagsHigh'),
      placementFlagsLow: parseU32Field(cobjRaw.placementFlagsLow, base.cobj.placementFlagsLow, 'cobj.placementFlagsLow'),
      slotTypeSet: parseBigIntField(cobjRaw.slotTypeSet, base.cobj.slotTypeSet, 'cobj.slotTypeSet'),
      slotDecoSize: parseU8Field(cobjRaw.slotDecoSize, base.cobj.slotDecoSize, 'cobj.slotDecoSize'),
      stateUsage: parseU8Field(cobjRaw.stateUsage, base.cobj.stateUsage, 'cobj.stateUsage'),
      fenceHeight: parseU32Field(cobjRaw.fenceHeight, base.cobj.fenceHeight, 'cobj.fenceHeight'),
      isStackable: parseU8Field(cobjRaw.isStackable, base.cobj.isStackable, 'cobj.isStackable'),
      canItemDepreciate: parseU8Field(cobjRaw.canItemDepreciate, base.cobj.canItemDepreciate, 'cobj.canItemDepreciate'),
      devCategoryFlags: parseU32Field(cobjRaw.devCategoryFlags, base.cobj.devCategoryFlags, 'cobj.devCategoryFlags'),
      productStyles,
      packId: parseI16Field(cobjRaw.packId, base.cobj.packId, 'cobj.packId'),
      packFlags: parseU8Field(cobjRaw.packFlags, base.cobj.packFlags, 'cobj.packFlags'),
      tags: parseArrayOf(cobjRaw.tags, base.cobj.tags, 'cobj.tags', (v, i) => requireU32Field(v, `cobj.tags[${i}]`)),
      sellingPoints,
      fallbackObjectKey: parseOptionalTgi(cobjRaw.fallbackObjectKey, base.cobj.fallbackObjectKey, 'cobj.fallbackObjectKey'),
      variantThumbImageHash: parseBigIntField(
        cobjRaw.variantThumbImageHash,
        base.cobj.variantThumbImageHash,
        'cobj.variantThumbImageHash'
      )
    },
    rcol: {
      ...base.rcol,
      rcolVersion: parseU32Field(rcolRaw.rcolVersion, base.rcol.rcolVersion, 'rcol.rcolVersion'),
      modlVersion: parseU32Field(rcolRaw.modlVersion, base.rcol.modlVersion, 'rcol.modlVersion'),
      modlOpaque20:
        rcolRaw.modlOpaque20 === undefined
          ? base.rcol.modlOpaque20
          : Array.isArray(rcolRaw.modlOpaque20) && rcolRaw.modlOpaque20.length === 20
            ? rcolRaw.modlOpaque20.map((v, i) => parseU8Field(v, 0, `rcol.modlOpaque20[${i}]`))
            : (() => {
                throw new Error('rcol.modlOpaque20 must be a 20-byte array')
              })(),
      mlodVersion: parseU32Field(rcolRaw.mlodVersion, base.rcol.mlodVersion, 'rcol.mlodVersion'),
      vrtfVersion: parseU32Field(rcolRaw.vrtfVersion, base.rcol.vrtfVersion, 'rcol.vrtfVersion'),
      vbufVersion: parseU32Field(rcolRaw.vbufVersion, base.rcol.vbufVersion, 'rcol.vbufVersion'),
      ibufVersion: parseU32Field(rcolRaw.ibufVersion, base.rcol.ibufVersion, 'rcol.ibufVersion'),
      ibufFlags: parseU32Field(rcolRaw.ibufFlags, base.rcol.ibufFlags, 'rcol.ibufFlags'),
      matdVersion: parseU32Field(rcolRaw.matdVersion, base.rcol.matdVersion, 'rcol.matdVersion'),
      matdTag,
      matdUnknown1: parseU32Field(rcolRaw.matdUnknown1, base.rcol.matdUnknown1, 'rcol.matdUnknown1'),
      matdUnknown2: parseU16Field(rcolRaw.matdUnknown2, base.rcol.matdUnknown2, 'rcol.matdUnknown2'),
      matdUnknown3: parseU16Field(rcolRaw.matdUnknown3, base.rcol.matdUnknown3, 'rcol.matdUnknown3'),
      isVideoSurface: parseU32Field(rcolRaw.isVideoSurface, base.rcol.isVideoSurface, 'rcol.isVideoSurface'),
      isPaintingSurface: parseU32Field(rcolRaw.isPaintingSurface, base.rcol.isPaintingSurface, 'rcol.isPaintingSurface'),
      mtstVersion: parseU32Field(rcolRaw.mtstVersion, base.rcol.mtstVersion, 'rcol.mtstVersion'),
      shaderHash: parseU32Field(rcolRaw.shaderHash, base.rcol.shaderHash, 'rcol.shaderHash'),
      meshFlags: parseU32Field(rcolRaw.meshFlags, base.rcol.meshFlags, 'rcol.meshFlags'),
      lodIds,
      vrtfFormatCodes: {
        positionFloat3: parseU8Field(
          vrtfRaw.positionFloat3,
          base.rcol.vrtfFormatCodes.positionFloat3,
          'rcol.vrtfFormatCodes.positionFloat3'
        ),
        normalFloat3: parseU8Field(
          vrtfRaw.normalFloat3,
          base.rcol.vrtfFormatCodes.normalFloat3,
          'rcol.vrtfFormatCodes.normalFloat3'
        ),
        uvFloat2: parseU8Field(
          vrtfRaw.uvFloat2,
          base.rcol.vrtfFormatCodes.uvFloat2,
          'rcol.vrtfFormatCodes.uvFloat2'
        )
      },
      groups: {
        objd: objdGroup,
        cobj: cobjGroup,
        modl: parseU32Field(groupsRaw.modl, base.rcol.groups.modl, 'rcol.groups.modl'),
        mlodByLod,
        dst: parseU32Field(groupsRaw.dst, base.rcol.groups.dst, 'rcol.groups.dst'),
        stbl: stblGroup
      },
      chunkKeyGroup: parseU32Field(rcolRaw.chunkKeyGroup, base.rcol.chunkKeyGroup, 'rcol.chunkKeyGroup')
    },
    envelope: parseEnvelope(obj.envelope, base.envelope)
  }
}

import { OBJD_PROP_IDS, type TGIKey } from './types.ts'

const OBJD_VERSION = 2
const UTF8_ENCODER = new TextEncoder()

export interface ObjdInput {
  name: string
  tuning: string
  tuningId: bigint
  icon?: readonly TGIKey[]
  rig: readonly TGIKey[]
  slot: readonly TGIKey[]
  model: readonly TGIKey[]
  footprint: readonly TGIKey[]
  components: readonly number[]
  materialVariant: string
  unknown1: number
  simoleonPrice: number
  positiveEnvironmentScore: number
  negativeEnvironmentScore: number
  thumbnailGeometryState: number
  unknown2: number
  environmentScoreEmotionTags?: readonly number[]
  environmentScoreEmotionTags32?: readonly number[]
  environmentScores?: readonly number[]
  unknown3: bigint
  isBaby?: number
  unknown4?: readonly number[]
}

function encodeString(text: string): Uint8Array {
  const utf8 = UTF8_ENCODER.encode(text)
  const out = new Uint8Array(4 + utf8.length)
  new DataView(out.buffer).setUint32(0, utf8.length >>> 0, true)
  out.set(utf8, 4)
  return out
}

function encodeU8(value: number): Uint8Array {
  return new Uint8Array([value & 0xff])
}

function encodeU32(value: number): Uint8Array {
  const out = new Uint8Array(4)
  new DataView(out.buffer).setUint32(0, value >>> 0, true)
  return out
}

function encodeF32(value: number): Uint8Array {
  const out = new Uint8Array(4)
  new DataView(out.buffer).setFloat32(0, value, true)
  return out
}

function encodeU64(value: bigint): Uint8Array {
  const out = new Uint8Array(8)
  new DataView(out.buffer).setBigUint64(0, value, true)
  return out
}

/**
 * Encodes an OBJD key list (§3.3):
 * i32 dwordCount = 4 * keys.length, then per key: instanceHigh (u32), instanceLow (u32), type (u32), group (u32).
 */
export function encodeObjdKeyList(keys: readonly TGIKey[]): Uint8Array {
  const out = new Uint8Array(4 + keys.length * 16)
  const view = new DataView(out.buffer)
  view.setInt32(0, keys.length * 4, true)
  for (let i = 0; i < keys.length; i += 1) {
    const key = keys[i]!
    const off = 4 + i * 16
    const instHigh = Number((key.instance >> 32n) & 0xffffffffn) >>> 0
    const instLow = Number(key.instance & 0xffffffffn) >>> 0
    view.setUint32(off, instHigh, true)
    view.setUint32(off + 4, instLow, true)
    view.setUint32(off + 8, key.type >>> 0, true)
    view.setUint32(off + 12, key.group >>> 0, true)
  }
  return out
}

function encodeI32CountU32List(values: readonly number[]): Uint8Array {
  const out = new Uint8Array(4 + values.length * 4)
  const view = new DataView(out.buffer)
  view.setInt32(0, values.length, true)
  for (let i = 0; i < values.length; i += 1) {
    view.setUint32(4 + i * 4, values[i]! >>> 0, true)
  }
  return out
}

function encodeI32CountU16List(values: readonly number[]): Uint8Array {
  const out = new Uint8Array(4 + values.length * 2)
  const view = new DataView(out.buffer)
  view.setInt32(0, values.length, true)
  for (let i = 0; i < values.length; i += 1) {
    view.setUint16(4 + i * 2, values[i]! & 0xffff, true)
  }
  return out
}

function encodeU32CountF32List(values: readonly number[]): Uint8Array {
  const out = new Uint8Array(4 + values.length * 4)
  const view = new DataView(out.buffer)
  view.setUint32(0, values.length >>> 0, true)
  for (let i = 0; i < values.length; i += 1) {
    view.setFloat32(4 + i * 4, values[i]!, true)
  }
  return out
}

function encodeU32CountU8List(values: readonly number[]): Uint8Array {
  const out = new Uint8Array(4 + values.length)
  const view = new DataView(out.buffer)
  view.setUint32(0, values.length >>> 0, true)
  for (let i = 0; i < values.length; i += 1) {
    out[4 + i] = values[i]! & 0xff
  }
  return out
}

/** Encodes a Sims 4 OBJD (Object Definition, 0xC0DB5AE7) resource per studio3d-formats.md §3. */
export function encodeObjd(input: ObjdInput): Uint8Array {
  const props: { id: number; bytes: Uint8Array }[] = [
    { id: OBJD_PROP_IDS.Name, bytes: encodeString(input.name) },
    { id: OBJD_PROP_IDS.Tuning, bytes: encodeString(input.tuning) },
    { id: OBJD_PROP_IDS.TuningID, bytes: encodeU64(input.tuningId) },
    { id: OBJD_PROP_IDS.Icon, bytes: encodeObjdKeyList(input.icon ?? []) },
    { id: OBJD_PROP_IDS.Rig, bytes: encodeObjdKeyList(input.rig) },
    { id: OBJD_PROP_IDS.Slot, bytes: encodeObjdKeyList(input.slot) },
    { id: OBJD_PROP_IDS.Model, bytes: encodeObjdKeyList(input.model) },
    { id: OBJD_PROP_IDS.Footprint, bytes: encodeObjdKeyList(input.footprint) },
    { id: OBJD_PROP_IDS.Components, bytes: encodeI32CountU32List(input.components) },
    { id: OBJD_PROP_IDS.MaterialVariant, bytes: encodeString(input.materialVariant) },
    { id: OBJD_PROP_IDS.Unknown1, bytes: encodeU8(input.unknown1) },
    { id: OBJD_PROP_IDS.SimoleonPrice, bytes: encodeU32(input.simoleonPrice) },
    { id: OBJD_PROP_IDS.PositiveEnvironmentScore, bytes: encodeF32(input.positiveEnvironmentScore) },
    { id: OBJD_PROP_IDS.NegativeEnvironmentScore, bytes: encodeF32(input.negativeEnvironmentScore) },
    { id: OBJD_PROP_IDS.ThumbnailGeometryState, bytes: encodeU32(input.thumbnailGeometryState) },
    { id: OBJD_PROP_IDS.Unknown2, bytes: encodeU8(input.unknown2) }
  ]

  if (input.environmentScoreEmotionTags !== undefined) {
    props.push({
      id: OBJD_PROP_IDS.EnvironmentScoreEmotionTags,
      bytes: encodeI32CountU16List(input.environmentScoreEmotionTags)
    })
  }
  if (input.environmentScoreEmotionTags32 !== undefined) {
    props.push({
      id: OBJD_PROP_IDS.EnvironmentScoreEmotionTags_32,
      bytes: encodeI32CountU32List(input.environmentScoreEmotionTags32)
    })
  }
  if (input.environmentScores !== undefined) {
    props.push({
      id: OBJD_PROP_IDS.EnvironmentScores,
      bytes: encodeU32CountF32List(input.environmentScores)
    })
  }

  props.push({ id: OBJD_PROP_IDS.Unknown3, bytes: encodeU64(input.unknown3) })
  props.push({ id: OBJD_PROP_IDS.IsBaby, bytes: encodeU8(input.isBaby ?? 0) })
  if (input.unknown4 !== undefined) {
    props.push({ id: OBJD_PROP_IDS.Unknown4, bytes: encodeU32CountU8List(input.unknown4) })
  }

  let valuesBytes = 0
  for (const prop of props) valuesBytes += prop.bytes.length

  const tablePosition = 6 + valuesBytes
  const tableBytes = 2 + props.length * 8
  const out = new Uint8Array(tablePosition + tableBytes)
  const view = new DataView(out.buffer)

  view.setUint16(0, OBJD_VERSION, true)
  view.setUint32(2, tablePosition >>> 0, true)

  let valOffset = 6
  const offsets: number[] = []
  for (const prop of props) {
    offsets.push(valOffset)
    out.set(prop.bytes, valOffset)
    valOffset += prop.bytes.length
  }

  view.setUint16(tablePosition, props.length, true)
  let tablePos = tablePosition + 2
  for (let i = 0; i < props.length; i += 1) {
    view.setUint32(tablePos, props[i]!.id >>> 0, true)
    view.setUint32(tablePos + 4, offsets[i]! >>> 0, true)
    tablePos += 8
  }

  return out
}

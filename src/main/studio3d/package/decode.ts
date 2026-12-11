// Clean-room decoder for the Sims 4 package formats the Buy/Build compiler writes.
// The only format reference is docs/research/studio3d-formats.md (section numbers below point there).
// It is written separately from the encoder so each can check the other. Pure: bytes in, plain objects out.
import { inflateSync } from 'node:zlib'

// ---------------------------------------------------------------------------------------------------------------
// Errors and the bounds-checked reader
// ---------------------------------------------------------------------------------------------------------------

export class PackageDecodeError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'PackageDecodeError'
  }
}

const fail = (message: string): never => {
  throw new PackageDecodeError(message)
}

const hex = (value: number): string => `0x${(value >>> 0).toString(16).toUpperCase().padStart(8, '0')}`

class Reader {
  readonly bytes: Uint8Array
  readonly view: DataView
  readonly label: string
  pos: number

  constructor(bytes: Uint8Array, label: string, pos = 0) {
    this.bytes = bytes
    this.view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
    this.label = label
    this.pos = pos
  }

  get length(): number {
    return this.bytes.byteLength
  }

  get remaining(): number {
    return this.bytes.byteLength - this.pos
  }

  need(n: number, what: string): void {
    if (!Number.isSafeInteger(n) || n < 0 || this.pos < 0 || this.pos + n > this.bytes.byteLength) {
      fail(`${this.label}: truncated reading ${what} (need ${n} bytes at ${this.pos}, have ${this.bytes.byteLength})`)
    }
  }

  seek(pos: number, what: string): void {
    if (!Number.isSafeInteger(pos) || pos < 0 || pos > this.bytes.byteLength) {
      fail(`${this.label}: ${what} offset ${pos} is outside ${this.bytes.byteLength} bytes`)
    }
    this.pos = pos
  }

  u8(what: string): number {
    this.need(1, what)
    const v = this.view.getUint8(this.pos)
    this.pos += 1
    return v
  }

  u16(what: string): number {
    this.need(2, what)
    const v = this.view.getUint16(this.pos, true)
    this.pos += 2
    return v
  }

  i16(what: string): number {
    this.need(2, what)
    const v = this.view.getInt16(this.pos, true)
    this.pos += 2
    return v
  }

  u32(what: string): number {
    this.need(4, what)
    const v = this.view.getUint32(this.pos, true)
    this.pos += 4
    return v
  }

  i32(what: string): number {
    this.need(4, what)
    const v = this.view.getInt32(this.pos, true)
    this.pos += 4
    return v
  }

  f32(what: string): number {
    this.need(4, what)
    const v = this.view.getFloat32(this.pos, true)
    this.pos += 4
    return v
  }

  u64(what: string): bigint {
    this.need(8, what)
    const v = this.view.getBigUint64(this.pos, true)
    this.pos += 8
    return v
  }

  take(n: number, what: string): Uint8Array {
    this.need(n, what)
    const out = this.bytes.subarray(this.pos, this.pos + n)
    this.pos += n
    return out
  }

  tag(what: string): string {
    return ascii(this.take(4, what))
  }

  /** A count that must be non-negative and fit `itemSize` bytes per item in what is left. */
  count(raw: number, itemSize: number, what: string): number {
    if (!Number.isSafeInteger(raw) || raw < 0) fail(`${this.label}: ${what} count ${raw} is negative`)
    if (raw * itemSize > this.remaining) {
      fail(`${this.label}: ${what} count ${raw} needs ${raw * itemSize} bytes, only ${this.remaining} left`)
    }
    return raw
  }

  expectTag(expected: string): string {
    const got = this.tag('tag')
    if (got !== expected) fail(`${this.label}: expected tag "${expected}", found "${printable(got)}"`)
    return got
  }
}

const ascii = (bytes: Uint8Array): string => {
  let s = ''
  for (const b of bytes) s += String.fromCharCode(b)
  return s
}

const printable = (s: string): string => s.replace(/[^\x20-\x7e]/g, '?')

const utf8 = new TextDecoder('utf-8', { fatal: true })

const decodeUtf8 = (bytes: Uint8Array, label: string): string => {
  try {
    return utf8.decode(bytes)
  } catch {
    return fail(`${label}: string is not valid UTF-8`)
  }
}

const safeNumber = (v: bigint, what: string): number => {
  if (v > BigInt(Number.MAX_SAFE_INTEGER)) fail(`${what} ${v} is too large`)
  return Number(v)
}

// ---------------------------------------------------------------------------------------------------------------
// Shared types
// ---------------------------------------------------------------------------------------------------------------

export interface ResourceKey {
  type: number
  group: number
  instance: bigint
}

export interface Bounds {
  min: [number, number, number]
  max: [number, number, number]
}

/** ITG order: instance u64, type u32, group u32 (RCOL keys, COBJ keys, MATD textures). */
const readItgKey = (r: Reader, what: string): ResourceKey => {
  const instance = r.u64(`${what} instance`)
  const type = r.u32(`${what} type`)
  const group = r.u32(`${what} group`)
  return { type, group, instance }
}

const readBounds = (r: Reader, what: string): Bounds => {
  const a = [0, 0, 0, 0, 0, 0].map((_, i) => r.f32(`${what}[${i}]`))
  return { min: [a[0] ?? 0, a[1] ?? 0, a[2] ?? 0], max: [a[3] ?? 0, a[4] ?? 0, a[5] ?? 0] }
}

export const sameKey = (a: ResourceKey, b: ResourceKey): boolean =>
  a.type === b.type && a.group === b.group && a.instance === b.instance

export const TYPE_IDS = {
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
  STBL: 0x220557da,
  LITE: 0x03b4c61d
} as const

// ---------------------------------------------------------------------------------------------------------------
// DBPF 2.1 container (§2)
// ---------------------------------------------------------------------------------------------------------------

export const COMPRESSION_NONE = 0x0000
export const COMPRESSION_ZLIB = 0x5a42

export interface DecodedDbpfEntry {
  type: number
  group: number
  instance: bigint
  compression: number
  rawSize: number
  storedSize: number
  /** Whether bit 31 of the stored-size word was set. */
  storedSizeFlag: boolean
  committed: number
  offset: number
  data: Uint8Array
}

export interface DecodedDbpf {
  majorVersion: number
  minorVersion: number
  indexType: number
  indexOffset: number
  indexSize: number
  indexFlags: number
  entries: DecodedDbpfEntry[]
}

const DBPF_HEADER_SIZE = 96
const DBPF_ENTRY_SIZE = 32

export function decodeDbpf(bytes: Uint8Array): DecodedDbpf {
  const r = new Reader(bytes, 'DBPF')
  r.need(DBPF_HEADER_SIZE, 'header')
  if (r.tag('magic') !== 'DBPF') fail('DBPF: missing "DBPF" magic')
  const majorVersion = r.view.getUint32(4, true)
  const minorVersion = r.view.getUint32(8, true)
  if (majorVersion !== 2 || minorVersion !== 1) fail(`DBPF: version ${majorVersion}.${minorVersion} is not 2.1`)
  const entryCount = r.view.getUint32(36, true)
  const indexSize = r.view.getUint32(44, true)
  const indexType = r.view.getUint32(60, true)
  if (indexType !== 3) fail(`DBPF: index type ${indexType} is not 3`)
  const indexOffset = safeNumber(r.view.getBigUint64(64, true), 'DBPF: index offset')
  if (indexOffset + indexSize > bytes.byteLength || indexOffset < DBPF_HEADER_SIZE) {
    fail(`DBPF: index at ${indexOffset} (+${indexSize}) is outside the ${bytes.byteLength}-byte file`)
  }
  if (indexSize < 4 + DBPF_ENTRY_SIZE * entryCount) {
    fail(`DBPF: index size ${indexSize} is too small for ${entryCount} entries`)
  }
  const idx = new Reader(bytes.subarray(indexOffset, indexOffset + indexSize), 'DBPF index')
  const indexFlags = idx.u32('index flags')
  // Only flags 0 (every entry carries all eight fields) is described by the spec.
  if (indexFlags !== 0) fail(`DBPF: index flags ${hex(indexFlags)} are not supported (only 0)`)

  const entries: DecodedDbpfEntry[] = []
  for (let i = 0; i < entryCount; i++) {
    const what = `entry ${i}`
    const type = idx.u32(`${what} type`)
    const group = idx.u32(`${what} group`)
    const instHigh = idx.u32(`${what} instance high`)
    const instLow = idx.u32(`${what} instance low`)
    const offset = idx.u32(`${what} offset`)
    const storedWord = idx.u32(`${what} stored size`)
    const rawSize = idx.u32(`${what} raw size`)
    const compression = idx.u16(`${what} compression`)
    const committed = idx.u16(`${what} committed`)
    const storedSize = storedWord & 0x7fffffff
    const instance = (BigInt(instHigh) << 32n) | BigInt(instLow)
    if (offset + storedSize > bytes.byteLength) {
      fail(`DBPF: ${what} data at ${offset} (+${storedSize}) is outside the ${bytes.byteLength}-byte file`)
    }
    const stored = bytes.subarray(offset, offset + storedSize)
    let data: Uint8Array
    if (compression === COMPRESSION_NONE) {
      if (storedSize !== rawSize) fail(`DBPF: ${what} is uncompressed but stored ${storedSize} != raw ${rawSize}`)
      data = stored.slice()
    } else if (compression === COMPRESSION_ZLIB) {
      const MAX_INFLATE_BYTES = 128 * 1024 * 1024
      if (rawSize > MAX_INFLATE_BYTES) {
        fail(`DBPF: ${what} raw size ${rawSize} exceeds ${MAX_INFLATE_BYTES}-byte inflate limit`)
      }
      let inflated: Uint8Array
      try {
        inflated = inflateSync(stored, { maxOutputLength: rawSize })
      } catch (e) {
        return fail(`DBPF: ${what} zlib data is corrupt (${e instanceof Error ? e.message : String(e)})`)
      }
      if (inflated.byteLength !== rawSize) {
        fail(`DBPF: ${what} inflated to ${inflated.byteLength} bytes, index says ${rawSize}`)
      }
      data = new Uint8Array(inflated)
    } else {
      return fail(`DBPF: ${what} uses unknown compression ${hex(compression)}`)
    }
    entries.push({
      type,
      group,
      instance,
      compression,
      rawSize,
      storedSize,
      storedSizeFlag: (storedWord & 0x80000000) !== 0,
      committed,
      offset,
      data
    })
  }
  return { majorVersion, minorVersion, indexType, indexOffset, indexSize, indexFlags, entries }
}

// ---------------------------------------------------------------------------------------------------------------
// STBL v5
// Layout read from the offsets in the task brief: tag (4), version u16 at 4, isCompressed u8 at 6,
// entry count u64 at 7, reserved u16 at 15, string-length total u32 at 17, entries from 21.
// ---------------------------------------------------------------------------------------------------------------

export interface DecodedStblEntry {
  key: number
  flags: number
  text: string
}

export interface DecodedStbl {
  version: number
  isCompressed: number
  reserved: number
  /** The header's total string length (mnStringLength). */
  stringLength: number
  entries: DecodedStblEntry[]
}

export function decodeStbl(bytes: Uint8Array): DecodedStbl {
  const r = new Reader(bytes, 'STBL')
  r.expectTag('STBL')
  const version = r.u16('version')
  if (version !== 5) fail(`STBL: version ${version} is not 5`)
  const isCompressed = r.u8('isCompressed')
  const count = safeNumber(r.u64('entry count'), 'STBL: entry count')
  const reserved = r.u16('reserved')
  const stringLength = r.u32('string length')
  r.count(count, 7, 'entry')
  const entries: DecodedStblEntry[] = []
  for (let i = 0; i < count; i++) {
    const key = r.u32(`entry ${i} key`)
    const flags = r.u8(`entry ${i} flags`)
    const length = r.u16(`entry ${i} length`)
    const text = decodeUtf8(r.take(length, `entry ${i} text`), `STBL entry ${i}`)
    entries.push({ key, flags, text })
  }
  if (r.remaining !== 0) fail(`STBL: ${r.remaining} trailing bytes after ${count} entries`)
  return { version, isCompressed, reserved, stringLength, entries }
}

// ---------------------------------------------------------------------------------------------------------------
// OBJD (§3)
// ---------------------------------------------------------------------------------------------------------------

export const OBJD_PROPERTY_IDS = {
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

export type ObjdPropertyName = keyof typeof OBJD_PROPERTY_IDS

type ObjdEncoding =
  | 'string'
  | 'u64'
  | 'keys'
  | 'i32CountU32'
  | 'i32CountU16'
  | 'u32CountF32'
  | 'u32CountU8'
  | 'u8'
  | 'u32'
  | 'f32'

const OBJD_ENCODINGS: Record<ObjdPropertyName, ObjdEncoding> = {
  Name: 'string',
  Tuning: 'string',
  TuningID: 'u64',
  Icon: 'keys',
  Rig: 'keys',
  Slot: 'keys',
  Model: 'keys',
  Footprint: 'keys',
  Components: 'i32CountU32',
  MaterialVariant: 'string',
  Unknown1: 'u8',
  SimoleonPrice: 'u32',
  PositiveEnvironmentScore: 'f32',
  NegativeEnvironmentScore: 'f32',
  ThumbnailGeometryState: 'u32',
  Unknown2: 'u8',
  EnvironmentScoreEmotionTags: 'i32CountU16',
  EnvironmentScoreEmotionTags_32: 'i32CountU32',
  EnvironmentScores: 'u32CountF32',
  Unknown3: 'u64',
  IsBaby: 'u8',
  Unknown4: 'u32CountU8'
}

const OBJD_NAME_BY_ID = new Map<number, ObjdPropertyName>(
  (Object.keys(OBJD_PROPERTY_IDS) as ObjdPropertyName[]).map((name) => [OBJD_PROPERTY_IDS[name], name])
)

export type ObjdValue =
  | { kind: 'string'; text: string }
  /** `value` reads the 8 bytes as one LE u64; `swapped` reads them high half first. The byte order is unverified. */
  | { kind: 'u64'; value: bigint; swapped: bigint; bytes: Uint8Array }
  | { kind: 'keys'; keys: ResourceKey[]; dwordCount: number }
  | { kind: 'list'; values: number[] }
  | { kind: 'number'; value: number }
  /** An id this decoder does not know: the bytes up to the next value (or the table). */
  | { kind: 'unknown'; bytes: Uint8Array }

export interface ObjdProperty {
  id: number
  name: ObjdPropertyName | null
  valueOffset: number
  /** Bytes the value used (for unknown ids, the span up to the next value or the table). */
  byteLength: number
  value: ObjdValue
}

export interface DecodedObjd {
  version: number
  tablePosition: number
  /** In table order. */
  properties: ObjdProperty[]
  byName: Partial<Record<ObjdPropertyName, ObjdValue>>
  unknownPropertyIds: number[]
}

/** §3.3: i32 dword count (4 per key), then per key instance high, instance low, type, group. */
export function decodeObjdKeyList(bytes: Uint8Array): { keys: ResourceKey[]; dwordCount: number } {
  return readObjdKeyList(new Reader(bytes, 'OBJD key list'))
}

const readObjdKeyList = (reader: Reader): { keys: ResourceKey[]; dwordCount: number } => {
  const dwordCount = reader.i32('key list dword count')
  if (dwordCount < 0 || dwordCount % 4 !== 0) fail(`OBJD: key list dword count ${dwordCount} is not 4 per key`)
  const n = reader.count(dwordCount / 4, 16, 'key')
  const keys: ResourceKey[] = []
  for (let i = 0; i < n; i++) {
    const high = reader.u32('key instance high')
    const low = reader.u32('key instance low')
    const type = reader.u32('key type')
    const group = reader.u32('key group')
    keys.push({ type, group, instance: (BigInt(high) << 32n) | BigInt(low) })
  }
  return { keys, dwordCount }
}

const readObjdValue = (r: Reader, encoding: ObjdEncoding, name: string): ObjdValue => {
  switch (encoding) {
    case 'string': {
      const len = r.u32(`${name} length`)
      return { kind: 'string', text: decodeUtf8(r.take(len, `${name} text`), `OBJD ${name}`) }
    }
    case 'u64': {
      const bytes = r.take(8, name).slice()
      const v = new DataView(bytes.buffer)
      const low = v.getUint32(0, true)
      const high = v.getUint32(4, true)
      return {
        kind: 'u64',
        value: (BigInt(high) << 32n) | BigInt(low),
        swapped: (BigInt(low) << 32n) | BigInt(high),
        bytes
      }
    }
    case 'keys':
      return { kind: 'keys', ...readObjdKeyList(r) }
    case 'i32CountU32': {
      const n = r.count(r.i32(`${name} count`), 4, name)
      return { kind: 'list', values: Array.from({ length: n }, () => r.u32(name)) }
    }
    case 'i32CountU16': {
      const n = r.count(r.i32(`${name} count`), 2, name)
      return { kind: 'list', values: Array.from({ length: n }, () => r.u16(name)) }
    }
    case 'u32CountF32': {
      const n = r.count(r.u32(`${name} count`), 4, name)
      return { kind: 'list', values: Array.from({ length: n }, () => r.f32(name)) }
    }
    case 'u32CountU8': {
      const n = r.count(r.u32(`${name} count`), 1, name)
      return { kind: 'list', values: Array.from({ length: n }, () => r.u8(name)) }
    }
    case 'u8':
      return { kind: 'number', value: r.u8(name) }
    case 'u32':
      return { kind: 'number', value: r.u32(name) }
    case 'f32':
      return { kind: 'number', value: r.f32(name) }
  }
}

export function decodeObjd(bytes: Uint8Array): DecodedObjd {
  const r = new Reader(bytes, 'OBJD')
  const version = r.u16('version')
  const tablePosition = r.u32('table position')
  r.seek(tablePosition, 'property table')
  const entryCount = r.count(r.u16('entry count'), 8, 'property table entry')
  const table: { id: number; valueOffset: number }[] = []
  for (let i = 0; i < entryCount; i++) {
    table.push({ id: r.u32(`property ${i} id`), valueOffset: r.u32(`property ${i} offset`) })
  }
  // Ends of unknown values: the next value offset above it, or the table itself.
  const boundaries = [...new Set([...table.map((t) => t.valueOffset), tablePosition, bytes.byteLength])].sort(
    (a, b) => a - b
  )
  const properties: ObjdProperty[] = []
  const byName: Partial<Record<ObjdPropertyName, ObjdValue>> = {}
  const unknownPropertyIds: number[] = []
  for (const { id, valueOffset } of table) {
    const name = OBJD_NAME_BY_ID.get(id) ?? null
    const vr = new Reader(bytes, `OBJD property ${name ?? hex(id)}`)
    vr.seek(valueOffset, 'property value')
    let value: ObjdValue
    if (name === null) {
      const end = boundaries.find((b) => b > valueOffset) ?? valueOffset
      value = { kind: 'unknown', bytes: vr.take(end - valueOffset, 'unknown value').slice() }
      unknownPropertyIds.push(id)
    } else {
      value = readObjdValue(vr, OBJD_ENCODINGS[name], name)
      byName[name] = value
    }
    properties.push({ id, name, valueOffset, byteLength: vr.pos - valueOffset, value })
  }
  return { version, tablePosition, properties, byName, unknownPropertyIds }
}

// ---------------------------------------------------------------------------------------------------------------
// COBJ (§4)
// ---------------------------------------------------------------------------------------------------------------

export interface CobjSellingPoint {
  commodity: number
  amount: number
}

export interface CobjCommonBlock {
  commonBlockVersion: number
  nameHash: number
  descriptionHash: number
  price: number
  thumbnailHash: bigint
  devCategoryFlags: number
  productStyles: ResourceKey[]
  /** commonBlockVersion >= 10 */
  packId: number | null
  packFlags: number | null
  reserved: Uint8Array | null
  /** commonBlockVersion < 10 */
  unused2: number | null
  unused3: number | null
  /** 32-bit when commonBlockVersion >= 11, else 16-bit. */
  tags: number[]
  tagWidth: 16 | 32
  sellingPoints: CobjSellingPoint[]
  unlockByHash: number
  unlockedByHash: number
  swatchColorsSortPriority: number
  variantThumbImageHash: bigint
}

export interface DecodedCobj {
  version: number
  common: CobjCommonBlock
  auralMaterialsVersion: number
  auralMaterials: [number, number, number]
  auralPropertiesVersion: number
  auralQuality: number
  auralAmbientObject: number | null
  ambienceFileInstanceId: bigint | null
  isOverrideAmbience: number | null
  unknown01: number | null
  /** auralPropertiesVersion 5 (live ClientDeltaBuild0): 2 bytes after auralAmbientObject, 0 on every donor measured. */
  auralV5Extra: number | null
  unused: [number, number, number]
  placementFlagsHigh: number
  placementFlagsLow: number
  slotTypeSet: bigint
  slotDecoSize: number
  catalogGroup: bigint
  stateUsage: number
  colors: number[]
  fenceHeight: number
  isStackable: number
  canItemDepreciate: number
  fallbackObjectKey: ResourceKey | null
  /** version >= 0x1A (live ClientDeltaBuild0): 16 bytes after fallbackObjectKey, all 0 on every donor measured. */
  v1aTrailer: Uint8Array | null
  bytesConsumed: number
  totalBytes: number
  trailingBytes: number
}

const readCobjCommon = (r: Reader): CobjCommonBlock => {
  const commonBlockVersion = r.u32('commonBlockVersion')
  const nameHash = r.u32('nameHash')
  const descriptionHash = r.u32('descriptionHash')
  const price = r.u32('price')
  const thumbnailHash = r.u64('thumbnailHash')
  const devCategoryFlags = r.u32('devCategoryFlags')
  const styleCount = r.count(r.u8('productStyles count'), 16, 'productStyles')
  const productStyles = Array.from({ length: styleCount }, () => readItgKey(r, 'productStyle'))
  let packId: number | null = null
  let packFlags: number | null = null
  let reserved: Uint8Array | null = null
  let unused2: number | null = null
  let unused3: number | null = null
  if (commonBlockVersion >= 10) {
    packId = r.i16('packId')
    packFlags = r.u8('packFlags')
    reserved = r.take(9, 'pack reserved').slice()
  } else {
    unused2 = r.u8('unused2')
    if (unused2 > 0) unused3 = r.u8('unused3')
  }
  let tags: number[]
  let tagWidth: 16 | 32
  if (commonBlockVersion >= 11) {
    const n = r.count(r.i32('tags count'), 4, 'tags')
    tags = Array.from({ length: n }, () => r.u32('tag'))
    tagWidth = 32
  } else {
    const n = r.count(r.u32('tags count'), 2, 'tags')
    tags = Array.from({ length: n }, () => r.u16('tag'))
    tagWidth = 16
  }
  const spCount = r.count(r.i32('sellingPoints count'), 6, 'sellingPoints')
  const sellingPoints = Array.from({ length: spCount }, () => ({
    commodity: r.u16('sellingPoint commodity'),
    amount: r.i32('sellingPoint amount')
  }))
  return {
    commonBlockVersion,
    nameHash,
    descriptionHash,
    price,
    thumbnailHash,
    devCategoryFlags,
    productStyles,
    packId,
    packFlags,
    reserved,
    unused2,
    unused3,
    tags,
    tagWidth,
    sellingPoints,
    unlockByHash: r.u32('unlockByHash'),
    unlockedByHash: r.u32('unlockedByHash'),
    swatchColorsSortPriority: r.u16('swatchColorsSortPriority'),
    variantThumbImageHash: r.u64('variantThumbImageHash')
  }
}

export function decodeCobj(bytes: Uint8Array): DecodedCobj {
  const r = new Reader(bytes, 'COBJ')
  const version = r.u32('version')
  const common = readCobjCommon(r)
  const auralMaterialsVersion = r.u32('auralMaterialsVersion')
  const auralMaterials: [number, number, number] = [
    r.u32('auralMaterials1'),
    r.u32('auralMaterials2'),
    r.u32('auralMaterials3')
  ]
  const auralPropertiesVersion = r.u32('auralPropertiesVersion')
  const auralQuality = r.u32('auralQuality')
  const auralAmbientObject = auralPropertiesVersion > 1 ? r.u32('auralAmbientObject') : null
  let ambienceFileInstanceId: bigint | null = null
  let isOverrideAmbience: number | null = null
  if (auralPropertiesVersion === 3) {
    ambienceFileInstanceId = r.u64('ambienceFileInstanceId')
    isOverrideAmbience = r.u8('isOverrideAmbience')
  }
  const unknown01 = auralPropertiesVersion === 4 ? r.u8('unknown01') : null
  const auralV5Extra = auralPropertiesVersion === 5 ? r.u16('auralV5Extra') : null
  const unused: [number, number, number] = [r.u32('unused0'), r.u32('unused1'), r.u32('unused2')]
  const placementFlagsHigh = r.u32('placementFlagsHigh')
  const placementFlagsLow = r.u32('placementFlagsLow')
  const slotTypeSet = r.u64('slotTypeSet')
  const slotDecoSize = r.u8('slotDecoSize')
  const catalogGroup = r.u64('catalogGroup')
  const stateUsage = r.u8('stateUsage')
  const colorCount = r.count(r.u8('colors count'), 4, 'colors')
  const colors = Array.from({ length: colorCount }, () => r.u32('color'))
  const fenceHeight = r.u32('fenceHeight')
  const isStackable = r.u8('isStackable')
  const canItemDepreciate = r.u8('canItemDepreciate')
  const fallbackObjectKey = version >= 0x19 ? readItgKey(r, 'fallbackObjectKey') : null
  const v1aTrailer = version >= 0x1a ? r.take(16, 'version 0x1A trailer').slice() : null
  return {
    version,
    common,
    auralMaterialsVersion,
    auralMaterials,
    auralPropertiesVersion,
    auralQuality,
    auralAmbientObject,
    ambienceFileInstanceId,
    isOverrideAmbience,
    unknown01,
    auralV5Extra,
    unused,
    placementFlagsHigh,
    placementFlagsLow,
    slotTypeSet,
    slotDecoSize,
    catalogGroup,
    stateUsage,
    colors,
    fenceHeight,
    isStackable,
    canItemDepreciate,
    fallbackObjectKey,
    v1aTrailer,
    bytesConsumed: r.pos,
    totalBytes: bytes.byteLength,
    trailingBytes: r.remaining
  }
}

// ---------------------------------------------------------------------------------------------------------------
// RCOL container (§5.1) and chunk references (§5.2)
// ---------------------------------------------------------------------------------------------------------------

export interface RcolChunk {
  index: number
  key: ResourceKey
  position: number
  length: number
  /** The chunk's first 4 bytes as ASCII ('' when shorter than 4 bytes). */
  tag: string
  data: Uint8Array
}

export interface DecodedRcol {
  version: number
  publicChunks: number
  unused: number
  externalKeys: ResourceKey[]
  chunks: RcolChunk[]
  /** Only for one chunk: whether its index entry matches the fixed spot s4pi assumes (`0x2C + 16 × externals`, to the end). */
  singleChunkMatchesS4pi: boolean | null
}

export function decodeRcol(bytes: Uint8Array): DecodedRcol {
  const r = new Reader(bytes, 'RCOL')
  const version = r.u32('version')
  const publicChunks = r.i32('publicChunks')
  const unused = r.u32('unused')
  const externalCount = r.i32('externalCount')
  const internalCount = r.i32('internalCount')
  if (publicChunks < 0) fail(`RCOL: publicChunks ${publicChunks} is negative`)
  r.count(internalCount, 24, 'chunk')
  r.count(externalCount, 16, 'external key')
  const chunkKeys = Array.from({ length: internalCount }, (_, i) => readItgKey(r, `chunk key ${i}`))
  const externalKeys = Array.from({ length: externalCount }, (_, i) => readItgKey(r, `external key ${i}`))
  const index = Array.from({ length: internalCount }, (_, i) => ({
    position: r.u32(`chunk ${i} position`),
    length: r.i32(`chunk ${i} length`)
  }))
  const chunks: RcolChunk[] = index.map(({ position, length }, i) => {
    if (length < 0 || position + length > bytes.byteLength) {
      fail(`RCOL: chunk ${i} at ${position} (+${length}) is outside the ${bytes.byteLength}-byte resource`)
    }
    const data = bytes.subarray(position, position + length)
    return {
      index: i,
      key: chunkKeys[i] ?? fail('RCOL: missing chunk key'),
      position,
      length,
      tag: length >= 4 ? ascii(data.subarray(0, 4)) : '',
      data
    }
  })
  let singleChunkMatchesS4pi: boolean | null = null
  if (internalCount === 1) {
    const only = index[0] ?? fail('RCOL: missing chunk index')
    singleChunkMatchesS4pi = only.position === 0x2c + 16 * externalCount && only.position + only.length === bytes.byteLength
  }
  return { version, publicChunks, unused, externalKeys, chunks, singleChunkMatchesS4pi }
}

export type ChunkRefKind = 'none' | 'public' | 'private' | 'external' | 'delayed' | 'unknown'

export interface ResolvedChunkRef {
  raw: number
  kind: ChunkRefKind
  /** The top nibble. */
  nibble: number
  /** The low 28 bits (1-based). */
  n: number
  /** Chunk index under s4pi's resolver: public N-1, private N-1+publicChunks. */
  s4piIndex: number | null
  /** Chunk index under the relative rule: holderIndex + N (private only). */
  relativeIndex: number | null
  /** External key index for a delayed ref: N-1. */
  externalKeyIndex: number | null
}

export function resolveChunkRef(raw: number, holderIndex: number, publicChunks: number): ResolvedChunkRef {
  const ref = raw >>> 0
  const nibble = ref >>> 28
  const n = ref & 0x0fffffff
  const base: ResolvedChunkRef = {
    raw: ref,
    kind: 'none',
    nibble,
    n,
    s4piIndex: null,
    relativeIndex: null,
    externalKeyIndex: null
  }
  if (ref === 0) return base
  switch (nibble) {
    case 0x0:
      return { ...base, kind: 'public', s4piIndex: n - 1 }
    case 0x1:
      return { ...base, kind: 'private', s4piIndex: n - 1 + publicChunks, relativeIndex: holderIndex + n }
    case 0x2:
      return { ...base, kind: 'external' }
    case 0x3:
      return { ...base, kind: 'delayed', externalKeyIndex: n - 1 }
    default:
      return { ...base, kind: 'unknown' }
  }
}

/** 'ambiguous': both readings land on different chunks with an expected tag; `chunk` is the s4pi one. */
export type ChunkRefRule = 'both' | 's4pi' | 'relative' | 'ambiguous'

export interface ChunkRefTarget {
  chunk: RcolChunk
  rule: ChunkRefRule
  /** For 'ambiguous': the chunk the relative reading lands on. */
  alternateIndex: number | null
}

/** Follows a ref to a chunk with one of the expected tags, reporting which reading landed there. */
export function findRefChunk(
  rcol: DecodedRcol,
  raw: number,
  holderIndex: number,
  expectedTags: readonly string[]
): ChunkRefTarget | null {
  const ref = resolveChunkRef(raw, holderIndex, rcol.publicChunks)
  const at = (i: number | null): RcolChunk | null => {
    if (i === null) return null
    const c = rcol.chunks[i]
    return c !== undefined && expectedTags.includes(c.tag) ? c : null
  }
  const a = at(ref.s4piIndex)
  const b = at(ref.relativeIndex)
  if (a !== null && b !== null) {
    return a.index === b.index
      ? { chunk: a, rule: 'both', alternateIndex: null }
      : { chunk: a, rule: 'ambiguous', alternateIndex: b.index }
  }
  if (a !== null) return { chunk: a, rule: 's4pi', alternateIndex: null }
  if (b !== null) return { chunk: b, rule: 'relative', alternateIndex: null }
  return null
}

// ---------------------------------------------------------------------------------------------------------------
// MODL chunk (§5.3)
// ---------------------------------------------------------------------------------------------------------------

export interface ModlLod {
  mlodRef: number
  flags: number
  lodId: number
  minZ: number
  maxZ: number
}

export interface DecodedModl {
  tag: 'MODL'
  version: number
  lodCount: number
  bounds: Bounds
  opaque20: Uint8Array | null
  lods: ModlLod[]
  trailingBytes: number
}

export function decodeModlChunk(data: Uint8Array): DecodedModl {
  const r = new Reader(data, 'MODL')
  r.expectTag('MODL')
  const version = r.u32('version')
  const lodCount = r.i32('lodCount')
  const bounds = readBounds(r, 'bounds')
  let opaque20: Uint8Array | null = null
  if (version >= 0x300) opaque20 = r.take(20, 'opaque bytes').slice()
  else if (version >= 0x102) fail(`MODL: version ${hex(version)} (Sims 3 layout) is not supported`)
  r.count(lodCount, 20, 'LOD')
  const lods = Array.from({ length: lodCount }, (_, i) => ({
    mlodRef: r.u32(`LOD ${i} ref`),
    flags: r.u32(`LOD ${i} flags`),
    lodId: r.u32(`LOD ${i} id`),
    minZ: r.f32(`LOD ${i} minZ`),
    maxZ: r.f32(`LOD ${i} maxZ`)
  }))
  return { tag: 'MODL', version, lodCount, bounds, opaque20, lods, trailingBytes: r.remaining }
}

// ---------------------------------------------------------------------------------------------------------------
// MLOD chunk (§5.4)
// ---------------------------------------------------------------------------------------------------------------

export interface MlodGeometryState {
  name: number
  startIndex: number
  minVertexIndex: number
  vertexCount: number
  primitiveCount: number
}

export interface MlodMesh {
  entrySize: number
  name: number
  material: number
  vertexFormat: number
  vertexBuffer: number
  indexBuffer: number
  primitiveType: number
  meshFlags: number
  streamOffset: number
  startVertex: number
  startIndex: number
  minVertexIndex: number
  vertexCount: number
  primitiveCount: number
  /** False for a minimal 48-byte entry: the fields below are then null or empty. */
  hasExtendedFields: boolean
  bounds: Bounds | null
  skinController: number | null
  jointReferences: number[]
  scaleOffset: number | null
  geometryStates: MlodGeometryState[]
  /** version > 0x201 */
  parentName: number | null
  mirrorPlane: [number, number, number, number] | null
  /** version > 0x203 */
  unknown1: number | null
  /** Entry bytes this decoder did not read. */
  extraBytes: Uint8Array
}

export interface DecodedMlod {
  tag: 'MLOD'
  version: number
  meshCount: number
  meshes: MlodMesh[]
  trailingBytes: number
}

const readMlodMesh = (entry: Uint8Array, version: number, i: number): MlodMesh => {
  const r = new Reader(entry, `MLOD mesh ${i}`)
  const name = r.u32('name')
  const material = r.u32('material')
  const vertexFormat = r.u32('vertexFormat')
  const vertexBuffer = r.u32('vertexBuffer')
  const indexBuffer = r.u32('indexBuffer')
  const prim = r.u32('primitiveType')
  const streamOffset = r.u32('streamOffset')
  const startVertex = r.i32('startVertex')
  const startIndex = r.i32('startIndex')
  const minVertexIndex = r.i32('minVertexIndex')
  const vertexCount = r.i32('vertexCount')
  const primitiveCount = r.i32('primitiveCount')
  const hasExtendedFields = r.remaining > 0
  let bounds: Bounds | null = null
  let skinController: number | null = null
  let jointReferences: number[] = []
  let scaleOffset: number | null = null
  let geometryStates: MlodGeometryState[] = []
  let parentName: number | null = null
  let mirrorPlane: [number, number, number, number] | null = null
  let unknown1: number | null = null
  if (hasExtendedFields) {
    bounds = readBounds(r, 'bounds')
    skinController = r.u32('skinController')
    const jointCount = r.count(r.i32('joint count'), 4, 'joint')
    jointReferences = Array.from({ length: jointCount }, () => r.u32('joint'))
    scaleOffset = r.u32('scaleOffset')
    const stateCount = r.count(r.i32('geometry state count'), 20, 'geometry state')
    geometryStates = Array.from({ length: stateCount }, () => ({
      name: r.u32('state name'),
      startIndex: r.i32('state startIndex'),
      minVertexIndex: r.i32('state minVertexIndex'),
      vertexCount: r.i32('state vertexCount'),
      primitiveCount: r.i32('state primitiveCount')
    }))
    if (version > 0x201) {
      parentName = r.u32('parentName')
      mirrorPlane = [r.f32('mirror a'), r.f32('mirror b'), r.f32('mirror c'), r.f32('mirror d')]
    }
    if (version > 0x203) unknown1 = r.u32('unknown1')
  }
  return {
    entrySize: entry.byteLength,
    name,
    material,
    vertexFormat,
    vertexBuffer,
    indexBuffer,
    primitiveType: prim & 0xff,
    meshFlags: prim >>> 8,
    streamOffset,
    startVertex,
    startIndex,
    minVertexIndex,
    vertexCount,
    primitiveCount,
    hasExtendedFields,
    bounds,
    skinController,
    jointReferences,
    scaleOffset,
    geometryStates,
    parentName,
    mirrorPlane,
    unknown1,
    extraBytes: r.take(r.remaining, 'extra').slice()
  }
}

export function decodeMlodChunk(data: Uint8Array): DecodedMlod {
  const r = new Reader(data, 'MLOD')
  r.expectTag('MLOD')
  const version = r.u32('version')
  const meshCount = r.count(r.i32('meshCount'), 52, 'mesh')
  const meshes: MlodMesh[] = []
  for (let i = 0; i < meshCount; i++) {
    const entrySize = r.u32(`mesh ${i} entrySize`)
    if (entrySize < 48) fail(`MLOD: mesh ${i} entrySize ${entrySize} is under 48`)
    meshes.push(readMlodMesh(r.take(entrySize, `mesh ${i} entry`), version, i))
  }
  return { tag: 'MLOD', version, meshCount, meshes, trailingBytes: r.remaining }
}

// ---------------------------------------------------------------------------------------------------------------
// VRTF chunk (§5.5)
// ---------------------------------------------------------------------------------------------------------------

export const VERTEX_USAGE = { Position: 0, Normal: 1, UV: 2, BlendIndex: 3, BlendWeight: 4, Tangent: 5, Colour: 6 } as const

/** Byte widths of the s4pi format enum, where the spec gives one. The Sims 4 numbering is unverified. */
export const VRTF_FORMAT_WIDTHS: Readonly<Record<number, number>> = {
  0: 4,
  1: 8,
  2: 12,
  3: 16,
  4: 4,
  5: 4,
  6: 4,
  7: 8,
  8: 4,
  10: 8,
  11: 4,
  12: 8,
  0xff: 8
}

export interface VrtfElement {
  usage: number
  usageIndex: number
  format: number
  offset: number
  /** Width measured from the gap to the next element's offset (the last one runs to the stride). */
  measuredWidth: number
  /** Width the s4pi enum gives this format code, or null when unknown. */
  formatWidth: number | null
}

export interface DecodedVrtf {
  tag: 'VRTF'
  version: number
  stride: number
  elementCount: number
  extendedFormat: number
  elements: VrtfElement[]
  trailingBytes: number
}

export function decodeVrtfChunk(data: Uint8Array): DecodedVrtf {
  const r = new Reader(data, 'VRTF')
  r.expectTag('VRTF')
  const version = r.u32('version')
  const stride = r.i32('stride')
  const elementCount = r.count(r.i32('elementCount'), 0, 'element')
  const extendedFormat = r.u32('extendedFormat')
  r.count(elementCount, 4, 'element')
  if (stride < 0) fail(`VRTF: stride ${stride} is negative`)
  const raw = Array.from({ length: elementCount }, (_, i) => ({
    usage: r.u8(`element ${i} usage`),
    usageIndex: r.u8(`element ${i} usageIndex`),
    format: r.u8(`element ${i} format`),
    offset: r.u8(`element ${i} offset`)
  }))
  const offsets = [...new Set(raw.map((e) => e.offset))].sort((a, b) => a - b)
  const elements = raw.map((e) => {
    const next = offsets.find((o) => o > e.offset)
    const measuredWidth = (next ?? stride) - e.offset
    if (measuredWidth < 0) fail(`VRTF: element at offset ${e.offset} lies past the ${stride}-byte stride`)
    return { ...e, measuredWidth, formatWidth: VRTF_FORMAT_WIDTHS[e.format] ?? null }
  })
  return { tag: 'VRTF', version, stride, elementCount, extendedFormat, elements, trailingBytes: r.remaining }
}

// ---------------------------------------------------------------------------------------------------------------
// VBUF chunk (§5.6)
// ---------------------------------------------------------------------------------------------------------------

export interface DecodedVbuf {
  tag: 'VBUF'
  version: number
  flags: number
  swizzleInfo: number
  payload: Uint8Array
}

export function decodeVbufChunk(data: Uint8Array): DecodedVbuf {
  const r = new Reader(data, 'VBUF')
  r.expectTag('VBUF')
  const version = r.u32('version')
  const flags = r.u32('flags')
  const swizzleInfo = r.u32('swizzleInfo')
  return { tag: 'VBUF', version, flags, swizzleInfo, payload: data.subarray(16) }
}

export type PositionEncoding = 'float3' | 'short4'
export type NormalEncoding = 'float3' | 'ubyte4'
export type UvEncoding = 'float2' | 'short2'

export interface DecodedVertices {
  vertexCount: number
  positions: Float32Array
  positionEncoding: PositionEncoding
  /**
   * Short4 positions only: the 4 raw i16 per vertex. `positions` divides x, y, z by the 4th (0 means 32767);
   * the scale rule is unverified, so the raw values stay available.
   */
  positionShorts: Int16Array | null
  /** Float3 normals, or for 4-byte normals the reading x=b0, y=b1, z=b2, b/255*2-1 (one of two conflicting readings). */
  normals: Float32Array | null
  normalEncoding: NormalEncoding | null
  /** 4-byte normals only: the other reading, x=b2, y=b1, z=b0, (b+1)/128-1 (0 gives -1). */
  normalsReversed: Float32Array | null
  /** 4-byte normals only: the raw 4 bytes per vertex. */
  normalBytes: Uint8Array | null
  uvs: Float32Array | null
  uvEncoding: UvEncoding | null
}

const pickElement = (vrtf: DecodedVrtf, usage: number): VrtfElement | null =>
  vrtf.elements.find((e) => e.usage === usage && (usage !== VERTEX_USAGE.UV || e.usageIndex === 0)) ?? null

export function decodeVbufVertices(
  vbuf: DecodedVbuf,
  vrtf: DecodedVrtf,
  streamOffset: number,
  vertexCount: number
): DecodedVertices {
  const stride = vrtf.stride
  if (vertexCount < 0) fail(`VBUF: vertexCount ${vertexCount} is negative`)
  if (stride <= 0 && vertexCount > 0) fail(`VBUF: stride ${stride} cannot hold vertices`)
  if (streamOffset < 0 || streamOffset + vertexCount * stride > vbuf.payload.byteLength) {
    fail(`VBUF: ${vertexCount} vertices × ${stride} at ${streamOffset} overrun the ${vbuf.payload.byteLength}-byte payload`)
  }
  const view = new DataView(vbuf.payload.buffer, vbuf.payload.byteOffset, vbuf.payload.byteLength)
  const pos = pickElement(vrtf, VERTEX_USAGE.Position) ?? fail('VBUF: vertex format has no position element')
  const nrm = pickElement(vrtf, VERTEX_USAGE.Normal)
  const uv = pickElement(vrtf, VERTEX_USAGE.UV)

  const positions = new Float32Array(vertexCount * 3)
  let positionEncoding: PositionEncoding
  if (pos.measuredWidth === 12) positionEncoding = 'float3'
  else if (pos.measuredWidth === 8) positionEncoding = 'short4'
  else return fail(`VBUF: position element width ${pos.measuredWidth} is not 12 or 8`)

  let normalEncoding: NormalEncoding | null = null
  if (nrm !== null) {
    if (nrm.measuredWidth === 12) normalEncoding = 'float3'
    else if (nrm.measuredWidth === 4) normalEncoding = 'ubyte4'
    else fail(`VBUF: normal element width ${nrm.measuredWidth} is not 12 or 4`)
  }
  const normals = normalEncoding === null ? null : new Float32Array(vertexCount * 3)
  const normalsReversed = normalEncoding === 'ubyte4' ? new Float32Array(vertexCount * 3) : null
  const normalBytes = normalEncoding === 'ubyte4' ? new Uint8Array(vertexCount * 4) : null

  let uvEncoding: UvEncoding | null = null
  if (uv !== null) {
    if (uv.measuredWidth === 8) uvEncoding = 'float2'
    else if (uv.measuredWidth === 4) uvEncoding = 'short2'
    else fail(`VBUF: UV element width ${uv.measuredWidth} is not 8 or 4`)
  }
  const uvs = uvEncoding === null ? null : new Float32Array(vertexCount * 2)
  const positionShorts = positionEncoding === 'short4' ? new Int16Array(vertexCount * 4) : null

  for (let v = 0; v < vertexCount; v++) {
    const base = streamOffset + v * stride
    let o = base + pos.offset
    if (positionEncoding === 'float3') {
      for (let k = 0; k < 3; k++) positions[v * 3 + k] = view.getFloat32(o + 4 * k, true)
    } else {
      if (positionShorts !== null) for (let k = 0; k < 4; k++) positionShorts[v * 4 + k] = view.getInt16(o + 2 * k, true)
      const w = view.getInt16(o + 6, true)
      const scale = w === 0 ? 32767 : w
      for (let k = 0; k < 3; k++) positions[v * 3 + k] = view.getInt16(o + 2 * k, true) / scale
    }
    if (nrm !== null && normals !== null) {
      o = base + nrm.offset
      if (normalEncoding === 'float3') {
        for (let k = 0; k < 3; k++) normals[v * 3 + k] = view.getFloat32(o + 4 * k, true)
      } else if (normalsReversed !== null && normalBytes !== null) {
        for (let k = 0; k < 4; k++) normalBytes[v * 4 + k] = view.getUint8(o + k)
        for (let k = 0; k < 3; k++) {
          normals[v * 3 + k] = (view.getUint8(o + k) / 255) * 2 - 1
          const b = view.getUint8(o + 2 - k)
          normalsReversed[v * 3 + k] = b === 0 ? -1 : (b + 1) / 128 - 1
        }
      }
    }
    if (uv !== null && uvs !== null) {
      o = base + uv.offset
      if (uvEncoding === 'float2') {
        uvs[v * 2] = view.getFloat32(o, true)
        uvs[v * 2 + 1] = view.getFloat32(o + 4, true)
      } else {
        uvs[v * 2] = view.getInt16(o, true) / 32767
        uvs[v * 2 + 1] = view.getInt16(o + 2, true) / 32767
      }
    }
  }
  return { vertexCount, positions, positionEncoding, positionShorts, normals, normalEncoding, normalsReversed, normalBytes, uvs, uvEncoding }
}

// ---------------------------------------------------------------------------------------------------------------
// IBUF chunk (§5.7)
// ---------------------------------------------------------------------------------------------------------------

export const IBUF_FLAG_DIFFERENCED = 0x1
export const IBUF_FLAG_32BIT = 0x2
export const IBUF_FLAG_DISPLAY_LIST = 0x4

export interface DecodedIbuf {
  tag: 'IBUF'
  version: number
  flags: number
  displayListUsage: number
  differenced: boolean
  is32Bit: boolean
  /** Every index in the buffer, decoded as one chain. */
  indices: Uint32Array
}

export function decodeIbufChunk(data: Uint8Array): DecodedIbuf {
  const r = new Reader(data, 'IBUF')
  r.expectTag('IBUF')
  const version = r.u32('version')
  const flags = r.u32('flags')
  const displayListUsage = r.u32('displayListUsage')
  const differenced = (flags & IBUF_FLAG_DIFFERENCED) !== 0
  const is32Bit = (flags & IBUF_FLAG_32BIT) !== 0
  const width = is32Bit ? 4 : 2
  if (r.remaining % width !== 0) fail(`IBUF: ${r.remaining} index bytes is not a multiple of ${width}`)
  const count = r.remaining / width
  const indices = new Uint32Array(count)
  let previous = 0
  for (let i = 0; i < count; i++) {
    if (is32Bit) {
      if (differenced) previous = (previous + r.i32('index')) >>> 0
      else previous = r.u32('index')
    } else if (differenced) {
      previous = (previous + r.i16('index')) & 0xffff
    } else {
      previous = r.u16('index')
    }
    indices[i] = previous
  }
  return { tag: 'IBUF', version, flags, displayListUsage, differenced, is32Bit, indices }
}

// ---------------------------------------------------------------------------------------------------------------
// MATD chunk (§5.8)
// ---------------------------------------------------------------------------------------------------------------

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

const MATD_PARAM_NAME_BY_HASH = new Map<number, string>(
  Object.entries(MATD_PARAM_HASHES).map(([name, h]) => [h, name])
)

export const MATD_DATA_TYPE = { Float: 1, Int: 2, Texture: 4 } as const

export type MatdValue =
  | { kind: 'float'; values: number[] }
  | { kind: 'int'; values: number[] }
  /** Count 4 is the key; count 5 adds one more word (normally 0). */
  | { kind: 'texture'; key: ResourceKey; extra: number | null }
  | { kind: 'raw'; words: number[] }

export interface MatdParameter {
  fieldHash: number
  name: string | null
  /** The stored data type word; the kind is chosen from its low 16 bits. */
  dataType: number
  count: number
  valueOffset: number
  value: MatdValue
}

export interface DecodedMatd {
  tag: 'MATD'
  version: number
  materialNameHash: number
  shaderHash: number
  length: number
  isVideoSurface: number | null
  isPaintingSurface: number | null
  blockTag: 'MTRL' | 'MTNF'
  unknown1: number
  /** MTRL only. */
  unknown2: number | null
  unknown3: number | null
  /** MTNF only. */
  dataLength: number | null
  parameters: MatdParameter[]
  diffuseMap: ResourceKey | null
  normalMap: ResourceKey | null
  specularMap: ResourceKey | null
}

const readMatdValue = (block: Reader, dataType: number, count: number): MatdValue => {
  const kind = dataType & 0xffff
  if (kind === MATD_DATA_TYPE.Texture && (count === 4 || count === 5)) {
    const key = readItgKey(block, 'texture key')
    return { kind: 'texture', key, extra: count === 5 ? block.u32('texture extra') : null }
  }
  if (kind === MATD_DATA_TYPE.Float) {
    return { kind: 'float', values: Array.from({ length: count }, () => block.f32('float value')) }
  }
  if (kind === MATD_DATA_TYPE.Int) {
    return { kind: 'int', values: Array.from({ length: count }, () => block.i32('int value')) }
  }
  return { kind: 'raw', words: Array.from({ length: count }, () => block.u32('raw value')) }
}

export function decodeMatdChunk(data: Uint8Array): DecodedMatd {
  const r = new Reader(data, 'MATD')
  r.expectTag('MATD')
  const version = r.u32('version')
  const materialNameHash = r.u32('materialNameHash')
  const shaderHash = r.u32('shaderHash')
  const length = r.u32('length')
  let isVideoSurface: number | null = null
  let isPaintingSurface: number | null = null
  if (version >= 0x103) {
    isVideoSurface = r.i32('isVideoSurface')
    isPaintingSurface = r.i32('isPaintingSurface')
  }
  const block = new Reader(r.take(length, 'parameter block'), 'MATD parameter block')
  const tagText = block.tag('block tag')
  if (tagText !== 'MTRL' && tagText !== 'MTNF') return fail(`MATD: parameter block tag "${printable(tagText)}" is not MTRL or MTNF`)
  const blockTag: 'MTRL' | 'MTNF' = tagText
  const unknown1 = block.u32('unknown1')
  let unknown2: number | null = null
  let unknown3: number | null = null
  let dataLength: number | null = null
  if (blockTag === 'MTRL') {
    unknown2 = block.u16('unknown2')
    unknown3 = block.u16('unknown3')
  } else {
    dataLength = block.u32('dataLength')
  }
  const paramCount = block.count(block.u32('paramCount'), 16, 'parameter')
  const headers = Array.from({ length: paramCount }, (_, i) => ({
    fieldHash: block.u32(`parameter ${i} hash`),
    dataType: block.u32(`parameter ${i} type`),
    count: block.u32(`parameter ${i} count`),
    valueOffset: block.u32(`parameter ${i} offset`)
  }))
  const parameters: MatdParameter[] = headers.map((h) => {
    block.seek(h.valueOffset, `parameter ${hex(h.fieldHash)} value`)
    block.need(h.count * 4, `parameter ${hex(h.fieldHash)} value`)
    return { ...h, name: MATD_PARAM_NAME_BY_HASH.get(h.fieldHash) ?? null, value: readMatdValue(block, h.dataType, h.count) }
  })
  const texture = (hash: number): ResourceKey | null => {
    const p = parameters.find((x) => x.fieldHash === hash)
    return p !== undefined && p.value.kind === 'texture' ? p.value.key : null
  }
  return {
    tag: 'MATD',
    version,
    materialNameHash,
    shaderHash,
    length,
    isVideoSurface,
    isPaintingSurface,
    blockTag,
    unknown1,
    unknown2,
    unknown3,
    dataLength,
    parameters,
    diffuseMap: texture(MATD_PARAM_HASHES.DiffuseMap),
    normalMap: texture(MATD_PARAM_HASHES.NormalMap),
    specularMap: texture(MATD_PARAM_HASHES.SpecularMap)
  }
}

// ---------------------------------------------------------------------------------------------------------------
// MTST chunk (§5.9)
// ---------------------------------------------------------------------------------------------------------------

export interface MtstEntry {
  material: number
  state: number
  materialVariant: number | null
}

export interface DecodedMtst {
  tag: 'MTST'
  version: number
  nameHash: number
  defaultMaterial: number
  entries: MtstEntry[]
  trailingBytes: number
}

export function decodeMtstChunk(data: Uint8Array): DecodedMtst {
  const r = new Reader(data, 'MTST')
  r.expectTag('MTST')
  const version = r.u32('version')
  const nameHash = r.u32('nameHash')
  const defaultMaterial = r.u32('defaultMaterial')
  const wide = version >= 0x300
  const count = r.count(r.i32('entryCount'), wide ? 12 : 8, 'entry')
  const entries = Array.from({ length: count }, (_, i) => ({
    material: r.u32(`entry ${i} material`),
    state: r.u32(`entry ${i} state`),
    materialVariant: wide ? r.u32(`entry ${i} materialVariant`) : null
  }))
  return { tag: 'MTST', version, nameHash, defaultMaterial, entries, trailingBytes: r.remaining }
}

// ---------------------------------------------------------------------------------------------------------------
// DST images (§6)
// ---------------------------------------------------------------------------------------------------------------

export type DdsFourCC = 'DST1' | 'DST5' | 'DXT1' | 'DXT5'

export interface DdsHeader {
  dwSize: number
  dwFlags: number
  dwHeight: number
  dwWidth: number
  dwPitchOrLinearSize: number
  dwDepth: number
  dwMipMapCount: number
  pixelFormatSize: number
  pixelFormatFlags: number
  fourCC: DdsFourCC
  dwCaps: number
}

export interface DecodedMip {
  level: number
  width: number
  height: number
  rgba: Uint8Array
}

export interface DecodedDst {
  header: DdsHeader
  shuffled: boolean
  /** 8 for BC1, 16 for BC3. */
  blockSize: number
  /** Total blocks over every mip level. */
  blockCount: number
  /** The plain (un-shuffled) block stream, every mip largest first. */
  blocks: Uint8Array
  mips: DecodedMip[]
  trailingBytes: number
}

const DDS_HEADER_SIZE = 128

export function dstBlockCount(width: number, height: number, levels: number): number {
  let n = 0
  for (let l = 0; l < levels; l++) {
    n += Math.ceil(Math.max(1, width >> l) / 4) * Math.ceil(Math.max(1, height >> l) / 4)
  }
  return n
}

/** DST1 planes: 4n endpoint bytes, then 4n index bytes. Returns n plain 8-byte BC1 blocks. */
export function unshuffleDst1(body: Uint8Array, blockCount: number): Uint8Array {
  const n = blockCount
  if (body.byteLength < 8 * n) fail(`DST1: body ${body.byteLength} bytes is short of ${8 * n}`)
  const out = new Uint8Array(8 * n)
  for (let i = 0; i < n; i++) {
    out.set(body.subarray(4 * i, 4 * i + 4), 8 * i)
    out.set(body.subarray(4 * n + 4 * i, 4 * n + 4 * i + 4), 8 * i + 4)
  }
  return out
}

/**
 * DST5 planes: 2n alpha endpoints, 4n colour endpoints, 6n alpha indices, 4n colour indices.
 * Returns n plain 16-byte BC3 blocks.
 */
export function unshuffleDst5(body: Uint8Array, blockCount: number): Uint8Array {
  const n = blockCount
  if (body.byteLength < 16 * n) fail(`DST5: body ${body.byteLength} bytes is short of ${16 * n}`)
  const out = new Uint8Array(16 * n)
  for (let i = 0; i < n; i++) {
    const o = 16 * i
    out.set(body.subarray(2 * i, 2 * i + 2), o)
    out.set(body.subarray(6 * n + 6 * i, 6 * n + 6 * i + 6), o + 2)
    out.set(body.subarray(2 * n + 4 * i, 2 * n + 4 * i + 4), o + 8)
    out.set(body.subarray(12 * n + 4 * i, 12 * n + 4 * i + 4), o + 12)
  }
  return out
}

const expand565 = (c: number): [number, number, number] => [
  Math.round((((c >>> 11) & 0x1f) * 255) / 31),
  Math.round((((c >>> 5) & 0x3f) * 255) / 63),
  Math.round(((c & 0x1f) * 255) / 31)
]

/**
 * Decodes one 8-byte BC1 block into 16 RGBA texels (64 bytes, texel s = 4·row + column).
 * `fourColorOnly` forces the opaque 4-colour palette (the colour half of a BC3 block).
 */
export function decodeBc1Block(bytes: Uint8Array, offset = 0, fourColorOnly = false): Uint8Array {
  if (offset < 0 || offset + 8 > bytes.byteLength) fail(`BC1: block at ${offset} is outside ${bytes.byteLength} bytes`)
  const v = new DataView(bytes.buffer, bytes.byteOffset + offset, 8)
  const c0 = v.getUint16(0, true)
  const c1 = v.getUint16(2, true)
  const indices = v.getUint32(4, true)
  const a = expand565(c0)
  const b = expand565(c1)
  const palette: [number, number, number, number][] = [
    [a[0], a[1], a[2], 255],
    [b[0], b[1], b[2], 255]
  ]
  if (fourColorOnly || c0 > c1) {
    palette.push(
      [0, 1, 2].map((k) => Math.round((2 * (a[k] ?? 0) + (b[k] ?? 0)) / 3)).concat(255) as [number, number, number, number],
      [0, 1, 2].map((k) => Math.round(((a[k] ?? 0) + 2 * (b[k] ?? 0)) / 3)).concat(255) as [number, number, number, number]
    )
  } else {
    palette.push(
      [0, 1, 2].map((k) => Math.round(((a[k] ?? 0) + (b[k] ?? 0)) / 2)).concat(255) as [number, number, number, number],
      [0, 0, 0, 0]
    )
  }
  const out = new Uint8Array(64)
  for (let s = 0; s < 16; s++) {
    const p = palette[(indices >>> (2 * s)) & 0x3] ?? fail('BC1: palette index out of range')
    out.set(p, 4 * s)
  }
  return out
}

/** Decodes one 16-byte BC3 block (alpha block, then a 4-colour-only BC1 block) into 16 RGBA texels. */
export function decodeBc3Block(bytes: Uint8Array, offset = 0): Uint8Array {
  if (offset < 0 || offset + 16 > bytes.byteLength) fail(`BC3: block at ${offset} is outside ${bytes.byteLength} bytes`)
  const at = (i: number): number => bytes[offset + i] ?? 0
  const a0 = at(0)
  const a1 = at(1)
  const alphas = [a0, a1]
  if (a0 > a1) {
    for (let i = 1; i <= 6; i++) alphas.push(Math.round(((7 - i) * a0 + i * a1) / 7))
  } else {
    for (let i = 1; i <= 4; i++) alphas.push(Math.round(((5 - i) * a0 + i * a1) / 5))
    alphas.push(0, 255)
  }
  // The 48-bit index field, split into two 24-bit halves (texels 0–7 and 8–15).
  const lo = at(2) | (at(3) << 8) | (at(4) << 16)
  const hi = at(5) | (at(6) << 8) | (at(7) << 16)
  const out = decodeBc1Block(bytes, offset + 8, true)
  for (let s = 0; s < 16; s++) {
    const idx = s < 8 ? (lo >>> (3 * s)) & 0x7 : (hi >>> (3 * (s - 8))) & 0x7
    out[4 * s + 3] = alphas[idx] ?? 0
  }
  return out
}

export function decodeDst(bytes: Uint8Array): DecodedDst {
  const r = new Reader(bytes, 'DST')
  r.need(DDS_HEADER_SIZE, 'DDS header')
  if (r.tag('magic') !== 'DDS ') fail('DST: missing "DDS " magic')
  const u32 = (o: number): number => r.view.getUint32(o, true)
  const dwSize = u32(4)
  if (dwSize !== 124) fail(`DST: header size ${dwSize} is not 124`)
  const pixelFormatSize = u32(76)
  if (pixelFormatSize !== 32) fail(`DST: pixel format size ${pixelFormatSize} is not 32`)
  const fourCCText = ascii(bytes.subarray(84, 88))
  if (fourCCText !== 'DST1' && fourCCText !== 'DST5' && fourCCText !== 'DXT1' && fourCCText !== 'DXT5') {
    return fail(`DST: FourCC "${printable(fourCCText)}" is not DST1, DST5, DXT1 or DXT5`)
  }
  const fourCC: DdsFourCC = fourCCText
  const header: DdsHeader = {
    dwSize,
    dwFlags: u32(8),
    dwHeight: u32(12),
    dwWidth: u32(16),
    dwPitchOrLinearSize: u32(20),
    dwDepth: u32(24),
    dwMipMapCount: u32(28),
    pixelFormatSize,
    pixelFormatFlags: u32(80),
    fourCC,
    dwCaps: u32(108)
  }
  const { dwWidth: width, dwHeight: height } = header
  if (width === 0 || height === 0 || width > 0x1000 || height > 0x1000) fail(`DST: size ${width}×${height} is not valid`)
  if (header.dwMipMapCount > 16) fail(`DST: ${header.dwMipMapCount} mip levels is over 16`)
  const levels = Math.max(1, header.dwMipMapCount)
  const blockCount = dstBlockCount(width, height, levels)
  const shuffled = fourCC === 'DST1' || fourCC === 'DST5'
  const bc3 = fourCC === 'DST5' || fourCC === 'DXT5'
  const blockSize = bc3 ? 16 : 8
  const body = bytes.subarray(DDS_HEADER_SIZE)
  if (body.byteLength < blockCount * blockSize) {
    fail(`DST: block data ${body.byteLength} bytes is short of ${blockCount * blockSize} for ${levels} mip levels`)
  }
  const blocks = shuffled
    ? bc3
      ? unshuffleDst5(body, blockCount)
      : unshuffleDst1(body, blockCount)
    : body.slice(0, blockCount * blockSize)

  const mips: DecodedMip[] = []
  let blockIndex = 0
  for (let level = 0; level < levels; level++) {
    const w = Math.max(1, width >> level)
    const h = Math.max(1, height >> level)
    const bw = Math.ceil(w / 4)
    const bh = Math.ceil(h / 4)
    const rgba = new Uint8Array(w * h * 4)
    for (let by = 0; by < bh; by++) {
      for (let bx = 0; bx < bw; bx++) {
        const texels = bc3 ? decodeBc3Block(blocks, blockIndex * 16) : decodeBc1Block(blocks, blockIndex * 8)
        blockIndex++
        for (let ty = 0; ty < 4; ty++) {
          const y = by * 4 + ty
          if (y >= h) break
          for (let tx = 0; tx < 4; tx++) {
            const x = bx * 4 + tx
            if (x >= w) break
            rgba.set(texels.subarray((ty * 4 + tx) * 4, (ty * 4 + tx) * 4 + 4), (y * w + x) * 4)
          }
        }
      }
    }
    mips.push({ level, width: w, height: h, rgba })
  }
  return { header, shuffled, blockSize, blockCount, blocks, mips, trailingBytes: body.byteLength - blockCount * blockSize }
}

// ---------------------------------------------------------------------------------------------------------------
// High-level package decoder
// ---------------------------------------------------------------------------------------------------------------

export interface DecodedMeshMaterial {
  /** Where the mesh's material ref landed. */
  via: 'MATD' | 'MTST'
  matdChunkIndex: number
  shaderHash: number
  materialNameHash: number
  diffuseMap: ResourceKey | null
  normalMap: ResourceKey | null
  specularMap: ResourceKey | null
  matd: DecodedMatd
  mtst: DecodedMtst | null
  /** The MTST entry followed when the MTST's default ref is 0 (as on every EA object), else null. */
  mtstEntry: number | null
}

/** The MATD a mesh's scaleOffset ref lands on (position and UV scale and offset). */
export interface DecodedScaleOffset {
  matdChunkIndex: number
  matd: DecodedMatd
}

export interface ResolvedMesh {
  meshIndex: number
  name: number
  primitiveType: number
  meshFlags: number
  vertexCount: number
  primitiveCount: number
  streamOffset: number
  startIndex: number
  bounds: Bounds | null
  positions: Float32Array | null
  normals: Float32Array | null
  uvs: Float32Array | null
  vertices: DecodedVertices | null
  /** This mesh's slice of the IBUF's decoded chain. */
  indices: Uint32Array | null
  material: DecodedMeshMaterial | null
  /** Null when the mesh has no scaleOffset ref (0) or it could not be read. */
  scaleOffset: DecodedScaleOffset | null
  /** Which chunk-ref reading landed on the right tag, per ref. */
  refRules: Partial<
    Record<'material' | 'vertexFormat' | 'vertexBuffer' | 'indexBuffer' | 'mtstDefault' | 'scaleOffset', ChunkRefRule>
  >
  vrtf: DecodedVrtf | null
  /** What could not be resolved. A mesh with problems is still returned. */
  problems: string[]
}

export interface ResolvedMlod {
  chunkIndex: number
  mlod: DecodedMlod
  meshes: ResolvedMesh[]
}

/**
 * The MATD an MTST with a 0 default ref stands for. EA gives every color exactly one state-0 entry (swatch.ts measured
 * this over every object MLOD), so the first state-0 entry wins, then the first "Default" state entry, then the first
 * entry. Refs are read the s4pi way, as the game does.
 */
function mtstDefaultEntry(rcol: DecodedRcol, mtst: DecodedMtst, mtstChunkIndex: number): { index: number; chunk: RcolChunk } | null {
  const rank = (state: number): number => (state === 0 ? 0 : state === MTST_DEFAULT_STATE ? 1 : 2)
  const order = mtst.entries.map((_, i) => i).sort((a, b) => rank(mtst.entries[a]!.state) - rank(mtst.entries[b]!.state))
  for (const index of order) {
    const hit = findRefChunk(rcol, mtst.entries[index]!.material, mtstChunkIndex, ['MATD'])
    if (hit !== null && hit.rule !== 'relative') return { index, chunk: hit.chunk }
  }
  return null
}

/** MTST "Default" state hash (§5.9). */
const MTST_DEFAULT_STATE = 0x2ea8fb98

const errorText = (e: unknown): string => (e instanceof Error ? e.message : String(e))

const hasFloatParam = (matd: DecodedMatd, hash: number): boolean =>
  matd.parameters.some((p) => p.fieldHash === hash && p.value.kind === 'float')

/** A MATD's stored parameter value bytes, which every live 1.129 MTRL block writes as unknown2. */
export const matdValueBytes = (matd: DecodedMatd): number => matd.parameters.reduce((sum, p) => sum + p.count * 4, 0)

const PHONG_SHADER_HASH = 0xb9105a6d

/** What a live 1.130 material MATD has that this one lacks: UVScales, Phong shader constants, and (MTRL) unknown2 = value byte count. */
export function materialMatdLiveProblems(matd: DecodedMatd): string[] {
  const problems: string[] = []
  if (!hasFloatParam(matd, MATD_PARAM_HASHES.UVScales)) problems.push('material MATD has no UVScales (draws one flat color)')
  if (matd.shaderHash === PHONG_SHADER_HASH) {
    if (!hasFloatParam(matd, MATD_PARAM_HASHES.Diffuse)) problems.push('Phong MATD has no Diffuse color')
    if (!hasFloatParam(matd, MATD_PARAM_HASHES.Specular)) problems.push('Phong MATD has no Specular color')
    if (!hasFloatParam(matd, MATD_PARAM_HASHES.Shininess)) problems.push('Phong MATD has no Shininess')
  }
  if (matd.blockTag === 'MTRL' && matd.unknown2 !== matdValueBytes(matd)) {
    problems.push(`material MATD unknown2 ${matd.unknown2} is not its value byte count ${matdValueBytes(matd)}`)
  }
  return problems
}

/**
 * What the live Sims 4 1.129 game needs on an object mesh that this one lacks (measured over 12,446 live MLODs): a
 * scaleOffset ref to a MATD with PosScale and UVScale (without it the mesh draws invisible), and a material MATD that
 * passes materialMatdLiveProblems. Empty when the mesh has all of it.
 */
export function liveRenderProblems(mesh: ResolvedMesh): string[] {
  const problems: string[] = []
  if (mesh.scaleOffset === null) {
    problems.push('mesh has no scaleOffset MATD (draws invisible)')
  } else {
    for (const [name, hash] of [['PosScale', MATD_PARAM_HASHES.PosScale], ['UVScale', MATD_PARAM_HASHES.UVScale]] as const) {
      if (!hasFloatParam(mesh.scaleOffset.matd, hash)) problems.push(`scaleOffset MATD has no ${name}`)
    }
  }
  if (mesh.material === null) problems.push('mesh has no material MATD')
  else problems.push(...materialMatdLiveProblems(mesh.material.matd))
  return problems
}

/** Decodes the MLOD chunk at `mlodChunkIndex` and follows each mesh's refs to its VRTF, VBUF, IBUF and material. */
export function resolveMlod(rcol: DecodedRcol, mlodChunkIndex: number): ResolvedMlod {
  const holder = rcol.chunks[mlodChunkIndex] ?? fail(`MLOD: chunk ${mlodChunkIndex} does not exist`)
  const mlod = decodeMlodChunk(holder.data)
  const meshes = mlod.meshes.map((m, meshIndex): ResolvedMesh => {
    const problems: string[] = []
    const refRules: ResolvedMesh['refRules'] = {}
    const follow = (
      field: keyof ResolvedMesh['refRules'],
      raw: number,
      holderIndex: number,
      tags: readonly string[]
    ): RcolChunk | null => {
      if (raw === 0) return null
      const hit = findRefChunk(rcol, raw, holderIndex, tags)
      if (hit === null) {
        problems.push(`${field} ref ${hex(raw)} does not land on a ${tags.join(' or ')} chunk`)
        return null
      }
      refRules[field] = hit.rule
      if (hit.rule === 'ambiguous') {
        problems.push(
          `${field} ref ${hex(raw)} is ambiguous: s4pi reading gives chunk ${hit.chunk.index}, relative gives chunk ${hit.alternateIndex} (using ${hit.chunk.index})`
        )
      }
      return hit.chunk
    }
    const attempt = <T>(what: string, run: () => T): T | null => {
      try {
        return run()
      } catch (e) {
        problems.push(`${what}: ${errorText(e)}`)
        return null
      }
    }
    const vrtfChunk = follow('vertexFormat', m.vertexFormat, mlodChunkIndex, ['VRTF'])
    const vbufChunk = follow('vertexBuffer', m.vertexBuffer, mlodChunkIndex, ['VBUF'])
    const ibufChunk = follow('indexBuffer', m.indexBuffer, mlodChunkIndex, ['IBUF'])
    const vrtf = vrtfChunk === null ? null : attempt('VRTF', () => decodeVrtfChunk(vrtfChunk.data))
    const vbuf = vbufChunk === null ? null : attempt('VBUF', () => decodeVbufChunk(vbufChunk.data))
    const vertices =
      vrtf !== null && vbuf !== null
        ? attempt('vertices', () => decodeVbufVertices(vbuf, vrtf, m.streamOffset, m.vertexCount))
        : null
    const ibuf = ibufChunk === null ? null : attempt('IBUF', () => decodeIbufChunk(ibufChunk.data))
    let indices: Uint32Array | null = null
    if (ibuf !== null) {
      const count = m.primitiveType === 3 ? 3 * m.primitiveCount : ibuf.indices.length - m.startIndex
      if (m.startIndex < 0 || count < 0 || m.startIndex + count > ibuf.indices.length) {
        problems.push(`indices ${m.startIndex}+${count} overrun the ${ibuf.indices.length}-index buffer`)
      } else {
        indices = ibuf.indices.slice(m.startIndex, m.startIndex + count)
      }
    }
    let material: DecodedMeshMaterial | null = null
    const matChunk = follow('material', m.material, mlodChunkIndex, ['MATD', 'MTST'])
    if (matChunk !== null) {
      material = attempt('material', () => {
        let mtst: DecodedMtst | null = null
        let matdChunk: RcolChunk | null = matChunk
        let mtstEntry: number | null = null
        if (matChunk.tag === 'MTST') {
          mtst = decodeMtstChunk(matChunk.data)
          if (mtst.defaultMaterial !== 0) {
            matdChunk = follow('mtstDefault', mtst.defaultMaterial, matChunk.index, ['MATD'])
          } else {
            const entry = mtstDefaultEntry(rcol, mtst, matChunk.index)
            if (entry === null) {
              problems.push(`material MTST has a 0 default and no entry lands on a MATD`)
              matdChunk = null
            } else {
              mtstEntry = entry.index
              matdChunk = entry.chunk
            }
          }
        }
        if (matdChunk === null) return null
        const matd = decodeMatdChunk(matdChunk.data)
        return {
          via: mtst === null ? 'MATD' : 'MTST',
          matdChunkIndex: matdChunk.index,
          shaderHash: matd.shaderHash,
          materialNameHash: matd.materialNameHash,
          diffuseMap: matd.diffuseMap,
          normalMap: matd.normalMap,
          specularMap: matd.specularMap,
          matd,
          mtst,
          mtstEntry
        }
      })
    }
    let scaleOffset: DecodedScaleOffset | null = null
    const scaleOffsetChunk = follow('scaleOffset', m.scaleOffset ?? 0, mlodChunkIndex, ['MATD'])
    if (scaleOffsetChunk !== null) {
      scaleOffset = attempt('scaleOffset', () => ({
        matdChunkIndex: scaleOffsetChunk.index,
        matd: decodeMatdChunk(scaleOffsetChunk.data)
      }))
    }
    return {
      meshIndex,
      name: m.name,
      primitiveType: m.primitiveType,
      meshFlags: m.meshFlags,
      vertexCount: m.vertexCount,
      primitiveCount: m.primitiveCount,
      streamOffset: m.streamOffset,
      startIndex: m.startIndex,
      bounds: m.bounds,
      positions: vertices?.positions ?? null,
      normals: vertices?.normals ?? null,
      uvs: vertices?.uvs ?? null,
      vertices,
      indices,
      material,
      scaleOffset,
      refRules,
      vrtf,
      problems
    }
  })
  return { chunkIndex: mlodChunkIndex, mlod, meshes }
}

export type ModlLodTarget =
  | {
      kind: 'internal'
      chunkIndex: number
      rule: ChunkRefRule
      /** For an ambiguous ref, the chunk the relative reading gives. */
      alternateChunkIndex: number | null
      mlod: ResolvedMlod | null
      mlodError: string | null
    }
  | { kind: 'external'; key: ResourceKey; entryIndex: number | null }
  | { kind: 'none' }
  | { kind: 'unresolved'; reason: string }

export interface ResolvedModl {
  rcol: DecodedRcol
  chunkIndex: number
  modl: DecodedModl
  lods: { lod: ModlLod; target: ModlLodTarget }[]
}

const resolveModl = (rcol: DecodedRcol, entries: readonly DecodedDbpfEntry[]): ResolvedModl => {
  const holder = rcol.chunks.find((c) => c.tag === 'MODL') ?? fail('MODL: resource has no MODL chunk')
  const modl = decodeModlChunk(holder.data)
  const lods = modl.lods.map((lod) => {
    const ref = resolveChunkRef(lod.mlodRef, holder.index, rcol.publicChunks)
    let target: ModlLodTarget
    if (ref.kind === 'none') {
      target = { kind: 'none' }
    } else if (ref.kind === 'delayed') {
      const key = rcol.externalKeys[ref.externalKeyIndex ?? -1]
      if (key === undefined) {
        target = { kind: 'unresolved', reason: `external key ${ref.externalKeyIndex} does not exist` }
      } else {
        const i = entries.findIndex((e) => sameKey(e, key))
        target = { kind: 'external', key, entryIndex: i < 0 ? null : i }
      }
    } else {
      const hit = findRefChunk(rcol, lod.mlodRef, holder.index, ['MLOD'])
      if (hit === null) {
        target = { kind: 'unresolved', reason: `ref ${hex(lod.mlodRef)} does not land on an MLOD chunk` }
      } else {
        let mlod: ResolvedMlod | null = null
        let mlodError: string | null = null
        try {
          mlod = resolveMlod(rcol, hit.chunk.index)
        } catch (e) {
          mlodError = errorText(e)
        }
        target = {
          kind: 'internal',
          chunkIndex: hit.chunk.index,
          rule: hit.rule,
          alternateChunkIndex: hit.alternateIndex,
          mlod,
          mlodError
        }
      }
    }
    return { lod, target }
  })
  return { rcol, chunkIndex: holder.index, modl, lods }
}

// ---------------------------------------------------------------------------------------------------------------
// LITE lamp light (docs/research/v070-spikes.md §1.4 D): a one-chunk RCOL; the chunk is 'LITE', u32 version, u32 size
// word (4 + 128 per light + 14 per occluder record), u8 light count, u8 record count, u16 (14 per record), then one
// 128-byte block per light and one 56-byte block per record. Only version 8 (the live 1.128 game) is read.
// ---------------------------------------------------------------------------------------------------------------

const LITE_READ_VERSION = 8
const LITE_RCOL_VERSION = 3
const LITE_LIGHT_SIZE = 128
const LITE_RECORD_SIZE = 56

export interface DecodedLiteLight {
  type: number
  position: [number, number, number]
  color: [number, number, number]
  intensity: number
  falloff: [number, number, number]
  mode: number
  tint: [number, number, number, number]
  shape: [number, number, number, number, number, number, number, number, number, number]
  flags: number
}

export interface DecodedLite {
  rcol: DecodedRcol
  version: number
  lights: DecodedLiteLight[]
  recordCount: number
}

/** Decodes a LITE resource and checks its one chunk is keyed by `key`, the resource's own key. Throws on any mismatch. */
export function decodeLite(bytes: Uint8Array, key: ResourceKey): DecodedLite {
  const rcol = decodeRcol(bytes)
  if (rcol.version !== LITE_RCOL_VERSION || rcol.unused !== 0) fail(`LITE: RCOL version ${rcol.version} is not ${LITE_RCOL_VERSION}`)
  if (rcol.chunks.length !== 1 || rcol.publicChunks !== 1 || rcol.externalKeys.length !== 0) {
    fail(`LITE: RCOL must hold exactly one public chunk and no external keys (has ${rcol.chunks.length} chunks)`)
  }
  if (rcol.singleChunkMatchesS4pi !== true) fail('LITE: the chunk does not start at 0x2C and run to the end of the resource')
  const chunk = rcol.chunks[0] ?? fail('LITE: missing chunk')
  if (!sameKey(chunk.key, key)) fail('LITE: chunk key does not match the resource key')
  if (chunk.tag !== 'LITE') fail(`LITE: chunk tag is '${printable(chunk.tag)}', not 'LITE'`)
  const r = new Reader(chunk.data, 'LITE')
  r.take(4, 'tag')
  const version = r.u32('version')
  if (version !== LITE_READ_VERSION) fail(`LITE: version ${version} is not ${LITE_READ_VERSION}`)
  const sizeWord = r.u32('size word')
  const lightCount = r.u8('light count')
  const recordCount = r.u8('record count')
  const recordWord = r.u16('record size word')
  if (sizeWord !== 4 + LITE_LIGHT_SIZE * lightCount + 14 * recordCount) {
    fail(`LITE: size word ${sizeWord} does not match ${lightCount} lights and ${recordCount} records`)
  }
  if (recordWord !== 14 * recordCount) fail(`LITE: record size word ${recordWord} does not match ${recordCount} records`)
  const expected = 16 + LITE_LIGHT_SIZE * lightCount + LITE_RECORD_SIZE * recordCount
  if (chunk.data.byteLength !== expected) {
    fail(`LITE: chunk is ${chunk.data.byteLength} bytes, not ${expected} for ${lightCount} lights and ${recordCount} records`)
  }
  const f32 = (what: string): number => {
    const value = r.f32(what)
    return Number.isFinite(value) ? value : fail(`LITE: ${what} is not a finite float`)
  }
  const f = (n: number, what: string): number[] => Array.from({ length: n }, (_, i) => f32(`${what} ${i}`))
  const lights = Array.from({ length: lightCount }, (_, i): DecodedLiteLight => {
    const at = `light ${i}`
    const type = r.u32(`${at} type`)
    const position = f(3, `${at} position`) as DecodedLiteLight['position']
    const color = f(3, `${at} color`) as DecodedLiteLight['color']
    const intensity = f32(`${at} intensity`)
    const falloff = f(3, `${at} falloff`) as DecodedLiteLight['falloff']
    if (r.u32(`${at} reserved 44`) !== 0) fail(`LITE: ${at} reserved word at 44 is not 0`)
    const mode = r.u32(`${at} mode`)
    const tint = f(4, `${at} tint`) as DecodedLiteLight['tint']
    const shape = f(10, `${at} shape`) as DecodedLiteLight['shape']
    const flags = r.u32(`${at} flags`)
    if (r.take(16, `${at} reserved 112`).some((b) => b !== 0)) fail(`LITE: ${at} reserved bytes 112..127 are not 0`)
    return { type, position, color, intensity, falloff, mode, tint, shape, flags }
  })
  return { rcol, version, lights, recordCount }
}

export type DecodedResource =
  | { kind: 'OBJD'; value: DecodedObjd }
  | { kind: 'COBJ'; value: DecodedCobj }
  | { kind: 'STBL'; value: DecodedStbl }
  | { kind: 'DST'; value: DecodedDst }
  | { kind: 'MODL'; value: ResolvedModl }
  | { kind: 'MLOD'; value: { rcol: DecodedRcol; lod: ResolvedMlod } }
  | { kind: 'LITE'; value: DecodedLite }
  | { kind: 'raw' }
  /** A known type that failed to decode; the entry's bytes are still kept. */
  | { kind: 'error'; type: string; message: string }

export interface DecodedPackageResource {
  index: number
  entry: DecodedDbpfEntry
  decoded: DecodedResource
}

export interface DecodedPackage {
  dbpf: DecodedDbpf
  resources: DecodedPackageResource[]
}

const decodeEntry = (entry: DecodedDbpfEntry, entries: readonly DecodedDbpfEntry[]): DecodedResource => {
  switch (entry.type) {
    case TYPE_IDS.OBJD:
      return { kind: 'OBJD', value: decodeObjd(entry.data) }
    case TYPE_IDS.COBJ:
      return { kind: 'COBJ', value: decodeCobj(entry.data) }
    case TYPE_IDS.STBL:
      return { kind: 'STBL', value: decodeStbl(entry.data) }
    case TYPE_IDS.DST:
      return { kind: 'DST', value: decodeDst(entry.data) }
    case TYPE_IDS.MODL:
      return { kind: 'MODL', value: resolveModl(decodeRcol(entry.data), entries) }
    case TYPE_IDS.MLOD: {
      const rcol = decodeRcol(entry.data)
      const holder = rcol.chunks.find((c) => c.tag === 'MLOD') ?? fail('MLOD: resource has no MLOD chunk')
      return { kind: 'MLOD', value: { rcol, lod: resolveMlod(rcol, holder.index) } }
    }
    case TYPE_IDS.LITE:
      return { kind: 'LITE', value: decodeLite(entry.data, entry) }
    default:
      return { kind: 'raw' }
  }
}

const TYPE_NAMES = new Map<number, string>(Object.entries(TYPE_IDS).map(([name, id]) => [id, name]))

/** Decodes a whole package. The container must be valid; a known resource that fails to decode becomes an `error`. */
export function decodePackage(bytes: Uint8Array): DecodedPackage {
  const dbpf = decodeDbpf(bytes)
  const resources = dbpf.entries.map((entry, index): DecodedPackageResource => {
    let decoded: DecodedResource
    try {
      decoded = decodeEntry(entry, dbpf.entries)
    } catch (e) {
      decoded = { kind: 'error', type: TYPE_NAMES.get(entry.type) ?? hex(entry.type), message: errorText(e) }
    }
    return { index, entry, decoded }
  })
  return { dbpf, resources }
}

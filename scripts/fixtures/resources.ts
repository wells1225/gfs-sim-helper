// v0.10.0 resource builders for fake Mods content (docs/plan/v0.10.0-cc-perf-and-townie-fixer.md §5.1.2, §5.2.2, §7).
// Each returns the resource bytes as the game reads them (decompressed); dbpf.ts writeRawDbpf stores them.
//
// MLOD, MODL and DST follow the repo's own decoders (studio3d/package/decode.ts), and the round-trip tests use those
// decoders as the oracle. GEOM, RLE2, RLES, LRLE and the CASP flag position follow the plan's recalled layouts, which
// are marked (measure) there: they are PROVISIONAL, not checked against real files. When the live checks move a
// field, a spec can give the exact bytes with the 'raw' resource kind instead of changing this file.
//
// Self-contained on purpose (plain `node` runs it, erasable TypeScript only, no import from src/): a builder that
// shared code with the readers it tests could not catch their mistakes.

import { parseHexUint32, parseHexUint64 } from './dbpf.ts'
import type { RawDbpfEntry } from './dbpf.ts'
import type { ResourceKeyHex, ResourceSpec } from './spec-types.ts'

export const RESOURCE_TYPES = {
  CASP: 0x034aeecb,
  GEOM: 0x015a1849,
  MLOD: 0x01d10f34,
  MODL: 0x01661233,
  DST: 0x00b2d882,
  RLE2: 0x3453cf95,
  RLES: 0xba856c78,
  LRLE: 0x2bc04edf
} as const

export interface ItgKey {
  type: number
  group: number
  instance: bigint
}

class ByteWriter {
  private readonly parts: Buffer[] = []
  length = 0

  bytes(data: Uint8Array): this {
    const b = Buffer.from(data)
    this.parts.push(b)
    this.length += b.length
    return this
  }

  u8(v: number): this {
    const b = Buffer.alloc(1)
    b.writeUInt8(v & 0xff)
    return this.bytes(b)
  }

  u16(v: number): this {
    const b = Buffer.alloc(2)
    b.writeUInt16LE(v & 0xffff)
    return this.bytes(b)
  }

  u32(v: number): this {
    const b = Buffer.alloc(4)
    b.writeUInt32LE(v >>> 0)
    return this.bytes(b)
  }

  i32(v: number): this {
    const b = Buffer.alloc(4)
    b.writeInt32LE(v | 0)
    return this.bytes(b)
  }

  f32(v: number): this {
    const b = Buffer.alloc(4)
    b.writeFloatLE(v)
    return this.bytes(b)
  }

  u64(v: bigint): this {
    const b = Buffer.alloc(8)
    b.writeBigUInt64LE(BigInt.asUintN(64, v))
    return this.bytes(b)
  }

  tag(text: string): this {
    if (text.length !== 4) throw new Error(`A tag is 4 characters: ${text}`)
    return this.bytes(Buffer.from(text, 'ascii'))
  }

  /** Instance (8), type (4), group (4): the order RCOL and CASP key tables use. */
  itg(key: ItgKey): this {
    return this.u64(key.instance).u32(key.type).u32(key.group)
  }

  zeros(count: number): this {
    return this.bytes(Buffer.alloc(count))
  }

  done(): Buffer {
    return Buffer.concat(this.parts, this.length)
  }
}

// ---- RCOL container (decodeRcol is the reference)

export interface RcolChunkInput {
  key?: ItgKey
  data: Uint8Array
}

/** The RCOL wrapper: header, chunk keys, external keys, chunk index, then each chunk's bytes in order. */
export function writeRcol(
  chunks: readonly RcolChunkInput[],
  options: { version?: number; publicChunks?: number; externalKeys?: readonly ItgKey[] } = {}
): Buffer {
  const externalKeys = options.externalKeys ?? []
  const headerSize = 20 + chunks.length * 16 + externalKeys.length * 16 + chunks.length * 8
  const w = new ByteWriter()
    .u32(options.version ?? 3)
    .i32(options.publicChunks ?? chunks.length)
    .u32(0)
    .i32(externalKeys.length)
    .i32(chunks.length)
  for (const chunk of chunks) w.itg(chunk.key ?? { type: 0, group: 0, instance: 0n })
  for (const key of externalKeys) w.itg(key)
  let position = headerSize
  for (const chunk of chunks) {
    w.u32(position).i32(chunk.data.byteLength)
    position += chunk.data.byteLength
  }
  for (const chunk of chunks) w.bytes(chunk.data)
  return w.done()
}

/** A ref to an RCOL external key (1-based n), as MODL names its MLOD resources: top nibble 3. */
export function delayedRef(n: number): number {
  return (0x30000000 | (n & 0x0fffffff)) >>> 0
}

/** A ref to a private chunk (1-based n): top nibble 1. */
export function privateRef(n: number): number {
  return (0x10000000 | (n & 0x0fffffff)) >>> 0
}

// ---- MLOD (decodeMlodChunk is the reference)

export interface MlodMeshInput {
  vertexCount: number
  primitiveCount: number
  /** Default true: write the bounds, joints, states and the version-dependent tail after the 48 fixed bytes. */
  extended?: boolean
  geometryStates?: readonly { vertexCount: number; primitiveCount: number }[]
  name?: number
}

export interface MlodInput {
  version?: number // default 0x204 (parent name, mirror plane and unknown1 present)
  meshes: readonly MlodMeshInput[]
}

export function writeMlodChunk(input: MlodInput): Buffer {
  const version = input.version ?? 0x204
  const w = new ByteWriter().tag('MLOD').u32(version).i32(input.meshes.length)
  for (const [i, mesh] of input.meshes.entries()) {
    const e = new ByteWriter()
      .u32(mesh.name ?? 0x1000 + i)
      .u32(privateRef(1)) // material
      .u32(privateRef(2)) // vertex format
      .u32(privateRef(3)) // vertex buffer
      .u32(privateRef(4)) // index buffer
      .u32(3) // primitive type: triangle list, no flags
      .u32(0) // stream offset
      .i32(0) // start vertex
      .i32(0) // start index
      .i32(0) // min vertex index
      .i32(mesh.vertexCount)
      .i32(mesh.primitiveCount)
    if (mesh.extended ?? true) {
      for (const v of [-1, -1, -1, 1, 1, 1]) e.f32(v)
      e.u32(0) // skin controller
      e.i32(0) // joint count
      e.u32(0) // scale offset
      const states = mesh.geometryStates ?? []
      e.i32(states.length)
      for (const [s, state] of states.entries()) e.u32(0x2000 + s).i32(0).i32(0).i32(state.vertexCount).i32(state.primitiveCount)
      if (version > 0x201) {
        e.u32(0) // parent name
        for (const v of [0, 0, 0, 0]) e.f32(v) // mirror plane
      }
      if (version > 0x203) e.u32(0) // unknown1
    }
    const entry = e.done()
    w.u32(entry.length).bytes(entry)
  }
  return w.done()
}

/** An MLOD resource: the MLOD as its first (public) chunk, plus `fillerChunks` small chunks after it. */
export function writeMlodResource(input: MlodInput & { fillerChunks?: number }): Buffer {
  const filler = Array.from({ length: input.fillerChunks ?? 0 }, (_, i) => ({ data: new ByteWriter().tag('VRTF').u32(i).done() }))
  return writeRcol([{ data: writeMlodChunk(input) }, ...filler], { publicChunks: 1 })
}

// ---- MODL (decodeModlChunk is the reference)

export interface ModlLodInput {
  /** The raw ref; for an MLOD in another resource use delayedRef(n) with externalKeys[n - 1] naming it. */
  mlodRef: number
  lodId: number
  flags?: number
  minZ?: number
  maxZ?: number
}

export interface ModlInput {
  /** Default 0x300: 20 opaque bytes follow the bounds. Below 0x102 there are none; 0x102 to 0x2FF is refused. */
  version?: number
  lods: readonly ModlLodInput[]
}

export function writeModlChunk(input: ModlInput): Buffer {
  const version = input.version ?? 0x300
  if (version >= 0x102 && version < 0x300) throw new Error(`MODL version 0x${version.toString(16)} is the Sims 3 layout`)
  const w = new ByteWriter().tag('MODL').u32(version).i32(input.lods.length)
  for (const v of [-1, -1, -1, 1, 1, 1]) w.f32(v)
  if (version >= 0x300) w.zeros(20)
  for (const lod of input.lods) {
    w.u32(lod.mlodRef).u32(lod.flags ?? 0).u32(lod.lodId).f32(lod.minZ ?? 0).f32(lod.maxZ ?? 0)
  }
  return w.done()
}

/** A MODL resource: one public MODL chunk, with `externalKeys` for delayed refs to MLOD resources. */
export function writeModlResource(input: ModlInput & { externalKeys?: readonly ItgKey[] }): Buffer {
  return writeRcol([{ data: writeModlChunk(input) }], { publicChunks: 1, externalKeys: input.externalKeys ?? [] })
}

// ---- GEOM (provisional: the plan's (measure) layout, §5.1.2)

export interface GeomFormat {
  usage: number
  dataType: number
  bytes: number
}

/** Position (3 floats), normal (3 floats), UV (2 floats): 32 bytes per vertex. */
export const DEFAULT_GEOM_FORMATS: readonly GeomFormat[] = [
  { usage: 1, dataType: 1, bytes: 12 },
  { usage: 2, dataType: 1, bytes: 12 },
  { usage: 3, dataType: 1, bytes: 8 }
]

export interface GeomInput {
  version?: number // default 0x0C
  vertexCount: number
  formats?: readonly GeomFormat[]
  /** Non-zero writes the id, a size and that many bytes of embedded block. */
  embeddedId?: number
  embeddedBytes?: number
  mergeGroup?: number
  sortOrder?: number
  /** Triangles in the one face list after the vertices. Default: vertexCount / 3, at least 1. */
  faceCount?: number
  /** Write zero vertex bytes (a header that claims more than the resource holds). Default false. */
  omitVertexData?: boolean
  keys?: readonly ItgKey[]
}

export interface GeomLayout {
  /** Offset inside the chunk of the vertex count field. */
  vertexCountAt: number
  /** Offset inside the chunk where vertex data starts (the header end). */
  headerEnd: number
  bytesPerVertex: number
}

/**
 * 'GEOM', version, key-table offset (relative to the end of that field), key-table size, embedded id (with its
 * sized block when non-zero), merge group, sort order, vertex count, format count, formats (usage, data type,
 * byte width), vertex data, then one face list (sub-mesh count 1, 1 byte per index width, index count, 16-bit
 * indices), a zero bone count, and the key table (count, then ITG keys).
 */
export function writeGeomChunk(input: GeomInput): { bytes: Buffer; layout: GeomLayout } {
  const formats = input.formats ?? DEFAULT_GEOM_FORMATS
  const bytesPerVertex = formats.reduce((sum, f) => sum + f.bytes, 0)
  const head = new ByteWriter().tag('GEOM').u32(input.version ?? 0x0c)
  const keyOffsetAt = head.length
  head.u32(0).u32(0) // key-table offset and size, filled below
  head.u32(input.embeddedId ?? 0)
  if ((input.embeddedId ?? 0) !== 0) head.u32(input.embeddedBytes ?? 0).zeros(input.embeddedBytes ?? 0)
  head.u32(input.mergeGroup ?? 0).u32(input.sortOrder ?? 0)
  const vertexCountAt = head.length
  head.i32(input.vertexCount).i32(formats.length)
  for (const f of formats) head.u32(f.usage).u32(f.dataType).u8(f.bytes)
  const headerEnd = head.length
  const body = new ByteWriter()
  if (!input.omitVertexData) body.zeros(input.vertexCount * bytesPerVertex)
  const faces = input.faceCount ?? Math.max(1, Math.floor(input.vertexCount / 3))
  body.i32(1).u8(2).i32(faces * 3).zeros(faces * 3 * 2)
  body.i32(0) // bone count
  const keys = input.keys ?? []
  const keyTable = new ByteWriter().i32(keys.length)
  for (const key of keys) keyTable.itg(key)
  const bytes = Buffer.concat([head.done(), body.done(), keyTable.done()])
  const tableStart = headerEnd + body.length
  bytes.writeUInt32LE(tableStart - (keyOffsetAt + 4), keyOffsetAt)
  bytes.writeUInt32LE(keyTable.length, keyOffsetAt + 4)
  return { bytes, layout: { vertexCountAt, headerEnd, bytesPerVertex } }
}

export function writeGeomResource(input: GeomInput): Buffer {
  return writeRcol([{ data: writeGeomChunk(input).bytes }], { publicChunks: 1 })
}

// ---- Textures

export type DdsFourCC = 'DST1' | 'DST5' | 'DXT1' | 'DXT5'

export interface DstInput {
  width: number
  height: number
  mipCount?: number // default 1
  fourCC?: DdsFourCC // default 'DST5'
  /** 'full' writes every block decodeDst needs; 'header-only' writes the 128-byte header (for big sides). */
  body?: 'full' | 'header-only'
}

/** The 128-byte DDS header (decodeDst checks: size 124 at 4, height 12, width 16, mips 28, format size 76, code 84). */
export function writeDst(input: DstInput): Buffer {
  const fourCC = input.fourCC ?? 'DST5'
  const mips = input.mipCount ?? 1
  const header = Buffer.alloc(128)
  header.write('DDS ', 0, 'ascii')
  header.writeUInt32LE(124, 4)
  header.writeUInt32LE(0x000a1007, 8) // caps, height, width, pixel format, mip count, linear size
  header.writeUInt32LE(input.height >>> 0, 12)
  header.writeUInt32LE(input.width >>> 0, 16)
  header.writeUInt32LE(0, 20)
  header.writeUInt32LE(0, 24)
  header.writeUInt32LE(mips >>> 0, 28)
  header.writeUInt32LE(32, 76)
  header.writeUInt32LE(0x4, 80) // has a four-character code
  header.write(fourCC, 84, 'ascii')
  header.writeUInt32LE(0x1000, 108)
  if ((input.body ?? 'full') === 'header-only') return header
  const blockSize = fourCC === 'DST5' || fourCC === 'DXT5' ? 16 : 8
  let blocks = 0
  for (let level = 0; level < Math.max(1, mips); level += 1) {
    blocks += Math.ceil(Math.max(1, input.width >> level) / 4) * Math.ceil(Math.max(1, input.height >> level) / 4)
  }
  return Buffer.concat([header, Buffer.alloc(blocks * blockSize)])
}

export interface RleInput {
  width: number
  height: number
  mipCount?: number // default 1
  /** Bytes of zero body after the header (provisional; the real layout has per-mip offsets). Default 64. */
  bodyBytes?: number
}

/** Provisional (§5.1.2, measure): 'DXT5', then 'RLE2' or 'RLES', then width, height and mip count as 16-bit values. */
export function writeRle(kind: 'RLE2' | 'RLES', input: RleInput): Buffer {
  return new ByteWriter()
    .tag('DXT5')
    .tag(kind)
    .u16(input.width)
    .u16(input.height)
    .u16(input.mipCount ?? 1)
    .u16(0)
    .zeros(input.bodyBytes ?? 64)
    .done()
}

export interface LrleInput extends RleInput {
  version?: number // default 0x32303056 ('V002' read as little-endian text)
}

/** Provisional (§5.1.2, measure): 'LRLE', version (32-bit), width and height (16-bit), mip count (32-bit). */
export function writeLrle(input: LrleInput): Buffer {
  return new ByteWriter()
    .tag('LRLE')
    .u32(input.version ?? 0x32303056)
    .u16(input.width)
    .u16(input.height)
    .u32(input.mipCount ?? 1)
    .zeros(input.bodyBytes ?? 64)
    .done()
}

// ---- CASP (decodeCaspMeta is the reference for the header and key table; the flag position is provisional)

export interface CaspInput {
  version?: number // default 0x2F
  name: string
  /** Written at 8. The engine skips any CASP whose count is not 0. Default 0. */
  presetCount?: number
  /**
   * Bytes written between the preset count and the name (where presets would sit). Default none. decodeCaspMeta
   * reads the name at offset 12, so any value above 0 moves the name where that decoder does not look.
   */
  presetBytes?: number
  /** Bytes between the end of the name and the flag byte. Default 14 (the plan's recalled layout). */
  flagOffsetAfterName?: number
  flagByte?: number // default 0x44
  /** Zero bytes after the flag byte, before the key table. Default 16. */
  bytesAfterFlag?: number
  /** Default: one RLE2 key, so decodeCaspMeta reads it 'full'. */
  keys?: readonly ItgKey[]
}

export interface CaspLayout {
  /** Offset of the 7-bit name length. */
  nameAt: number
  /** Offset of the flag byte. */
  flagAt: number
  /** Offset of the key table (its count byte): 8 + the stored key-table offset. */
  tableAt: number
}

/** version, key-table offset (from 8), preset count, presets, name (7-bit length, big-endian UTF-16), body, keys. */
export function writeCasp(input: CaspInput): { bytes: Buffer; layout: CaspLayout } {
  const keys = input.keys ?? [{ type: RESOURCE_TYPES.RLE2, group: 0, instance: 0x0000000100000001n }]
  if (keys.length === 0 || keys.length > 255) throw new Error('A CASP key table holds 1 to 255 keys')
  const nameBytes = Buffer.alloc(input.name.length * 2)
  for (let i = 0; i < input.name.length; i += 1) nameBytes.writeUInt16BE(input.name.charCodeAt(i), i * 2)
  if (nameBytes.length === 0 || nameBytes.length > 127) throw new Error('The builder writes a name of 1 to 63 characters')
  const w = new ByteWriter().u32(input.version ?? 0x2f).u32(0).u32(input.presetCount ?? 0).zeros(input.presetBytes ?? 0)
  const nameAt = w.length
  w.u8(nameBytes.length).bytes(nameBytes).zeros(input.flagOffsetAfterName ?? 14)
  const flagAt = w.length
  w.u8(input.flagByte ?? 0x44).zeros(input.bytesAfterFlag ?? 16)
  const tableAt = w.length
  w.u8(keys.length)
  for (const key of keys) w.itg(key)
  const bytes = w.done()
  bytes.writeUInt32LE(tableAt - 8, 4)
  return { bytes, layout: { nameAt, flagAt, tableAt } }
}

// ---- From a spec (spec-types.ts ResourceSpec) to a raw package entry

const KIND_TYPES = {
  geom: RESOURCE_TYPES.GEOM,
  mlod: RESOURCE_TYPES.MLOD,
  modl: RESOURCE_TYPES.MODL,
  dst: RESOURCE_TYPES.DST,
  rle2: RESOURCE_TYPES.RLE2,
  rles: RESOURCE_TYPES.RLES,
  lrle: RESOURCE_TYPES.LRLE,
  casp: RESOURCE_TYPES.CASP
} as const

function keyFromHex(key: ResourceKeyHex, fallbackType: number | undefined): ItgKey {
  const type = key.type !== undefined ? parseHexUint32(key.type) : fallbackType
  if (type === undefined) throw new Error(`Resource ${key.instance} needs a type`)
  return { type, group: key.group !== undefined ? parseHexUint32(key.group) : 0, instance: parseHexUint64(key.instance) }
}

function payloadFromSpec(spec: ResourceSpec): Buffer {
  switch (spec.kind) {
    case 'geom':
      return writeGeomResource(spec)
    case 'mlod':
      return writeMlodResource(spec)
    case 'modl': {
      const externalKeys = spec.lods.map((lod) => keyFromHex(lod.mlod, RESOURCE_TYPES.MLOD))
      const lods = spec.lods.map((lod, i) => ({ ...lod, mlodRef: delayedRef(i + 1) }))
      return writeModlResource({ version: spec.version, lods, externalKeys })
    }
    case 'dst':
      return writeDst(spec)
    case 'rle2':
      return writeRle('RLE2', spec)
    case 'rles':
      return writeRle('RLES', spec)
    case 'lrle':
      return writeLrle(spec)
    case 'casp':
      return writeCasp({ ...spec, keys: spec.keys?.map((k) => keyFromHex(k, undefined)) }).bytes
    case 'raw':
      if (spec.hex !== undefined) return Buffer.from(spec.hex, 'hex')
      if (spec.base64 !== undefined) return Buffer.from(spec.base64, 'base64')
      throw new Error(`Raw resource ${spec.key.instance} needs hex or base64`)
  }
}

export function resourceEntryFromSpec(spec: ResourceSpec): RawDbpfEntry {
  const fallback = spec.kind === 'raw' ? undefined : KIND_TYPES[spec.kind]
  return {
    key: keyFromHex(spec.key, fallback),
    payload: payloadFromSpec(spec),
    compression: spec.compression,
    deleted: spec.deleted,
    sameBytesAs: spec.sameBytesAs
  }
}

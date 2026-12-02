import type { Vec3 } from '../../../shared/model.ts'
import {
  type BoundingBox3D,
  COMPILER_CAPS,
  type DonorRcolConfig,
  MATD_PARAM_HASHES,
  type MeshLodInput,
  PRIMITIVE_TYPE,
  RESOURCE_TYPES,
  SHADER_HASHES,
  type TGIKey,
  VRTF_FORMAT,
  VRTF_USAGE
} from './types.ts'

const ASCII_ENCODER = new TextEncoder()

function writeTag4(out: Uint8Array, offset: number, tag: string): void {
  if (tag.length !== 4) throw new Error(`Expected 4-char tag, got "${tag}"`)
  out[offset] = tag.charCodeAt(0)
  out[offset + 1] = tag.charCodeAt(1)
  out[offset + 2] = tag.charCodeAt(2)
  out[offset + 3] = tag.charCodeAt(3)
}

function writeTgiItg(view: DataView, offset: number, key: TGIKey): void {
  view.setBigUint64(offset, key.instance, true)
  view.setUint32(offset + 8, key.type >>> 0, true)
  view.setUint32(offset + 12, key.group >>> 0, true)
}

function writeBounds(view: DataView, offset: number, bounds: BoundingBox3D): void {
  view.setFloat32(offset, bounds.min[0], true)
  view.setFloat32(offset + 4, bounds.min[1], true)
  view.setFloat32(offset + 8, bounds.min[2], true)
  view.setFloat32(offset + 12, bounds.max[0], true)
  view.setFloat32(offset + 16, bounds.max[1], true)
  view.setFloat32(offset + 20, bounds.max[2], true)
}

function pad4(n: number): number {
  return (n + 3) & ~3
}

/** Private chunk ref from chunk 0 when publicChunks === 1 (§5.2: s4pi resolver and p2g both resolve to chunk k). */
export function privateChunkRef(chunkIndex: number): number {
  if (!Number.isInteger(chunkIndex) || chunkIndex < 1 || chunkIndex > 0x0fffffff) {
    throw new Error(`Invalid private chunk index: ${chunkIndex}`)
  }
  return (0x10000000 | chunkIndex) >>> 0
}

/** Delayed external ref (1-based index into RCOL external key list, §5.2). */
export function delayedExternalRef(externalIndex: number): number {
  if (!Number.isInteger(externalIndex) || externalIndex < 0 || externalIndex >= 0x0fffffff) {
    throw new Error(`Invalid external key index: ${externalIndex}`)
  }
  return (0x30000000 | (externalIndex + 1)) >>> 0
}

/** Computes exact axis-aligned bounding box of a mesh's positions. */
export function computeMeshBounds(positions: Float32Array): BoundingBox3D {
  if (positions.length === 0 || positions.length % 3 !== 0) {
    throw new Error('Mesh positions must be a non-empty multiple of 3 floats')
  }
  let minX = Infinity
  let minY = Infinity
  let minZ = Infinity
  let maxX = -Infinity
  let maxY = -Infinity
  let maxZ = -Infinity
  for (let i = 0; i < positions.length; i += 3) {
    const x = positions[i]!
    const y = positions[i + 1]!
    const z = positions[i + 2]!
    if (!Number.isFinite(x) || !Number.isFinite(y) || !Number.isFinite(z)) {
      throw new Error(`Non-finite vertex position at vertex ${i / 3}`)
    }
    if (x < minX) minX = x
    if (y < minY) minY = y
    if (z < minZ) minZ = z
    if (x > maxX) maxX = x
    if (y > maxY) maxY = y
    if (z > maxZ) maxZ = z
  }
  return {
    min: [minX, minY, minZ] as Vec3,
    max: [maxX, maxY, maxZ] as Vec3
  }
}

export interface RcolChunkEntry {
  key: TGIKey
  data: Uint8Array
}

/** Encodes a Generic RCOL container (§5.1: internal chunk keys first, then external keys, then index, then 4-byte aligned chunks). */
export function encodeRcolContainer(input: {
  version: number
  publicChunks: number
  unused?: number
  chunks: readonly RcolChunkEntry[]
  externalKeys: readonly TGIKey[]
}): Uint8Array {
  const internalCount = input.chunks.length
  const externalCount = input.externalKeys.length
  if (internalCount < 1) throw new Error('RCOL container must contain at least one chunk')

  const headerSize = 20
  const chunkKeysSize = internalCount * 16
  const externalKeysSize = externalCount * 16
  const indexSize = internalCount * 8
  const dataStart = headerSize + chunkKeysSize + externalKeysSize + indexSize

  const positions: number[] = []
  let cursor = dataStart
  for (const chunk of input.chunks) {
    cursor = pad4(cursor)
    positions.push(cursor)
    cursor += chunk.data.length
  }
  const totalBytes = cursor

  const out = new Uint8Array(totalBytes)
  const view = new DataView(out.buffer, out.byteOffset, out.byteLength)

  view.setUint32(0, input.version >>> 0, true)
  view.setInt32(4, input.publicChunks, true)
  view.setUint32(8, (input.unused ?? 0) >>> 0, true)
  view.setInt32(12, externalCount, true)
  view.setInt32(16, internalCount, true)

  let pos = 20
  // Internal chunk keys FIRST (s4pi order, §5.1).
  for (const chunk of input.chunks) {
    writeTgiItg(view, pos, chunk.key)
    pos += 16
  }
  // External keys SECOND.
  for (const ext of input.externalKeys) {
    writeTgiItg(view, pos, ext)
    pos += 16
  }
  // Chunk index.
  for (let i = 0; i < internalCount; i += 1) {
    view.setUint32(pos, positions[i]! >>> 0, true)
    view.setInt32(pos + 4, input.chunks[i]!.data.length, true)
    pos += 8
  }
  // Chunk payloads (4-byte aligned).
  for (let i = 0; i < internalCount; i += 1) {
    out.set(input.chunks[i]!.data, positions[i]!)
  }

  return out
}

export interface VrtfElementSpec {
  usage: number
  usageIndex: number
  format: number
  offset: number
}

/** Encodes a VRTF chunk (§5.5). Default layout: Position Float3@0, Normal UByte4N@12, UV0 Float2@16 (stride 24). */
export function encodeVrtfChunk(input: {
  version: number
  stride: number
  extendedFormat?: number
  elements: readonly VrtfElementSpec[]
}): Uint8Array {
  const out = new Uint8Array(20 + input.elements.length * 4)
  const view = new DataView(out.buffer)
  writeTag4(out, 0, 'VRTF')
  view.setUint32(4, input.version >>> 0, true)
  view.setInt32(8, input.stride, true)
  view.setInt32(12, input.elements.length, true)
  view.setUint32(16, (input.extendedFormat ?? 0) >>> 0, true)
  for (let i = 0; i < input.elements.length; i += 1) {
    const el = input.elements[i]!
    const off = 20 + i * 4
    out[off] = el.usage & 0xff
    out[off + 1] = el.usageIndex & 0xff
    out[off + 2] = el.format & 0xff
    out[off + 3] = el.offset & 0xff
  }
  return out
}

/** Packs one unit normal component [-1, +1] to EA's UByte4N byte: 128 + round(n * 127) (1 -> -1, 128 -> 0, 255 -> +1). */
function packNormalByte(n: number): number {
  const clamped = Math.max(-1, Math.min(1, n))
  return Math.max(0, Math.min(255, 128 + Math.round(clamped * 127)))
}

/** Encodes an interleaved 24-byte/vertex VBUF chunk (Pos Float3 @0 + Normal UByte4N @12 + UV Float2 @16, matching live 1.130 EA normals). */
export function encodeVbufChunk(
  mesh: Pick<MeshLodInput, 'positions' | 'normals' | 'uvs'>,
  options: { version: number; flags?: number; swizzleInfo?: number }
): Uint8Array {
  const vertexCount = mesh.positions.length / 3
  if (!Number.isInteger(vertexCount) || vertexCount < 1 || vertexCount > COMPILER_CAPS.maxVerticesPerLod) {
    throw new Error(`Invalid VBUF vertex count: ${vertexCount}`)
  }
  if (mesh.normals.length !== vertexCount * 3) {
    throw new Error(`VBUF normals length ${mesh.normals.length} does not match ${vertexCount * 3}`)
  }
  if (mesh.uvs.length !== vertexCount * 2) {
    throw new Error(`VBUF uvs length ${mesh.uvs.length} does not match ${vertexCount * 2}`)
  }

  const stride = 24
  const out = new Uint8Array(16 + vertexCount * stride)
  const view = new DataView(out.buffer)
  writeTag4(out, 0, 'VBUF')
  view.setUint32(4, options.version >>> 0, true)
  view.setUint32(8, (options.flags ?? 0) >>> 0, true)
  view.setUint32(12, (options.swizzleInfo ?? 0) >>> 0, true)

  for (let v = 0; v < vertexCount; v += 1) {
    const off = 16 + v * stride
    const px = mesh.positions[v * 3]!
    const py = mesh.positions[v * 3 + 1]!
    const pz = mesh.positions[v * 3 + 2]!
    const nx = mesh.normals[v * 3]!
    const ny = mesh.normals[v * 3 + 1]!
    const nz = mesh.normals[v * 3 + 2]!
    const u = mesh.uvs[v * 2]!
    const vt = mesh.uvs[v * 2 + 1]!
    if (
      !Number.isFinite(px) || !Number.isFinite(py) || !Number.isFinite(pz) ||
      !Number.isFinite(nx) || !Number.isFinite(ny) || !Number.isFinite(nz) ||
      !Number.isFinite(u) || !Number.isFinite(vt)
    ) {
      throw new Error(`Non-finite vertex attribute at vertex ${v}`)
    }
    view.setFloat32(off, px, true)
    view.setFloat32(off + 4, py, true)
    view.setFloat32(off + 8, pz, true)
    const nLen = Math.hypot(nx, ny, nz)
    const unx = nLen > 0 ? nx / nLen : 0
    const uny = nLen > 0 ? ny / nLen : 0
    const unz = nLen > 0 ? nz / nLen : 0
    out[off + 12] = packNormalByte(unx)
    out[off + 13] = packNormalByte(uny)
    out[off + 14] = packNormalByte(unz)
    out[off + 15] = 128
    view.setFloat32(off + 16, u, true)
    view.setFloat32(off + 20, vt, true)
  }

  return out
}

/** Encodes a 16-bit IBUF chunk (§5.7), delta-encoded when `(flags & 0x1) !== 0`. */
export function encodeIbufChunk(
  indices: Uint16Array | Uint32Array,
  vertexCount: number,
  options: { version: number; flags?: number; displayListUsage?: number }
): Uint8Array {
  if (indices.length === 0 || indices.length % 3 !== 0) {
    throw new Error(`IBUF index count ${indices.length} must be a positive multiple of 3`)
  }
  const flags = options.flags ?? 0x1
  if ((flags & 0x2) !== 0) {
    throw new Error('32-bit IBUF indices are not permitted (must stay 16-bit for p2g and caps)')
  }
  const deltaEncoded = (flags & 0x1) !== 0

  const out = new Uint8Array(16 + indices.length * 2)
  const view = new DataView(out.buffer)
  writeTag4(out, 0, 'IBUF')
  view.setUint32(4, options.version >>> 0, true)
  view.setUint32(8, flags >>> 0, true)
  view.setUint32(12, (options.displayListUsage ?? 0) >>> 0, true)

  let prev = 0
  for (let i = 0; i < indices.length; i += 1) {
    const idx = indices[i]!
    if (!Number.isInteger(idx) || idx < 0 || idx >= vertexCount || idx > 0xffff) {
      throw new Error(`IBUF index ${idx} at ${i} out of range for ${vertexCount} vertices`)
    }
    const off = 16 + i * 2
    if (deltaEncoded) {
      const delta = idx - prev
      if (delta < -32768 || delta > 32767) {
        throw new Error(`IBUF delta ${delta} at index ${i} overflows signed 16-bit range`)
      }
      view.setInt16(off, delta, true)
      prev = idx
    } else {
      view.setUint16(off, idx, true)
    }
  }

  return out
}

export type MatdParamInput =
  | { fieldHash: number; kind: 'float'; values: readonly number[] }
  | { fieldHash: number; kind: 'int'; value: number }
  | { fieldHash: number; kind: 'texture'; key: TGIKey }

/** Encodes a MATD chunk with an MTRL or MTNF parameter block (§5.8). */
export function encodeMatdChunk(input: {
  version: number
  materialNameHash: number
  shaderHash: number
  isVideoSurface?: number
  isPaintingSurface?: number
  paramBlockTag: 'MTRL' | 'MTNF'
  unknown1?: number
  unknown2?: number
  unknown3?: number
  params: readonly MatdParamInput[]
}): Uint8Array {
  const paramCount = input.params.length
  const headersEnd = 16 + paramCount * 16

  const encodedValues: { fieldHash: number; dataType: number; wordCount: number; bytes: Uint8Array }[] = []
  let valueBytesTotal = 0

  for (const param of input.params) {
    if (param.kind === 'float') {
      if (param.values.length < 1 || param.values.length > 4) {
        throw new Error(`MATD float param must have 1..4 values, got ${param.values.length}`)
      }
      const bytes = new Uint8Array(param.values.length * 4)
      const view = new DataView(bytes.buffer)
      for (let i = 0; i < param.values.length; i += 1) {
        view.setFloat32(i * 4, param.values[i]!, true)
      }
      encodedValues.push({ fieldHash: param.fieldHash, dataType: 1, wordCount: param.values.length, bytes })
      valueBytesTotal += bytes.length
    } else if (param.kind === 'int') {
      const bytes = new Uint8Array(4)
      new DataView(bytes.buffer).setInt32(0, param.value, true)
      encodedValues.push({ fieldHash: param.fieldHash, dataType: 2, wordCount: 1, bytes })
      valueBytesTotal += 4
    } else {
      const bytes = new Uint8Array(16)
      writeTgiItg(new DataView(bytes.buffer), 0, param.key)
      encodedValues.push({ fieldHash: param.fieldHash, dataType: 4, wordCount: 4, bytes })
      valueBytesTotal += 16
    }
  }

  const blockBytes = new Uint8Array(headersEnd + valueBytesTotal)
  const blockView = new DataView(blockBytes.buffer)
  writeTag4(blockBytes, 0, input.paramBlockTag)
  blockView.setUint32(4, (input.unknown1 ?? 0) >>> 0, true)
  if (input.paramBlockTag === 'MTRL') {
    // Every live 1.129 MTRL block (47,150 of 47,150) stores its value byte count here; a given value still wins.
    blockView.setUint16(8, (input.unknown2 ?? valueBytesTotal) & 0xffff, true)
    blockView.setUint16(10, (input.unknown3 ?? 0) & 0xffff, true)
  } else {
    blockView.setUint32(8, valueBytesTotal >>> 0, true)
  }
  blockView.setUint32(12, paramCount >>> 0, true)

  let valOffset = headersEnd
  for (let i = 0; i < encodedValues.length; i += 1) {
    const item = encodedValues[i]!
    const hOff = 16 + i * 16
    blockView.setUint32(hOff, item.fieldHash >>> 0, true)
    blockView.setUint32(hOff + 4, item.dataType >>> 0, true)
    blockView.setUint32(hOff + 8, item.wordCount >>> 0, true)
    blockView.setUint32(hOff + 12, valOffset >>> 0, true)
    blockBytes.set(item.bytes, valOffset)
    valOffset += item.bytes.length
  }

  const hasSurfaceBools = input.version >= 0x103
  const headerSize = hasSurfaceBools ? 28 : 20
  const out = new Uint8Array(headerSize + blockBytes.length)
  const view = new DataView(out.buffer)
  writeTag4(out, 0, 'MATD')
  view.setUint32(4, input.version >>> 0, true)
  view.setUint32(8, input.materialNameHash >>> 0, true)
  view.setUint32(12, input.shaderHash >>> 0, true)
  view.setUint32(16, blockBytes.length >>> 0, true)
  if (hasSurfaceBools) {
    view.setInt32(20, input.isVideoSurface ?? 0, true)
    view.setInt32(24, input.isPaintingSurface ?? 0, true)
  }
  out.set(blockBytes, headerSize)
  return out
}

/**
 * The untagged MATD every live 1.129 object mesh points at through its scaleOffset ref (measured over 12,446 live MLODs).
 * Without it the game draws the mesh invisible. Our positions are Float3 and UVs Float2, so the scales are 1 and the
 * offsets 0.
 */
export function encodeScaleOffsetMatdChunk(rcol: DonorRcolConfig): Uint8Array {
  return encodeMatdChunk({
    version: rcol.matdVersion,
    materialNameHash: 0,
    shaderHash: 0,
    isVideoSurface: 0,
    isPaintingSurface: 0,
    paramBlockTag: rcol.matdTag,
    unknown1: 0,
    unknown2: 64,
    unknown3: 0,
    params: [
      { fieldHash: MATD_PARAM_HASHES.PosOffset, kind: 'float', values: [0, 0, 0, 0] },
      { fieldHash: MATD_PARAM_HASHES.PosScale, kind: 'float', values: [1, 1, 1, 1] },
      { fieldHash: MATD_PARAM_HASHES.UVOffset, kind: 'float', values: [0, 0, 0, 0] },
      { fieldHash: MATD_PARAM_HASHES.UVScale, kind: 'float', values: [1, 1, 1, 1] }
    ]
  })
}

/** UVScales for a material MATD: 12,445 of 12,446 live meshes carry it; without it UVs scale to 0 (one flat color). */
export const MATERIAL_UV_SCALES: MatdParamInput = { fieldHash: MATD_PARAM_HASHES.UVScales, kind: 'float', values: [1, 1, 0, 0] }

/**
 * The 21 Phong shader constants present on every live EA 1.130 Phong MATD (50,779 of 50,779 in ClientDeltaBuild0),
 * with neutral end-table defaults and Float2 UV scales (1, 1). Without Shininess/Specular/Diffuse, the Phong shader
 * floods placed objects with flat sky-cyan specular light in the live world.
 */
const UNIVERSAL_PHONG_PARAMS: readonly MatdParamInput[] = [
  { fieldHash: 0xe77a2b60, kind: 'float', values: [0] },
  { fieldHash: 0xb95c43eb, kind: 'float', values: [1, 1] },
  { fieldHash: 0x1b9d3ac5, kind: 'int', value: 0 },
  { fieldHash: 0x4f7dcb9b, kind: 'float', values: [4] },
  { fieldHash: 0x521aa100, kind: 'int', value: 0 },
  { fieldHash: 0x49be90cf, kind: 'int', value: 0 },
  { fieldHash: MATD_PARAM_HASHES.Shininess, kind: 'float', values: [20] },
  { fieldHash: MATD_PARAM_HASHES.Specular, kind: 'float', values: [0.5, 0.5, 0.5] },
  { fieldHash: 0x6a05ed6a, kind: 'float', values: [1] },
  { fieldHash: 0xb439742c, kind: 'float', values: [0] },
  { fieldHash: 0xf0dbd810, kind: 'int', value: 0 },
  { fieldHash: 0xafc3355f, kind: 'float', values: [1, -5] },
  { fieldHash: 0x05d22fd3, kind: 'float', values: [1] },
  { fieldHash: 0x583df357, kind: 'float', values: [1] },
  MATERIAL_UV_SCALES,
  { fieldHash: 0xf2eea6ec, kind: 'float', values: [0, 0] },
  { fieldHash: 0xa0bcbe31, kind: 'int', value: 0 },
  { fieldHash: 0x0950e7d4, kind: 'int', value: 0 },
  { fieldHash: 0x4992bfd0, kind: 'int', value: 0 },
  { fieldHash: 0x9fa4ce37, kind: 'float', values: [1] },
  { fieldHash: MATD_PARAM_HASHES.Diffuse, kind: 'float', values: [1, 1, 1, 1] },
  { fieldHash: 0xc45a5f41, kind: 'float', values: [0] },
  { fieldHash: 0x449a3a67, kind: 'int', value: 0 }
]

/** Builds the MATD parameter list for a material chunk (universal Phong constants + textures, or UVScales + Diffuse + textures). */
export function buildMaterialMatdParams(
  shaderHash: number,
  textures: { diffuseKey: TGIKey; normalKey?: TGIKey; specularKey?: TGIKey }
): MatdParamInput[] {
  const params: MatdParamInput[] =
    shaderHash === SHADER_HASHES.Phong
      ? [...UNIVERSAL_PHONG_PARAMS]
      : [MATERIAL_UV_SCALES, { fieldHash: MATD_PARAM_HASHES.Diffuse, kind: 'float', values: [1, 1, 1, 1] }]
  params.push({ fieldHash: MATD_PARAM_HASHES.DiffuseMap, kind: 'texture', key: textures.diffuseKey })
  if (textures.normalKey !== undefined) {
    params.push({ fieldHash: MATD_PARAM_HASHES.NormalMap, kind: 'texture', key: textures.normalKey })
  }
  if (textures.specularKey !== undefined) {
    params.push({ fieldHash: MATD_PARAM_HASHES.SpecularMap, kind: 'texture', key: textures.specularKey })
  }
  return params
}

/** Non-zero 24-bit chunk-key group for an MTST chunk (7,986 of 7,986 live 1.130 EA MTSTs carry a non-zero group). */
export function mtstChunkGroup(mtstNameHash: number): number {
  return (mtstNameHash & 0x00ffffff) || 1
}

/** The donor's MTRL unknown2, or nothing when it is 0 so encodeMatdChunk writes the live value byte count. */
export function matdUnknown2Option(rcol: DonorRcolConfig): { unknown2?: number } {
  return rcol.matdUnknown2 !== 0 ? { unknown2: rcol.matdUnknown2 } : {}
}

export interface MtstEntryInput {
  materialRef: number
  state: number
  materialVariant?: number
}

/** Encodes an MTST (material set) chunk (§5.9). */
export function encodeMtstChunk(input: {
  version: number
  nameHash: number
  defaultMaterialRef: number
  entries: readonly MtstEntryInput[]
}): Uint8Array {
  const hasVariant = input.version >= 0x300
  const entrySize = hasVariant ? 12 : 8
  const out = new Uint8Array(20 + input.entries.length * entrySize)
  const view = new DataView(out.buffer)
  writeTag4(out, 0, 'MTST')
  view.setUint32(4, input.version >>> 0, true)
  view.setUint32(8, input.nameHash >>> 0, true)
  view.setUint32(12, input.defaultMaterialRef >>> 0, true)
  view.setInt32(16, input.entries.length, true)
  for (let i = 0; i < input.entries.length; i += 1) {
    const entry = input.entries[i]!
    const off = 20 + i * entrySize
    view.setUint32(off, entry.materialRef >>> 0, true)
    view.setUint32(off + 4, entry.state >>> 0, true)
    if (hasVariant) {
      view.setUint32(off + 8, (entry.materialVariant ?? 0) >>> 0, true)
    }
  }
  return out
}

export interface MlodMeshEntryInput {
  nameHash: number
  materialRef: number
  vertexFormatRef: number
  vertexBufferRef: number
  indexBufferRef: number
  primitiveType?: number
  meshFlags: number
  streamOffset: number
  startVertex?: number
  startIndex: number
  minVertexIndex?: number
  vertexCount: number
  primitiveCount: number
  bounds: BoundingBox3D
  skinControllerRef?: number
  jointReferences?: readonly number[]
  scaleOffsetRef?: number
  parentName?: number
  mirrorPlane?: readonly [number, number, number, number]
  unknown1?: number
}

/** Encodes an MLOD chunk (§5.4). */
export function encodeMlodChunk(input: { version: number; meshes: readonly MlodMeshEntryInput[] }): Uint8Array {
  const encodedEntries: Uint8Array[] = []
  let entriesTotalBytes = 0

  for (const m of input.meshes) {
    const joints = m.jointReferences ?? []
    let size = 80 + joints.length * 4 + 4 + 4 // up through geometryStates count (0)
    if (input.version > 0x201) size += 20 // parentName (4) + mirrorPlane (16)
    if (input.version > 0x203) size += 4 // unknown1 (4)

    const buf = new Uint8Array(size)
    const view = new DataView(buf.buffer)
    const primType = m.primitiveType ?? PRIMITIVE_TYPE.TriangleList
    const primAndFlags = ((primType & 0xff) | ((m.meshFlags & 0xffffff) << 8)) >>> 0

    view.setUint32(0, m.nameHash >>> 0, true)
    view.setUint32(4, m.materialRef >>> 0, true)
    view.setUint32(8, m.vertexFormatRef >>> 0, true)
    view.setUint32(12, m.vertexBufferRef >>> 0, true)
    view.setUint32(16, m.indexBufferRef >>> 0, true)
    view.setUint32(20, primAndFlags, true)
    view.setUint32(24, m.streamOffset >>> 0, true)
    view.setInt32(28, m.startVertex ?? 0, true)
    view.setInt32(32, m.startIndex, true)
    view.setInt32(36, m.minVertexIndex ?? 0, true)
    view.setInt32(40, m.vertexCount, true)
    view.setInt32(44, m.primitiveCount, true)
    writeBounds(view, 48, m.bounds)
    view.setUint32(72, (m.skinControllerRef ?? 0) >>> 0, true)
    view.setInt32(76, joints.length, true)
    let pos = 80
    for (const j of joints) {
      view.setUint32(pos, j >>> 0, true)
      pos += 4
    }
    view.setUint32(pos, (m.scaleOffsetRef ?? 0) >>> 0, true)
    pos += 4
    view.setInt32(pos, 0, true) // geometryStates count = 0
    pos += 4
    if (input.version > 0x201) {
      view.setUint32(pos, (m.parentName ?? 0) >>> 0, true)
      pos += 4
      const mp = m.mirrorPlane ?? [0, 0, 0, 0]
      view.setFloat32(pos, mp[0], true)
      view.setFloat32(pos + 4, mp[1], true)
      view.setFloat32(pos + 8, mp[2], true)
      view.setFloat32(pos + 12, mp[3], true)
      pos += 16
    }
    if (input.version > 0x203) {
      view.setUint32(pos, (m.unknown1 ?? 0) >>> 0, true)
      pos += 4
    }

    encodedEntries.push(buf)
    entriesTotalBytes += 4 + buf.length
  }

  const out = new Uint8Array(12 + entriesTotalBytes)
  const view = new DataView(out.buffer)
  writeTag4(out, 0, 'MLOD')
  view.setUint32(4, input.version >>> 0, true)
  view.setInt32(8, encodedEntries.length, true)

  let pos = 12
  for (const entry of encodedEntries) {
    view.setUint32(pos, entry.length >>> 0, true)
    out.set(entry, pos + 4)
    pos += 4 + entry.length
  }

  return out
}

export interface ModlLodEntryInput {
  mlodRef: number
  flags?: number
  lodId: number
  minZ: number
  maxZ: number
}

/** Encodes a MODL chunk (§5.3). */
export function encodeModlChunk(input: {
  version: number
  bounds: BoundingBox3D
  opaque20?: readonly number[]
  lods: readonly ModlLodEntryInput[]
}): Uint8Array {
  const hasOpaque = input.version >= 0x300
  const headerSize = hasOpaque ? 56 : 36
  const out = new Uint8Array(headerSize + input.lods.length * 20)
  const view = new DataView(out.buffer)

  writeTag4(out, 0, 'MODL')
  view.setUint32(4, input.version >>> 0, true)
  view.setInt32(8, input.lods.length, true)
  writeBounds(view, 12, input.bounds)

  if (hasOpaque) {
    const opaque = input.opaque20 ?? []
    for (let i = 0; i < 20; i += 1) {
      out[36 + i] = (opaque[i] ?? 0) & 0xff
    }
  }

  let pos = headerSize
  for (const lod of input.lods) {
    view.setUint32(pos, lod.mlodRef >>> 0, true)
    view.setUint32(pos + 4, (lod.flags ?? 0) >>> 0, true)
    view.setUint32(pos + 8, lod.lodId >>> 0, true)
    view.setFloat32(pos + 12, lod.minZ, true)
    view.setFloat32(pos + 16, lod.maxZ, true)
    pos += 20
  }

  return out
}

export interface BuildMlodResourceInput {
  mlodKey: TGIKey
  meshNameHash: number
  materialNameHash: number
  mesh: MeshLodInput
  bounds: BoundingBox3D
  diffuseKey: TGIKey
  normalKey?: TGIKey
  specularKey?: TGIKey
  rcol: DonorRcolConfig
  /** Optional multi-swatch MTST variants (if omitted, mesh points straight to MATD per §5.10). */
  swatchMaterials?: readonly {
    materialNameHash: number
    variantHash: number
    stateHash: number
    diffuseKey: TGIKey
    normalKey?: TGIKey
    specularKey?: TGIKey
  }[]
  mtstNameHash?: number
}

/**
 * Builds a complete standalone MLOD RCOL resource (0x01D10F34) obeying the §5.10 profile:
 * chunk 0 = MLOD, publicChunks = 1, Private refs 0x10000000 | k.
 */
export function encodeMlodResource(input: BuildMlodResourceInput): Uint8Array {
  const { rcol, mesh, bounds } = input
  const vertexCount = mesh.positions.length / 3
  const primitiveCount = mesh.indices.length / 3

  const vrtfBytes = encodeVrtfChunk({
    version: rcol.vrtfVersion,
    stride: 24,
    extendedFormat: 0,
    elements: [
      { usage: VRTF_USAGE.Position, usageIndex: 0, format: rcol.vrtfFormatCodes.positionFloat3, offset: 0 },
      { usage: VRTF_USAGE.Normal, usageIndex: 0, format: VRTF_FORMAT.UByte4N, offset: 12 },
      { usage: VRTF_USAGE.UV, usageIndex: 0, format: rcol.vrtfFormatCodes.uvFloat2, offset: 16 }
    ]
  })
  const vbufBytes = encodeVbufChunk(mesh, { version: rcol.vbufVersion, flags: 0, swizzleInfo: 0 })
  const ibufBytes = encodeIbufChunk(mesh.indices, vertexCount, {
    version: rcol.ibufVersion,
    flags: rcol.ibufFlags,
    displayListUsage: 0
  })

  const buildMatdParams = (diffuseKey: TGIKey, normalKey?: TGIKey, specularKey?: TGIKey): MatdParamInput[] =>
    buildMaterialMatdParams(rcol.shaderHash, {
      diffuseKey,
      ...(normalKey !== undefined ? { normalKey } : {}),
      ...(specularKey !== undefined ? { specularKey } : {})
    })

  const extraChunks: RcolChunkEntry[] = []
  let materialRef: number

  if (input.swatchMaterials !== undefined && input.swatchMaterials.length > 1) {
    // Chunk 4 = MTST, Chunk 5 = variant-0 default MATD (copy of swatch 0 with MTST nameHash),
    // Chunks 6..5+k = MATD per swatch sorted ascending by unsigned materialVariant (matches 7,986 / 7,986 live 1.130 EA MTSTs).
    materialRef = privateChunkRef(4)
    const mtstNameHash = input.mtstNameHash ?? input.materialNameHash
    const first = input.swatchMaterials[0]!
    const sorted = [...input.swatchMaterials].sort((a, b) => {
      const av = a.variantHash >>> 0
      const bv = b.variantHash >>> 0
      if (av !== bv) return av - bv
      return (a.stateHash >>> 0) - (b.stateHash >>> 0)
    })
    const mtstEntries: MtstEntryInput[] = []
    const matdChunks: RcolChunkEntry[] = []
    const pushMatd = (
      materialNameHash: number,
      diffuseKey: TGIKey,
      normalKey: TGIKey | undefined,
      specularKey: TGIKey | undefined
    ): number => {
      const chunkIdx = 5 + matdChunks.length
      matdChunks.push({
        key: { type: RESOURCE_TYPES.MATD, group: rcol.chunkKeyGroup, instance: input.mlodKey.instance },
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
          params: buildMatdParams(diffuseKey, normalKey, specularKey)
        })
      })
      return chunkIdx
    }
    const defaultIdx = pushMatd(mtstNameHash, first.diffuseKey, first.normalKey, first.specularKey)
    mtstEntries.push({ materialRef: privateChunkRef(defaultIdx), state: 0, materialVariant: 0 })
    for (const sw of sorted) {
      const chunkIdx = pushMatd(sw.materialNameHash, sw.diffuseKey, sw.normalKey, sw.specularKey)
      mtstEntries.push({
        materialRef: privateChunkRef(chunkIdx),
        state: sw.stateHash,
        materialVariant: sw.variantHash >>> 0
      })
    }
    const mtstBytes = encodeMtstChunk({
      version: rcol.mtstVersion,
      nameHash: mtstNameHash,
      // 0 as in every live MTST; live Round Y showed a non-zero default hangs the world load.
      defaultMaterialRef: 0,
      entries: mtstEntries
    })
    extraChunks.push({
      key: { type: RESOURCE_TYPES.MTST, group: mtstChunkGroup(mtstNameHash), instance: input.mlodKey.instance },
      data: mtstBytes
    })
    extraChunks.push(...matdChunks)
  } else {
    // Chunk 4 = single MATD (direct reference per §5.10).
    materialRef = privateChunkRef(4)
    const matdBytes = encodeMatdChunk({
      version: rcol.matdVersion,
      materialNameHash: input.materialNameHash,
      shaderHash: rcol.shaderHash,
      isVideoSurface: rcol.isVideoSurface,
      isPaintingSurface: rcol.isPaintingSurface,
      paramBlockTag: rcol.matdTag,
      unknown1: rcol.matdUnknown1,
      ...matdUnknown2Option(rcol),
      unknown3: rcol.matdUnknown3,
      params: buildMatdParams(input.diffuseKey, input.normalKey, input.specularKey)
    })
    extraChunks.push({
      key: { type: RESOURCE_TYPES.MATD, group: rcol.chunkKeyGroup, instance: input.mlodKey.instance },
      data: matdBytes
    })
  }

  // The scaleOffset MATD goes last, so the existing chunk indices stay put and chunk 0's ref reads the same both ways.
  const scaleOffsetIndex = 4 + extraChunks.length
  const mlodBytes = encodeMlodChunk({
    version: rcol.mlodVersion,
    meshes: [
      {
        nameHash: input.meshNameHash,
        materialRef,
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
        primitiveCount,
        bounds,
        scaleOffsetRef: privateChunkRef(scaleOffsetIndex)
      }
    ]
  })

  const chunks: RcolChunkEntry[] = [
    { key: input.mlodKey, data: mlodBytes },
    { key: { type: RESOURCE_TYPES.VRTF, group: rcol.chunkKeyGroup, instance: input.mlodKey.instance }, data: vrtfBytes },
    { key: { type: RESOURCE_TYPES.VBUF, group: rcol.chunkKeyGroup, instance: input.mlodKey.instance }, data: vbufBytes },
    { key: { type: RESOURCE_TYPES.IBUF, group: rcol.chunkKeyGroup, instance: input.mlodKey.instance }, data: ibufBytes },
    ...extraChunks,
    { key: { type: RESOURCE_TYPES.MATD, group: rcol.chunkKeyGroup, instance: 0n }, data: encodeScaleOffsetMatdChunk(rcol) }
  ]

  return encodeRcolContainer({
    version: rcol.rcolVersion,
    publicChunks: 1,
    unused: 0,
    chunks,
    externalKeys: []
  })
}

/** Builds a standalone MODL RCOL resource (0x01661233) referencing external MLOD resources by delayed refs. */
export function encodeModlResource(input: {
  modlKey: TGIKey
  bounds: BoundingBox3D
  lods: readonly { lod: 0 | 1 | 2; mlodKey: TGIKey }[]
  rcol: DonorRcolConfig
}): Uint8Array {
  const { rcol } = input
  const externalKeys = input.lods.map((entry) => entry.mlodKey)
  const modlChunk = encodeModlChunk({
    version: rcol.modlVersion,
    bounds: input.bounds,
    opaque20: rcol.modlOpaque20,
    lods: input.lods.map((entry, idx) => ({
      mlodRef: delayedExternalRef(idx),
      flags: 0,
      lodId: rcol.lodIds[entry.lod],
      minZ: rcol.lodDistances[entry.lod][0],
      maxZ: rcol.lodDistances[entry.lod][1]
    }))
  })

  return encodeRcolContainer({
    version: rcol.rcolVersion,
    publicChunks: 1,
    unused: 0,
    chunks: [{ key: input.modlKey, data: modlChunk }],
    externalKeys
  })
}

export { ASCII_ENCODER }

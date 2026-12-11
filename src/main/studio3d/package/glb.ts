import type { Vec3 } from '../../../shared/model.ts'
import { decodePng, encodePng } from './png.ts'
import { type BoundingBox3D, COMPILER_CAPS, type RgbaImage } from './types.ts'

const GLB_MAGIC = 0x46546c67 // "glTF"
const GLB_VERSION = 2
const CHUNK_JSON = 0x4e4f534a // "JSON"
const CHUNK_BIN = 0x004e4942 // "BIN\0"

const COMP_BYTE = 5120
const COMP_UNSIGNED_BYTE = 5121
const COMP_SHORT = 5122
const COMP_UNSIGNED_SHORT = 5123
const COMP_UNSIGNED_INT = 5125
const COMP_FLOAT = 5126

const TYPE_COMPONENTS: Readonly<Record<string, number>> = {
  SCALAR: 1,
  VEC2: 2,
  VEC3: 3,
  VEC4: 4,
  MAT2: 4,
  MAT3: 9,
  MAT4: 16
}

const COMP_BYTES: Readonly<Record<number, number>> = {
  [COMP_BYTE]: 1,
  [COMP_UNSIGNED_BYTE]: 1,
  [COMP_SHORT]: 2,
  [COMP_UNSIGNED_SHORT]: 2,
  [COMP_UNSIGNED_INT]: 4,
  [COMP_FLOAT]: 4
}

interface GltfBufferView {
  buffer: number
  byteOffset?: number
  byteLength: number
  byteStride?: number
}

interface GltfAccessor {
  bufferView?: number
  byteOffset?: number
  componentType: number
  count: number
  type: string
  normalized?: boolean
  sparse?: unknown
}

interface GltfPrimitive {
  attributes: Record<string, number>
  indices?: number
  mode?: number
  material?: number
}

interface GltfMesh {
  name?: string
  primitives: GltfPrimitive[]
}

interface GltfNode {
  mesh?: number
  children?: number[]
  matrix?: number[]
  translation?: [number, number, number]
  rotation?: [number, number, number, number]
  scale?: [number, number, number]
}

interface GltfImage {
  bufferView?: number
  mimeType?: string
}

interface GltfTexture {
  source?: number
}

interface GltfMaterial {
  pbrMetallicRoughness?: {
    baseColorTexture?: { index: number }
    baseColorFactor?: [number, number, number, number]
  }
}

interface GltfDoc {
  asset?: { version?: string }
  extensionsRequired?: string[]
  scene?: number
  scenes?: { nodes?: number[] }[]
  nodes?: GltfNode[]
  meshes?: GltfMesh[]
  accessors?: GltfAccessor[]
  bufferViews?: GltfBufferView[]
  images?: GltfImage[]
  textures?: GltfTexture[]
  materials?: GltfMaterial[]
}

export interface ParsedGlbMesh {
  positions: Float32Array
  normals: Float32Array
  uvs: Float32Array
  indices: Uint32Array
  bounds: BoundingBox3D
  texture: RgbaImage | null
  texturePng: Uint8Array | null
}

function mat4Identity(): Float64Array {
  const m = new Float64Array(16)
  m[0] = 1
  m[5] = 1
  m[10] = 1
  m[15] = 1
  return m
}

function mat4Mul(a: Float64Array, b: Float64Array): Float64Array {
  const out = new Float64Array(16)
  for (let col = 0; col < 4; col += 1) {
    for (let row = 0; row < 4; row += 1) {
      let sum = 0
      for (let k = 0; k < 4; k += 1) {
        sum += a[k * 4 + row]! * b[col * 4 + k]!
      }
      out[col * 4 + row] = sum
    }
  }
  return out
}

function mat4FromNode(node: GltfNode): Float64Array {
  if (Array.isArray(node.matrix)) {
    if (node.matrix.length !== 16 || !node.matrix.every((v) => typeof v === 'number' && Number.isFinite(v))) {
      throw new Error('Invalid GLB node matrix')
    }
    return Float64Array.from(node.matrix)
  }
  const [tx, ty, tz] = node.translation ?? [0, 0, 0]
  const [qx, qy, qz, qw] = node.rotation ?? [0, 0, 0, 1]
  const [sx, sy, sz] = node.scale ?? [1, 1, 1]

  const x2 = qx + qx
  const y2 = qy + qy
  const z2 = qz + qz
  const xx = qx * x2
  const xy = qx * y2
  const xz = qx * z2
  const yy = qy * y2
  const yz = qy * z2
  const zz = qz * z2
  const wx = qw * x2
  const wy = qw * y2
  const wz = qw * z2

  const m = new Float64Array(16)
  m[0] = (1 - (yy + zz)) * sx
  m[1] = (xy + wz) * sx
  m[2] = (xz - wy) * sx
  m[3] = 0
  m[4] = (xy - wz) * sy
  m[5] = (1 - (xx + zz)) * sy
  m[6] = (yz + wx) * sy
  m[7] = 0
  m[8] = (xz + wy) * sz
  m[9] = (yz - wx) * sz
  m[10] = (1 - (xx + yy)) * sz
  m[11] = 0
  m[12] = tx
  m[13] = ty
  m[14] = tz
  m[15] = 1
  return m
}

function readAccessorFloats(
  doc: GltfDoc,
  bin: Uint8Array,
  accessorIndex: number,
  expectedType: 'VEC2' | 'VEC3'
): Float32Array {
  const acc = doc.accessors?.[accessorIndex]
  if (acc === undefined) throw new Error(`GLB accessor ${accessorIndex} not found`)
  if (acc.sparse !== undefined) throw new Error(`GLB sparse accessor ${accessorIndex} is not supported`)
  if (!Number.isSafeInteger(acc.count) || acc.count < 0) throw new Error(`GLB accessor ${accessorIndex} has invalid count`)
  if (acc.type !== expectedType || acc.componentType !== COMP_FLOAT) {
    throw new Error(`GLB accessor ${accessorIndex} must be ${expectedType} FLOAT`)
  }
  if (acc.bufferView === undefined) {
    throw new Error(`GLB accessor ${accessorIndex} has no bufferView`)
  }
  const bv = doc.bufferViews?.[acc.bufferView]
  if (bv === undefined || bv.buffer !== 0) {
    throw new Error(`GLB bufferView ${acc.bufferView} is invalid`)
  }
  const comps = TYPE_COMPONENTS[expectedType]!
  const elemSize = comps * 4
  const stride = bv.byteStride ?? elemSize
  if (stride < elemSize) throw new Error(`GLB bufferView stride ${stride} < ${elemSize}`)
  const baseOffset = (bv.byteOffset ?? 0) + (acc.byteOffset ?? 0)
  const endOffset = acc.count === 0 ? baseOffset : baseOffset + (acc.count - 1) * stride + elemSize
  const bvEnd = (bv.byteOffset ?? 0) + bv.byteLength
  if (baseOffset < 0 || endOffset > bvEnd || bvEnd > bin.length) {
    throw new Error(`GLB accessor ${accessorIndex} exceeds BIN buffer bounds`)
  }

  const view = new DataView(bin.buffer, bin.byteOffset, bin.byteLength)
  const out = new Float32Array(acc.count * comps)
  for (let i = 0; i < acc.count; i += 1) {
    const off = baseOffset + i * stride
    for (let c = 0; c < comps; c += 1) {
      const val = view.getFloat32(off + c * 4, true)
      if (!Number.isFinite(val)) {
        throw new Error(`GLB accessor ${accessorIndex} contains non-finite float at index ${i}`)
      }
      out[i * comps + c] = val
    }
  }
  return out
}

function readAccessorIndices(doc: GltfDoc, bin: Uint8Array, accessorIndex: number): Uint32Array {
  const acc = doc.accessors?.[accessorIndex]
  if (acc === undefined) throw new Error(`GLB index accessor ${accessorIndex} not found`)
  if (acc.sparse !== undefined) throw new Error(`GLB sparse index accessor ${accessorIndex} is not supported`)
  if (!Number.isSafeInteger(acc.count) || acc.count < 0) throw new Error(`GLB index accessor ${accessorIndex} has invalid count`)
  if (acc.type !== 'SCALAR') throw new Error(`GLB index accessor ${accessorIndex} must be SCALAR`)
  if (
    acc.componentType !== COMP_UNSIGNED_BYTE &&
    acc.componentType !== COMP_UNSIGNED_SHORT &&
    acc.componentType !== COMP_UNSIGNED_INT
  ) {
    throw new Error(`GLB index accessor ${accessorIndex} has unsupported componentType ${acc.componentType}`)
  }
  if (acc.bufferView === undefined) throw new Error(`GLB index accessor ${accessorIndex} has no bufferView`)
  const bv = doc.bufferViews?.[acc.bufferView]
  if (bv === undefined || bv.buffer !== 0) throw new Error(`GLB bufferView ${acc.bufferView} is invalid`)

  const compBytes = COMP_BYTES[acc.componentType]!
  const stride = bv.byteStride ?? compBytes
  if (stride < compBytes) throw new Error(`GLB index bufferView stride ${stride} < ${compBytes}`)
  const baseOffset = (bv.byteOffset ?? 0) + (acc.byteOffset ?? 0)
  const endOffset = acc.count === 0 ? baseOffset : baseOffset + (acc.count - 1) * stride + compBytes
  const bvEnd = (bv.byteOffset ?? 0) + bv.byteLength
  if (baseOffset < 0 || endOffset > bvEnd || bvEnd > bin.length) {
    throw new Error(`GLB index accessor ${accessorIndex} exceeds BIN buffer bounds`)
  }

  const view = new DataView(bin.buffer, bin.byteOffset, bin.byteLength)
  const out = new Uint32Array(acc.count)
  for (let i = 0; i < acc.count; i += 1) {
    const off = baseOffset + i * stride
    if (acc.componentType === COMP_UNSIGNED_BYTE) out[i] = view.getUint8(off)
    else if (acc.componentType === COMP_UNSIGNED_SHORT) out[i] = view.getUint16(off, true)
    else out[i] = view.getUint32(off, true)
  }
  return out
}

function computeFlatNormals(positions: Float32Array, indices: Uint32Array): Float32Array {
  const normals = new Float32Array(positions.length)
  for (let t = 0; t + 2 < indices.length; t += 3) {
    const i0 = indices[t]!
    const i1 = indices[t + 1]!
    const i2 = indices[t + 2]!
    const ax = positions[i0 * 3]!
    const ay = positions[i0 * 3 + 1]!
    const az = positions[i0 * 3 + 2]!
    const bx = positions[i1 * 3]! - ax
    const by = positions[i1 * 3 + 1]! - ay
    const bz = positions[i1 * 3 + 2]! - az
    const cx = positions[i2 * 3]! - ax
    const cy = positions[i2 * 3 + 1]! - ay
    const cz = positions[i2 * 3 + 2]! - az
    const nx = by * cz - bz * cy
    const ny = bz * cx - bx * cz
    const nz = bx * cy - by * cx
    for (const idx of [i0, i1, i2]) {
      normals[idx * 3] = normals[idx * 3]! + nx
      normals[idx * 3 + 1] = normals[idx * 3 + 1]! + ny
      normals[idx * 3 + 2] = normals[idx * 3 + 2]! + nz
    }
  }
  for (let v = 0; v < normals.length; v += 3) {
    const len = Math.hypot(normals[v]!, normals[v + 1]!, normals[v + 2]!)
    if (len > 1e-8) {
      normals[v] = normals[v]! / len
      normals[v + 1] = normals[v + 1]! / len
      normals[v + 2] = normals[v + 2]! / len
    } else {
      normals[v] = 0
      normals[v + 1] = 1
      normals[v + 2] = 0
    }
  }
  return normals
}

/**
 * Pure-TS minimal glTF 2.0 binary (.glb) reader.
 * Zero external WASM, Draco, or Three.js dependencies; strictly validates bounds, finite floats, and caps.
 */
export function parseGlb(bytes: Uint8Array): ParsedGlbMesh {
  if (!(bytes instanceof Uint8Array) || bytes.length < 20) {
    throw new Error('GLB file is too small')
  }
  if (bytes.length > COMPILER_CAPS.maxGlbBytes) {
    throw new Error(`GLB size ${bytes.length} exceeds cap ${COMPILER_CAPS.maxGlbBytes}`)
  }
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  if (view.getUint32(0, true) !== GLB_MAGIC) {
    throw new Error('Invalid GLB magic header')
  }
  if (view.getUint32(4, true) !== GLB_VERSION) {
    throw new Error(`Unsupported GLB version: ${view.getUint32(4, true)}`)
  }
  const declaredLength = view.getUint32(8, true)
  if (declaredLength !== bytes.length) {
    throw new Error(`GLB declared length ${declaredLength} does not match buffer length ${bytes.length}`)
  }

  let offset = 12
  let jsonBytes: Uint8Array | null = null
  let binBytes: Uint8Array = new Uint8Array(0)

  while (offset < bytes.length) {
    if (offset + 8 > bytes.length) throw new Error('Truncated GLB chunk header')
    const chunkLen = view.getUint32(offset, true)
    const chunkType = view.getUint32(offset + 4, true)
    const dataStart = offset + 8
    const dataEnd = dataStart + chunkLen
    if (dataEnd > bytes.length) throw new Error('Truncated GLB chunk payload')

    if (jsonBytes === null) {
      if (chunkType !== CHUNK_JSON) throw new Error('First GLB chunk must be JSON')
      jsonBytes = bytes.subarray(dataStart, dataEnd)
    } else if (chunkType === CHUNK_BIN) {
      binBytes = bytes.subarray(dataStart, dataEnd)
    }
    offset = dataEnd
  }

  if (jsonBytes === null) throw new Error('GLB is missing JSON chunk')
  const doc = JSON.parse(new TextDecoder('utf-8').decode(jsonBytes)) as GltfDoc

  if (doc.extensionsRequired !== undefined && doc.extensionsRequired.length > 0) {
    throw new Error(`Unsupported required glTF extensions: ${doc.extensionsRequired.join(', ')}`)
  }

  const meshes = doc.meshes ?? []
  if (meshes.length === 0) throw new Error('GLB contains no meshes')

  // Collect mesh instances with world transforms from the active scene (or fallback to all meshes at identity).
  const MAX_GLB_NODES = 4096
  const instances: { meshIndex: number; transform: Float64Array }[] = []
  const nodes = doc.nodes ?? []
  if (nodes.length > MAX_GLB_NODES) {
    throw new Error(`GLB node count ${nodes.length} exceeds limit ${MAX_GLB_NODES}`)
  }
  const visited = new Set<number>()

  const visitNode = (nodeIndex: number, parentTransform: Float64Array): void => {
    if (visited.has(nodeIndex)) {
      throw new Error(`GLB node ${nodeIndex} already visited (cycle or shared-parent DAG is forbidden by glTF 2.0)`)
    }
    const node = nodes[nodeIndex]
    if (node === undefined) throw new Error(`GLB node ${nodeIndex} not found`)
    visited.add(nodeIndex)
    const world = mat4Mul(parentTransform, mat4FromNode(node))
    if (node.mesh !== undefined) {
      instances.push({ meshIndex: node.mesh, transform: world })
    }
    for (const childIdx of node.children ?? []) {
      visitNode(childIdx, world)
    }
  }

  const sceneIdx = doc.scene ?? 0
  const scene = doc.scenes?.[sceneIdx]
  if (scene?.nodes && scene.nodes.length > 0) {
    for (const rootIdx of scene.nodes) {
      visitNode(rootIdx, mat4Identity())
    }
  } else {
    for (let i = 0; i < meshes.length; i += 1) {
      instances.push({ meshIndex: i, transform: mat4Identity() })
    }
  }

  if (instances.length === 0) throw new Error('GLB scene contains no mesh instances')

  const allPositions: number[] = []
  const allNormals: number[] = []
  const allUvs: number[] = []
  const allIndices: number[] = []
  let firstMaterialIdx: number | undefined

  for (const inst of instances) {
    const mesh = meshes[inst.meshIndex]
    if (mesh === undefined) throw new Error(`GLB mesh ${inst.meshIndex} not found`)
    if (!Array.isArray(mesh.primitives)) {
      throw new Error(`GLB mesh ${inst.meshIndex} is missing primitives`)
    }
    const m = inst.transform
    for (const prim of mesh.primitives) {
      if (typeof prim !== 'object' || prim === null || typeof prim.attributes !== 'object' || prim.attributes === null) {
        throw new Error('GLB primitive is missing attributes')
      }
      if (prim.mode !== undefined && prim.mode !== 4) {
        throw new Error(`Unsupported GLB primitive mode ${prim.mode} (only TRIANGLES=4 is supported)`)
      }
      if (firstMaterialIdx === undefined && prim.material !== undefined) {
        firstMaterialIdx = prim.material
      }
      const posAcc = prim.attributes.POSITION
      if (posAcc === undefined) throw new Error('GLB primitive is missing POSITION attribute')
      const pos = readAccessorFloats(doc, binBytes, posAcc, 'VEC3')
      const vertCount = pos.length / 3
      const baseVertex = allPositions.length / 3

      if (baseVertex + vertCount > COMPILER_CAPS.maxVerticesPerLod) {
        throw new Error(`GLB vertex count ${baseVertex + vertCount} exceeds cap ${COMPILER_CAPS.maxVerticesPerLod}`)
      }

      const indices =
        prim.indices !== undefined
          ? readAccessorIndices(doc, binBytes, prim.indices)
          : Uint32Array.from({ length: vertCount }, (_, i) => i)

      if (indices.length === 0 || indices.length % 3 !== 0) {
        throw new Error(`GLB primitive index count ${indices.length} must be a positive multiple of 3`)
      }
      for (let i = 0; i < indices.length; i += 1) {
        if (indices[i]! >= vertCount) {
          throw new Error(`GLB index ${indices[i]} out of range for ${vertCount} vertices`)
        }
      }

      const norm =
        prim.attributes.NORMAL !== undefined
          ? readAccessorFloats(doc, binBytes, prim.attributes.NORMAL, 'VEC3')
          : computeFlatNormals(pos, indices)
      if (norm.length !== pos.length) throw new Error('GLB NORMAL count does not match POSITION count')

      const uv =
        prim.attributes.TEXCOORD_0 !== undefined
          ? readAccessorFloats(doc, binBytes, prim.attributes.TEXCOORD_0, 'VEC2')
          : new Float32Array(vertCount * 2)
      if (uv.length !== vertCount * 2) throw new Error('GLB TEXCOORD_0 count does not match POSITION count')

      // Compute inverse-transpose upper 3x3 for normal transformation (supports non-uniform scale).
      const a00 = m[0]!, a01 = m[4]!, a02 = m[8]!
      const a10 = m[1]!, a11 = m[5]!, a12 = m[9]!
      const a20 = m[2]!, a21 = m[6]!, a22 = m[10]!
      const det =
        a00 * (a11 * a22 - a12 * a21) -
        a01 * (a10 * a22 - a12 * a20) +
        a02 * (a10 * a21 - a11 * a20)
      const invDet = Math.abs(det) > 1e-12 ? 1 / det : 1
      const n00 = (a11 * a22 - a12 * a21) * invDet
      const n01 = (a12 * a20 - a10 * a22) * invDet
      const n02 = (a10 * a21 - a11 * a20) * invDet
      const n10 = (a02 * a21 - a01 * a22) * invDet
      const n11 = (a00 * a22 - a02 * a20) * invDet
      const n12 = (a01 * a20 - a00 * a21) * invDet
      const n20 = (a01 * a12 - a02 * a11) * invDet
      const n21 = (a02 * a10 - a00 * a12) * invDet
      const n22 = (a00 * a11 - a01 * a10) * invDet

      for (let v = 0; v < vertCount; v += 1) {
        const x = pos[v * 3]!
        const y = pos[v * 3 + 1]!
        const z = pos[v * 3 + 2]!
        const wx = m[0]! * x + m[4]! * y + m[8]! * z + m[12]!
        const wy = m[1]! * x + m[5]! * y + m[9]! * z + m[13]!
        const wz = m[2]! * x + m[6]! * y + m[10]! * z + m[14]!
        allPositions.push(wx, wy, wz)

        const nx = norm[v * 3]!
        const ny = norm[v * 3 + 1]!
        const nz = norm[v * 3 + 2]!
        const wnx = n00 * nx + n01 * ny + n02 * nz
        const wny = n10 * nx + n11 * ny + n12 * nz
        const wnz = n20 * nx + n21 * ny + n22 * nz
        const len = Math.hypot(wnx, wny, wnz)
        if (len > 1e-8) {
          allNormals.push(wnx / len, wny / len, wnz / len)
        } else {
          allNormals.push(0, 1, 0)
        }

        allUvs.push(uv[v * 2]!, uv[v * 2 + 1]!)
      }

      const flipWinding = det < 0
      for (let i = 0; i < indices.length; i += 3) {
        const i0 = baseVertex + indices[i]!
        const i1 = baseVertex + indices[i + 1]!
        const i2 = baseVertex + indices[i + 2]!
        if (flipWinding) {
          allIndices.push(i0, i2, i1)
        } else {
          allIndices.push(i0, i1, i2)
        }
      }
    }
  }

  if (allPositions.length === 0 || allIndices.length === 0) {
    throw new Error('GLB produced no triangles')
  }

  let minX = Infinity
  let minY = Infinity
  let minZ = Infinity
  let maxX = -Infinity
  let maxY = -Infinity
  let maxZ = -Infinity
  for (let i = 0; i < allPositions.length; i += 3) {
    const x = allPositions[i]!
    const y = allPositions[i + 1]!
    const z = allPositions[i + 2]!
    if (x < minX) minX = x
    if (y < minY) minY = y
    if (z < minZ) minZ = z
    if (x > maxX) maxX = x
    if (y > maxY) maxY = y
    if (z > maxZ) maxZ = z
  }

  // Extract embedded PNG texture if present (from material baseColorTexture or images[0]).
  let imageIndex: number | undefined
  if (firstMaterialIdx !== undefined) {
    const texIdx = doc.materials?.[firstMaterialIdx]?.pbrMetallicRoughness?.baseColorTexture?.index
    if (texIdx !== undefined) {
      imageIndex = doc.textures?.[texIdx]?.source
    }
  }
  if (imageIndex === undefined && doc.images && doc.images.length > 0) {
    imageIndex = 0
  }

  let texturePng: Uint8Array | null = null
  let texture: RgbaImage | null = null
  if (imageIndex !== undefined) {
    const imgDef = doc.images?.[imageIndex]
    if (imgDef?.bufferView !== undefined) {
      if (imgDef.mimeType !== undefined && imgDef.mimeType !== 'image/png') {
        throw new Error(`Unsupported GLB embedded image mimeType: ${imgDef.mimeType} (only image/png is supported)`)
      }
      const bv = doc.bufferViews?.[imgDef.bufferView]
      if (bv === undefined || bv.buffer !== 0) {
        throw new Error(`GLB image bufferView ${imgDef.bufferView} is invalid`)
      }
      const start = bv.byteOffset ?? 0
      const end = start + bv.byteLength
      if (start < 0 || end > binBytes.length) {
        throw new Error('GLB embedded image exceeds BIN buffer bounds')
      }
      texturePng = new Uint8Array(binBytes.subarray(start, end))
      texture = decodePng(texturePng)
    }
  }

  const bounds: BoundingBox3D = {
    min: [minX, minY, minZ] as Vec3,
    max: [maxX, maxY, maxZ] as Vec3
  }

  return {
    positions: Float32Array.from(allPositions),
    normals: Float32Array.from(allNormals),
    uvs: Float32Array.from(allUvs),
    indices: Uint32Array.from(allIndices),
    bounds,
    texture,
    texturePng
  }
}

function pad4(n: number): number {
  return (n + 3) & ~3
}

/**
 * Minimal pure-TS GLB 2.0 encoder for tests and fixtures (positions, normals, UVs, indices, optional RGBA PNG).
 */
export function encodeGlb(input: {
  positions: Float32Array
  normals: Float32Array
  uvs: Float32Array
  indices: Uint16Array | Uint32Array
  texture?: RgbaImage
}): Uint8Array {
  const vertCount = input.positions.length / 3
  const useUint16 = vertCount <= 65_535
  const posBytes = new Uint8Array(input.positions.buffer, input.positions.byteOffset, input.positions.byteLength)
  const normBytes = new Uint8Array(input.normals.buffer, input.normals.byteOffset, input.normals.byteLength)
  const uvBytes = new Uint8Array(input.uvs.buffer, input.uvs.byteOffset, input.uvs.byteLength)
  const idxTyped = useUint16 ? Uint16Array.from(input.indices) : Uint32Array.from(input.indices)
  const idxBytes = new Uint8Array(idxTyped.buffer, idxTyped.byteOffset, idxTyped.byteLength)
  const pngBytes = input.texture !== undefined ? encodePng(input.texture) : null

  const posOff = 0
  const normOff = pad4(posOff + posBytes.length)
  const uvOff = pad4(normOff + normBytes.length)
  const idxOff = pad4(uvOff + uvBytes.length)
  const pngOff = pad4(idxOff + idxBytes.length)
  const binLen = pad4(pngBytes !== null ? pngOff + pngBytes.length : idxOff + idxBytes.length)

  const bin = new Uint8Array(binLen)
  bin.set(posBytes, posOff)
  bin.set(normBytes, normOff)
  bin.set(uvBytes, uvOff)
  bin.set(idxBytes, idxOff)
  if (pngBytes !== null) bin.set(pngBytes, pngOff)

  let minX = Infinity, minY = Infinity, minZ = Infinity
  let maxX = -Infinity, maxY = -Infinity, maxZ = -Infinity
  for (let i = 0; i < input.positions.length; i += 3) {
    const x = input.positions[i]!
    const y = input.positions[i + 1]!
    const z = input.positions[i + 2]!
    if (x < minX) minX = x
    if (y < minY) minY = y
    if (z < minZ) minZ = z
    if (x > maxX) maxX = x
    if (y > maxY) maxY = y
    if (z > maxZ) maxZ = z
  }

  const bufferViews: GltfBufferView[] = [
    { buffer: 0, byteOffset: posOff, byteLength: posBytes.length },
    { buffer: 0, byteOffset: normOff, byteLength: normBytes.length },
    { buffer: 0, byteOffset: uvOff, byteLength: uvBytes.length },
    { buffer: 0, byteOffset: idxOff, byteLength: idxBytes.length }
  ]
  if (pngBytes !== null) {
    bufferViews.push({ buffer: 0, byteOffset: pngOff, byteLength: pngBytes.length })
  }

  const doc: Record<string, unknown> = {
    asset: { version: '2.0', generator: 'sims-helper-studio3d' },
    scene: 0,
    scenes: [{ nodes: [0] }],
    nodes: [{ mesh: 0 }],
    meshes: [
      {
        primitives: [
          {
            attributes: { POSITION: 0, NORMAL: 1, TEXCOORD_0: 2 },
            indices: 3,
            mode: 4,
            ...(pngBytes !== null ? { material: 0 } : {})
          }
        ]
      }
    ],
    buffers: [{ byteLength: binLen }],
    bufferViews,
    accessors: [
      { bufferView: 0, componentType: COMP_FLOAT, count: vertCount, type: 'VEC3', min: [minX, minY, minZ], max: [maxX, maxY, maxZ] },
      { bufferView: 1, componentType: COMP_FLOAT, count: vertCount, type: 'VEC3' },
      { bufferView: 2, componentType: COMP_FLOAT, count: vertCount, type: 'VEC2' },
      {
        bufferView: 3,
        componentType: useUint16 ? COMP_UNSIGNED_SHORT : COMP_UNSIGNED_INT,
        count: idxTyped.length,
        type: 'SCALAR'
      }
    ]
  }
  if (pngBytes !== null) {
    doc.images = [{ bufferView: 4, mimeType: 'image/png' }]
    doc.textures = [{ source: 0 }]
    doc.materials = [{ pbrMetallicRoughness: { baseColorTexture: { index: 0 } } }]
  }

  const rawJson = new TextEncoder().encode(JSON.stringify(doc))
  const jsonLen = pad4(rawJson.length)
  const jsonPadded = new Uint8Array(jsonLen)
  jsonPadded.set(rawJson, 0)
  for (let i = rawJson.length; i < jsonLen; i += 1) jsonPadded[i] = 0x20 // space padding per glTF spec

  const totalLen = 12 + 8 + jsonLen + 8 + binLen
  const out = new Uint8Array(totalLen)
  const view = new DataView(out.buffer)
  view.setUint32(0, GLB_MAGIC, true)
  view.setUint32(4, GLB_VERSION, true)
  view.setUint32(8, totalLen, true)

  view.setUint32(12, jsonLen, true)
  view.setUint32(16, CHUNK_JSON, true)
  out.set(jsonPadded, 20)

  const binChunkOff = 20 + jsonLen
  view.setUint32(binChunkOff, binLen, true)
  view.setUint32(binChunkOff + 4, CHUNK_BIN, true)
  out.set(bin, binChunkOff + 8)

  return out
}

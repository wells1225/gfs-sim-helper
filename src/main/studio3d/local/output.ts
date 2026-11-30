// Untrusted output reader & GLB validator for local AI runners (plan section 2.3).
// Reads work-folder outputs read-only without following symlinks, caps sizes, validates GLB strictly via
// src/main/studio3d/package/glb.ts (when within Sims 4 compiler caps) or via strict pre-decimation structural
// validation (for high-poly raw AI meshes up to 1M vertices / 128 MB before Blender 3D-7 decimates them),
// and classifies runner log failures into plain-English failure codes.
import { lstat, readFile } from 'node:fs/promises'
import { openForRead } from '../../fs-read.ts'
import { parseGlb, type ParsedGlbMesh } from '../package/glb.ts'
import { decodePng } from '../package/png.ts'
import { COMPILER_CAPS } from '../package/types.ts'
import type { LocalAiFailureCode } from './types.ts'

export const MAX_OUTPUT_GLB_BYTES = COMPILER_CAPS.maxGlbBytes
/** Raw pre-decimation AI meshes (TripoSR mc-res 256 / trellis res 1024) can exceed LOD0 caps before Blender 3D-7 runs. */
export const MAX_RAW_AI_GLB_BYTES = 128 * 1024 * 1024
export const MAX_RAW_AI_VERTICES = 1_000_000
export const MAX_LOG_TAIL_BYTES = 16 * 1024

const GLB_MAGIC = 0x46546c67
const GLB_VERSION = 2
const CHUNK_JSON = 0x4e4f534a
const CHUNK_BIN = 0x004e4942
const COMP_UNSIGNED_BYTE = 5121
const COMP_UNSIGNED_SHORT = 5123
const COMP_UNSIGNED_INT = 5125
const COMP_FLOAT = 5126
const MAX_GLB_NODES = 4096
/** Required extensions a raw AI GLB may carry. trellis-cli v0.8.1 stores its base colour as WebP. */
const ALLOWED_REQUIRED_EXTENSIONS: ReadonlySet<string> = new Set(['EXT_texture_webp'])
const MAX_TEXTURE_SIDE = 4096
const MAX_WEBP_BYTES = 32 * 1024 * 1024

/**
 * Reads a plain, unlinked output file from a job's work directory with a strict size cap.
 * Refuses symlinks, directories, hard-linked files (nlink !== 1), empty files, and files modified during read.
 */
export async function readPlainOutputFile(absPath: string, maxBytes: number = MAX_RAW_AI_GLB_BYTES): Promise<Uint8Array | null> {
  try {
    const before = await lstat(absPath)
    if (!before.isFile() || before.nlink !== 1 || before.size <= 0 || before.size > maxBytes) return null
    const buf = await readFile(absPath)
    const after = await lstat(absPath)
    if (!after.isFile() || after.nlink !== 1 || after.size !== before.size || after.mtimeMs !== before.mtimeMs) {
      return null
    }
    if (buf.byteLength !== before.size || buf.byteLength > maxBytes) return null
    return new Uint8Array(buf.buffer, buf.byteOffset, buf.byteLength)
  } catch {
    return null
  }
}

/**
 * Reads the last `maxBytes` bytes of a plain log file (e.g. workDir/log.txt) safely without following symlinks.
 */
export async function readSafeLogTail(absPath: string, maxBytes: number = MAX_LOG_TAIL_BYTES): Promise<string> {
  try {
    const info = await lstat(absPath)
    if (!info.isFile() || info.nlink !== 1 || info.size <= 0) return ''
    const reader = await openForRead(absPath)
    try {
      const length = Math.min(reader.size, maxBytes)
      const start = Math.max(0, reader.size - length)
      const buf = new Uint8Array(length)
      const got = await reader.read(buf, start, length)
      return new TextDecoder('utf-8', { fatal: false }).decode(buf.subarray(0, got))
    } finally {
      await reader.close()
    }
  } catch {
    return ''
  }
}

export type GlbValidationResult =
  | {
      ok: true
      mesh: ParsedGlbMesh | null
      needsDecimation: boolean
      vertices: number
      triangles: number
      hasVertexColors: boolean
      hasEmbeddedTexture: boolean
    }
  | { ok: false; detail: string }

interface RawGltfDoc {
  extensionsRequired?: string[]
  nodes?: Array<{ mesh?: number; children?: number[] }>
  meshes?: Array<{
    primitives?: Array<{
      attributes?: Record<string, number>
      indices?: number
      mode?: number
    }>
  }>
  bufferViews?: Array<{ buffer?: number; byteOffset?: number; byteLength?: number; byteStride?: number }>
  accessors?: Array<{
    bufferView?: number
    byteOffset?: number
    componentType?: number
    count?: number
    type?: string
    sparse?: unknown
  }>
  images?: Array<{ bufferView?: number; mimeType?: string }>
}

interface ParsedGlbContainer {
  doc: RawGltfDoc
  bin: Uint8Array
}

function readGlbContainer(bytes: Uint8Array): ParsedGlbContainer {
  if (bytes.length < 20) throw new Error('GLB file is too small')
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  if (view.getUint32(0, true) !== GLB_MAGIC) throw new Error('Invalid GLB magic header')
  if (view.getUint32(4, true) !== GLB_VERSION) throw new Error(`Unsupported GLB version: ${view.getUint32(4, true)}`)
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
  const doc = JSON.parse(new TextDecoder('utf-8').decode(jsonBytes)) as RawGltfDoc
  return { doc, bin: binBytes }
}

/**
 * Validates raw pre-decimation AI GLB structure (up to MAX_RAW_AI_VERTICES / MAX_RAW_AI_GLB_BYTES)
 * without rejecting high-poly outputs that Portable Blender (3D-7) will decimate down to Sims 4 LOD0 caps.
 */
function inspectRawAiGlb(container: ParsedGlbContainer): {
  vertices: number
  triangles: number
  hasVertexColors: boolean
  hasEmbeddedTexture: boolean
  hasWebpTexture: boolean
} {
  const { doc, bin } = container
  if (doc.extensionsRequired !== undefined) {
    if (!Array.isArray(doc.extensionsRequired)) throw new Error('GLB extensionsRequired is not a list')
    const unsupported = doc.extensionsRequired.filter((name) => !ALLOWED_REQUIRED_EXTENSIONS.has(name))
    if (unsupported.length > 0) throw new Error(`Unsupported required glTF extensions: ${unsupported.join(', ')}`)
  }
  const nodes = doc.nodes ?? []
  if (nodes.length > MAX_GLB_NODES) {
    throw new Error(`GLB node count ${nodes.length} exceeds limit ${MAX_GLB_NODES}`)
  }
  const meshes = doc.meshes ?? []
  if (meshes.length === 0) throw new Error('GLB contains no meshes')

  const binView = new DataView(bin.buffer, bin.byteOffset, bin.byteLength)
  let totalVertices = 0
  let totalTriangles = 0
  let hasVertexColors = false
  let minX = Infinity
  let minY = Infinity
  let minZ = Infinity
  let maxX = -Infinity
  let maxY = -Infinity
  let maxZ = -Infinity

  for (const mesh of meshes) {
    for (const prim of mesh.primitives ?? []) {
      if (prim.mode !== undefined && prim.mode !== 4) {
        throw new Error(`Unsupported GLB primitive mode ${prim.mode}`)
      }
      const attrs = prim.attributes ?? {}
      if (attrs.COLOR_0 !== undefined) hasVertexColors = true
      const posIdx = attrs.POSITION
      if (posIdx === undefined) throw new Error('GLB primitive is missing POSITION attribute')
      const posAcc = doc.accessors?.[posIdx]
      if (
        posAcc === undefined ||
        posAcc.sparse !== undefined ||
        posAcc.type !== 'VEC3' ||
        posAcc.componentType !== COMP_FLOAT ||
        typeof posAcc.count !== 'number' ||
        !Number.isSafeInteger(posAcc.count) ||
        posAcc.count <= 0 ||
        posAcc.bufferView === undefined
      ) {
        throw new Error(`GLB POSITION accessor ${posIdx} is invalid`)
      }
      totalVertices += posAcc.count
      if (totalVertices > MAX_RAW_AI_VERTICES) {
        throw new Error(`GLB vertex count ${totalVertices} exceeds raw AI cap ${MAX_RAW_AI_VERTICES}`)
      }
      const posBv = doc.bufferViews?.[posAcc.bufferView]
      if (posBv === undefined || posBv.buffer !== 0 || typeof posBv.byteLength !== 'number') {
        throw new Error(`GLB POSITION bufferView ${posAcc.bufferView} is invalid`)
      }
      const stride = posBv.byteStride ?? 12
      if (stride < 12) throw new Error('GLB POSITION stride < 12')
      const baseOff = (posBv.byteOffset ?? 0) + (posAcc.byteOffset ?? 0)
      const endOff = baseOff + (posAcc.count - 1) * stride + 12
      const bvEnd = (posBv.byteOffset ?? 0) + posBv.byteLength
      if (baseOff < 0 || endOff > bvEnd || bvEnd > bin.length) {
        throw new Error('GLB POSITION accessor exceeds BIN buffer bounds')
      }
      for (let i = 0; i < posAcc.count; i += 1) {
        const off = baseOff + i * stride
        const x = binView.getFloat32(off, true)
        const y = binView.getFloat32(off + 4, true)
        const z = binView.getFloat32(off + 8, true)
        if (!Number.isFinite(x) || !Number.isFinite(y) || !Number.isFinite(z)) {
          throw new Error(`GLB POSITION contains non-finite float at vertex ${i}`)
        }
        if (x < minX) minX = x
        if (y < minY) minY = y
        if (z < minZ) minZ = z
        if (x > maxX) maxX = x
        if (y > maxY) maxY = y
        if (z > maxZ) maxZ = z
      }

      if (prim.indices !== undefined) {
        const idxAcc = doc.accessors?.[prim.indices]
        if (
          idxAcc === undefined ||
          idxAcc.sparse !== undefined ||
          idxAcc.type !== 'SCALAR' ||
          typeof idxAcc.count !== 'number' ||
          !Number.isSafeInteger(idxAcc.count) ||
          idxAcc.count === 0 ||
          idxAcc.count % 3 !== 0 ||
          idxAcc.bufferView === undefined
        ) {
          throw new Error(`GLB index accessor ${prim.indices} is invalid`)
        }
        const compBytes =
          idxAcc.componentType === COMP_UNSIGNED_BYTE
            ? 1
            : idxAcc.componentType === COMP_UNSIGNED_SHORT
              ? 2
              : idxAcc.componentType === COMP_UNSIGNED_INT
                ? 4
                : 0
        if (compBytes === 0) throw new Error(`Unsupported GLB index componentType ${String(idxAcc.componentType)}`)
        const idxBv = doc.bufferViews?.[idxAcc.bufferView]
        if (idxBv === undefined || idxBv.buffer !== 0 || typeof idxBv.byteLength !== 'number') {
          throw new Error(`GLB index bufferView ${idxAcc.bufferView} is invalid`)
        }
        const idxStride = idxBv.byteStride ?? compBytes
        if (idxStride < compBytes) throw new Error('GLB index stride too small')
        const idxBase = (idxBv.byteOffset ?? 0) + (idxAcc.byteOffset ?? 0)
        const idxEnd = idxBase + (idxAcc.count - 1) * idxStride + compBytes
        const idxBvEnd = (idxBv.byteOffset ?? 0) + idxBv.byteLength
        if (idxBase < 0 || idxEnd > idxBvEnd || idxBvEnd > bin.length) {
          throw new Error('GLB index accessor exceeds BIN buffer bounds')
        }
        for (let i = 0; i < idxAcc.count; i += 1) {
          const off = idxBase + i * idxStride
          const v =
            compBytes === 1
              ? binView.getUint8(off)
              : compBytes === 2
                ? binView.getUint16(off, true)
                : binView.getUint32(off, true)
          if (v >= posAcc.count) {
            throw new Error(`GLB index ${v} out of range for ${posAcc.count} vertices`)
          }
        }
        totalTriangles += idxAcc.count / 3
      } else {
        if (posAcc.count % 3 !== 0) throw new Error('Non-indexed GLB primitive vertex count must be a multiple of 3')
        totalTriangles += posAcc.count / 3
      }
    }
  }

  if (totalVertices < 3 || totalTriangles < 1) {
    throw new Error('GLB produced no triangles')
  }
  const extent = Math.max(maxX - minX, maxY - minY, maxZ - minZ)
  if (!Number.isFinite(extent) || extent <= 1e-6) {
    throw new Error('GLB geometry collapsed to a single point')
  }

  let hasEmbeddedTexture = false
  let hasWebpTexture = false
  for (const img of doc.images ?? []) {
    if (img.bufferView === undefined) continue
    const isWebp = img.mimeType === 'image/webp'
    if (img.mimeType !== undefined && img.mimeType !== 'image/png' && !isWebp) {
      throw new Error(`Unsupported GLB embedded image mimeType: ${img.mimeType}`)
    }
    const bv = doc.bufferViews?.[img.bufferView]
    if (bv === undefined || bv.buffer !== 0 || typeof bv.byteLength !== 'number') {
      throw new Error(`GLB image bufferView ${img.bufferView} is invalid`)
    }
    const start = bv.byteOffset ?? 0
    const end = start + bv.byteLength
    if (start < 0 || end > bin.length) throw new Error('GLB embedded image exceeds BIN buffer bounds')
    if (isWebp) {
      checkWebp(bin.subarray(start, end))
      hasWebpTexture = true
    } else {
      decodePng(bin.subarray(start, end), { maxWidth: MAX_TEXTURE_SIDE, maxHeight: MAX_TEXTURE_SIDE })
    }
    hasEmbeddedTexture = true
  }

  return { vertices: totalVertices, triangles: totalTriangles, hasVertexColors, hasEmbeddedTexture, hasWebpTexture }
}

const fourCC = (bytes: Uint8Array, at: number): string => String.fromCharCode(...bytes.subarray(at, at + 4))

/**
 * Structural check of an embedded WebP (RIFF container, first chunk VP8 / VP8L / VP8X, canvas <= 4096 per side).
 * The app never decodes WebP itself: such a GLB always goes through sandboxed Blender, which re-exports PNG.
 */
function checkWebp(bytes: Uint8Array): void {
  // 25 bytes is the shortest container that holds a VP8L size; VP8 and VP8X need 30.
  if (bytes.length < 25 || bytes.length > MAX_WEBP_BYTES) throw new Error(`GLB WebP image size ${bytes.length} is out of range`)
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  if (fourCC(bytes, 0) !== 'RIFF' || fourCC(bytes, 8) !== 'WEBP') throw new Error('GLB image/webp is not a WebP file')
  const riffSize = view.getUint32(4, true)
  if (riffSize + 8 > bytes.length || riffSize < 17) throw new Error('GLB WebP RIFF size does not fit its bufferView')
  const chunk = fourCC(bytes, 12)
  // Every byte read below lies inside the first chunk, and the first chunk lies inside the RIFF container.
  const chunkSize = view.getUint32(16, true)
  const minChunk = chunk === 'VP8L' ? 5 : 10
  if (chunkSize < minChunk || 12 + chunkSize > riffSize) throw new Error('GLB WebP first chunk does not fit the RIFF container')
  let width: number
  let height: number
  if (chunk === 'VP8L') {
    if (bytes[20] !== 0x2f) throw new Error('GLB WebP VP8L signature is invalid')
    const bits = view.getUint32(21, true)
    width = (bits & 0x3fff) + 1
    height = ((bits >>> 14) & 0x3fff) + 1
  } else if (chunk === 'VP8X') {
    if (chunkSize !== 10) throw new Error('GLB WebP VP8X chunk size is not 10')
    width = (bytes[24]! | (bytes[25]! << 8) | (bytes[26]! << 16)) + 1
    height = (bytes[27]! | (bytes[28]! << 8) | (bytes[29]! << 16)) + 1
  } else if (chunk === 'VP8 ') {
    if ((bytes[20]! & 1) !== 0) throw new Error('GLB WebP VP8 frame is not a key frame')
    if (bytes[23] !== 0x9d || bytes[24] !== 0x01 || bytes[25] !== 0x2a) throw new Error('GLB WebP VP8 start code is invalid')
    width = view.getUint16(26, true) & 0x3fff
    height = view.getUint16(28, true) & 0x3fff
  } else {
    throw new Error(`GLB WebP first chunk ${JSON.stringify(chunk)} is not VP8, VP8L or VP8X`)
  }
  if (width < 1 || height < 1 || width > MAX_TEXTURE_SIDE || height > MAX_TEXTURE_SIDE) {
    throw new Error(`GLB WebP canvas ${width}x${height} exceeds ${MAX_TEXTURE_SIDE}x${MAX_TEXTURE_SIDE}`)
  }
}

/**
 * Strictly validates untrusted local-AI GLB bytes.
 * - When within Sims 4 compiler caps (`<= 25 MB` and `<= 65,535` vertices), parses and returns `mesh` via
 *   `src/main/studio3d/package/glb.ts` (`parseGlb`).
 * - When raw AI geometry exceeds LOD0 caps (up to `128 MB` / `1,000,000` vertices before Blender 3D-7 decimates it),
 *   runs full structural GLB validation (magic, chunks, accessors, indices, finite bounds, embedded PNG) and returns
 *   `needsDecimation: true` with `mesh: null` so the raw `glbBytes` can proceed safely to Blender cleanup.
 * - A GLB with an `EXT_texture_webp` image (trellis-cli v0.8.1) takes the same Blender path at any size, because
 *   `parseGlb` reads PNG only; Blender's cleanup bakes the texture and re-exports PNG.
 */
export function validateLocalOutputGlb(bytes: Uint8Array): GlbValidationResult {
  if (!(bytes instanceof Uint8Array) || bytes.byteLength === 0) {
    return { ok: false, detail: 'GLB output is empty' }
  }
  if (bytes.byteLength > MAX_RAW_AI_GLB_BYTES) {
    return { ok: false, detail: `GLB output is ${bytes.byteLength} bytes, exceeding raw AI cap ${MAX_RAW_AI_GLB_BYTES}` }
  }

  let container: ParsedGlbContainer
  let rawInfo: ReturnType<typeof inspectRawAiGlb>
  try {
    container = readGlbContainer(bytes)
    rawInfo = inspectRawAiGlb(container)
  } catch (err) {
    return { ok: false, detail: err instanceof Error ? err.message : 'GLB failed structural validation' }
  }

  const fitsCompilerCaps =
    bytes.byteLength <= COMPILER_CAPS.maxGlbBytes && rawInfo.vertices <= COMPILER_CAPS.maxVerticesPerLod

  // parseGlb reads PNG only and refuses every required extension, so a GLB that uses WebP always takes the
  // Blender path, which bakes and re-exports PNG.
  const usesWebp = rawInfo.hasWebpTexture || (container.doc.extensionsRequired ?? []).includes('EXT_texture_webp')
  if (!fitsCompilerCaps || usesWebp) {
    return {
      ok: true,
      mesh: null,
      needsDecimation: true,
      vertices: rawInfo.vertices,
      triangles: rawInfo.triangles,
      hasVertexColors: rawInfo.hasVertexColors,
      hasEmbeddedTexture: rawInfo.hasEmbeddedTexture
    }
  }

  try {
    const mesh = parseGlb(bytes)
    const vertices = mesh.positions.length / 3
    const triangles = mesh.indices.length / 3
    const dx = mesh.bounds.max[0] - mesh.bounds.min[0]
    const dy = mesh.bounds.max[1] - mesh.bounds.min[1]
    const dz = mesh.bounds.max[2] - mesh.bounds.min[2]
    if (!Number.isFinite(dx) || !Number.isFinite(dy) || !Number.isFinite(dz) || Math.max(dx, dy, dz) <= 1e-6) {
      return { ok: false, detail: 'GLB geometry collapsed to a single point' }
    }
    return {
      ok: true,
      mesh,
      needsDecimation: false,
      vertices,
      triangles,
      hasVertexColors: rawInfo.hasVertexColors,
      hasEmbeddedTexture: mesh.texture !== null
    }
  } catch (err) {
    return { ok: false, detail: err instanceof Error ? err.message : 'GLB failed package/glb.ts validation' }
  }
}

/**
 * Maps known failure patterns from a local runner's exit code and log tail to a clean failure code.
 */
export function diagnoseRunnerLog(
  exitCode: number,
  logTail: string
): { why: LocalAiFailureCode; detail: string } {
  const lower = logTail.toLowerCase()
  // Windows STATUS_DLL_NOT_FOUND (0xC0000135 = -1073741515 / 3221225781)
  if (
    exitCode === -1073741515 ||
    exitCode === 0xc0000135 ||
    (lower.includes('msvcp140.dll') && lower.includes('not found')) ||
    (lower.includes('vcruntime140') && lower.includes('not found'))
  ) {
    return { why: 'vcpp-missing', detail: `runner exited ${exitCode} (missing VC++ runtime DLL)` }
  }
  // Windows STATUS_ACCESS_VIOLATION (0xC0000005 = -1073741819 / 3221225477) with msvcp140 hint
  if (
    (exitCode === -1073741819 || exitCode === 0xc0000005) &&
    (lower.includes('msvcp140') || lower.includes('onnxruntime'))
  ) {
    return { why: 'vcpp-too-old', detail: 'runner crashed with 0xC0000005 (likely old msvcp140.dll)' }
  }
  if (
    lower.includes('cuda out of memory') ||
    lower.includes('outofmemoryerror') ||
    (lower.includes('ggml_cuda') && lower.includes('out of memory')) ||
    (lower.includes('failed to allocate') && lower.includes('cuda'))
  ) {
    return { why: 'vram-low', detail: `runner exited ${exitCode} (CUDA out of memory)` }
  }
  if (
    lower.includes('cuda driver version is insufficient') ||
    lower.includes('cudaerrorinsufficientdriver') ||
    lower.includes('no kernel image is available') ||
    lower.includes('no cuda-capable device') ||
    lower.includes('gpu is unavailable')
  ) {
    return { why: 'driver-too-old', detail: `runner exited ${exitCode} (CUDA driver or GPU unavailable)` }
  }
  const snippet = logTail.trim().split(/\r?\n/).slice(-3).join(' | ').slice(0, 240)
  return {
    why: 'runner-failed',
    detail: snippet !== '' ? `runner exited ${exitCode}: ${snippet}` : `runner exited ${exitCode}`
  }
}

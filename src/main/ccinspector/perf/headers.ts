// Bounded header parsers for v0.10.0 CC performance check (docs/plan/v0.10.0-cc-perf-and-townie-fixer.md §5.1.2).
// Pure functions over prefix bytes: never throw, return parsed counts/sizes or null on any truncation or failed check.
import { CC_PERF_TYPES } from '../../../shared/ccv2.ts'

export const HEADER_LIMITS = {
  maxVertexCount: 2_000_000,
  maxPrimitiveCount: 4_000_000,
  maxFormatCount: 32,
  maxMeshCount: 512,
  maxLodCount: 512,
  maxPictureSide: 16_384,
  maxMipCount: 16,
  maxRcolChunks: 4_096,
  maxRcolExternals: 4_096
} as const

export interface RcolKey {
  type: number
  group: number
  instance: bigint
}

export interface MlodHeaderFacts {
  version: number
  meshCount: number
  triangles: number
  vertexCount: number
}

export type ModlMlodLink =
  | { kind: 'external'; key: RcolKey }
  | { kind: 'internal'; mlod: MlodHeaderFacts }

export interface ModlHeaderFacts {
  version: number
  lodCount: number
  lowestLodId: number
  mostDetailed: ModlMlodLink
}

export interface GeomHeaderFacts {
  version: number
  vertexCount: number
  formatCount: number
  bytesPerVertex: number
  headerEndInChunk: number
  headerEndInResource: number
}

export interface PictureHeaderFacts {
  width: number
  height: number
  mipCount: number
}

interface PrefixRcolChunkEntry {
  index: number
  position: number
  length: number
}

interface PrefixRcol {
  version: number
  publicChunks: number
  externalKeys: RcolKey[]
  chunks: PrefixRcolChunkEntry[]
}

const VALID_DDS_FOURCC = new Set(['DST1', 'DST5', 'DXT1', 'DXT5'])

function ascii4(bytes: Uint8Array, offset: number): string {
  if (offset < 0 || offset + 4 > bytes.byteLength) return ''
  return String.fromCharCode(bytes[offset]!, bytes[offset + 1]!, bytes[offset + 2]!, bytes[offset + 3]!)
}

/** True iff `side` is an integer power of two in [1, 16_384]. */
export function isValidPictureSide(side: number): boolean {
  return Number.isInteger(side) && side >= 1 && side <= HEADER_LIMITS.maxPictureSide && (side & (side - 1)) === 0
}

/**
 * Parses an RCOL header, external key table, and chunk index from a bounded prefix without requiring later chunks
 * (such as vertex/index buffers) to fit inside `prefix`. Returns null on any truncation or out-of-range header count.
 */
function parseRcolPrefix(prefix: Uint8Array): PrefixRcol | null {
  if (prefix.byteLength < 20) return null
  const view = new DataView(prefix.buffer, prefix.byteOffset, prefix.byteLength)
  const version = view.getUint32(0, true)
  const publicChunks = view.getInt32(4, true)
  const externalCount = view.getInt32(12, true)
  const internalCount = view.getInt32(16, true)

  if (
    publicChunks < 0 ||
    externalCount < 0 ||
    internalCount < 1 ||
    publicChunks > internalCount ||
    internalCount > HEADER_LIMITS.maxRcolChunks ||
    externalCount > HEADER_LIMITS.maxRcolExternals
  ) {
    return null
  }

  const headerEnd = 20 + internalCount * 16 + externalCount * 16 + internalCount * 8
  if (headerEnd > prefix.byteLength) return null

  let pos = 20 + internalCount * 16
  const externalKeys: RcolKey[] = []
  for (let i = 0; i < externalCount; i += 1) {
    const instance = view.getBigUint64(pos, true)
    const type = view.getUint32(pos + 8, true) >>> 0
    const group = view.getUint32(pos + 12, true) >>> 0
    externalKeys.push({ type, group, instance })
    pos += 16
  }

  const chunks: PrefixRcolChunkEntry[] = []
  for (let i = 0; i < internalCount; i += 1) {
    const position = view.getUint32(pos, true) >>> 0
    const length = view.getInt32(pos + 4, true)
    pos += 8
    if (length < 0 || position < headerEnd) return null
    chunks.push({ index: i, position, length })
  }

  return { version, publicChunks, externalKeys, chunks }
}

/** Finds the first chunk whose 4-byte tag inside `prefix` equals `expectedTag`, along with its available slice. */
function findRcolChunk(
  prefix: Uint8Array,
  rcol: PrefixRcol,
  expectedTag: string
): { entry: PrefixRcolChunkEntry; slice: Uint8Array } | null {
  for (const entry of rcol.chunks) {
    if (entry.length < 4 || entry.position + 4 > prefix.byteLength) continue
    if (ascii4(prefix, entry.position) === expectedTag) {
      const end = Math.min(prefix.byteLength, entry.position + entry.length)
      return { entry, slice: prefix.subarray(entry.position, end) }
    }
  }
  return null
}

/** Parses an MLOD chunk body (starting at 'MLOD'). Reference: studio3d/package/decode.ts decodeMlodChunk. */
function parseMlodChunkBody(chunk: Uint8Array): MlodHeaderFacts | null {
  if (chunk.byteLength < 12) return null
  if (ascii4(chunk, 0) !== 'MLOD') return null
  const view = new DataView(chunk.buffer, chunk.byteOffset, chunk.byteLength)
  const version = view.getUint32(4, true)
  const meshCount = view.getInt32(8, true)
  if (meshCount < 0 || meshCount > HEADER_LIMITS.maxMeshCount) return null

  let pos = 12
  let totalTriangles = 0
  let totalVertices = 0
  for (let i = 0; i < meshCount; i += 1) {
    if (pos + 4 > chunk.byteLength) return null
    const entrySize = view.getUint32(pos, true) >>> 0
    pos += 4
    if (entrySize < 48 || pos + entrySize > chunk.byteLength) return null
    const vertexCount = view.getInt32(pos + 40, true)
    const primitiveCount = view.getInt32(pos + 44, true)
    if (
      vertexCount < 0 ||
      vertexCount > HEADER_LIMITS.maxVertexCount ||
      primitiveCount < 0 ||
      primitiveCount > HEADER_LIMITS.maxPrimitiveCount
    ) {
      return null
    }
    totalVertices += vertexCount
    totalTriangles += primitiveCount
    if (totalVertices > HEADER_LIMITS.maxVertexCount || totalTriangles > HEADER_LIMITS.maxPrimitiveCount) {
      return null
    }
    pos += entrySize
  }

  return {
    version,
    meshCount,
    triangles: totalTriangles,
    vertexCount: totalVertices
  }
}

/**
 * Reads an MLOD resource prefix: RCOL header + chunk index, then the MLOD chunk's mesh table.
 * Returns total triangles (sum of primitiveCount) and total vertices (sum of vertexCount), or null.
 */
export function parseMlodHeader(prefix: Uint8Array): MlodHeaderFacts | null {
  const rcol = parseRcolPrefix(prefix)
  if (!rcol) return null
  const found = findRcolChunk(prefix, rcol, 'MLOD')
  if (!found) return null
  return parseMlodChunkBody(found.slice)
}

function sameModlLink(a: ModlMlodLink, b: ModlMlodLink): boolean {
  if (a.kind !== b.kind) return false
  if (a.kind === 'external' && b.kind === 'external') {
    return a.key.type === b.key.type && a.key.group === b.key.group && a.key.instance === b.key.instance
  }
  if (a.kind === 'internal' && b.kind === 'internal') {
    return a.mlod.triangles === b.mlod.triangles && a.mlod.vertexCount === b.mlod.vertexCount
  }
  return false
}

function resolveModlLodTarget(
  prefix: Uint8Array,
  rcol: PrefixRcol,
  holderIndex: number,
  mlodRef: number
): ModlMlodLink | null {
  const ref = mlodRef >>> 0
  if (ref === 0) return null
  const nibble = ref >>> 28
  const n = ref & 0x0fffffff
  if (n === 0) return null

  if (nibble === 0x3) {
    // Delayed external ref (1-based index into RCOL externalKeys).
    const key = rcol.externalKeys[n - 1]
    if (!key || key.type !== CC_PERF_TYPES.MLOD || key.instance === 0n) return null
    return { kind: 'external', key }
  }

  if (nibble === 0x0 || nibble === 0x1) {
    const s4piIndex = nibble === 0x0 ? n - 1 : n - 1 + rcol.publicChunks
    const relativeIndex = nibble === 0x1 ? holderIndex + n : null
    // A candidate is any in-range chunk whose tag reads 'MLOD', parsed or not, so a truncated or broken
    // second candidate still makes the link ambiguous instead of silently picking the other one.
    const mlodTagged = (idx: number | null): PrefixRcolChunkEntry | null => {
      if (idx === null || idx < 0 || idx >= rcol.chunks.length) return null
      const entry = rcol.chunks[idx]!
      if (entry.length < 4 || entry.position + 4 > prefix.byteLength) return null
      return ascii4(prefix, entry.position) === 'MLOD' ? entry : null
    }
    const a = mlodTagged(s4piIndex)
    const b = relativeIndex !== null && relativeIndex !== s4piIndex ? mlodTagged(relativeIndex) : null
    if (a && b) return null // ambiguous internal ref
    const picked = a ?? b
    if (!picked || picked.length < 12) return null
    const slice = prefix.subarray(picked.position, Math.min(prefix.byteLength, picked.position + picked.length))
    const mlod = parseMlodChunkBody(slice)
    return mlod ? { kind: 'internal', mlod } : null
  }

  return null
}

/**
 * Reads a MODL resource prefix: RCOL header + MODL chunk, picking the most detailed MLOD (lowest lodId).
 * Returns null if the layout is unsupported, truncated, has no LODs, or has an ambiguous lowest-LOD link.
 * Reference: studio3d/package/decode.ts decodeModlChunk & resolveModl.
 */
export function parseModlHeader(prefix: Uint8Array): ModlHeaderFacts | null {
  const rcol = parseRcolPrefix(prefix)
  if (!rcol) return null
  const found = findRcolChunk(prefix, rcol, 'MODL')
  if (!found) return null

  const chunk = found.slice
  if (chunk.byteLength < 36) return null
  const view = new DataView(chunk.buffer, chunk.byteOffset, chunk.byteLength)
  const version = view.getUint32(4, true)
  const lodCount = view.getInt32(8, true)
  if (lodCount <= 0 || lodCount > HEADER_LIMITS.maxLodCount) return null

  // 12 (tag+version+lodCount) + 24 (bounds: 6 f32) = 36
  let pos = 36
  if (version >= 0x300) {
    pos += 20 // 20 opaque bytes in Sims 4 MODL
  } else if (version >= 0x102) {
    return null // Sims 3 layout
  }

  if (pos + lodCount * 20 > chunk.byteLength) return null

  let lowestLodId = Number.POSITIVE_INFINITY
  const bestRefs: number[] = []
  for (let i = 0; i < lodCount; i += 1) {
    const mlodRef = view.getUint32(pos, true) >>> 0
    const lodId = view.getUint32(pos + 8, true) >>> 0
    pos += 20
    if (lodId < lowestLodId) {
      lowestLodId = lodId
      bestRefs.length = 0
      bestRefs.push(mlodRef)
    } else if (lodId === lowestLodId) {
      bestRefs.push(mlodRef)
    }
  }

  let resolved: ModlMlodLink | null = null
  for (const rawRef of bestRefs) {
    const target = resolveModlLodTarget(prefix, rcol, found.entry.index, rawRef)
    if (!target) return null
    if (!resolved) {
      resolved = target
    } else if (!sameModlLink(resolved, target)) {
      return null // ambiguous tie at lowest lodId
    }
  }

  if (!resolved) return null
  return {
    version,
    lodCount,
    lowestLodId,
    mostDetailed: resolved
  }
}

/**
 * Reads a GEOM resource prefix (provisional §5.1.2 layout): RCOL header + GEOM chunk header up through the
 * vertex-format descriptors. Verifies counts and that `headerEnd + vertexCount * bytesPerVertex < memSize`
 * (and fits before the face table in the chunk). Returns null on any failed self-check or truncation.
 */
export function parseGeomHeader(prefix: Uint8Array, memSize: number): GeomHeaderFacts | null {
  if (!Number.isSafeInteger(memSize) || memSize <= 0) return null
  const rcol = parseRcolPrefix(prefix)
  if (!rcol) return null
  const found = findRcolChunk(prefix, rcol, 'GEOM')
  if (!found) return null

  const chunk = found.slice
  // Minimum before embeddedId branch: 'GEOM'(4) + version(4) + tgiOffset(4) + tgiSize(4) + embeddedId(4) = 20
  if (chunk.byteLength < 20) return null
  const view = new DataView(chunk.buffer, chunk.byteOffset, chunk.byteLength)
  const version = view.getUint32(4, true)
  const embeddedId = view.getUint32(16, true)

  let pos = 20
  if (embeddedId !== 0) {
    if (pos + 4 > chunk.byteLength) return null
    const embeddedSize = view.getUint32(pos, true) >>> 0
    pos += 4
    if (pos + embeddedSize > chunk.byteLength) return null
    pos += embeddedSize
  }

  // mergeGroup(4) + sortOrder(4) + vertexCount(4) + formatCount(4) = 16
  if (pos + 16 > chunk.byteLength) return null
  pos += 8 // skip mergeGroup, sortOrder
  const vertexCount = view.getInt32(pos, true)
  const formatCount = view.getInt32(pos + 4, true)
  pos += 8

  if (
    vertexCount < 0 ||
    vertexCount > HEADER_LIMITS.maxVertexCount ||
    formatCount < 1 ||
    formatCount > HEADER_LIMITS.maxFormatCount
  ) {
    return null
  }

  if (pos + formatCount * 9 > chunk.byteLength) return null
  let bytesPerVertex = 0
  for (let i = 0; i < formatCount; i += 1) {
    const width = view.getUint8(pos + 8)
    if (width === 0) return null
    bytesPerVertex += width
    pos += 9
  }

  const headerEndInChunk = pos
  const headerEndInResource = found.entry.position + headerEndInChunk
  const vertexBytes = vertexCount * bytesPerVertex

  // Face table follows the vertex block, so vertex data must end strictly before memSize (and chunk end).
  if (headerEndInResource + vertexBytes >= memSize) return null
  if (headerEndInChunk + vertexBytes >= found.entry.length) return null

  return {
    version,
    vertexCount,
    formatCount,
    bytesPerVertex,
    headerEndInChunk,
    headerEndInResource
  }
}

/**
 * Reads a 128-byte DDS/DST header. Reference: studio3d/package/decode.ts decodeDst.
 */
export function parseDstHeader(prefix: Uint8Array): PictureHeaderFacts | null {
  if (prefix.byteLength < 128) return null
  if (ascii4(prefix, 0) !== 'DDS ') return null
  const view = new DataView(prefix.buffer, prefix.byteOffset, prefix.byteLength)
  if (view.getUint32(4, true) !== 124) return null
  if (view.getUint32(76, true) !== 32) return null
  const fourCC = ascii4(prefix, 84)
  if (!VALID_DDS_FOURCC.has(fourCC)) return null

  const height = view.getUint32(12, true) >>> 0
  const width = view.getUint32(16, true) >>> 0
  const mipCount = view.getUint32(28, true) >>> 0
  if (mipCount > HEADER_LIMITS.maxMipCount) return null
  if (!isValidPictureSide(width) || !isValidPictureSide(height)) return null

  return { width, height, mipCount }
}

/**
 * Reads an RLE2 or RLES header (provisional §5.1.2 layout): 'DXT5', 'RLE2'|'RLES', u16 width, u16 height, u16 mipCount.
 */
export function parseRleHeader(
  prefix: Uint8Array,
  expectedKind?: 'RLE2' | 'RLES'
): PictureHeaderFacts | null {
  if (prefix.byteLength < 14) return null
  if (ascii4(prefix, 0) !== 'DXT5') return null
  const kind = ascii4(prefix, 4)
  if (expectedKind !== undefined) {
    if (kind !== expectedKind) return null
  } else if (kind !== 'RLE2' && kind !== 'RLES') {
    return null
  }

  const view = new DataView(prefix.buffer, prefix.byteOffset, prefix.byteLength)
  const width = view.getUint16(8, true)
  const height = view.getUint16(10, true)
  const mipCount = view.getUint16(12, true)
  if (mipCount > HEADER_LIMITS.maxMipCount) return null
  if (!isValidPictureSide(width) || !isValidPictureSide(height)) return null

  return { width, height, mipCount }
}

/**
 * Reads an LRLE header (provisional §5.1.2 layout): 'LRLE', u32 version, u16 width, u16 height, u32 mipCount.
 */
export function parseLrleHeader(prefix: Uint8Array): PictureHeaderFacts | null {
  if (prefix.byteLength < 16) return null
  if (ascii4(prefix, 0) !== 'LRLE') return null

  const view = new DataView(prefix.buffer, prefix.byteOffset, prefix.byteLength)
  const width = view.getUint16(8, true)
  const height = view.getUint16(10, true)
  const mipCount = view.getUint32(12, true) >>> 0
  if (mipCount > HEADER_LIMITS.maxMipCount) return null
  if (!isValidPictureSide(width) || !isValidPictureSide(height)) return null

  return { width, height, mipCount }
}

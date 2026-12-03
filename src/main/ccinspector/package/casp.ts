// Minimal, fail-soft CASP (0x034AEECB) header & TGI key-table decoder (docs/plan/v0.8.0-cc-inspector.md §4.3).
// Finds the key table from its offset rather than walking the version-specific body, so unknown CASP versions
// still yield their GEOM references. Never throws.
import { CC_TYPES } from '../../../shared/ccinspector.ts'
import { formatInstanceHex } from './reader.ts'
import { sanitizeCcName } from './stbl.ts'

export interface CcResourceRef {
  type: number
  group: number
  instance: bigint
  instanceHex: string
}

export interface DecodedCaspMeta {
  read: 'full' | 'partial'
  version: number
  name: string | null
  geomRefs: CcResourceRef[]
  keys: CcResourceRef[]
}

export type CaspDecodeResult = { ok: true; value: DecodedCaspMeta } | { ok: false; why: string }

/**
 * Resource types commonly referenced in a Sims 4 CASP TGI key table.
 * Used to verify the key-table layout and distinguish full vs partial reads (§4.3).
 */
const KNOWN_CASP_KEY_TYPES = new Set<number>([
  CC_TYPES.GEOM, // 0x015A1849
  CC_TYPES.CASP, // 0x034AEECB
  0x00b2d882, // DST texture
  0x3453cf95, // RLE2 diffuse/shadow texture
  0x2bc04edf, // LRLE texture
  0xba856c78, // RLES specular texture
  0xac16fbec, // RMAP region map
  0x062c8204, // BGEO blend geometry
  0xdb43e069, // DMAP deformer map
  0x0354796a, // SIMO / SkinTone / CAS overlay
  0x0418fe2a, // SMOD SimModifier
  0x8eaf13de, // RIG
  0x71bdb8a2 // CASP swatch / extra resource
])

/** Reads a .NET 7-bit-encoded unsigned integer (at most 5 bytes). Returns null if truncated or invalid. */
function read7BitLength(bytes: Uint8Array, offset: number): { length: number; next: number } | null {
  let value = 0
  let shift = 0
  let pos = offset
  for (let i = 0; i < 5; i += 1) {
    if (pos >= bytes.byteLength) return null
    const byte = bytes[pos]!
    pos += 1
    value |= (byte & 0x7f) << shift
    if ((byte & 0x80) === 0) {
      return value >= 0 ? { length: value, next: pos } : null
    }
    shift += 7
  }
  return null
}

/** Decodes a big-endian UTF-16 string used by CASP partName, fail-soft. */
function readCaspPartName(bytes: Uint8Array, offset: number, limit: number): string | null {
  const lenRead = read7BitLength(bytes, offset)
  if (!lenRead) return null
  const byteLen = lenRead.length
  if (byteLen === 0 || byteLen % 2 !== 0 || byteLen > 1024) return null
  if (lenRead.next + byteLen > limit) return null
  let text = ''
  for (let i = 0; i < byteLen; i += 2) {
    const codeUnit = (bytes[lenRead.next + i]! << 8) | bytes[lenRead.next + i + 1]!
    text += String.fromCharCode(codeUnit)
  }
  return sanitizeCcName(text)
}

type KeyOrder = 'itg' | 'igt' | 'tgi'

function parseKeyTable(
  view: DataView,
  start: number,
  count: number,
  order: KeyOrder
): { keys: CcResourceRef[]; knownMatches: number } {
  const keys: CcResourceRef[] = []
  let knownMatches = 0
  let pos = start
  for (let i = 0; i < count; i += 1) {
    let type: number
    let group: number
    let instance: bigint
    if (order === 'itg') {
      instance = view.getBigUint64(pos, true)
      type = view.getUint32(pos + 8, true) >>> 0
      group = view.getUint32(pos + 12, true) >>> 0
    } else if (order === 'igt') {
      instance = view.getBigUint64(pos, true)
      group = view.getUint32(pos + 8, true) >>> 0
      type = view.getUint32(pos + 12, true) >>> 0
    } else {
      type = view.getUint32(pos, true) >>> 0
      group = view.getUint32(pos + 4, true) >>> 0
      instance = view.getBigUint64(pos + 8, true)
    }
    pos += 16
    if (KNOWN_CASP_KEY_TYPES.has(type)) {
      knownMatches += 1
    }
    keys.push({
      type,
      group,
      instance,
      instanceHex: formatInstanceHex(instance)
    })
  }
  return { keys, knownMatches }
}

/**
 * Decodes a CASP resource header and TGI key table.
 * Full read requires: the TGI table ends cleanly at bytes.byteLength AND at least one key has a known type.
 * Anything else with a readable header returns read: 'partial' (listed, never mesh-checked).
 */
export function decodeCaspMeta(bytes: Uint8Array): CaspDecodeResult {
  if (bytes.byteLength < 12) {
    return { ok: false, why: 'too-short' }
  }
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  const version = view.getUint32(0, true)
  const tgiOffset = view.getUint32(4, true)

  // Absolute offset of the TGI list: 8 bytes after start of resource (after version + tgiOffset).
  const tablePos = 8 + tgiOffset
  const nameLimit = Math.min(bytes.byteLength, tablePos >= 12 ? tablePos : bytes.byteLength)
  const name = readCaspPartName(bytes, 12, nameLimit)

  // Check if TGI table starts in bounds and ends at the exact byte length of the resource.
  if (tablePos < 12 || tablePos >= bytes.byteLength) {
    return { ok: true, value: { read: 'partial', version, name, geomRefs: [], keys: [] } }
  }

  const count = bytes[tablePos]!
  const entriesStart = tablePos + 1
  const expectedEnd = entriesStart + count * 16
  if (count === 0 || expectedEnd !== bytes.byteLength) {
    return { ok: true, value: { read: 'partial', version, name, geomRefs: [], keys: [] } }
  }

  // Standard Sims 4 CASP TGI list is ITG (instance, type, group); fall back to IGT then TGI if needed (measure in L6).
  let best = parseKeyTable(view, entriesStart, count, 'itg')
  if (best.knownMatches === 0) {
    const igt = parseKeyTable(view, entriesStart, count, 'igt')
    if (igt.knownMatches > best.knownMatches) best = igt
  }
  if (best.knownMatches === 0) {
    const tgi = parseKeyTable(view, entriesStart, count, 'tgi')
    if (tgi.knownMatches > best.knownMatches) best = tgi
  }

  if (best.knownMatches === 0) {
    return { ok: true, value: { read: 'partial', version, name, geomRefs: [], keys: [] } }
  }

  const geomRefs = best.keys.filter((k) => k.type === CC_TYPES.GEOM && k.instance !== 0n)
  return {
    ok: true,
    value: {
      read: 'full',
      version,
      name,
      geomRefs,
      keys: best.keys
    }
  }
}

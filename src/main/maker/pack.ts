import { createHash } from 'node:crypto'
import { deflateSync } from 'node:zlib'
import { zipSync, type Zippable } from 'fflate'
import {
  validateArchiveEntryPath,
  validatePythonModFiles,
  validateTuningXmlFiles,
  type PythonFileInput,
  type SafetyViolation
} from './safety-validator.ts'
import { SIMDATA_RESOURCE_TYPE } from '../simdata/index.ts'
import { buildCompanionSimData, COMPANION_TUNING_TYPES, type CompanionTuningType } from './simdata-gen.ts'

const FNV32_OFFSET = 0x811c9dc5
const FNV32_PRIME = 0x01000193
const FNV64_OFFSET = 0xcbf29ce484222325n
const FNV64_PRIME = 0x00000100000001b3n
const UINT32_HIGH_BIT = 0x80000000n
const UINT32_MASK = 0xffffffffn
const UINT64_MASK = 0xffffffffffffffffn
const UINT64_HIGH_BIT = 0x8000000000000000n
const STBL_INSTANCE_LOW_MASK = 0x00ffffffffffffffn

const STBL_HEADER_SIZE = 21
const STBL_VERSION = 5
const MAX_UINT16 = 0xffff
const MAX_UINT32 = 0xffffffff
const MAX_STORED_SIZE = 0x7fffffff

const DBPF_HEADER_SIZE = 96
const DBPF_INDEX_ENTRY_SIZE = 32
const DBPF_MAX_INDEX_BYTES = 64 * 1024 * 1024
const DBPF_COMPRESSION_NONE = 0x0000
const DBPF_COMPRESSION_ZLIB = 0x5a42
const DBPF_COMMITTED = 0x0001

const STALE_PYC_BYTES = 16
const DETERMINISTIC_ZIP_MTIME = new Date(2025, 0, 1, 0, 0, 0)

const UTF8_ENCODER = new TextEncoder()

export const STBL_TYPE = 0x220557da
export const STBL_GROUP = 0x80000000

export const TUNING_TYPE_IDS: Readonly<Record<string, number>> = {
  buff: 0x6017e896,
  trait: 0xcb5fddc7,
  interaction: 0xe882d22f,
  snippet: 0x7df2169c,
  recipe: 0xeb97f823,
  action: 0x0c772e27,
  loot: 0x0c772e27,
  statistic: 0x339bc5bd,
  commodity: 0x339bc5bd,
  broadcaster: 0xdebafb73,
  career: 0x73996beb,
  career_level: 0x2c70adf8,
  career_track: 0x48c75ce3,
  aspiration: 0x28b64675,
  aspiration_track: 0xc020fcad,
  whim: 0x749a0636,
  situation: 0xfbc3aeeb,
  situation_job: 0x9c07855f,
  situation_goal: 0x598f28e7,
  object: 0xb61de6b4,
  object_state: 0x5b02819e,
  club_seed: 0x2f59b437,
  role_state: 0x0e4d15fb,
  reward: 0x6fa49828,
  holiday_tradition: 0x3fcd2486,
  venue: 0xe6bbd7de,
  zone_modifier: 0x3c1d8799,
  relbit: 0x0904df10,
  pie_menu_category: 0x03e9d964,
  mood: 0xba7b60b8,
  objective: 0x0069453e,
  module: 0x03b33ddf,
  tuning: 0x03b33ddf
}

/**
 * Tuning types whose instance IDs must fit in 32 bits (docs/research/v070-spikes.md §2.2). `trait`, `reward`,
 * `aspiration` and `relbit` are whole types here; S4TK lists the same rule by class, so classes are checked too.
 */
const TUNING_TYPES_32BIT: ReadonlySet<number> = new Set([
  TUNING_TYPE_IDS.trait!,
  TUNING_TYPE_IDS.reward!,
  TUNING_TYPE_IDS.aspiration!,
  TUNING_TYPE_IDS.relbit!
])

/** S4TK `BIT_RESTRICTIONS` 32-bit classes (`c=`), sims4toolkit/validation @ eb477092 `constants.ts`. */
const TUNING_CLASSES_32BIT: ReadonlySet<string> = new Set([
  'Preference',
  'Reward',
  'HouseholdReward',
  'SimReward',
  'RelationshipBit',
  'SocialContextBit',
  'Aspiration',
  'AspirationAssignment',
  'AspirationBasic',
  'AspirationCareer',
  'AspirationGig',
  'AspirationFamilialTrigger',
  'AspirationNotification',
  'AspirationOrganizationTask',
  'AspirationSimInfoPanel',
  'AspirationWhimSet',
  'ObjectivelessWhimSet',
  'TimedAspiration',
  'ZoneDirectorEventListener'
])

/** S4TK's 31-bit class. A 31-bit ID cannot carry the custom-content high bit, so these are refused. */
const TUNING_CLASSES_31BIT: ReadonlySet<string> = new Set(['DevelopmentalMilestone'])

export interface StblEntry {
  key: number
  text: string
}

export interface DbpfResourceInput {
  type: number
  group: number
  instance: bigint
  data: Uint8Array
  compress?: boolean
}

export interface TuningResourceSpec {
  path: string
  xml: string
  resourceType?: string
  group?: number
  instance?: bigint
}

export interface StblStringInput {
  key?: number
  keyName?: string
  text: string
}

/** What `packTuningPackage` did about companion SimData, so callers can show what was left out. */
export interface SimDataReport {
  companions: { path: string; schema: string; group: number; instance: bigint }[]
  /** Tunings of a SimData type that got no companion (no measured schema for their class, or no usable name). */
  skipped: { path: string; reason: string }[]
  /** Tunables the XML set that the companion leaves empty. */
  dropped: { path: string; column: string; reason: string }[]
}

export type PackResult =
  | { ok: true; bytes: Uint8Array; sha256: string; simData?: SimDataReport }
  | { ok: false; why: 'safety-blocked' | 'pack-error'; detail: string; violations?: readonly SafetyViolation[] }

function isUint32(value: number): boolean {
  return Number.isInteger(value) && value >= 0 && value <= MAX_UINT32
}

function isUint64(value: bigint): boolean {
  return typeof value === 'bigint' && value >= 0n && value <= UINT64_MASK
}

function sha256Hex(bytes: Uint8Array): string {
  return createHash('sha256').update(bytes).digest('hex')
}

function formatError(err: unknown): string {
  return err instanceof Error ? err.message : String(err)
}

function formatViolationSummary(violations: readonly SafetyViolation[]): string {
  const first = violations[0]
  if (first === undefined) return 'Safety validation failed'
  const loc = first.file === '' ? '' : first.line === null ? `${first.file}: ` : `${first.file}:${first.line}: `
  const extra = violations.length > 1 ? ` (+${violations.length - 1} more)` : ''
  return `${loc}${first.detail}${extra}`
}

/** FNV-1 32-bit hash (multiply then XOR) on lowercased UTF-16 code units. Used for STBL keys. */
export function fnv32(text: string): number {
  const lower = text.toLowerCase()
  let h = FNV32_OFFSET
  for (let i = 0; i < lower.length; i += 1) {
    h = Math.imul(h, FNV32_PRIME) >>> 0
    h = (h ^ lower.charCodeAt(i)) >>> 0
  }
  return h >>> 0
}

/** FNV-1 32-bit hash with the high bit set, used for 32-bit Sims 4 trait/tuning IDs. */
export function fnv32HighBit(text: string): number {
  return (fnv32(text) | 0x80000000) >>> 0
}

/** FNV-1 64-bit hash (multiply then XOR) on lowercased UTF-16 code units. */
export function fnv64(text: string): bigint {
  const lower = text.toLowerCase()
  let h = FNV64_OFFSET
  for (let i = 0; i < lower.length; i += 1) {
    h = ((h * FNV64_PRIME) & UINT64_MASK) ^ BigInt(lower.charCodeAt(i))
  }
  return h
}

/** FNV-1 64-bit hash with the high bit set, used for 64-bit Sims 4 tuning IDs. */
export function fnv64HighBit(text: string): bigint {
  return fnv64(text) | UINT64_HIGH_BIT
}

/**
 * FNV-1 64-bit hash with bit 63 clear and bit 62 set (0x4000000000000000..0x7fffffffffffffff), wholly above EA's
 * largest catalog ID. The 63-bit twin of the 31-bit custom ID rule. Live Sims 4 1.129: an OBJD/COBJ with bit 63 set
 * shows every swatch chip but places the first swatch's texture for all of them; bit 63 clear switches cleanly.
 */
export function fnv64Bit62(text: string): bigint {
  return (fnv64(text) & 0x3fffffffffffffffn) | 0x4000000000000000n
}

/** Builds a 64-bit STBL instance ID with the locale byte in the top byte (English = 0x00). */
export function stblInstanceId(name: string, localeByte = 0x00): bigint {
  if (!Number.isInteger(localeByte) || localeByte < 0 || localeByte > 0xff) {
    throw new Error(`Invalid STBL locale byte: ${String(localeByte)}`)
  }
  return (BigInt(localeByte & 0xff) << 56n) | (fnv64(name) & STBL_INSTANCE_LOW_MASK)
}

/** Encodes a Sims 4 STBL v5 binary resource. */
export function encodeStbl(entries: readonly StblEntry[]): Uint8Array {
  if (!Array.isArray(entries)) {
    throw new Error('STBL entries must be an array')
  }

  const seenKeys = new Set<number>()
  const encoded: { key: number; bytes: Uint8Array }[] = []
  let mnStringLength = 0
  let bodyBytes = 0

  for (let i = 0; i < entries.length; i += 1) {
    const entry = entries[i]!
    if (!isUint32(entry.key)) {
      throw new Error(`Invalid STBL key at index ${i}: ${String(entry.key)}`)
    }
    if (seenKeys.has(entry.key)) {
      throw new Error(`Duplicate STBL key: 0x${entry.key.toString(16).padStart(8, '0')}`)
    }
    seenKeys.add(entry.key)

    if (typeof entry.text !== 'string') {
      throw new Error(`Invalid STBL text at index ${i}: expected string`)
    }
    const bytes = UTF8_ENCODER.encode(entry.text)
    if (bytes.length > MAX_UINT16) {
      throw new Error(`STBL string at index ${i} exceeds 65535 UTF-8 bytes (${bytes.length})`)
    }
    mnStringLength += bytes.length + 1
    if (mnStringLength > MAX_UINT32) {
      throw new Error('STBL total string length exceeds uint32 limit')
    }
    bodyBytes += 7 + bytes.length
    encoded.push({ key: entry.key, bytes })
  }

  const out = new Uint8Array(STBL_HEADER_SIZE + bodyBytes)
  const view = new DataView(out.buffer, out.byteOffset, out.byteLength)

  out[0] = 0x53 // S
  out[1] = 0x54 // T
  out[2] = 0x42 // B
  out[3] = 0x4c // L
  view.setUint16(4, STBL_VERSION, true)
  view.setUint8(6, 0)
  view.setBigUint64(7, BigInt(encoded.length), true)
  view.setUint16(15, 0, true)
  view.setUint32(17, mnStringLength >>> 0, true)

  let offset = STBL_HEADER_SIZE
  for (const item of encoded) {
    view.setUint32(offset, item.key >>> 0, true)
    view.setUint8(offset + 4, 0)
    view.setUint16(offset + 5, item.bytes.length, true)
    out.set(item.bytes, offset + 7)
    offset += 7 + item.bytes.length
  }

  return out
}

interface PreparedDbpfEntry {
  type: number
  group: number
  instance: bigint
  offset: number
  stored: Uint8Array
  rawLength: number
  compression: number
}

/** Packs resources into a Sims 4 DBPF 2.1 .package binary. */
export function packDbpf(resources: readonly DbpfResourceInput[]): Uint8Array {
  if (!Array.isArray(resources)) {
    throw new Error('DBPF resources must be an array')
  }

  const indexSize = 4 + resources.length * DBPF_INDEX_ENTRY_SIZE
  if (indexSize > DBPF_MAX_INDEX_BYTES || indexSize > MAX_UINT32) {
    throw new Error(`DBPF index size ${indexSize} exceeds maximum allowed limit`)
  }

  const seenKeys = new Set<string>()
  const prepared: PreparedDbpfEntry[] = []
  let cursor = DBPF_HEADER_SIZE

  for (let i = 0; i < resources.length; i += 1) {
    const res = resources[i]!
    if (!isUint32(res.type)) {
      throw new Error(`Invalid DBPF resource type at index ${i}: ${String(res.type)}`)
    }
    if (!isUint32(res.group)) {
      throw new Error(`Invalid DBPF resource group at index ${i}: ${String(res.group)}`)
    }
    if (!isUint64(res.instance)) {
      throw new Error(`Invalid DBPF resource instance at index ${i}: ${String(res.instance)}`)
    }
    if (!(res.data instanceof Uint8Array)) {
      throw new Error(`Invalid DBPF resource data at index ${i}: expected Uint8Array`)
    }
    if (res.data.length > MAX_UINT32) {
      throw new Error(`DBPF resource at index ${i} raw size ${res.data.length} exceeds uint32 limit`)
    }

    const tgiKey = `${res.type}:${res.group}:${res.instance.toString(16)}`
    if (seenKeys.has(tgiKey)) {
      throw new Error(
        `Duplicate DBPF resource key (type=0x${res.type.toString(16)}, group=0x${res.group.toString(16)}, instance=0x${res.instance.toString(16)})`
      )
    }
    seenKeys.add(tgiKey)

    let stored: Uint8Array = res.data
    let compression = DBPF_COMPRESSION_NONE
    if (res.compress !== false && res.data.length > 0) {
      const deflated = deflateSync(res.data)
      if (deflated.length < res.data.length) {
        stored = deflated
        compression = DBPF_COMPRESSION_ZLIB
      }
    }

    if (stored.length > MAX_STORED_SIZE) {
      throw new Error(`DBPF resource at index ${i} stored size ${stored.length} exceeds 31-bit limit`)
    }
    if (cursor > MAX_UINT32) {
      throw new Error(`DBPF resource offset ${cursor} exceeds uint32 limit`)
    }
    if (cursor + stored.length > MAX_UINT32) {
      throw new Error(`DBPF payload end ${cursor + stored.length} exceeds uint32 offset limit`)
    }

    prepared.push({
      type: res.type >>> 0,
      group: res.group >>> 0,
      instance: res.instance,
      offset: cursor,
      stored,
      rawLength: res.data.length,
      compression
    })
    cursor += stored.length
  }

  const indexOffset = cursor
  const totalBytes = indexOffset + indexSize
  const out = new Uint8Array(totalBytes)
  const view = new DataView(out.buffer, out.byteOffset, out.byteLength)

  out[0] = 0x44 // D
  out[1] = 0x42 // B
  out[2] = 0x50 // P
  out[3] = 0x46 // F
  view.setUint32(4, 2, true)
  view.setUint32(8, 1, true)
  view.setUint32(36, prepared.length, true)
  view.setUint32(40, 0, true)
  view.setUint32(44, indexSize, true)
  view.setUint32(60, 3, true)
  view.setBigUint64(64, BigInt(indexOffset), true)

  for (const entry of prepared) {
    out.set(entry.stored, entry.offset)
  }

  view.setUint32(indexOffset, 0, true)
  let entryPos = indexOffset + 4
  for (const entry of prepared) {
    const instHigh = Number((entry.instance >> 32n) & 0xffffffffn) >>> 0
    const instLow = Number(entry.instance & 0xffffffffn) >>> 0
    view.setUint32(entryPos, entry.type, true)
    view.setUint32(entryPos + 4, entry.group, true)
    view.setUint32(entryPos + 8, instHigh, true)
    view.setUint32(entryPos + 12, instLow, true)
    view.setUint32(entryPos + 16, entry.offset, true)
    view.setUint32(entryPos + 20, ((entry.stored.length & MAX_STORED_SIZE) | 0x80000000) >>> 0, true)
    view.setUint32(entryPos + 24, entry.rawLength >>> 0, true)
    view.setUint16(entryPos + 28, entry.compression, true)
    view.setUint16(entryPos + 30, DBPF_COMMITTED, true)
    entryPos += DBPF_INDEX_ENTRY_SIZE
  }

  return out
}

/** Validates Python mod files and packs them into a deterministic .ts4script ZIP with 16-byte stale .pyc stubs. */
export function packTs4Script(files: readonly PythonFileInput[]): PackResult {
  const safety = validatePythonModFiles(files)
  if (!safety.ok) {
    return {
      ok: false,
      why: 'safety-blocked',
      detail: formatViolationSummary(safety.violations),
      violations: safety.violations
    }
  }

  for (const file of files) {
    const pathProblem = validateArchiveEntryPath(file.path, '.py')
    if (pathProblem !== null) {
      const violation: SafetyViolation = { code: 'bad-path', file: file.path, line: null, detail: pathProblem }
      return {
        ok: false,
        why: 'safety-blocked',
        detail: `${file.path}: ${pathProblem}`,
        violations: [violation]
      }
    }
  }

  const presentPaths = new Set(files.map((file) => file.path))
  for (const file of files) {
    const parts = file.path.split('/')
    for (let depth = 1; depth < parts.length; depth += 1) {
      const dir = parts.slice(0, depth).join('/')
      const initPath = `${dir}/__init__.py`
      if (!presentPaths.has(initPath)) {
        return { ok: false, why: 'pack-error', detail: `Package directory "${dir}" is missing ${initPath}` }
      }
    }
  }

  try {
    const sorted = [...files].sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0))
    const entries: Zippable = {}
    for (const file of sorted) {
      const pyBytes = UTF8_ENCODER.encode(file.source)
      const pycPath = `${file.path.slice(0, -3)}.pyc`
      entries[file.path] = pyBytes
      entries[pycPath] = new Uint8Array(STALE_PYC_BYTES)
    }

    const bytes = zipSync(entries, { level: 6, mtime: DETERMINISTIC_ZIP_MTIME })
    return { ok: true, bytes, sha256: sha256Hex(bytes) }
  } catch (err) {
    return { ok: false, why: 'pack-error', detail: formatError(err) }
  }
}

interface ParsedTuningRoot {
  tag: string
  tagClosePos: number
  selfClosing: boolean
  i?: string
  n?: string
  s?: string
  c?: string
}

const XML_WS = /^[ \t\r\n]*/
const XML_DECL = /^<\?xml[ \t\r\n]+[\s\S]*?\?>/
const XML_NAME = /^[A-Za-z_][A-Za-z0-9_.-]*/
const XML_EQ = /^[ \t\r\n]*=[ \t\r\n]*/

const NAMED_ENTITIES: Readonly<Record<string, string>> = { quot: '"', apos: "'", lt: '<', gt: '>', amp: '&' }

/** Decodes the five named entities and numeric character references in one pass, so `&amp;#65;` stays `&#65;`. */
function decodeEntities(value: string): string {
  return value.replace(/&(?:(quot|apos|lt|gt|amp)|#([0-9]+)|#[xX]([0-9a-fA-F]+));/g, (_, named?: string, dec?: string, hex?: string) => {
    if (named !== undefined) return NAMED_ENTITIES[named]!
    const code = dec !== undefined ? Number.parseInt(dec, 10) : Number.parseInt(hex!, 16)
    // An invalid code point becomes U+FFFD, which the ASCII checks then refuse.
    return code <= 0x10ffff && (code < 0xd800 || code > 0xdfff) ? String.fromCodePoint(code) : '\ufffd'
  })
}

function parseTuningRoot(xml: string): ParsedTuningRoot | null {
  let i = 0
  const decl = XML_DECL.exec(xml)
  if (decl !== null) i += decl[0].length

  for (;;) {
    const ws = XML_WS.exec(xml.slice(i))![0].length
    i += ws
    if (xml.startsWith('<!--', i)) {
      const end = xml.indexOf('-->', i + 4)
      if (end === -1) return null
      i = end + 3
      continue
    }
    break
  }

  if (xml[i] !== '<') return null
  i += 1
  const tag = XML_NAME.exec(xml.slice(i, i + 64))?.[0]
  if (tag === undefined) return null
  i += tag.length

  const parsed: ParsedTuningRoot = { tag, tagClosePos: -1, selfClosing: false }
  for (;;) {
    const ws = XML_WS.exec(xml.slice(i))![0].length
    i += ws
    if (xml[i] === '>') {
      parsed.tagClosePos = i
      parsed.selfClosing = false
      return parsed
    }
    if (xml[i] === '/' && xml[i + 1] === '>') {
      parsed.tagClosePos = i
      parsed.selfClosing = true
      return parsed
    }
    const attr = XML_NAME.exec(xml.slice(i, i + 64))?.[0]
    if (attr === undefined || ws === 0) return null
    i += attr.length

    const eq = XML_EQ.exec(xml.slice(i, i + 64))
    if (eq === null) return null
    i += eq[0].length

    const quote = xml[i]
    if (quote !== '"' && quote !== "'") return null
    const valStart = i + 1
    const valEnd = xml.indexOf(quote, valStart)
    if (valEnd === -1) return null
    const value = decodeEntities(xml.slice(valStart, valEnd))
    if (attr === 'i') parsed.i = value
    else if (attr === 'n') parsed.n = value
    else if (attr === 's') parsed.s = value
    else if (attr === 'c') parsed.c = value
    i = valEnd + 1
  }
}

function lookupTuningType(name: string): number | null {
  const key = name.trim().toLowerCase()
  if (!Object.hasOwn(TUNING_TYPE_IDS, key)) return null
  return TUNING_TYPE_IDS[key]!
}

function parseUnsigned64(raw: string): bigint | null {
  const trimmed = raw.trim()
  if (!/^(?:[0-9]+|0[xX][0-9a-fA-F]+)$/.test(trimmed)) return null
  try {
    const value = BigInt(trimmed)
    return isUint64(value) ? value : null
  } catch {
    return null
  }
}

/** The companion SimData type for a resolved tuning type ID, so aliases like `commodity` map to `statistic`. */
function companionTypeFor(typeId: number): CompanionTuningType | null {
  return COMPANION_TUNING_TYPES.find((name) => TUNING_TYPE_IDS[name] === typeId) ?? null
}

function needs32BitInstance(typeId: number, root: ParsedTuningRoot): boolean {
  return TUNING_TYPES_32BIT.has(typeId) || (root.c !== undefined && TUNING_CLASSES_32BIT.has(root.c.trim()))
}

function isValidCustomInstance(instance: bigint, is32Bit: boolean): boolean {
  if (!isUint64(instance)) return false
  if (is32Bit) {
    return instance <= UINT32_MASK && (instance & UINT32_HIGH_BIT) !== 0n
  }
  return instance >= UINT64_HIGH_BIT
}

/** True for non-empty printable ASCII (0x20..0x7E), where UTF-16 and UTF-8 FNV hashes agree. */
function isPrintableAscii(text: string): boolean {
  return /^[\x20-\x7e]+$/.test(text)
}

function resolveTuningType(spec: TuningResourceSpec, root: ParsedTuningRoot): { ok: true; type: number } | { ok: false; detail: string } {
  let specType: number | null = null
  if (spec.resourceType !== undefined) {
    specType = lookupTuningType(spec.resourceType)
    if (specType === null) {
      return { ok: false, detail: `Unknown tuning resourceType "${spec.resourceType}" for ${spec.path}` }
    }
  }

  let xmlType: number | null = null
  if (root.i !== undefined) {
    xmlType = lookupTuningType(root.i)
    if (xmlType === null) {
      return { ok: false, detail: `Unknown tuning i="${root.i}" attribute in ${spec.path}` }
    }
  }

  if (specType !== null && xmlType !== null) {
    if (specType !== xmlType) {
      return {
        ok: false,
        detail: `Conflicting tuning type in ${spec.path}: resourceType "${spec.resourceType}" disagrees with XML i="${root.i}"`
      }
    }
    return { ok: true, type: specType }
  }

  if (specType !== null) return { ok: true, type: specType }
  if (xmlType !== null) return { ok: true, type: xmlType }

  if (root.tag === 'M' || root.tag === 'C') {
    return { ok: true, type: TUNING_TYPE_IDS.module! }
  }

  return { ok: false, detail: `Tuning file ${spec.path} is missing a resourceType or root i attribute` }
}

function resolveTuningInstance(
  spec: TuningResourceSpec,
  root: ParsedTuningRoot,
  typeId: number
): { ok: true; instance: bigint; needsInjectS: boolean } | { ok: false; detail: string } {
  if (root.c !== undefined && TUNING_CLASSES_31BIT.has(root.c.trim())) {
    return { ok: false, detail: `Tuning class "${root.c.trim()}" in ${spec.path} needs 31-bit instance IDs, which custom content cannot use` }
  }
  if (root.n !== undefined && root.n.trim() !== '' && !isPrintableAscii(root.n)) {
    return { ok: false, detail: `Tuning name n="${root.n}" in ${spec.path} must be printable ASCII` }
  }
  const name = root.n?.trim() ?? ''
  const is32Bit = needs32BitInstance(typeId, root)

  let xmlInstance: bigint | null = null
  if (root.s !== undefined) {
    const parsed = parseUnsigned64(root.s)
    if (parsed === null) {
      return { ok: false, detail: `Invalid root s="${root.s}" instance ID in ${spec.path}` }
    }
    xmlInstance = parsed
  }

  if (spec.instance !== undefined) {
    if (!isValidCustomInstance(spec.instance, is32Bit)) {
      return { ok: false, detail: `Invalid tuning instance ID for ${spec.path}` }
    }
    if (xmlInstance !== null && xmlInstance !== spec.instance) {
      return { ok: false, detail: `Tuning instance ID for ${spec.path} disagrees with XML s="${root.s}"` }
    }
    return { ok: true, instance: spec.instance, needsInjectS: xmlInstance === null }
  }

  if (root.tag === 'I' && name === '') {
    return { ok: false, detail: `Tuning file ${spec.path} is missing a non-empty root n attribute` }
  }
  const hashSource = name !== '' ? name : spec.path
  if (!isPrintableAscii(hashSource)) {
    return { ok: false, detail: `Tuning path ${spec.path} must be printable ASCII to derive an instance ID` }
  }
  const derived = is32Bit ? BigInt(fnv32HighBit(hashSource)) : fnv64HighBit(hashSource)

  if (xmlInstance !== null) {
    if (xmlInstance !== derived) {
      return {
        ok: false,
        detail: `XML s="${root.s}" in ${spec.path} does not match derived FNV instance ${derived.toString(10)}`
      }
    }
    return { ok: true, instance: derived, needsInjectS: false }
  }

  return { ok: true, instance: derived, needsInjectS: true }
}

function injectRootInstanceAttr(xml: string, root: ParsedTuningRoot, instance: bigint): string {
  const attr = ` s="${instance.toString(10)}"`
  const before = xml.slice(0, root.tagClosePos)
  const after = xml.slice(root.tagClosePos)
  if (root.selfClosing) {
    return `${before.replace(/[ \t]+$/, '')}${attr} ${after}`
  }
  return `${before}${attr}${after}`
}

/** Validates tuning XML files and packs tuning + optional STBL resources into a DBPF 2.1 .package binary. */
export function packTuningPackage(input: {
  tuningFiles: readonly TuningResourceSpec[]
  stblStrings?: readonly StblStringInput[]
  stblName?: string
  compress?: boolean
}): PackResult {
  const tuningFiles = input.tuningFiles
  const stblStrings = input.stblStrings ?? []

  if (!Array.isArray(tuningFiles) || !Array.isArray(stblStrings)) {
    return { ok: false, why: 'pack-error', detail: 'tuningFiles and stblStrings must be arrays' }
  }
  if (tuningFiles.length === 0 && stblStrings.length === 0) {
    return { ok: false, why: 'pack-error', detail: 'Cannot pack an empty package: provide tuningFiles or stblStrings' }
  }

  if (tuningFiles.length > 0) {
    const safety = validateTuningXmlFiles(tuningFiles.map((file) => ({ path: file.path, xml: file.xml })))
    if (!safety.ok) {
      return {
        ok: false,
        why: 'safety-blocked',
        detail: formatViolationSummary(safety.violations),
        violations: safety.violations
      }
    }

    for (const file of tuningFiles) {
      const pathProblem = validateArchiveEntryPath(file.path, '.xml')
      if (pathProblem !== null) {
        const violation: SafetyViolation = { code: 'bad-path', file: file.path, line: null, detail: pathProblem }
        return {
          ok: false,
          why: 'safety-blocked',
          detail: `${file.path}: ${pathProblem}`,
          violations: [violation]
        }
      }
    }
  }

  try {
    const resources: DbpfResourceInput[] = []
    const companions: DbpfResourceInput[] = []
    const simData: SimDataReport = { companions: [], skipped: [], dropped: [] }

    for (const spec of tuningFiles) {
      const root = parseTuningRoot(spec.xml)
      if (root === null) {
        return { ok: false, why: 'pack-error', detail: `Could not read root tuning tag in ${spec.path}` }
      }

      const typeResult = resolveTuningType(spec, root)
      if (!typeResult.ok) {
        return { ok: false, why: 'pack-error', detail: typeResult.detail }
      }

      const instanceResult = resolveTuningInstance(spec, root, typeResult.type)
      if (!instanceResult.ok) {
        return { ok: false, why: 'pack-error', detail: instanceResult.detail }
      }

      let finalXml = spec.xml
      if (instanceResult.needsInjectS) {
        finalXml = injectRootInstanceAttr(spec.xml, root, instanceResult.instance)
        const recheck = validateTuningXmlFiles([{ path: spec.path, xml: finalXml }])
        if (!recheck.ok) {
          return {
            ok: false,
            why: 'safety-blocked',
            detail: formatViolationSummary(recheck.violations),
            violations: recheck.violations
          }
        }
      }

      resources.push({
        type: typeResult.type,
        group: spec.group ?? 0x00000000,
        instance: instanceResult.instance,
        data: UTF8_ENCODER.encode(finalXml),
        compress: input.compress
      })

      const companionType = root.tag === 'I' ? companionTypeFor(typeResult.type) : null
      if (companionType !== null) {
        const companion = buildCompanionSimData({ tuningType: companionType, xml: finalXml })
        if (companion.kind === 'skipped') {
          simData.skipped.push({ path: spec.path, reason: companion.reason })
        } else {
          companions.push({
            type: SIMDATA_RESOURCE_TYPE,
            group: companion.group,
            instance: instanceResult.instance,
            data: companion.data,
            compress: input.compress
          })
          simData.companions.push({
            path: spec.path,
            schema: companion.schema,
            group: companion.group,
            instance: instanceResult.instance
          })
          for (const item of companion.dropped) simData.dropped.push({ path: spec.path, ...item })
        }
      }
    }

    if (stblStrings.length > 0) {
      const stblName = input.stblName ?? 'sims_helper_stbl'
      if (!isPrintableAscii(stblName)) {
        return { ok: false, why: 'pack-error', detail: `STBL name "${stblName}" must be printable ASCII` }
      }
      for (const item of stblStrings) {
        const hashed = item.key === undefined ? (item.keyName ?? item.text) : null
        if (hashed !== null && !isPrintableAscii(hashed)) {
          return { ok: false, why: 'pack-error', detail: `STBL key source "${hashed}" must be printable ASCII; give a keyName or key` }
        }
      }
      const entries: StblEntry[] = stblStrings.map((item) => ({
        key: item.key ?? fnv32(item.keyName ?? item.text),
        text: item.text
      }))
      const stblBytes = encodeStbl(entries)
      resources.push({
        type: STBL_TYPE,
        group: STBL_GROUP,
        instance: stblInstanceId(stblName, 0x00),
        data: stblBytes,
        compress: input.compress
      })
    }

    // Companions go after the tunings and the STBL so the earlier index positions stay as they were.
    resources.push(...companions)
    const bytes = packDbpf(resources)
    return { ok: true, bytes, sha256: sha256Hex(bytes), simData }
  } catch (err) {
    return { ok: false, why: 'pack-error', detail: formatError(err) }
  }
}

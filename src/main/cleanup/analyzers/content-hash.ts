// Pure TGI overlap nomination + read-only decompressed-payload SHA-256 verification (Opus #4 §2, Opus #12).
// Matching TGI + sizes ONLY nominates a candidate pair; "same-content" and "inside-merged" need
// proving every compared resource's decompressed payload SHA-256 matches.
// All disk reads go strictly through withPackageFile (openForRead in src/main/fs-read.ts).
import { createHash } from 'node:crypto'
import { inflateSync } from 'node:zlib'
import { CC_CAPS, CC_COMPRESSION, type CcCheckState, type CcPackageRead } from '../../../shared/ccinspector.ts'
import type { RelPath, Sha256 } from '../../../shared/model.ts'
import { hasEaKey, type EaIndexResult } from '../../ccinspector/ea-index.ts'
import { readPackageIndexFromHandle, withPackageFile, type DbpfRangeEntry } from '../../ccinspector/package/reader.ts'
import { decodeRefPack } from '../../ccinspector/package/refpack.ts'
import type { ReadOnlyFile } from '../../fs-read.ts'

export const CONTENT_HASH_CAPS = {
  maxOverlapKeys: 2_000_000,
  maxPackagesPerKey: 64,
  maxOverlapPairs: 200_000,
  maxVerifyBytesPerBuild: 1024 * 1024 * 1024,
  maxResourceBytes: CC_CAPS.maxResourceBytes
} as const

export interface ContentHashCaps {
  maxOverlapKeys?: number
  maxPackagesPerKey?: number
  maxOverlapPairs?: number
  maxVerifyBytesPerBuild?: number
  maxResourceBytes?: number
}

export interface PackageKeyDigest {
  readonly liveKeyCount: number
  readonly keySizeHash: Sha256
  readonly hasDuplicateTgi: boolean
}

export interface OverlapKeyTable {
  readonly count: number
  readonly type: Uint32Array
  readonly group: Uint32Array
  readonly instHi: Uint32Array
  readonly instLo: Uint32Array
  readonly pkg: Uint32Array
  readonly memSize: Uint32Array
}

export interface ContentPackageInput {
  readonly relPath: RelPath
  readonly filePath: string
  readonly read: CcPackageRead
  readonly sha256: Sha256 | null
  readonly entries: readonly DbpfRangeEntry[]
}

export type OverlapCandidateClass = 'same-content-candidate' | 'inside-merged-candidate' | 'partial-overlap'

export interface OverlapCandidatePair {
  readonly pkgA: number
  readonly pkgB: number
  readonly candidateClass: OverlapCandidateClass
  readonly sharedKeyCount: number
  /** For inside-merged-candidate: the package whose keys are a strict subset of the other. */
  readonly innerPkg: number | null
  readonly outerPkg: number | null
  /** true if any shared key hits the EA index, false if complete EA index had no hit, null if EA index unavailable. */
  readonly replacesGameItem: boolean | null
}

export interface OverlapNominationResult {
  readonly overlapCheck: CcCheckState
  readonly digests: readonly PackageKeyDigest[]
  readonly candidates: readonly OverlapCandidatePair[]
  readonly tooCommonKeyCount: number
  readonly replacesGameItemPackages: readonly number[]
}

export type ResourceHashResult =
  | { readonly ok: true; readonly sha256: Sha256; readonly bytesRead: number }
  | {
      readonly ok: false
      readonly why: 'deleted' | 'too-big' | 'unsupported' | 'size-mismatch' | 'unreadable' | 'zlib-error' | 'refpack-error'
      readonly bytesRead: number
    }

export type PairVerdictKind =
  | 'same-content'
  | 'inside-merged'
  | 'conflict'
  | 'same-pieces'
  | 'could-not-compare'
  | 'not-checked'

export type PairCheckStatus = 'proven' | 'could-not-compare' | 'not-checked'

export interface VerifiedOverlapPair {
  readonly pkgA: number
  readonly pkgB: number
  readonly candidateClass: OverlapCandidateClass
  readonly verdict: PairVerdictKind
  readonly check: PairCheckStatus
  readonly sharedKeyCount: number
  readonly comparedKeyCount: number
  readonly equalKeyCount: number
  readonly differentKeyCount: number
  readonly uncomparableKeyCount: number
  readonly innerPkg: number | null
  readonly outerPkg: number | null
  readonly replacesGameItem: boolean | null
  readonly bytesRead: number
}

export interface ContentVerificationResult {
  readonly overlapCheck: CcCheckState
  readonly pairs: readonly VerifiedOverlapPair[]
  readonly sameContentCount: number
  readonly insideMergedCount: number
  readonly conflictCount: number
  readonly samePiecesCount: number
  readonly couldNotCompareCount: number
  readonly notCheckedCount: number
  readonly replacesGameItemPackages: readonly number[]
  readonly totalBytesRead: number
  readonly aborted: boolean
}

const EMPTY_SHA256: Sha256 = createHash('sha256').digest('hex')

function tgiString(type: number, group: number, instance: bigint): string {
  return `${type >>> 0}:${group >>> 0}:${BigInt.asUintN(64, instance).toString(16)}`
}

function sha256Bytes(bytes: Uint8Array): Sha256 {
  return createHash('sha256').update(bytes).digest('hex')
}

function bytesEqual(a: Uint8Array, b: Uint8Array): boolean {
  if (a.byteLength !== b.byteLength) return false
  for (let i = 0; i < a.byteLength; i += 1) {
    if (a[i] !== b[i]) return false
  }
  return true
}

function isSupportedCompression(code: number): boolean {
  return (
    code === CC_COMPRESSION.NONE ||
    code === CC_COMPRESSION.ZLIB ||
    code === CC_COMPRESSION.REFPACK
  )
}

function validateComparableEntry(entry: DbpfRangeEntry, maxBytes: number): 'ok' | 'deleted' | 'too-big' | 'unsupported' | 'size-mismatch' {
  if (entry.compression === CC_COMPRESSION.DELETED) return 'deleted'
  if (!isSupportedCompression(entry.compression)) return 'unsupported'
  if (entry.storedSize > maxBytes || entry.memSize > maxBytes) return 'too-big'
  if (entry.compression === CC_COMPRESSION.NONE && entry.storedSize !== entry.memSize) return 'size-mismatch'
  return 'ok'
}

/**
 * Computes a deterministic digest over a package's live (non-deleted) TGI + memSize entries.
 * Used ONLY to nominate candidates; NEVER proves payload identity.
 */
export function computePackageKeyDigest(entries: readonly DbpfRangeEntry[]): PackageKeyDigest {
  const live: Array<{ type: number; group: number; instHi: number; instLo: number; memSize: number }> = []
  for (const e of entries) {
    if (e.compression === CC_COMPRESSION.DELETED) continue
    const inst = BigInt.asUintN(64, e.instance)
    live.push({
      type: e.type >>> 0,
      group: e.group >>> 0,
      instHi: Number((inst >> 32n) & 0xffffffffn) >>> 0,
      instLo: Number(inst & 0xffffffffn) >>> 0,
      memSize: e.memSize >>> 0
    })
  }

  live.sort(
    (a, b) =>
      a.type - b.type ||
      a.group - b.group ||
      a.instHi - b.instHi ||
      a.instLo - b.instLo ||
      a.memSize - b.memSize
  )

  let hasDuplicateTgi = false
  const hash = createHash('sha256')
  const scratch = new Uint8Array(20)
  const view = new DataView(scratch.buffer)

  for (let i = 0; i < live.length; i += 1) {
    const cur = live[i]!
    if (i > 0) {
      const prev = live[i - 1]!
      if (
        cur.type === prev.type &&
        cur.group === prev.group &&
        cur.instHi === prev.instHi &&
        cur.instLo === prev.instLo
      ) {
        hasDuplicateTgi = true
      }
    }
    view.setUint32(0, cur.type, true)
    view.setUint32(4, cur.group, true)
    view.setUint32(8, cur.instHi, true)
    view.setUint32(12, cur.instLo, true)
    view.setUint32(16, cur.memSize, true)
    hash.update(scratch)
  }

  return {
    liveKeyCount: live.length,
    keySizeHash: hash.digest('hex'),
    hasDuplicateTgi
  }
}

/**
 * Builds the struct-of-arrays OverlapKeyTable over all live entries of 'ok' packages.
 * Returns 'too-many' without partial output if total keys exceed `maxOverlapKeys`.
 */
export function buildOverlapKeyTable(
  packages: readonly ContentPackageInput[],
  caps: ContentHashCaps = {}
): { status: 'ok'; table: OverlapKeyTable; digests: PackageKeyDigest[] } | { status: 'too-many'; digests: PackageKeyDigest[] } {
  const maxOverlapKeys = caps.maxOverlapKeys ?? CONTENT_HASH_CAPS.maxOverlapKeys
  const digests: PackageKeyDigest[] = []
  let totalKeys = 0

  for (const pkg of packages) {
    if (pkg.read !== 'ok') {
      digests.push({ liveKeyCount: 0, keySizeHash: EMPTY_SHA256, hasDuplicateTgi: false })
      continue
    }
    const digest = computePackageKeyDigest(pkg.entries)
    digests.push(digest)
    totalKeys += digest.liveKeyCount
    if (totalKeys > maxOverlapKeys) {
      return { status: 'too-many', digests }
    }
  }

  const type = new Uint32Array(totalKeys)
  const group = new Uint32Array(totalKeys)
  const instHi = new Uint32Array(totalKeys)
  const instLo = new Uint32Array(totalKeys)
  const pkgIdx = new Uint32Array(totalKeys)
  const memSize = new Uint32Array(totalKeys)

  let pos = 0
  for (let p = 0; p < packages.length; p += 1) {
    const pkg = packages[p]!
    if (pkg.read !== 'ok') continue
    for (const e of pkg.entries) {
      if (e.compression === CC_COMPRESSION.DELETED) continue
      const inst = BigInt.asUintN(64, e.instance)
      type[pos] = e.type >>> 0
      group[pos] = e.group >>> 0
      instHi[pos] = Number((inst >> 32n) & 0xffffffffn) >>> 0
      instLo[pos] = Number(inst & 0xffffffffn) >>> 0
      pkgIdx[pos] = p >>> 0
      memSize[pos] = e.memSize >>> 0
      pos += 1
    }
  }

  return {
    status: 'ok',
    table: { count: pos, type, group, instHi, instLo, pkg: pkgIdx, memSize },
    digests
  }
}

/**
 * Pure nomination step (Opus #4 §2.3 steps A-C & E).
 * Matching TGI + sizes ONLY nominates candidate pairs; verification must prove payload equality.
 */
export function nominateOverlapCandidates(input: {
  packages: readonly ContentPackageInput[]
  eaIndex: EaIndexResult
  caps?: ContentHashCaps
}): OverlapNominationResult {
  const maxPackagesPerKey = input.caps?.maxPackagesPerKey ?? CONTENT_HASH_CAPS.maxPackagesPerKey
  const maxOverlapPairs = input.caps?.maxOverlapPairs ?? CONTENT_HASH_CAPS.maxOverlapPairs

  const built = buildOverlapKeyTable(input.packages, input.caps)
  if (built.status === 'too-many') {
    return {
      overlapCheck: { state: 'off', why: 'too-many' },
      digests: built.digests,
      candidates: [],
      tooCommonKeyCount: 0,
      replacesGameItemPackages: []
    }
  }

  const { table, digests } = built
  const eaTables = input.eaIndex.status === 'complete' ? input.eaIndex.tables : null
  const eaComplete = eaTables !== null

  const perm = new Uint32Array(table.count)
  for (let i = 0; i < table.count; i += 1) perm[i] = i

  perm.sort(
    (a, b) =>
      table.type[a]! - table.type[b]! ||
      table.group[a]! - table.group[b]! ||
      table.instHi[a]! - table.instHi[b]! ||
      table.instLo[a]! - table.instLo[b]! ||
      table.pkg[a]! - table.pkg[b]!
  )

  const hasTooCommonKey = new Uint8Array(input.packages.length)
  const replacesGameItemPkgSet = new Set<number>()
  const pairShared = new Map<bigint, number>()
  const pairHitsEa = new Set<bigint>()
  let tooCommonKeyCount = 0

  let i = 0
  while (i < table.count) {
    const first = perm[i]!
    const t = table.type[first]!
    const g = table.group[first]!
    const hi = table.instHi[first]!
    const lo = table.instLo[first]!

    const distinctPkgs: number[] = []
    let lastPkg = -1
    let j = i
    while (
      j < table.count &&
      table.type[perm[j]!] === t &&
      table.group[perm[j]!] === g &&
      table.instHi[perm[j]!] === hi &&
      table.instLo[perm[j]!] === lo
    ) {
      const p = table.pkg[perm[j]!]!
      if (p !== lastPkg) {
        distinctPkgs.push(p)
        lastPkg = p
      }
      j += 1
    }

    const inst = (BigInt(hi) << 32n) | BigInt(lo)
    const keyHitsEa = eaTables !== null && hasEaKey(eaTables, t, inst)
    if (keyHitsEa) {
      for (const p of distinctPkgs) replacesGameItemPkgSet.add(p)
    }

    if (distinctPkgs.length >= 2) {
      if (distinctPkgs.length > maxPackagesPerKey) {
        tooCommonKeyCount += 1
        for (const p of distinctPkgs) hasTooCommonKey[p] = 1
      } else {
        for (let aIdx = 0; aIdx < distinctPkgs.length; aIdx += 1) {
          const a = distinctPkgs[aIdx]!
          for (let bIdx = aIdx + 1; bIdx < distinctPkgs.length; bIdx += 1) {
            const b = distinctPkgs[bIdx]!
            const pairKey = (BigInt(a) << 32n) | BigInt(b)
            const prev = pairShared.get(pairKey)
            if (prev === undefined) {
              if (pairShared.size >= maxOverlapPairs) {
                return {
                  overlapCheck: { state: 'off', why: 'too-many' },
                  digests,
                  candidates: [],
                  tooCommonKeyCount,
                  replacesGameItemPackages: [...replacesGameItemPkgSet].sort((x, y) => x - y)
                }
              }
              pairShared.set(pairKey, 1)
            } else {
              pairShared.set(pairKey, prev + 1)
            }
            if (keyHitsEa) pairHitsEa.add(pairKey)
          }
        }
      }
    }

    i = j
  }

  const candidates: OverlapCandidatePair[] = []
  for (const [pairKey, sharedKeyCount] of pairShared) {
    const pkgA = Number(pairKey >> 32n)
    const pkgB = Number(pairKey & 0xffffffffn)
    const inputA = input.packages[pkgA]!
    const inputB = input.packages[pkgB]!

    // Byte-identical files belong to exact-copies.ts, not content overlap.
    if (inputA.sha256 !== null && inputB.sha256 !== null && inputA.sha256 === inputB.sha256) {
      continue
    }

    const dA = digests[pkgA]!
    const dB = digests[pkgB]!
    let candidateClass: OverlapCandidateClass = 'partial-overlap'
    let innerPkg: number | null = null
    let outerPkg: number | null = null

    if (
      !dA.hasDuplicateTgi &&
      !dB.hasDuplicateTgi &&
      dA.liveKeyCount > 0 &&
      dA.liveKeyCount === dB.liveKeyCount &&
      sharedKeyCount === dA.liveKeyCount &&
      dA.keySizeHash === dB.keySizeHash
    ) {
      candidateClass = 'same-content-candidate'
    } else if (!dA.hasDuplicateTgi && !dB.hasDuplicateTgi) {
      if (dA.liveKeyCount > 0 && sharedKeyCount === dA.liveKeyCount && dA.liveKeyCount < dB.liveKeyCount && !hasTooCommonKey[pkgA]) {
        candidateClass = 'inside-merged-candidate'
        innerPkg = pkgA
        outerPkg = pkgB
      } else if (
        dB.liveKeyCount > 0 &&
        sharedKeyCount === dB.liveKeyCount &&
        dB.liveKeyCount < dA.liveKeyCount &&
        !hasTooCommonKey[pkgB]
      ) {
        candidateClass = 'inside-merged-candidate'
        innerPkg = pkgB
        outerPkg = pkgA
      }
    }

    candidates.push({
      pkgA,
      pkgB,
      candidateClass,
      sharedKeyCount,
      innerPkg,
      outerPkg,
      replacesGameItem: eaComplete ? pairHitsEa.has(pairKey) : null
    })
  }

  candidates.sort((a, b) => a.pkgA - b.pkgA || a.pkgB - b.pkgB)

  return {
    overlapCheck: { state: 'on' },
    digests,
    candidates,
    tooCommonKeyCount,
    replacesGameItemPackages: [...replacesGameItemPkgSet].sort((x, y) => x - y)
  }
}

function decompressForCompare(
  raw: Uint8Array,
  entry: DbpfRangeEntry,
  maxBytes: number
): { ok: true; bytes: Uint8Array } | { ok: false; why: 'zlib-error' | 'refpack-error' } {
  if (entry.compression === CC_COMPRESSION.NONE) {
    return { ok: true, bytes: raw }
  }
  if (entry.compression === CC_COMPRESSION.ZLIB) {
    try {
      const out = inflateSync(raw, { maxOutputLength: entry.memSize })
      if (out.byteLength !== entry.memSize) return { ok: false, why: 'zlib-error' }
      return { ok: true, bytes: new Uint8Array(out.buffer, out.byteOffset, out.byteLength) }
    } catch {
      return { ok: false, why: 'zlib-error' }
    }
  }
  const decoded = decodeRefPack(raw, entry.memSize, maxBytes)
  if (!decoded.ok) return { ok: false, why: 'refpack-error' }
  return { ok: true, bytes: decoded.bytes }
}

/**
 * Reads any DBPF resource entry from an open ReadOnlyFile, decompresses it, and returns ONLY its SHA-256.
 * Never decodes structured payloads and never lets raw resource bytes leave the function (Opus #4 §2.5).
 */
export async function hashResourceForCompare(
  fh: ReadOnlyFile,
  entry: DbpfRangeEntry,
  maxBytes: number = CONTENT_HASH_CAPS.maxResourceBytes
): Promise<ResourceHashResult> {
  const valid = validateComparableEntry(entry, maxBytes)
  if (valid !== 'ok') {
    return { ok: false, why: valid, bytesRead: 0 }
  }

  if (entry.storedSize === 0) {
    if (entry.memSize !== 0) {
      return {
        ok: false,
        why: entry.compression === CC_COMPRESSION.REFPACK ? 'refpack-error' : 'size-mismatch',
        bytesRead: 0
      }
    }
    return { ok: true, sha256: EMPTY_SHA256, bytesRead: 0 }
  }

  const raw = new Uint8Array(entry.storedSize)
  let bytesRead = 0
  try {
    bytesRead = await fh.read(raw, entry.offset, entry.storedSize)
  } catch {
    return { ok: false, why: 'unreadable', bytesRead }
  }
  if (bytesRead < entry.storedSize) {
    return { ok: false, why: 'unreadable', bytesRead }
  }

  const decoded = decompressForCompare(raw, entry, maxBytes)
  if (!decoded.ok) {
    return { ok: false, why: decoded.why, bytesRead }
  }

  return { ok: true, sha256: sha256Bytes(decoded.bytes), bytesRead }
}

async function readStoredBytes(
  fh: ReadOnlyFile,
  entry: DbpfRangeEntry
): Promise<{ ok: true; raw: Uint8Array; bytesRead: number } | { ok: false; bytesRead: number }> {
  if (entry.storedSize === 0) {
    return { ok: true, raw: new Uint8Array(0), bytesRead: 0 }
  }
  const raw = new Uint8Array(entry.storedSize)
  let bytesRead = 0
  try {
    bytesRead = await fh.read(raw, entry.offset, entry.storedSize)
  } catch {
    return { ok: false, bytesRead }
  }
  if (bytesRead < entry.storedSize) {
    return { ok: false, bytesRead }
  }
  return { ok: true, raw, bytesRead }
}

export interface ResourceCompareResult {
  readonly status: 'equal' | 'different' | 'uncomparable'
  readonly bytesRead: number
  readonly usedFastPath: boolean
}

/**
 * Compares one shared resource between two open ReadOnlyFile handles.
 * - Fast path: identical compression + storedSize + memSize with identical stored bytes implies equal content.
 * - If stored bytes differ under ZLIB/REFPACK (or compression/storedSize differ), decompresses both and compares
 *   decompressed SHA-256 digests.
 * - Never treats matching TGI + sizes as equal without checking actual payload bytes (Opus #12).
 */
export async function compareResourceEntries(
  fhA: ReadOnlyFile,
  entryA: DbpfRangeEntry,
  fhB: ReadOnlyFile,
  entryB: DbpfRangeEntry,
  maxBytes: number = CONTENT_HASH_CAPS.maxResourceBytes
): Promise<ResourceCompareResult> {
  if (validateComparableEntry(entryA, maxBytes) !== 'ok' || validateComparableEntry(entryB, maxBytes) !== 'ok') {
    return { status: 'uncomparable', bytesRead: 0, usedFastPath: false }
  }

  if (
    entryA.compression === entryB.compression &&
    entryA.storedSize === entryB.storedSize &&
    entryA.memSize === entryB.memSize
  ) {
    if (entryA.storedSize === 0) {
      if (entryA.memSize !== 0) return { status: 'uncomparable', bytesRead: 0, usedFastPath: false }
      return { status: 'equal', bytesRead: 0, usedFastPath: true }
    }

    const readA = await readStoredBytes(fhA, entryA)
    const readB = await readStoredBytes(fhB, entryB)
    const bytesRead = readA.bytesRead + readB.bytesRead
    if (!readA.ok || !readB.ok) {
      return { status: 'uncomparable', bytesRead, usedFastPath: false }
    }

    if (bytesEqual(readA.raw, readB.raw)) {
      return { status: 'equal', bytesRead, usedFastPath: true }
    }
    if (entryA.compression === CC_COMPRESSION.NONE) {
      return { status: 'different', bytesRead, usedFastPath: true }
    }

    // Compressed stored bytes differ even though storedSize matched: decompress both to compare real payloads.
    const decA = decompressForCompare(readA.raw, entryA, maxBytes)
    const decB = decompressForCompare(readB.raw, entryB, maxBytes)
    if (!decA.ok || !decB.ok) {
      return { status: 'uncomparable', bytesRead, usedFastPath: false }
    }
    const equal = sha256Bytes(decA.bytes) === sha256Bytes(decB.bytes)
    return { status: equal ? 'equal' : 'different', bytesRead, usedFastPath: false }
  }

  const hashA = await hashResourceForCompare(fhA, entryA, maxBytes)
  const hashB = await hashResourceForCompare(fhB, entryB, maxBytes)
  const bytesRead = hashA.bytesRead + hashB.bytesRead
  if (!hashA.ok || !hashB.ok) {
    return { status: 'uncomparable', bytesRead, usedFastPath: false }
  }
  return {
    status: hashA.sha256 === hashB.sha256 ? 'equal' : 'different',
    bytesRead,
    usedFastPath: false
  }
}

function indexEntriesByTgi(entries: readonly DbpfRangeEntry[]): { map: Map<string, DbpfRangeEntry>; hasDuplicate: boolean } {
  const map = new Map<string, DbpfRangeEntry>()
  let hasDuplicate = false
  for (const e of entries) {
    if (e.compression === CC_COMPRESSION.DELETED) continue
    const key = tgiString(e.type, e.group, e.instance)
    if (map.has(key)) {
      hasDuplicate = true
    } else {
      map.set(key, e)
    }
  }
  return { map, hasDuplicate }
}

/**
 * Verifies one nominated candidate pair from two open ReadOnlyFile handles by re-reading their DBPF indexes
 * and comparing every shared resource's decompressed payload SHA-256.
 */
export async function verifyPairFromHandles(
  fhA: ReadOnlyFile,
  fhB: ReadOnlyFile,
  candidate: OverlapCandidatePair,
  options: {
    maxResourceBytes?: number
    remainingBudgetBytes?: number
    signal?: AbortSignal
  } = {}
): Promise<VerifiedOverlapPair> {
  const maxResourceBytes = options.maxResourceBytes ?? CONTENT_HASH_CAPS.maxResourceBytes
  const budget = options.remainingBudgetBytes ?? CONTENT_HASH_CAPS.maxVerifyBytesPerBuild

  const makeResult = (
    verdict: PairVerdictKind,
    check: PairCheckStatus,
    counts: { shared: number; compared: number; equal: number; different: number; uncomparable: number; bytesRead: number }
  ): VerifiedOverlapPair => ({
    pkgA: candidate.pkgA,
    pkgB: candidate.pkgB,
    candidateClass: candidate.candidateClass,
    verdict,
    check,
    sharedKeyCount: counts.shared,
    comparedKeyCount: counts.compared,
    equalKeyCount: counts.equal,
    differentKeyCount: counts.different,
    uncomparableKeyCount: counts.uncomparable,
    innerPkg: verdict === 'inside-merged' ? candidate.innerPkg : null,
    outerPkg: verdict === 'inside-merged' ? candidate.outerPkg : null,
    replacesGameItem: candidate.replacesGameItem,
    bytesRead: counts.bytesRead
  })

  if (options.signal?.aborted || budget <= 0) {
    return makeResult('not-checked', 'not-checked', {
      shared: candidate.sharedKeyCount,
      compared: 0,
      equal: 0,
      different: 0,
      uncomparable: 0,
      bytesRead: 0
    })
  }

  const idxA = await readPackageIndexFromHandle(fhA)
  const idxB = await readPackageIndexFromHandle(fhB)
  if (idxA.status !== 'ok' || idxB.status !== 'ok') {
    return makeResult('could-not-compare', 'could-not-compare', {
      shared: candidate.sharedKeyCount,
      compared: 0,
      equal: 0,
      different: 0,
      uncomparable: candidate.sharedKeyCount,
      bytesRead: 0
    })
  }

  const mapA = indexEntriesByTgi(idxA.entries)
  const mapB = indexEntriesByTgi(idxB.entries)

  const sharedPairs: Array<[DbpfRangeEntry, DbpfRangeEntry]> = []
  for (const [key, entryA] of mapA.map) {
    const entryB = mapB.map.get(key)
    if (entryB) sharedPairs.push([entryA, entryB])
  }

  if (sharedPairs.length === 0) {
    return makeResult('could-not-compare', 'could-not-compare', {
      shared: 0,
      compared: 0,
      equal: 0,
      different: 0,
      uncomparable: 0,
      bytesRead: 0
    })
  }

  let bytesRead = 0
  let compared = 0
  let equal = 0
  let different = 0
  let uncomparable = 0

  for (const [entryA, entryB] of sharedPairs) {
    if (options.signal?.aborted) {
      return makeResult('not-checked', 'not-checked', {
        shared: sharedPairs.length,
        compared,
        equal,
        different,
        uncomparable,
        bytesRead
      })
    }
    const nextNeed = entryA.storedSize + entryB.storedSize
    if (bytesRead + nextNeed > budget && compared > 0) {
      return makeResult('not-checked', 'not-checked', {
        shared: sharedPairs.length,
        compared,
        equal,
        different,
        uncomparable,
        bytesRead
      })
    }
    if (bytesRead >= budget) {
      return makeResult('not-checked', 'not-checked', {
        shared: sharedPairs.length,
        compared,
        equal,
        different,
        uncomparable,
        bytesRead
      })
    }

    const cmp = await compareResourceEntries(fhA, entryA, fhB, entryB, maxResourceBytes)
    bytesRead += cmp.bytesRead
    compared += 1
    if (cmp.status === 'equal') equal += 1
    else if (cmp.status === 'different') different += 1
    else uncomparable += 1
  }

  const counts = { shared: sharedPairs.length, compared, equal, different, uncomparable, bytesRead }

  if (different > 0) {
    return makeResult('conflict', 'proven', counts)
  }
  if (uncomparable > 0 || mapA.hasDuplicate || mapB.hasDuplicate) {
    return makeResult('could-not-compare', 'could-not-compare', counts)
  }

  if (
    candidate.candidateClass === 'same-content-candidate' &&
    mapA.map.size === mapB.map.size &&
    sharedPairs.length === mapA.map.size
  ) {
    return makeResult('same-content', 'proven', counts)
  }

  if (candidate.candidateClass === 'inside-merged-candidate' && candidate.innerPkg !== null && candidate.outerPkg !== null) {
    const innerSize = candidate.innerPkg === candidate.pkgA ? mapA.map.size : mapB.map.size
    const outerSize = candidate.outerPkg === candidate.pkgA ? mapA.map.size : mapB.map.size
    if (sharedPairs.length === innerSize && innerSize < outerSize) {
      return makeResult('inside-merged', 'proven', counts)
    }
  }

  return makeResult('same-pieces', 'proven', counts)
}

/**
 * Full read-only content duplicate & conflict analysis:
 * 1. Nominates candidate pairs via TGI + memSize table (never a verdict on its own).
 * 2. Verifies each pair via withPackageFile (openForRead) and decompressed payload SHA-256.
 * Respects maxVerifyBytesPerBuild and AbortSignal. Never throws.
 */
export async function analyzeContentDuplicates(input: {
  packages: readonly ContentPackageInput[]
  eaIndex: EaIndexResult
  caps?: ContentHashCaps
  signal?: AbortSignal
}): Promise<ContentVerificationResult> {
  const nomination = nominateOverlapCandidates({
    packages: input.packages,
    eaIndex: input.eaIndex,
    caps: input.caps
  })

  if (nomination.overlapCheck.state !== 'on') {
    return {
      overlapCheck: nomination.overlapCheck,
      pairs: [],
      sameContentCount: 0,
      insideMergedCount: 0,
      conflictCount: 0,
      samePiecesCount: 0,
      couldNotCompareCount: 0,
      notCheckedCount: 0,
      replacesGameItemPackages: nomination.replacesGameItemPackages,
      totalBytesRead: 0,
      aborted: false
    }
  }

  const maxVerifyBytes = input.caps?.maxVerifyBytesPerBuild ?? CONTENT_HASH_CAPS.maxVerifyBytesPerBuild
  const maxResourceBytes = input.caps?.maxResourceBytes ?? CONTENT_HASH_CAPS.maxResourceBytes

  const pairs: VerifiedOverlapPair[] = []
  let totalBytesRead = 0
  let aborted = false

  for (const candidate of nomination.candidates) {
    if (input.signal?.aborted) {
      aborted = true
      pairs.push({
        pkgA: candidate.pkgA,
        pkgB: candidate.pkgB,
        candidateClass: candidate.candidateClass,
        verdict: 'not-checked',
        check: 'not-checked',
        sharedKeyCount: candidate.sharedKeyCount,
        comparedKeyCount: 0,
        equalKeyCount: 0,
        differentKeyCount: 0,
        uncomparableKeyCount: 0,
        innerPkg: null,
        outerPkg: null,
        replacesGameItem: candidate.replacesGameItem,
        bytesRead: 0
      })
      continue
    }

    const remaining = maxVerifyBytes - totalBytesRead
    if (remaining <= 0) {
      pairs.push({
        pkgA: candidate.pkgA,
        pkgB: candidate.pkgB,
        candidateClass: candidate.candidateClass,
        verdict: 'not-checked',
        check: 'not-checked',
        sharedKeyCount: candidate.sharedKeyCount,
        comparedKeyCount: 0,
        equalKeyCount: 0,
        differentKeyCount: 0,
        uncomparableKeyCount: 0,
        innerPkg: null,
        outerPkg: null,
        replacesGameItem: candidate.replacesGameItem,
        bytesRead: 0
      })
      continue
    }

    const fileA = input.packages[candidate.pkgA]!.filePath
    const fileB = input.packages[candidate.pkgB]!.filePath

    const opened = await withPackageFile(fileA, async (fhA) => {
      const inner = await withPackageFile(fileB, (fhB) =>
        verifyPairFromHandles(fhA, fhB, candidate, {
          maxResourceBytes,
          remainingBudgetBytes: remaining,
          signal: input.signal
        })
      )
      return inner.ok ? inner.value : null
    })

    if (!opened.ok || opened.value === null) {
      pairs.push({
        pkgA: candidate.pkgA,
        pkgB: candidate.pkgB,
        candidateClass: candidate.candidateClass,
        verdict: 'could-not-compare',
        check: 'could-not-compare',
        sharedKeyCount: candidate.sharedKeyCount,
        comparedKeyCount: 0,
        equalKeyCount: 0,
        differentKeyCount: 0,
        uncomparableKeyCount: candidate.sharedKeyCount,
        innerPkg: null,
        outerPkg: null,
        replacesGameItem: candidate.replacesGameItem,
        bytesRead: 0
      })
      continue
    }

    totalBytesRead += opened.value.bytesRead
    if (input.signal?.aborted) aborted = true
    pairs.push(opened.value)
  }

  let sameContentCount = 0
  let insideMergedCount = 0
  let conflictCount = 0
  let samePiecesCount = 0
  let couldNotCompareCount = 0
  let notCheckedCount = 0

  for (const pair of pairs) {
    switch (pair.verdict) {
      case 'same-content':
        sameContentCount += 1
        break
      case 'inside-merged':
        insideMergedCount += 1
        break
      case 'conflict':
        conflictCount += 1
        break
      case 'same-pieces':
        samePiecesCount += 1
        break
      case 'could-not-compare':
        couldNotCompareCount += 1
        break
      case 'not-checked':
        notCheckedCount += 1
        break
    }
  }

  return {
    overlapCheck: { state: 'on' },
    pairs,
    sameContentCount,
    insideMergedCount,
    conflictCount,
    samePiecesCount,
    couldNotCompareCount,
    notCheckedCount,
    replacesGameItemPackages: nomination.replacesGameItemPackages,
    totalBytesRead,
    aborted
  }
}

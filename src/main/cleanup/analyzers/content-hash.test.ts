// @vitest-environment node
// Unit tests for TGI nomination and decompressed-payload SHA-256 proof (Opus #4 §2, Opus #12 size-trap).
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { DBPF_COMPRESSION, writeRawDbpf, type RawDbpfEntry } from '../../../../scripts/fixtures/dbpf.ts'
import { CC_TYPES } from '../../../shared/ccinspector.ts'
import type { EaIndexResult } from '../../ccinspector/ea-index.ts'
import { readPackageIndexFromHandle, withPackageFile } from '../../ccinspector/package/reader.ts'
import { sha256File } from '../../fs-read.ts'
import {
  analyzeContentDuplicates,
  nominateOverlapCandidates,
  type ContentPackageInput
} from './content-hash.ts'

const UNAVAILABLE_EA: EaIndexResult = { status: 'unavailable', why: 'no-game-files' }

const tempDirs: string[] = []

afterEach(async () => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!
    await rm(dir, { recursive: true, force: true })
  }
})

async function makeTempDir(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), 'sims-cleanup-content-hash-'))
  tempDirs.push(dir)
  return dir
}

async function writePkgInput(
  dir: string,
  relPath: string,
  entries: readonly RawDbpfEntry[],
  opts: { hashFile?: boolean } = {}
): Promise<ContentPackageInput> {
  const filePath = join(dir, relPath)
  const { bytes } = writeRawDbpf(entries)
  await writeFile(filePath, bytes)
  const readIdx = await withPackageFile(filePath, (fh) => readPackageIndexFromHandle(fh))
  if (!readIdx.ok || readIdx.value.status !== 'ok') {
    throw new Error(`Failed to read synthetic package ${relPath}`)
  }
  const sha256 = opts.hashFile ? await sha256File(filePath) : null
  return {
    relPath,
    filePath,
    read: 'ok',
    sha256,
    entries: readIdx.value.entries
  }
}

/** Builds a valid RefPack (0xFFFF) buffer carrying a short literal payload of 4..128 bytes (multiple of 4). */
function encodeSimpleRefPackLiterals(payload: Uint8Array): Buffer {
  if (payload.byteLength === 0 || payload.byteLength % 4 !== 0 || payload.byteLength > 112) {
    throw new Error('Test helper expects 4..112 bytes multiple of 4')
  }
  const size = payload.byteLength
  const hdr = [0x10, 0xfb, (size >>> 16) & 0xff, (size >>> 8) & 0xff, size & 0xff]
  const cmd = 0xe0 | (size / 4 - 1)
  return Buffer.from([...hdr, cmd, ...payload, 0xfc])
}

describe('content-hash analyzer (Opus #4 §2 & Opus #12)', () => {
  it('Opus #12 trap: identical TGI AND identical resource byte sizes with different pixel/payload bytes NEVER match as identical', async () => {
    const dir = await makeTempDir()
    const texKey = { type: 0x00b2d882, group: 0x00000000, instance: 0x1122334455667788n }
    const caspKey = { type: CC_TYPES.CASP, group: 0x00000000, instance: 0x1122334455667789n }

    const sameCasp = Buffer.alloc(64, 0x22)
    // Two block-compressed textures with identical byte length (256 bytes) but different pixel bytes!
    const redTexture = Buffer.alloc(256, 0xaa)
    const blueTexture = Buffer.alloc(256, 0xbb)

    const pkgA = await writePkgInput(dir, 'red-override.package', [
      { key: caspKey, payload: sameCasp, compression: 'none' },
      { key: texKey, payload: redTexture, compression: 'none' }
    ])
    const pkgB = await writePkgInput(dir, 'blue-override.package', [
      { key: caspKey, payload: sameCasp, compression: 'none' },
      { key: texKey, payload: blueTexture, compression: 'none' }
    ])

    // Nomination sees matching TGI + matching memSize, so it nominates same-content-candidate ONLY.
    const nom = nominateOverlapCandidates({ packages: [pkgA, pkgB], eaIndex: UNAVAILABLE_EA })
    expect(nom.overlapCheck).toEqual({ state: 'on' })
    expect(nom.candidates).toHaveLength(1)
    expect(nom.candidates[0]!.candidateClass).toBe('same-content-candidate')

    // Payload proof reads actual bytes and proves they DIFFER -> 'conflict', NEVER 'same-content'!
    const res = await analyzeContentDuplicates({ packages: [pkgA, pkgB], eaIndex: UNAVAILABLE_EA })
    expect(res.sameContentCount).toBe(0)
    expect(res.conflictCount).toBe(1)
    expect(res.pairs[0]!.verdict).toBe('conflict')
    expect(res.pairs[0]!.check).toBe('proven')
    expect(res.pairs[0]!.equalKeyCount).toBe(1)
    expect(res.pairs[0]!.differentKeyCount).toBe(1)
  })

  it('proves same-content when one package uses uncompressed (NONE) and the other uses ZLIB or RefPack', async () => {
    const dir = await makeTempDir()
    const key1 = { type: 0x00b2d882, group: 0, instance: 0x0000000100000010n }
    const key2 = { type: CC_TYPES.STBL, group: 0, instance: 0x0000000100000011n }
    const payload1 = Buffer.alloc(512, 0x5c)
    const payload2 = Buffer.from('0123456789ABCDEF', 'ascii') // 16 bytes for RefPack helper

    const pkgNone = await writePkgInput(dir, 'uncompressed.package', [
      { key: key1, payload: payload1, compression: 'none' },
      { key: key2, payload: payload2, compression: 'none' }
    ])
    const pkgZlib = await writePkgInput(dir, 'repacked-zlib.package', [
      { key: key1, payload: payload1, compression: 'zlib' },
      { key: key2, payload: payload2, compression: 'zlib' }
    ])

    // Also build a package with RefPack entry (manually setting memSize to 16 via custom raw entry).
    const refpackStored = encodeSimpleRefPackLiterals(payload2)
    const refpackPath = join(dir, 'repacked-refpack.package')
    const rawRefPkg = writeRawDbpf([
      { key: key1, payload: payload1, compression: 'zlib' },
      { key: key2, payload: refpackStored, compression: DBPF_COMPRESSION.refpack }
    ])
    // Patch entry 1 memSize in the index from refpackStored.length to payload2.length (16).
    const idxOffset = Number(rawRefPkg.bytes.readBigUInt64LE(64))
    rawRefPkg.bytes.writeUInt32LE(payload2.length, idxOffset + 4 + 32 + 24)
    await writeFile(refpackPath, rawRefPkg.bytes)
    const refIdx = await withPackageFile(refpackPath, (fh) => readPackageIndexFromHandle(fh))
    expect(refIdx.ok && refIdx.value.status === 'ok').toBe(true)
    const pkgRefPack: ContentPackageInput = {
      relPath: 'repacked-refpack.package',
      filePath: refpackPath,
      read: 'ok',
      sha256: null,
      entries: refIdx.ok && refIdx.value.status === 'ok' ? refIdx.value.entries : []
    }

    const res = await analyzeContentDuplicates({
      packages: [pkgNone, pkgZlib, pkgRefPack],
      eaIndex: UNAVAILABLE_EA
    })
    expect(res.overlapCheck).toEqual({ state: 'on' })
    expect(res.sameContentCount).toBe(3)
    expect(res.conflictCount).toBe(0)
    expect(res.pairs.every((p) => p.verdict === 'same-content' && p.check === 'proven')).toBe(true)
  })

  it('confirms inside-merged when all loose resources match inside a merged package, and conflict when one differs', async () => {
    const dir = await makeTempDir()
    const k1 = { type: CC_TYPES.CASP, group: 0, instance: 0x0000000200000001n }
    const k2 = { type: 0x00b2d882, group: 0, instance: 0x0000000200000002n }
    const k3 = { type: CC_TYPES.CASP, group: 0, instance: 0x0000000200000003n }

    const p1 = Buffer.from('casp-item-one-bytes', 'ascii')
    const p2 = Buffer.from('texture-bytes-original', 'ascii')
    const p2Edited = Buffer.from('texture-bytes-modified', 'ascii')
    const p3 = Buffer.from('extra-item-in-merged-pack', 'ascii')

    const looseSame = await writePkgInput(dir, 'loose-same.package', [
      { key: k1, payload: p1 },
      { key: k2, payload: p2 }
    ])
    const looseEdited = await writePkgInput(dir, 'loose-edited.package', [
      { key: k1, payload: p1 },
      { key: k2, payload: p2Edited }
    ])
    const merged = await writePkgInput(dir, 'merged.package', [
      { key: k1, payload: p1, compression: 'zlib' },
      { key: k2, payload: p2, compression: 'zlib' },
      { key: k3, payload: p3, compression: 'zlib' }
    ])

    const res = await analyzeContentDuplicates({
      packages: [looseSame, looseEdited, merged],
      eaIndex: UNAVAILABLE_EA
    })
    const sameToMerged = res.pairs.find((p) => p.pkgA === 0 && p.pkgB === 2)!
    expect(sameToMerged.verdict).toBe('inside-merged')
    expect(sameToMerged.innerPkg).toBe(0)
    expect(sameToMerged.outerPkg).toBe(2)

    const editedToMerged = res.pairs.find((p) => p.pkgA === 1 && p.pkgB === 2)!
    expect(editedToMerged.verdict).toBe('conflict')
    expect(editedToMerged.innerPkg).toBeNull()
  })

  it('handles STREAMABLE (0xFFFE), resource size cap, deleted (0xFFE0) entries, exact-copy skips, and EA default replacements', async () => {
    const dir = await makeTempDir()
    const streamKey = { type: 0x00b2d882, group: 0, instance: 0x0000000300000001n }
    const delKey = { type: CC_TYPES.CASP, group: 0, instance: 0x0000000300000002n }
    const eaCaspInst = 0x0000000500000001n
    const eaKey = { type: CC_TYPES.CASP, group: 0, instance: eaCaspInst }

    const pkgStreamA = await writePkgInput(dir, 'stream-a.package', [
      { key: streamKey, payload: Buffer.alloc(32, 1), compression: DBPF_COMPRESSION.streamable }
    ])
    const pkgStreamB = await writePkgInput(dir, 'stream-b.package', [
      { key: streamKey, payload: Buffer.alloc(32, 1), compression: DBPF_COMPRESSION.streamable }
    ])

    // Deleted entry must be completely ignored (no overlap with live entry).
    const pkgWithDeleted = await writePkgInput(dir, 'has-deleted.package', [
      { key: delKey, payload: Buffer.alloc(32, 2), deleted: true },
      { key: { type: CC_TYPES.STBL, group: 0, instance: 99n }, payload: Buffer.alloc(16, 3) }
    ])
    const pkgWithLive = await writePkgInput(dir, 'has-live.package', [
      { key: delKey, payload: Buffer.alloc(32, 2) }
    ])

    // Two default replacements of the same EA CASP with different payloads.
    const drA = await writePkgInput(dir, 'dr-a.package', [{ key: eaKey, payload: Buffer.alloc(48, 0x11) }])
    const drB = await writePkgInput(dir, 'dr-b.package', [{ key: eaKey, payload: Buffer.alloc(48, 0x22) }])

    // Exact byte copies (same inventory sha256) are skipped here (handled by exact-copies.ts).
    const exactA = await writePkgInput(dir, 'exact-a.package', [{ key: { type: CC_TYPES.COBJ, group: 0, instance: 777n }, payload: Buffer.alloc(24, 9) }], { hashFile: true })
    const exactB = await writePkgInput(dir, 'exact-b.package', [{ key: { type: CC_TYPES.COBJ, group: 0, instance: 777n }, payload: Buffer.alloc(24, 9) }], { hashFile: true })

    const eaIndex: EaIndexResult = {
      status: 'complete',
      installPath: '/fake/install',
      gameVersion: '1.130.0.1000',
      packageCount: 1,
      totalKeys: 1,
      tables: {
        casp: new BigUint64Array([eaCaspInst]),
        cobj: new BigUint64Array(0),
        objd: new BigUint64Array(0),
        geom: new BigUint64Array(0),
        modl: new BigUint64Array(0),
        mlod: new BigUint64Array(0)
      }
    }

    const res = await analyzeContentDuplicates({
      packages: [pkgStreamA, pkgStreamB, pkgWithDeleted, pkgWithLive, drA, drB, exactA, exactB],
      eaIndex
    })

    // Streamable pair -> could-not-compare (never same-content!)
    const streamPair = res.pairs.find((p) => p.pkgA === 0 && p.pkgB === 1)!
    expect(streamPair.verdict).toBe('could-not-compare')

    // Deleted entry produced no pair between pkg 2 and pkg 3
    expect(res.pairs.find((p) => p.pkgA === 2 || p.pkgB === 2)).toBeUndefined()

    // Exact-copy pair (6 & 7) skipped because inventory sha256 matched
    expect(res.pairs.find((p) => p.pkgA === 6 && p.pkgB === 7)).toBeUndefined()

    // Default replacement pair (4 & 5) -> conflict + replacesGameItem: true
    const drPair = res.pairs.find((p) => p.pkgA === 4 && p.pkgB === 5)!
    expect(drPair.verdict).toBe('conflict')
    expect(drPair.replacesGameItem).toBe(true)
    expect(res.replacesGameItemPackages).toEqual([4, 5])
  })

  it('enforces tooCommon fan-out cap, overlap key cap, verify byte budget, and AbortSignal', async () => {
    const dir = await makeTempDir()
    const sharedStbl = { type: CC_TYPES.STBL, group: 0, instance: 0x0000000400000001n }
    const uniqueA = { type: CC_TYPES.CASP, group: 0, instance: 0x0000000400000002n }

    const p0 = await writePkgInput(dir, 'tc0.package', [{ key: sharedStbl, payload: Buffer.alloc(64, 1) }])
    const p1 = await writePkgInput(dir, 'tc1.package', [{ key: sharedStbl, payload: Buffer.alloc(64, 1) }, { key: uniqueA, payload: Buffer.alloc(64, 2) }])
    const p2 = await writePkgInput(dir, 'tc2.package', [{ key: sharedStbl, payload: Buffer.alloc(64, 1) }])

    // Fan-out cap of 2 means 3 packages sharing sharedStbl marks it tooCommon -> no inside-merged nomination.
    const tooCommonNom = nominateOverlapCandidates({
      packages: [p0, p1, p2],
      eaIndex: UNAVAILABLE_EA,
      caps: { maxPackagesPerKey: 2 }
    })
    expect(tooCommonNom.tooCommonKeyCount).toBe(1)
    expect(tooCommonNom.candidates).toEqual([])

    // Key cap hit turns check off cleanly without partial answers.
    const capHit = nominateOverlapCandidates({
      packages: [p0, p1, p2],
      eaIndex: UNAVAILABLE_EA,
      caps: { maxOverlapKeys: 2 }
    })
    expect(capHit.overlapCheck).toEqual({ state: 'off', why: 'too-many' })
    expect(capHit.candidates).toEqual([])

    // Budget cap of 1 byte marks candidate pairs as not-checked.
    const budgetRes = await analyzeContentDuplicates({
      packages: [p0, p2],
      eaIndex: UNAVAILABLE_EA,
      caps: { maxVerifyBytesPerBuild: 0 }
    })
    expect(budgetRes.notCheckedCount).toBe(1)
    expect(budgetRes.pairs[0]!.verdict).toBe('not-checked')

    // Pre-aborted signal leaves pairs not-checked and sets aborted = true.
    const ac = new AbortController()
    ac.abort()
    const abortRes = await analyzeContentDuplicates({
      packages: [p0, p2],
      eaIndex: UNAVAILABLE_EA,
      signal: ac.signal
    })
    expect(abortRes.aborted).toBe(true)
    expect(abortRes.notCheckedCount).toBe(1)
  })

  it('handles partial-overlap same-pieces, maxResourceBytes cap, ZLIB same-size trap, and excludes broken packages', async () => {
    const dir = await makeTempDir()
    const sharedTex = { type: 0x00b2d882, group: 0, instance: 0x0000000900000001n }
    const onlyA = { type: CC_TYPES.CASP, group: 0, instance: 0x0000000900000002n }
    const onlyB = { type: CC_TYPES.CASP, group: 0, instance: 0x0000000900000003n }

    const texA = Buffer.alloc(128, 0x33)
    const texB = Buffer.alloc(128, 0x44)

    // Partial overlap with identical shared texture -> same-pieces (never same-content, never conflict)
    const partA = await writePkgInput(dir, 'part-a.package', [
      { key: sharedTex, payload: texA, compression: 'zlib' },
      { key: onlyA, payload: Buffer.alloc(32, 1) }
    ])
    const partB = await writePkgInput(dir, 'part-b.package', [
      { key: sharedTex, payload: texA, compression: 'zlib' },
      { key: onlyB, payload: Buffer.alloc(32, 2) }
    ])

    // Broken package sharing TGI must never enter any overlap verdict (Opus #4 F17).
    const brokenPkg: ContentPackageInput = {
      ...partA,
      relPath: 'broken.package',
      read: 'broken'
    }

    const partialRes = await analyzeContentDuplicates({
      packages: [partA, partB, brokenPkg],
      eaIndex: UNAVAILABLE_EA
    })
    expect(partialRes.pairs).toHaveLength(1)
    expect(partialRes.samePiecesCount).toBe(1)
    expect(partialRes.pairs[0]!.verdict).toBe('same-pieces')

    // Resource cap exceeded -> could-not-compare (Opus #4 F13).
    const capRes = await analyzeContentDuplicates({
      packages: [partA, partB],
      eaIndex: UNAVAILABLE_EA,
      caps: { maxResourceBytes: 64 }
    })
    expect(capRes.couldNotCompareCount).toBe(1)
    expect(capRes.pairs[0]!.verdict).toBe('could-not-compare')

    // ZLIB-compressed identical TGI + identical memSize + identical storedSize, different bytes -> conflict!
    const zA = await writePkgInput(dir, 'zlib-a.package', [{ key: sharedTex, payload: texA, compression: 'zlib' }])
    const zB = await writePkgInput(dir, 'zlib-b.package', [{ key: sharedTex, payload: texB, compression: 'zlib' }])
    const zRes = await analyzeContentDuplicates({ packages: [zA, zB], eaIndex: UNAVAILABLE_EA })
    expect(zRes.sameContentCount).toBe(0)
    expect(zRes.conflictCount).toBe(1)
    expect(zRes.pairs[0]!.verdict).toBe('conflict')
  })
})

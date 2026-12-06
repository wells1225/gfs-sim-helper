// @vitest-environment node
// Header parser tests for v0.10.0 PR-1 (docs/plan/v0.10.0-cc-perf-and-townie-fixer.md §5.1.2, §7).
// Uses studio3d/package/decode.ts (decodeMlodChunk, decodeModlChunk, decodeDst) as the test oracle.
import { describe, expect, it } from 'vitest'
import {
  DEFAULT_GEOM_FORMATS,
  delayedRef,
  privateRef,
  RESOURCE_TYPES,
  writeDst,
  writeGeomChunk,
  writeGeomResource,
  writeLrle,
  writeMlodChunk,
  writeMlodResource,
  writeModlChunk,
  writeModlResource,
  writeRcol,
  writeRle
} from '../../../../scripts/fixtures/resources.ts'
import { decodeDst, decodeMlodChunk, decodeModlChunk, decodeRcol } from '../../studio3d/package/decode.ts'
import {
  HEADER_LIMITS,
  isValidPictureSide,
  parseDstHeader,
  parseGeomHeader,
  parseLrleHeader,
  parseMlodHeader,
  parseModlHeader,
  parseRleHeader
} from './headers.ts'

describe('perf/headers', () => {
  describe('parseMlodHeader (oracle: decodeMlodChunk)', () => {
    it('matches decodeMlodChunk on multi-mesh, minimal, extended, and prefix-truncated RCOLs', () => {
      const full = writeMlodResource({
        version: 0x204,
        meshes: [
          { vertexCount: 1200, primitiveCount: 2400, extended: true, geometryStates: [{ vertexCount: 100, primitiveCount: 150 }] },
          { vertexCount: 800, primitiveCount: 1500, extended: false },
          { vertexCount: 450, primitiveCount: 900, extended: true }
        ],
        fillerChunks: 4
      })

      const rcol = decodeRcol(full)
      const oracle = decodeMlodChunk(rcol.chunks[0]!.data)
      const oracleTriangles = oracle.meshes.reduce((s, m) => s + m.primitiveCount, 0)
      const oracleVertices = oracle.meshes.reduce((s, m) => s + m.vertexCount, 0)

      const parsed = parseMlodHeader(full)
      expect(parsed).toEqual({
        version: oracle.version,
        meshCount: oracle.meshCount,
        triangles: oracleTriangles,
        vertexCount: oracleVertices
      })

      // Prefix cut right after the MLOD chunk (leaving later VBUF/VRTF filler chunks truncated) still parses cleanly.
      const mlodChunkEnd = rcol.chunks[0]!.position + rcol.chunks[0]!.length
      const prefixOnly = full.subarray(0, mlodChunkEnd)
      expect(parseMlodHeader(prefixOnly)).toEqual(parsed)
    })

    it('drops MLODs that fail self-checks or are truncated inside the mesh table', () => {
      const valid = writeMlodResource({ meshes: [{ vertexCount: 100, primitiveCount: 200 }] })
      const rcol = decodeRcol(valid)
      const mlodPos = rcol.chunks[0]!.position

      // Truncated mid-mesh
      expect(parseMlodHeader(valid.subarray(0, mlodPos + 24))).toBeNull()

      // Wrong tag
      const badTag = Buffer.from(valid)
      badTag.write('XXXX', mlodPos, 'ascii')
      expect(parseMlodHeader(badTag)).toBeNull()

      // meshCount > 512
      const tooManyMeshes = Buffer.from(valid)
      tooManyMeshes.writeInt32LE(HEADER_LIMITS.maxMeshCount + 1, mlodPos + 8)
      expect(parseMlodHeader(tooManyMeshes)).toBeNull()

      // entrySize < 48
      const tinyEntry = Buffer.from(valid)
      tinyEntry.writeUInt32LE(40, mlodPos + 12)
      expect(parseMlodHeader(tinyEntry)).toBeNull()

      // vertexCount > 2_000_000
      const hugeVerts = writeMlodResource({ meshes: [{ vertexCount: HEADER_LIMITS.maxVertexCount + 1, primitiveCount: 10 }] })
      expect(parseMlodHeader(hugeVerts)).toBeNull()

      // Negative primitiveCount
      const negPrims = writeMlodResource({ meshes: [{ vertexCount: 10, primitiveCount: -5 }] })
      expect(parseMlodHeader(negPrims)).toBeNull()
    })
  })

  describe('parseModlHeader (oracle: decodeModlChunk)', () => {
    it('picks the lowest lodId and matches decodeModlChunk for versions 0x300 and 0x100', () => {
      const extKeys = [
        { type: RESOURCE_TYPES.MLOD, group: 0, instance: 0x0000000100000002n },
        { type: RESOURCE_TYPES.MLOD, group: 0, instance: 0x0000000100000000n },
        { type: RESOURCE_TYPES.MLOD, group: 0, instance: 0x0000000100000001n }
      ]
      for (const version of [0x300, 0x100]) {
        const buf = writeModlResource({
          version,
          lods: [
            { lodId: 2, mlodRef: delayedRef(1) },
            { lodId: 0, mlodRef: delayedRef(2) },
            { lodId: 1, mlodRef: delayedRef(3) }
          ],
          externalKeys: extKeys
        })
        const rcol = decodeRcol(buf)
        const oracle = decodeModlChunk(rcol.chunks[0]!.data)
        const bestLod = oracle.lods.reduce((best, cur) => (cur.lodId < best.lodId ? cur : best))
        const expectedExtKey = rcol.externalKeys[(bestLod.mlodRef & 0x0fffffff) - 1]!

        const parsed = parseModlHeader(buf)
        expect(parsed).toEqual({
          version: oracle.version,
          lodCount: oracle.lodCount,
          lowestLodId: bestLod.lodId,
          mostDetailed: { kind: 'external', key: expectedExtKey }
        })
      }
    })

    it('resolves an unambiguous internal MLOD chunk embedded in the same RCOL', () => {
      const modlChunk = writeModlChunk({
        version: 0x300,
        lods: [{ lodId: 0, mlodRef: privateRef(1) }]
      })
      const mlodChunk = writeMlodChunk({
        meshes: [{ vertexCount: 500, primitiveCount: 950 }]
      })
      const rcol = writeRcol([{ data: modlChunk }, { data: mlodChunk }], { publicChunks: 1 })
      const parsed = parseModlHeader(rcol)
      expect(parsed).toEqual({
        version: 0x300,
        lodCount: 1,
        lowestLodId: 0,
        mostDetailed: {
          kind: 'internal',
          mlod: { version: 0x204, meshCount: 1, triangles: 950, vertexCount: 500 }
        }
      })
    })

    it('returns null when two chunks carry the MLOD tag for one internal ref, even if one of them does not parse', () => {
      // publicChunks 2, holder at 0: privateRef(1) reads as chunk 2 (s4pi) or chunk 1 (holder-relative).
      const modlChunk = writeModlChunk({ version: 0x300, lods: [{ lodId: 0, mlodRef: privateRef(1) }] })
      const goodMlod = writeMlodChunk({ meshes: [{ vertexCount: 500, primitiveCount: 950 }] })
      const brokenMlod = Buffer.from(writeMlodChunk({ meshes: [{ vertexCount: 10, primitiveCount: 20 }] }))
      brokenMlod.writeInt32LE(-1, 8) // meshCount fails the self-check, but the tag still says MLOD
      for (const chunks of [
        [modlChunk, brokenMlod, goodMlod],
        [modlChunk, goodMlod, brokenMlod]
      ]) {
        const rcol = writeRcol(
          chunks.map((data) => ({ data })),
          { publicChunks: 2 }
        )
        expect(parseModlHeader(rcol)).toBeNull()
      }
      // Only one MLOD-tagged candidate: the link is unambiguous.
      const notMlod = Buffer.from(brokenMlod)
      notMlod.write('VRTF', 0, 'latin1')
      const single = writeRcol([{ data: modlChunk }, { data: notMlod }, { data: goodMlod }], { publicChunks: 2 })
      expect(parseModlHeader(single)?.mostDetailed).toEqual({
        kind: 'internal',
        mlod: { version: 0x204, meshCount: 1, triangles: 950, vertexCount: 500 }
      })
    })

    it('returns null for Sims 3 MODL versions, zero LODs, ambiguous lowest lodId ties, or broken refs', () => {
      // Sims 3 version (0x200)
      const v300 = writeModlResource({
        version: 0x300,
        lods: [{ lodId: 0, mlodRef: delayedRef(1) }],
        externalKeys: [{ type: RESOURCE_TYPES.MLOD, group: 0, instance: 1n }]
      })
      const rcol = decodeRcol(v300)
      const sims3 = Buffer.from(v300)
      sims3.writeUInt32LE(0x200, rcol.chunks[0]!.position + 4)
      expect(parseModlHeader(sims3)).toBeNull()

      // Zero LODs
      expect(parseModlHeader(writeModlResource({ lods: [] }))).toBeNull()

      // Ambiguous tie at lowest lodId pointing to two different MLOD keys
      const ambiguous = writeModlResource({
        lods: [
          { lodId: 0, mlodRef: delayedRef(1) },
          { lodId: 0, mlodRef: delayedRef(2) }
        ],
        externalKeys: [
          { type: RESOURCE_TYPES.MLOD, group: 0, instance: 1n },
          { type: RESOURCE_TYPES.MLOD, group: 0, instance: 2n }
        ]
      })
      expect(parseModlHeader(ambiguous)).toBeNull()

      // Out-of-bounds external key index
      const badExt = writeModlResource({
        lods: [{ lodId: 0, mlodRef: delayedRef(9) }],
        externalKeys: []
      })
      expect(parseModlHeader(badExt)).toBeNull()

      // Truncated
      expect(parseModlHeader(v300.subarray(0, v300.byteLength - 8))).toBeNull()
    })
  })

  describe('parseGeomHeader', () => {
    it('reads vertexCount and bytesPerVertex from a short prefix with and without embedded blocks', () => {
      const built = writeGeomChunk({ vertexCount: 25_000, embeddedId: 0 })
      const resource = writeRcol([{ data: built.bytes }], { publicChunks: 1 })
      // Only pass a tiny prefix (512 bytes) while memSize is the full resource length.
      const parsed = parseGeomHeader(resource.subarray(0, 512), resource.byteLength)
      expect(parsed).toEqual({
        version: 0x0c,
        vertexCount: 25_000,
        formatCount: DEFAULT_GEOM_FORMATS.length,
        bytesPerVertex: built.layout.bytesPerVertex,
        headerEndInChunk: built.layout.headerEnd,
        headerEndInResource: resource.byteLength - built.bytes.byteLength + built.layout.headerEnd
      })

      const withEmbedded = writeGeomChunk({
        vertexCount: 4_200,
        embeddedId: 0x01234567,
        embeddedBytes: 48,
        formats: [
          { usage: 1, dataType: 1, bytes: 12 },
          { usage: 2, dataType: 1, bytes: 12 }
        ]
      })
      const embRes = writeRcol([{ data: withEmbedded.bytes }], { publicChunks: 1 })
      const parsedEmb = parseGeomHeader(embRes.subarray(0, 256), embRes.byteLength)
      expect(parsedEmb?.vertexCount).toBe(4_200)
      expect(parsedEmb?.bytesPerVertex).toBe(24)
      expect(parsedEmb?.headerEndInChunk).toBe(withEmbedded.layout.headerEnd)
    })

    it('drops GEOMs that fail vertex-buffer size check or count limits', () => {
      // Header claims 50,000 vertices but omitVertexData writes zero vertex bytes -> headerEnd + v*stride >= memSize
      const fakeBig = writeGeomResource({ vertexCount: 50_000, omitVertexData: true })
      expect(parseGeomHeader(fakeBig, fakeBig.byteLength)).toBeNull()

      // Strictly less than memSize: exact equality must fail because face table follows vertices
      const valid = writeGeomResource({ vertexCount: 100 })
      const parsedValid = parseGeomHeader(valid, valid.byteLength)!
      expect(parsedValid).not.toBeNull()
      const exactVertexEnd = parsedValid.headerEndInResource + parsedValid.vertexCount * parsedValid.bytesPerVertex
      expect(parseGeomHeader(valid, exactVertexEnd)).toBeNull()
      expect(parseGeomHeader(valid, exactVertexEnd + 1)).not.toBeNull()

      // vertexCount > 2_000_000
      const overMaxVerts = writeGeomResource({ vertexCount: 100 })
      const rcol = decodeRcol(overMaxVerts)
      const geomPos = rcol.chunks[0]!.position
      const patchedVerts = Buffer.from(overMaxVerts)
      patchedVerts.writeInt32LE(HEADER_LIMITS.maxVertexCount + 1, geomPos + 28)
      expect(parseGeomHeader(patchedVerts, 1_000_000_000)).toBeNull()

      // formatCount > 32
      const tooManyFormats = writeGeomResource({
        vertexCount: 10,
        formats: Array.from({ length: 33 }, (_, i) => ({ usage: i + 1, dataType: 1, bytes: 4 }))
      })
      expect(parseGeomHeader(tooManyFormats, tooManyFormats.byteLength)).toBeNull()

      // formatCount === 0
      const zeroFormats = writeGeomResource({ vertexCount: 10, formats: [] })
      expect(parseGeomHeader(zeroFormats, zeroFormats.byteLength)).toBeNull()

      // Zero-width format entry
      const zeroWidth = writeGeomResource({ vertexCount: 10, formats: [{ usage: 1, dataType: 1, bytes: 0 }] })
      expect(parseGeomHeader(zeroWidth, zeroWidth.byteLength)).toBeNull()

      // Truncated header
      expect(parseGeomHeader(valid.subarray(0, geomPos + 20), valid.byteLength)).toBeNull()
    })
  })

  describe('picture headers (DST oracle: decodeDst; RLE2/RLES; LRLE)', () => {
    it('parseDstHeader matches decodeDst on all four FourCCs and rejects invalid headers', () => {
      for (const fourCC of ['DST1', 'DST5', 'DXT1', 'DXT5'] as const) {
        const full = writeDst({ width: 64, height: 32, mipCount: 3, fourCC, body: 'full' })
        const oracle = decodeDst(full).header
        expect(parseDstHeader(full.subarray(0, 128))).toEqual({
          width: oracle.dwWidth,
          height: oracle.dwHeight,
          mipCount: oracle.dwMipMapCount
        })
      }

      // Header-only 4096x4096 works with just 128 bytes
      const big = writeDst({ width: 4096, height: 4096, mipCount: 6, body: 'header-only' })
      expect(parseDstHeader(big)).toEqual({ width: 4096, height: 4096, mipCount: 6 })

      // Self-checks
      expect(parseDstHeader(big.subarray(0, 127))).toBeNull()
      expect(parseDstHeader(writeDst({ width: 300, height: 256, body: 'header-only' }))).toBeNull()
      expect(parseDstHeader(writeDst({ width: 32768, height: 1024, body: 'header-only' }))).toBeNull()
      expect(parseDstHeader(writeDst({ width: 256, height: 256, mipCount: 20, body: 'header-only' }))).toBeNull()

      const badFourCC = Buffer.from(big)
      badFourCC.write('NOPE', 84, 'ascii')
      expect(parseDstHeader(badFourCC)).toBeNull()
    })

    it('parseRleHeader parses RLE2 and RLES and rejects mismatches or bad sides', () => {
      const rle2 = writeRle('RLE2', { width: 2048, height: 4096, mipCount: 5 })
      const rles = writeRle('RLES', { width: 1024, height: 1024, mipCount: 4 })

      expect(parseRleHeader(rle2, 'RLE2')).toEqual({ width: 2048, height: 4096, mipCount: 5 })
      expect(parseRleHeader(rle2, 'RLES')).toBeNull()
      expect(parseRleHeader(rles, 'RLES')).toEqual({ width: 1024, height: 1024, mipCount: 4 })
      expect(parseRleHeader(rles)).toEqual({ width: 1024, height: 1024, mipCount: 4 })

      expect(parseRleHeader(rle2.subarray(0, 13))).toBeNull()
      expect(parseRleHeader(writeRle('RLE2', { width: 1000, height: 1024 }))).toBeNull()
      expect(parseRleHeader(writeRle('RLE2', { width: 0, height: 1024 }))).toBeNull()
      expect(parseRleHeader(writeRle('RLE2', { width: 32768, height: 1024 }))).toBeNull()
    })

    it('parseLrleHeader parses LRLE and enforces power-of-two side and mip limits', () => {
      const lrle = writeLrle({ width: 4096, height: 2048, mipCount: 7 })
      expect(parseLrleHeader(lrle)).toEqual({ width: 4096, height: 2048, mipCount: 7 })
      expect(parseLrleHeader(lrle.subarray(0, 15))).toBeNull()
      expect(parseLrleHeader(writeLrle({ width: 1500, height: 1024 }))).toBeNull()
      expect(parseLrleHeader(writeLrle({ width: 1024, height: 1024, mipCount: 99 }))).toBeNull()

      const badMagic = Buffer.from(lrle)
      badMagic.write('NOPE', 0, 'ascii')
      expect(parseLrleHeader(badMagic)).toBeNull()
    })

    it('isValidPictureSide accepts only powers of two in [1, 16384]', () => {
      expect(isValidPictureSide(1)).toBe(true)
      expect(isValidPictureSide(1024)).toBe(true)
      expect(isValidPictureSide(16_384)).toBe(true)
      expect(isValidPictureSide(0)).toBe(false)
      expect(isValidPictureSide(-4)).toBe(false)
      expect(isValidPictureSide(3)).toBe(false)
      expect(isValidPictureSide(32_768)).toBe(false)
    })
  })
})

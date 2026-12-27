// @vitest-environment node
// Synthetic unit tests & perf-reader parity tests for the raw DX11 picture-fact reader.
import { describe, expect, it } from 'vitest'
import { writeDst, writeLrle, writeRle } from '../../../scripts/fixtures/resources.ts'
import {
  DDS_CAPS_FLAGS,
  DDS_HEADER_FLAGS,
  DDS_PIXEL_FORMAT_FLAGS,
  DX11_PICTURE_TYPES,
  DXGI_FORMAT,
  isPictureResourceType,
  readRawPictureFacts
} from './dx11-facts.ts'
import { parseDstHeader, parseLrleHeader, parseRleHeader } from './perf/headers.ts'

interface CustomDdsOptions {
  width: number
  height: number
  mipCount?: number
  ddsHeaderSize?: number
  ddsFlags?: number
  pitchOrLinearSize?: number
  depth?: number
  pixelFormatSize?: number
  pixelFormatFlags?: number
  fourCC?: string | null
  rgbBitCount?: number
  rBitMask?: number
  gBitMask?: number
  bBitMask?: number
  aBitMask?: number
  caps?: number
  caps2?: number
  reserved1Marker?: string
  dx10?: {
    dxgiFormat: number
    resourceDimension?: number
    miscFlag?: number
    arraySize?: number
    miscFlags2?: number
  }
}

function buildDdsHeader(opts: CustomDdsOptions): Buffer {
  const hasDx10 = opts.dx10 !== undefined
  const buf = Buffer.alloc(hasDx10 ? 148 : 128)
  buf.write('DDS ', 0, 'ascii')
  buf.writeUInt32LE(opts.ddsHeaderSize ?? 124, 4)
  buf.writeUInt32LE(opts.ddsFlags ?? 0x000a1007, 8)
  buf.writeUInt32LE(opts.height >>> 0, 12)
  buf.writeUInt32LE(opts.width >>> 0, 16)
  buf.writeUInt32LE(opts.pitchOrLinearSize ?? 0, 20)
  buf.writeUInt32LE(opts.depth ?? 0, 24)
  buf.writeUInt32LE(opts.mipCount ?? 1, 28)
  if (opts.reserved1Marker) {
    buf.write(opts.reserved1Marker, 32, 'ascii')
  }
  buf.writeUInt32LE(opts.pixelFormatSize ?? 32, 76)
  const pfFlags = opts.pixelFormatFlags ?? (opts.fourCC ? DDS_PIXEL_FORMAT_FLAGS.FOURCC : 0)
  buf.writeUInt32LE(pfFlags >>> 0, 80)
  if (opts.fourCC) {
    buf.write(opts.fourCC, 84, 'ascii')
  }
  buf.writeUInt32LE(opts.rgbBitCount ?? 0, 88)
  buf.writeUInt32LE(opts.rBitMask ?? 0, 92)
  buf.writeUInt32LE(opts.gBitMask ?? 0, 96)
  buf.writeUInt32LE(opts.bBitMask ?? 0, 100)
  buf.writeUInt32LE(opts.aBitMask ?? 0, 104)
  buf.writeUInt32LE(opts.caps ?? 0x1000, 108)
  buf.writeUInt32LE(opts.caps2 ?? 0, 112)
  if (opts.dx10) {
    buf.writeUInt32LE(opts.dx10.dxgiFormat >>> 0, 128)
    buf.writeUInt32LE(opts.dx10.resourceDimension ?? 3, 132)
    buf.writeUInt32LE(opts.dx10.miscFlag ?? 0, 136)
    buf.writeUInt32LE(opts.dx10.arraySize ?? 1, 140)
    buf.writeUInt32LE(opts.dx10.miscFlags2 ?? 0, 144)
  }
  return buf
}

describe('readRawPictureFacts (v0.12.0 DX11 picture-fact reader)', () => {
  it('recognizes all four Sims 4 picture resource types', () => {
    expect(isPictureResourceType(DX11_PICTURE_TYPES.DST)).toBe(true)
    expect(isPictureResourceType(DX11_PICTURE_TYPES.RLE2)).toBe(true)
    expect(isPictureResourceType(DX11_PICTURE_TYPES.RLES)).toBe(true)
    expect(isPictureResourceType(DX11_PICTURE_TYPES.LRLE)).toBe(true)
    expect(isPictureResourceType(0x034aeecb)).toBe(false)
  })

  it('parses DXT1, DXT3, and DXT5 headers without discarding DXT3', () => {
    for (const code of ['DXT1', 'DXT3', 'DXT5'] as const) {
      const header = buildDdsHeader({
        width: 1024,
        height: 512,
        mipCount: 10,
        fourCC: code,
        caps: 0x1000 | DDS_CAPS_FLAGS.MIPMAP
      })
      const facts = readRawPictureFacts(header, DX11_PICTURE_TYPES.DST)
      expect(facts.outcome).toBe('ok')
      expect(facts.resourceType).toBe(DX11_PICTURE_TYPES.DST)
      expect(facts.container).toBe('dds')
      expect(facts.rawMagic).toBe('DDS ')
      expect(facts.fourCC).toBe(code)
      expect(facts.dxgiFormat).toBeNull()
      expect(facts.width).toBe(1024)
      expect(facts.height).toBe(512)
      expect(facts.mipCount).toBe(10)
      expect(facts.pixelFormatFlags).toBe(DDS_PIXEL_FORMAT_FLAGS.FOURCC)
      expect(facts.rgbBitCount).toBe(0)
      expect(facts.headerByteLength).toBe(128)
      expect(facts.typeMatchesContainer).toBe(true)
      expect(facts.formatClass).toBe(`fourcc:${code}`)
      expect(facts.anomalies).toEqual([])
    }
    // Confirm the legacy perf reader still nulls DXT3 while the raw reader preserves it.
    const dxt3 = buildDdsHeader({ width: 512, height: 512, fourCC: 'DXT3' })
    expect(parseDstHeader(dxt3)).toBeNull()
    expect(readRawPictureFacts(dxt3).fourCC).toBe('DXT3')
  })

  it('parses DST0, DST1, DST3, and DST5 headers without discarding DST0 or DST3', () => {
    for (const code of ['DST0', 'DST1', 'DST3', 'DST5'] as const) {
      const header = buildDdsHeader({
        width: 256,
        height: 256,
        mipCount: 9,
        fourCC: code
      })
      const facts = readRawPictureFacts(header, DX11_PICTURE_TYPES.DST)
      expect(facts.outcome).toBe('ok')
      expect(facts.rawMagic).toBe('DDS ')
      expect(facts.fourCC).toBe(code)
      expect(facts.width).toBe(256)
      expect(facts.height).toBe(256)
      expect(facts.mipCount).toBe(9)
      expect(facts.headerByteLength).toBe(128)
      expect(facts.formatClass).toBe(`fourcc:${code}`)
    }
    // Confirm DST0 and DST3 are preserved even though parseDstHeader returns null.
    expect(parseDstHeader(buildDdsHeader({ width: 256, height: 256, fourCC: 'DST0' }))).toBeNull()
    expect(parseDstHeader(buildDdsHeader({ width: 256, height: 256, fourCC: 'DST3' }))).toBeNull()
  })

  it('parses DX10 extended headers (BC7_UNORM and BC7_UNORM_SRGB) and records 148-byte header length', () => {
    for (const dxgiFormat of [DXGI_FORMAT.BC7_UNORM, DXGI_FORMAT.BC7_UNORM_SRGB]) {
      const header = buildDdsHeader({
        width: 2048,
        height: 2048,
        mipCount: 12,
        fourCC: 'DX10',
        dx10: {
          dxgiFormat,
          resourceDimension: 3,
          miscFlag: 0,
          arraySize: 1,
          miscFlags2: 1
        }
      })
      const facts = readRawPictureFacts(header, DX11_PICTURE_TYPES.DST)
      expect(facts.outcome).toBe('ok')
      expect(facts.fourCC).toBe('DX10')
      expect(facts.dxgiFormat).toBe(dxgiFormat)
      expect(facts.dx10ResourceDimension).toBe(3)
      expect(facts.dx10ArraySize).toBe(1)
      expect(facts.dx10MiscFlags2).toBe(1)
      expect(facts.width).toBe(2048)
      expect(facts.height).toBe(2048)
      expect(facts.mipCount).toBe(12)
      expect(facts.headerByteLength).toBe(148)
      expect(facts.formatClass).toBe(`dx10:${dxgiFormat}`)
    }
  })

  it('parses uncompressed RGBA, RGB (24-bit), A8R8G8B8, and L8 luminance headers verbatim', () => {
    // 32-bit RGBA
    const rgba = buildDdsHeader({
      width: 512,
      height: 512,
      mipCount: 1,
      pixelFormatFlags: DDS_PIXEL_FORMAT_FLAGS.RGB | DDS_PIXEL_FORMAT_FLAGS.ALPHA_PIXELS,
      rgbBitCount: 32,
      rBitMask: 0x000000ff,
      gBitMask: 0x0000ff00,
      bBitMask: 0x00ff0000,
      aBitMask: 0xff000000
    })
    const rgbaFacts = readRawPictureFacts(rgba, DX11_PICTURE_TYPES.DST)
    expect(rgbaFacts.outcome).toBe('ok')
    expect(rgbaFacts.fourCC).toBeNull()
    expect(rgbaFacts.fourCCHex).toBe('00000000')
    expect(rgbaFacts.pixelFormatFlags).toBe(0x41)
    expect(rgbaFacts.rgbBitCount).toBe(32)
    expect(rgbaFacts.rBitMask).toBe(0x000000ff)
    expect(rgbaFacts.aBitMask).toBe(0xff000000)
    expect(rgbaFacts.headerByteLength).toBe(128)
    expect(rgbaFacts.formatClass).toBe('rgba:32:000000FF-0000FF00-00FF0000-FF000000')

    // 24-bit RGB
    const rgb24 = buildDdsHeader({
      width: 256,
      height: 128,
      mipCount: 1,
      pixelFormatFlags: DDS_PIXEL_FORMAT_FLAGS.RGB,
      rgbBitCount: 24,
      rBitMask: 0x00ff0000,
      gBitMask: 0x0000ff00,
      bBitMask: 0x000000ff,
      aBitMask: 0
    })
    const rgbFacts = readRawPictureFacts(rgb24, DX11_PICTURE_TYPES.DST)
    expect(rgbFacts.outcome).toBe('ok')
    expect(rgbFacts.fourCC).toBeNull()
    expect(rgbFacts.pixelFormatFlags).toBe(0x40)
    expect(rgbFacts.rgbBitCount).toBe(24)
    expect(rgbFacts.formatClass).toBe('rgb:24:00FF0000-0000FF00-000000FF-00000000')

    // 32-bit A8R8G8B8
    const argb = buildDdsHeader({
      width: 1024,
      height: 1024,
      mipCount: 1,
      pixelFormatFlags: DDS_PIXEL_FORMAT_FLAGS.RGB | DDS_PIXEL_FORMAT_FLAGS.ALPHA_PIXELS,
      rgbBitCount: 32,
      rBitMask: 0x00ff0000,
      gBitMask: 0x0000ff00,
      bBitMask: 0x000000ff,
      aBitMask: 0xff000000
    })
    const argbFacts = readRawPictureFacts(argb, DX11_PICTURE_TYPES.DST)
    expect(argbFacts.outcome).toBe('ok')
    expect(argbFacts.rgbBitCount).toBe(32)
    expect(argbFacts.rBitMask).toBe(0x00ff0000)
    expect(argbFacts.gBitMask).toBe(0x0000ff00)
    expect(argbFacts.bBitMask).toBe(0x000000ff)
    expect(argbFacts.aBitMask).toBe(0xff000000)
    expect(argbFacts.formatClass).toBe('rgba:32:00FF0000-0000FF00-000000FF-FF000000')

    // 8-bit L8 luminance
    const l8 = buildDdsHeader({
      width: 64,
      height: 64,
      mipCount: 1,
      pixelFormatFlags: DDS_PIXEL_FORMAT_FLAGS.LUMINANCE,
      rgbBitCount: 8,
      rBitMask: 0x000000ff
    })
    const l8Facts = readRawPictureFacts(l8, DX11_PICTURE_TYPES.DST)
    expect(l8Facts.outcome).toBe('ok')
    expect(l8Facts.rgbBitCount).toBe(8)
    expect(l8Facts.formatClass).toBe('luminance:8:000000FF-00000000-00000000-00000000')
  })

  it('parses RLE2 (including non-DXT5 L8 tag), RLES, and LRLE headers and flags container/type mismatches', () => {
    const rle2L8 = Buffer.alloc(20)
    rle2L8.write('L8  ', 0, 'ascii')
    rle2L8.write('RLE2', 4, 'ascii')
    rle2L8.writeUInt16LE(512, 8)
    rle2L8.writeUInt16LE(1024, 10)
    rle2L8.writeUInt16LE(10, 12)

    const rleFacts = readRawPictureFacts(rle2L8, DX11_PICTURE_TYPES.RLE2)
    expect(rleFacts.outcome).toBe('ok')
    expect(rleFacts.container).toBe('rle2')
    expect(rleFacts.rawMagic).toBe('L8  ')
    expect(rleFacts.fourCC).toBe('L8  ')
    expect(rleFacts.width).toBe(512)
    expect(rleFacts.height).toBe(1024)
    expect(rleFacts.mipCount).toBe(10)
    expect(rleFacts.headerByteLength).toBe(14)
    expect(rleFacts.typeMatchesContainer).toBe(true)
    expect(rleFacts.formatClass).toBe('rle2:L8  ')
    // Legacy parseRleHeader rejects L8 while readRawPictureFacts preserves it.
    expect(parseRleHeader(rle2L8, 'RLE2')).toBeNull()

    // Plain DDS stored under RLE2 resource type: records container='dds' and typeMatchesContainer=false.
    const ddsUnderRle2 = buildDdsHeader({ width: 512, height: 512, fourCC: 'DXT5' })
    const mismatchFacts = readRawPictureFacts(ddsUnderRle2, DX11_PICTURE_TYPES.RLE2)
    expect(mismatchFacts.outcome).toBe('ok')
    expect(mismatchFacts.container).toBe('dds')
    expect(mismatchFacts.resourceType).toBe(DX11_PICTURE_TYPES.RLE2)
    expect(mismatchFacts.typeMatchesContainer).toBe(false)
  })

  it('records non-power-of-two sides, reserved1 signatures, and malformed DDS header sizes without discarding fields', () => {
    const npot = buildDdsHeader({
      width: 300,
      height: 150,
      mipCount: 2,
      ddsFlags: 0x00001007 & ~DDS_HEADER_FLAGS.MIPMAP_COUNT,
      fourCC: 'ATI2',
      reserved1Marker: 'NVTT'
    })
    const npotFacts = readRawPictureFacts(npot, DX11_PICTURE_TYPES.DST)
    expect(npotFacts.outcome).toBe('ok')
    expect(npotFacts.fourCC).toBe('ATI2')
    expect(npotFacts.width).toBe(300)
    expect(npotFacts.height).toBe(150)
    expect(npotFacts.reserved1AllZero).toBe(false)
    expect(npotFacts.anomalies).toContain('non-power-of-two')
    expect(npotFacts.anomalies).toContain('not-multiple-of-4')
    expect(npotFacts.anomalies).toContain('mip-flag-mismatch')

    const malformed = buildDdsHeader({
      width: 128,
      height: 128,
      ddsHeaderSize: 120,
      pixelFormatSize: 28,
      fourCC: 'DXT5'
    })
    const malFacts = readRawPictureFacts(malformed, DX11_PICTURE_TYPES.DST)
    expect(malFacts.outcome).toBe('malformed-header')
    expect(malFacts.ddsHeaderSize).toBe(120)
    expect(malFacts.pixelFormatSize).toBe(28)
    expect(malFacts.fourCC).toBe('DXT5')
    expect(malFacts.width).toBe(128)
    expect(malFacts.anomalies).toContain('non-standard-dds-size')
    expect(malFacts.anomalies).toContain('non-standard-pf-size')
  })

  it('fails soft on truncated buffers and unknown magic without throwing', () => {
    // Empty and < 4 bytes
    expect(readRawPictureFacts(new Uint8Array(0), DX11_PICTURE_TYPES.DST).outcome).toBe('truncated')
    expect(readRawPictureFacts(new Uint8Array([0x44, 0x44]), DX11_PICTURE_TYPES.DST).outcome).toBe('truncated')

    // Truncated DDS (< 128 bytes)
    const truncDds = buildDdsHeader({ width: 512, height: 512, fourCC: 'DXT5' }).subarray(0, 96)
    const truncDdsFacts = readRawPictureFacts(truncDds, DX11_PICTURE_TYPES.DST)
    expect(truncDdsFacts.outcome).toBe('truncated')
    expect(truncDdsFacts.container).toBe('dds')
    expect(truncDdsFacts.rawMagic).toBe('DDS ')

    // Truncated DX10 (128..147 bytes): preserves the 128-byte DDS fields while marking truncated
    const truncDx10 = buildDdsHeader({
      width: 1024,
      height: 1024,
      fourCC: 'DX10',
      dx10: { dxgiFormat: DXGI_FORMAT.BC7_UNORM }
    }).subarray(0, 136)
    const truncDx10Facts = readRawPictureFacts(truncDx10, DX11_PICTURE_TYPES.DST)
    expect(truncDx10Facts.outcome).toBe('truncated')
    expect(truncDx10Facts.fourCC).toBe('DX10')
    expect(truncDx10Facts.dxgiFormat).toBeNull()
    expect(truncDx10Facts.width).toBe(1024)
    expect(truncDx10Facts.height).toBe(1024)

    // Truncated RLE2 and LRLE
    const truncRle = writeRle('RLE2', { width: 256, height: 256 }).subarray(0, 10)
    expect(readRawPictureFacts(truncRle, DX11_PICTURE_TYPES.RLE2).outcome).toBe('truncated')
    const truncLrle = writeLrle({ width: 256, height: 256 }).subarray(0, 12)
    expect(readRawPictureFacts(truncLrle, DX11_PICTURE_TYPES.LRLE).outcome).toBe('truncated')

    // Unknown magic (random / PNG / arbitrary ASCII)
    const png = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00])
    const pngFacts = readRawPictureFacts(png, DX11_PICTURE_TYPES.DST)
    expect(pngFacts.outcome).toBe('unknown-magic')
    expect(pngFacts.container).toBe('unknown')
    expect(pngFacts.rawMagicHex).toBe('89504E47')
    expect(pngFacts.width).toBeNull()

    const junk = Buffer.from('JUNKDATA01234567', 'ascii')
    const junkFacts = readRawPictureFacts(junk, DX11_PICTURE_TYPES.DST)
    expect(junkFacts.outcome).toBe('unknown-magic')
    expect(junkFacts.rawMagic).toBe('JUNK')
  })

  it('maintains exact width/height/mipCount parity with perf/headers readers', () => {
    const dst = writeDst({ width: 1024, height: 512, mipCount: 8, fourCC: 'DST5', body: 'header-only' })
    const rle2 = writeRle('RLE2', { width: 2048, height: 1024, mipCount: 9 })
    const rles = writeRle('RLES', { width: 512, height: 512, mipCount: 7 })
    const lrle = writeLrle({ width: 1024, height: 1024, mipCount: 11 })

    const dstPerf = parseDstHeader(dst)!
    const dstRaw = readRawPictureFacts(dst, DX11_PICTURE_TYPES.DST)
    expect(dstRaw.outcome).toBe('ok')
    expect({ width: dstRaw.width, height: dstRaw.height, mipCount: dstRaw.mipCount }).toEqual(dstPerf)

    const rle2Perf = parseRleHeader(rle2, 'RLE2')!
    const rle2Raw = readRawPictureFacts(rle2, DX11_PICTURE_TYPES.RLE2)
    expect(rle2Raw.outcome).toBe('ok')
    expect({ width: rle2Raw.width, height: rle2Raw.height, mipCount: rle2Raw.mipCount }).toEqual(rle2Perf)

    const rlesPerf = parseRleHeader(rles, 'RLES')!
    const rlesRaw = readRawPictureFacts(rles, DX11_PICTURE_TYPES.RLES)
    expect(rlesRaw.outcome).toBe('ok')
    expect({ width: rlesRaw.width, height: rlesRaw.height, mipCount: rlesRaw.mipCount }).toEqual(rlesPerf)

    const lrlePerf = parseLrleHeader(lrle)!
    const lrleRaw = readRawPictureFacts(lrle, DX11_PICTURE_TYPES.LRLE)
    expect(lrleRaw.outcome).toBe('ok')
    expect({ width: lrleRaw.width, height: lrleRaw.height, mipCount: lrleRaw.mipCount }).toEqual(lrlePerf)

    // Non-zero byteOffset slice parses identically.
    const padded = Buffer.concat([Buffer.alloc(19, 0xff), dst])
    const sliced = padded.subarray(19)
    const slicedFacts = readRawPictureFacts(sliced, DX11_PICTURE_TYPES.DST)
    expect(slicedFacts.outcome).toBe('ok')
    expect(slicedFacts.fourCC).toBe('DST5')
    expect(slicedFacts.width).toBe(1024)
    expect(slicedFacts.height).toBe(512)
  })
})

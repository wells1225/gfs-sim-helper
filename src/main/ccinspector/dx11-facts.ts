// Pure raw DX11 picture-fact reader (v0.12.0 measure-first plan, Fable #5 §3.3).
// Records raw DDS, DST, RLE2, RLES, and LRLE header fields verbatim without discarding or nulling
// unknown FourCCs, non-power-of-two sides, or unusual header flags. Read-only, zero I/O, never throws.
import { CC_PERF_TYPES } from '../../shared/ccv2.ts'

export const DX11_PICTURE_TYPES = {
  DST: CC_PERF_TYPES.DST,
  RLE2: CC_PERF_TYPES.RLE2,
  RLES: CC_PERF_TYPES.RLES,
  LRLE: CC_PERF_TYPES.LRLE
} as const

export const DDS_PIXEL_FORMAT_FLAGS = {
  ALPHA_PIXELS: 0x00000001,
  ALPHA: 0x00000002,
  FOURCC: 0x00000004,
  RGB: 0x00000040,
  YUV: 0x00000200,
  LUMINANCE: 0x00020000
} as const

export const DDS_HEADER_FLAGS = {
  MIPMAP_COUNT: 0x00020000
} as const

export const DDS_CAPS_FLAGS = {
  MIPMAP: 0x00400000
} as const

export const DXGI_FORMAT = {
  BC1_UNORM: 71,
  BC2_UNORM: 74,
  BC3_UNORM: 77,
  BC4_UNORM: 80,
  BC5_UNORM: 83,
  R8G8B8A8_UNORM: 28,
  B8G8R8A8_UNORM: 87,
  BC7_TYPELESS: 97,
  BC7_UNORM: 98,
  BC7_UNORM_SRGB: 99
} as const

export type PictureContainer = 'dds' | 'rle2' | 'rles' | 'lrle' | 'unknown'

export type PictureFactOutcome = 'ok' | 'truncated' | 'unknown-magic' | 'malformed-header'

export type PictureHeaderAnomaly =
  | 'non-standard-dds-size'
  | 'non-standard-pf-size'
  | 'fourcc-flag-mismatch'
  | 'mip-flag-mismatch'
  | 'non-power-of-two'
  | 'not-multiple-of-4'
  | 'side-over-16384'

export interface RawPictureFacts {
  readonly resourceType: number
  readonly container: PictureContainer
  readonly rawMagic: string
  readonly rawMagicHex: string
  readonly fourCC: string | null
  readonly fourCCHex: string | null
  readonly dxgiFormat: number | null
  readonly dx10ResourceDimension: number | null
  readonly dx10MiscFlag: number | null
  readonly dx10ArraySize: number | null
  readonly dx10MiscFlags2: number | null
  readonly width: number | null
  readonly height: number | null
  readonly mipCount: number | null
  readonly ddsHeaderSize: number | null
  readonly ddsFlags: number | null
  readonly pitchOrLinearSize: number | null
  readonly depth: number | null
  readonly reserved1AllZero: boolean | null
  readonly pixelFormatSize: number | null
  readonly pixelFormatFlags: number | null
  readonly rgbBitCount: number | null
  readonly rBitMask: number | null
  readonly gBitMask: number | null
  readonly bBitMask: number | null
  readonly aBitMask: number | null
  readonly caps: number | null
  readonly caps2: number | null
  readonly caps3: number | null
  readonly caps4: number | null
  readonly lrleVersion: number | null
  readonly headerByteLength: number | null
  readonly typeMatchesContainer: boolean | null
  readonly formatClass: string | null
  readonly anomalies: readonly PictureHeaderAnomaly[]
  readonly outcome: PictureFactOutcome
}

const DDS_HEADER_BYTES = 128
const DDS_DX10_HEADER_BYTES = 148
const RLE_HEADER_BYTES = 14
const LRLE_HEADER_BYTES = 16
const MAX_STANDARD_SIDE = 16_384

const PICTURE_TYPE_SET = new Set<number>([
  DX11_PICTURE_TYPES.DST,
  DX11_PICTURE_TYPES.RLE2,
  DX11_PICTURE_TYPES.RLES,
  DX11_PICTURE_TYPES.LRLE
])

export function isPictureResourceType(resourceType: number): boolean {
  return PICTURE_TYPE_SET.has(resourceType >>> 0)
}

function bytesToHex(bytes: Uint8Array, offset: number, length: number): string {
  const end = Math.min(bytes.byteLength, offset + length)
  let out = ''
  for (let i = offset; i < end; i += 1) {
    out += bytes[i]!.toString(16).toUpperCase().padStart(2, '0')
  }
  return out
}

function rawTag4(bytes: Uint8Array, offset: number): string {
  if (offset < 0 || offset + 4 > bytes.byteLength) return ''
  return String.fromCharCode(bytes[offset]!, bytes[offset + 1]!, bytes[offset + 2]!, bytes[offset + 3]!)
}

function isPowerOfTwo(n: number): boolean {
  return Number.isInteger(n) && n >= 1 && (n & (n - 1)) === 0
}

function expectedContainerForType(resourceType: number): PictureContainer | null {
  switch (resourceType >>> 0) {
    case DX11_PICTURE_TYPES.DST:
      return 'dds'
    case DX11_PICTURE_TYPES.RLE2:
      return 'rle2'
    case DX11_PICTURE_TYPES.RLES:
      return 'rles'
    case DX11_PICTURE_TYPES.LRLE:
      return 'lrle'
    default:
      return null
  }
}

function checkTypeMatchesContainer(resourceType: number, container: PictureContainer): boolean | null {
  if (container === 'unknown') return null
  const expected = expectedContainerForType(resourceType)
  if (expected === null) return false
  return expected === container
}

function hex8(n: number): string {
  return (n >>> 0).toString(16).toUpperCase().padStart(8, '0')
}

function classifyDdsFormat(
  fourCC: string | null,
  dxgiFormat: number | null,
  pfFlags: number,
  rgbBitCount: number,
  rMask: number,
  gMask: number,
  bMask: number,
  aMask: number
): string {
  const hasFourCCFlag = (pfFlags & DDS_PIXEL_FORMAT_FLAGS.FOURCC) !== 0
  if (fourCC === 'DX10') {
    return dxgiFormat !== null ? `dx10:${dxgiFormat}` : 'dx10:truncated'
  }
  if (hasFourCCFlag || fourCC !== null) {
    return `fourcc:${fourCC ?? ''}`
  }
  const hasAlpha = (pfFlags & DDS_PIXEL_FORMAT_FLAGS.ALPHA_PIXELS) !== 0
  const masks = `${hex8(rMask)}-${hex8(gMask)}-${hex8(bMask)}-${hex8(aMask)}`
  if ((pfFlags & DDS_PIXEL_FORMAT_FLAGS.RGB) !== 0) {
    return `${hasAlpha ? 'rgba' : 'rgb'}:${rgbBitCount}:${masks}`
  }
  if ((pfFlags & DDS_PIXEL_FORMAT_FLAGS.LUMINANCE) !== 0) {
    return `${hasAlpha ? 'luminance-alpha' : 'luminance'}:${rgbBitCount}:${masks}`
  }
  if ((pfFlags & DDS_PIXEL_FORMAT_FLAGS.ALPHA) !== 0) {
    return `alpha:${rgbBitCount}:${masks}`
  }
  if ((pfFlags & DDS_PIXEL_FORMAT_FLAGS.YUV) !== 0) {
    return `yuv:${rgbBitCount}:${masks}`
  }
  return `unclassified:${hex8(pfFlags)}:${rgbBitCount}:${masks}`
}

function collectSideAnomalies(width: number, height: number, anomalies: PictureHeaderAnomaly[]): void {
  if (width > MAX_STANDARD_SIDE || height > MAX_STANDARD_SIDE) {
    anomalies.push('side-over-16384')
  }
  if (!isPowerOfTwo(width) || !isPowerOfTwo(height)) {
    anomalies.push('non-power-of-two')
  }
  if (width === 0 || height === 0 || width % 4 !== 0 || height % 4 !== 0) {
    anomalies.push('not-multiple-of-4')
  }
}

function emptyFacts(
  resourceType: number,
  container: PictureContainer,
  rawMagic: string,
  rawMagicHex: string,
  outcome: PictureFactOutcome
): RawPictureFacts {
  return {
    resourceType: resourceType >>> 0,
    container,
    rawMagic,
    rawMagicHex,
    fourCC: null,
    fourCCHex: null,
    dxgiFormat: null,
    dx10ResourceDimension: null,
    dx10MiscFlag: null,
    dx10ArraySize: null,
    dx10MiscFlags2: null,
    width: null,
    height: null,
    mipCount: null,
    ddsHeaderSize: null,
    ddsFlags: null,
    pitchOrLinearSize: null,
    depth: null,
    reserved1AllZero: null,
    pixelFormatSize: null,
    pixelFormatFlags: null,
    rgbBitCount: null,
    rBitMask: null,
    gBitMask: null,
    bBitMask: null,
    aBitMask: null,
    caps: null,
    caps2: null,
    caps3: null,
    caps4: null,
    lrleVersion: null,
    headerByteLength: null,
    typeMatchesContainer: checkTypeMatchesContainer(resourceType, container),
    formatClass: null,
    anomalies: [],
    outcome
  }
}

function parseDdsFacts(bytes: Uint8Array, resourceType: number, rawMagic: string, rawMagicHex: string): RawPictureFacts {
  if (bytes.byteLength < DDS_HEADER_BYTES) {
    return emptyFacts(resourceType, 'dds', rawMagic, rawMagicHex, 'truncated')
  }

  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  const ddsHeaderSize = view.getUint32(4, true) >>> 0
  const ddsFlags = view.getUint32(8, true) >>> 0
  const height = view.getUint32(12, true) >>> 0
  const width = view.getUint32(16, true) >>> 0
  const pitchOrLinearSize = view.getUint32(20, true) >>> 0
  const depth = view.getUint32(24, true) >>> 0
  const mipCount = view.getUint32(28, true) >>> 0

  let reserved1AllZero = true
  for (let i = 32; i < 76; i += 1) {
    if (bytes[i] !== 0) {
      reserved1AllZero = false
      break
    }
  }

  const pixelFormatSize = view.getUint32(76, true) >>> 0
  const pixelFormatFlags = view.getUint32(80, true) >>> 0
  const fourCCHex = bytesToHex(bytes, 84, 4)
  const rawFourCC = rawTag4(bytes, 84)
  const hasFourCCFlag = (pixelFormatFlags & DDS_PIXEL_FORMAT_FLAGS.FOURCC) !== 0
  const fourCCNonZero = bytes[84] !== 0 || bytes[85] !== 0 || bytes[86] !== 0 || bytes[87] !== 0
  // Preserve every non-zero FourCC verbatim (never filter against a shortlist); leave null only for uncompressed zero bytes.
  const fourCC = hasFourCCFlag || fourCCNonZero ? rawFourCC : null

  const rgbBitCount = view.getUint32(88, true) >>> 0
  const rBitMask = view.getUint32(92, true) >>> 0
  const gBitMask = view.getUint32(96, true) >>> 0
  const bBitMask = view.getUint32(100, true) >>> 0
  const aBitMask = view.getUint32(104, true) >>> 0

  const caps = view.getUint32(108, true) >>> 0
  const caps2 = view.getUint32(112, true) >>> 0
  const caps3 = view.getUint32(116, true) >>> 0
  const caps4 = view.getUint32(120, true) >>> 0

  const anomalies: PictureHeaderAnomaly[] = []
  let malformed = false
  if (ddsHeaderSize !== 124) {
    anomalies.push('non-standard-dds-size')
    malformed = true
  }
  if (pixelFormatSize !== 32) {
    anomalies.push('non-standard-pf-size')
    malformed = true
  }
  if (hasFourCCFlag !== fourCCNonZero) {
    anomalies.push('fourcc-flag-mismatch')
  }
  const hasMipFlag = (ddsFlags & DDS_HEADER_FLAGS.MIPMAP_COUNT) !== 0
  if (mipCount > 1 && !hasMipFlag) {
    anomalies.push('mip-flag-mismatch')
  }
  collectSideAnomalies(width, height, anomalies)

  let dxgiFormat: number | null = null
  let dx10ResourceDimension: number | null = null
  let dx10MiscFlag: number | null = null
  let dx10ArraySize: number | null = null
  let dx10MiscFlags2: number | null = null
  let headerByteLength = DDS_HEADER_BYTES
  let outcome: PictureFactOutcome = malformed ? 'malformed-header' : 'ok'

  if (fourCC === 'DX10') {
    if (bytes.byteLength < DDS_DX10_HEADER_BYTES) {
      outcome = 'truncated'
    } else {
      dxgiFormat = view.getUint32(128, true) >>> 0
      dx10ResourceDimension = view.getUint32(132, true) >>> 0
      dx10MiscFlag = view.getUint32(136, true) >>> 0
      dx10ArraySize = view.getUint32(140, true) >>> 0
      dx10MiscFlags2 = view.getUint32(144, true) >>> 0
      headerByteLength = DDS_DX10_HEADER_BYTES
    }
  }

  return {
    resourceType: resourceType >>> 0,
    container: 'dds',
    rawMagic,
    rawMagicHex,
    fourCC,
    fourCCHex,
    dxgiFormat,
    dx10ResourceDimension,
    dx10MiscFlag,
    dx10ArraySize,
    dx10MiscFlags2,
    width,
    height,
    mipCount,
    ddsHeaderSize,
    ddsFlags,
    pitchOrLinearSize,
    depth,
    reserved1AllZero,
    pixelFormatSize,
    pixelFormatFlags,
    rgbBitCount,
    rBitMask,
    gBitMask,
    bBitMask,
    aBitMask,
    caps,
    caps2,
    caps3,
    caps4,
    lrleVersion: null,
    headerByteLength,
    typeMatchesContainer: checkTypeMatchesContainer(resourceType, 'dds'),
    formatClass: classifyDdsFormat(
      fourCC,
      dxgiFormat,
      pixelFormatFlags,
      rgbBitCount,
      rBitMask,
      gBitMask,
      bBitMask,
      aBitMask
    ),
    anomalies,
    outcome
  }
}

function parseRleFacts(
  bytes: Uint8Array,
  resourceType: number,
  container: 'rle2' | 'rles',
  rawMagic: string,
  rawMagicHex: string
): RawPictureFacts {
  if (bytes.byteLength < RLE_HEADER_BYTES) {
    return {
      ...emptyFacts(resourceType, container, rawMagic, rawMagicHex, 'truncated'),
      fourCC: rawMagic,
      fourCCHex: rawMagicHex
    }
  }

  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  const width = view.getUint16(8, true)
  const height = view.getUint16(10, true)
  const mipCount = view.getUint16(12, true)
  const anomalies: PictureHeaderAnomaly[] = []
  collectSideAnomalies(width, height, anomalies)

  return {
    ...emptyFacts(resourceType, container, rawMagic, rawMagicHex, 'ok'),
    fourCC: rawMagic,
    fourCCHex: rawMagicHex,
    width,
    height,
    mipCount,
    headerByteLength: RLE_HEADER_BYTES,
    formatClass: `${container}:${rawMagic}`,
    anomalies
  }
}

function parseLrleFacts(bytes: Uint8Array, resourceType: number, rawMagic: string, rawMagicHex: string): RawPictureFacts {
  if (bytes.byteLength < LRLE_HEADER_BYTES) {
    return emptyFacts(resourceType, 'lrle', rawMagic, rawMagicHex, 'truncated')
  }

  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  const lrleVersion = view.getUint32(4, true) >>> 0
  const width = view.getUint16(8, true)
  const height = view.getUint16(10, true)
  const mipCount = view.getUint32(12, true) >>> 0
  const anomalies: PictureHeaderAnomaly[] = []
  collectSideAnomalies(width, height, anomalies)

  return {
    ...emptyFacts(resourceType, 'lrle', rawMagic, rawMagicHex, 'ok'),
    width,
    height,
    mipCount,
    lrleVersion,
    headerByteLength: LRLE_HEADER_BYTES,
    formatClass: `lrle:${hex8(lrleVersion)}`,
    anomalies
  }
}

/**
 * Parses raw DDS, DST, RLE2, RLES, and LRLE picture header facts without discarding unknown FourCCs,
 * uncompressed pixel layouts, non-power-of-two dimensions, or unusual header sizes. Fail-soft: never throws.
 */
export function readRawPictureFacts(
  bytes: Uint8Array,
  resourceType: number = DX11_PICTURE_TYPES.DST
): RawPictureFacts {
  const normalizedType = resourceType >>> 0
  if (bytes.byteLength < 4) {
    const partialMagic = String.fromCharCode(...bytes)
    const partialHex = bytesToHex(bytes, 0, bytes.byteLength)
    return emptyFacts(normalizedType, 'unknown', partialMagic, partialHex, 'truncated')
  }

  const rawMagic = rawTag4(bytes, 0)
  const rawMagicHex = bytesToHex(bytes, 0, 4)

  if (rawMagic === 'DDS ') {
    return parseDdsFacts(bytes, normalizedType, rawMagic, rawMagicHex)
  }

  if (rawMagic === 'LRLE') {
    return parseLrleFacts(bytes, normalizedType, rawMagic, rawMagicHex)
  }

  if (bytes.byteLength >= 8) {
    const secondTag = rawTag4(bytes, 4)
    if (secondTag === 'RLE2') {
      return parseRleFacts(bytes, normalizedType, 'rle2', rawMagic, rawMagicHex)
    }
    if (secondTag === 'RLES') {
      return parseRleFacts(bytes, normalizedType, 'rles', rawMagic, rawMagicHex)
    }
  } else if (normalizedType === DX11_PICTURE_TYPES.RLE2 || normalizedType === DX11_PICTURE_TYPES.RLES) {
    const container = normalizedType === DX11_PICTURE_TYPES.RLE2 ? 'rle2' : 'rles'
    return {
      ...emptyFacts(normalizedType, container, rawMagic, rawMagicHex, 'truncated'),
      fourCC: rawMagic,
      fourCCHex: rawMagicHex
    }
  }

  return emptyFacts(normalizedType, 'unknown', rawMagic, rawMagicHex, 'unknown-magic')
}

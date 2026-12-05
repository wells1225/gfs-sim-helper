// Pure, strict JPEG and PNG validator for CC and Library thumbnails (docs/plan/v0.8.0-cc-inspector.md §4.4).
// Passes verified bytes through as data URLs without re-encoding; rejects oversize or malformed images.
import { CC_CAPS } from '../../../shared/ccinspector.ts'

export interface ValidatedImage {
  mime: 'image/jpeg' | 'image/png'
  width: number
  height: number
  bytes: number
  dataUrl: string
}

export type ImageCheckResult = { ok: true; image: ValidatedImage } | { ok: false; why: string }

const PNG_SIG = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a] as const
const EA_TRAY_IMG_MAGIC = [0x8e, 0xfc, 0x24, 0x48, 0x9b, 0x78, 0x0e, 0x3c] as const
const EA_TRAY_IMG_XOR_KEY = [0x41, 0x25, 0xe6, 0xcd, 0x47, 0xba, 0xb2, 0x1a] as const
const MAX_SEGMENTS = 10_000

function isPngStart(bytes: Uint8Array, offset: number): boolean {
  if (offset + 8 > bytes.byteLength) return false
  for (let i = 0; i < 8; i += 1) {
    if (bytes[offset + i] !== PNG_SIG[i]) return false
  }
  return true
}

function isJpegStart(bytes: Uint8Array, offset: number): boolean {
  return (
    offset + 3 <= bytes.byteLength &&
    bytes[offset] === 0xff &&
    bytes[offset + 1] === 0xd8 &&
    bytes[offset + 2] === 0xff
  )
}

function validateJpeg(bytes: Uint8Array, maxBytes: number, maxSide: number): ImageCheckResult {
  if (bytes.byteLength < 6 || bytes.byteLength > maxBytes) {
    return { ok: false, why: 'bad-size' }
  }
  if (!isJpegStart(bytes, 0)) {
    return { ok: false, why: 'bad-jpeg-start' }
  }
  if (bytes[bytes.byteLength - 2] !== 0xff || bytes[bytes.byteLength - 1] !== 0xd9) {
    return { ok: false, why: 'missing-eoi' }
  }

  let pos = 2
  let sofCount = 0
  let width = 0
  let height = 0
  let sawSos = false

  for (let seg = 0; seg < MAX_SEGMENTS && pos < bytes.byteLength; seg += 1) {
    if (bytes[pos] !== 0xff) {
      return { ok: false, why: 'bad-marker' }
    }
    while (pos < bytes.byteLength && bytes[pos] === 0xff) {
      pos += 1
    }
    if (pos >= bytes.byteLength) {
      return { ok: false, why: 'truncated-marker' }
    }
    const marker = bytes[pos]!
    pos += 1

    // EOI
    if (marker === 0xd9) {
      if (pos !== bytes.byteLength) return { ok: false, why: 'trailing-after-eoi' }
      break
    }
    // Standalone markers (RST0..RST7, TEM, SOI)
    if (marker === 0x01 || (marker >= 0xd0 && marker <= 0xd8)) {
      continue
    }

    if (pos + 2 > bytes.byteLength) {
      return { ok: false, why: 'truncated-length' }
    }
    const segLen = (bytes[pos]! << 8) | bytes[pos + 1]!
    if (segLen < 2 || pos + segLen > bytes.byteLength) {
      return { ok: false, why: 'bad-segment-length' }
    }

    // SOF0 (baseline) or SOF2 (progressive)
    if (marker === 0xc0 || marker === 0xc2) {
      if (segLen < 7) return { ok: false, why: 'bad-sof' }
      height = (bytes[pos + 3]! << 8) | bytes[pos + 4]!
      width = (bytes[pos + 5]! << 8) | bytes[pos + 6]!
      sofCount += 1
      if (sofCount > 1) return { ok: false, why: 'multiple-sof' }
      if (width < 1 || height < 1 || width > maxSide || height > maxSide) {
        return { ok: false, why: 'dimensions-out-of-range' }
      }
    }

    pos += segLen

    // SOS: entropy-coded scan follows until EOI at end of buffer
    if (marker === 0xda) {
      sawSos = true
      break
    }
  }

  if (sofCount !== 1 || !sawSos) {
    return { ok: false, why: 'incomplete-jpeg' }
  }

  const dataUrl = `data:image/jpeg;base64,${Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength).toString('base64')}`
  return {
    ok: true,
    image: { mime: 'image/jpeg', width, height, bytes: bytes.byteLength, dataUrl }
  }
}

function validatePng(bytes: Uint8Array, maxBytes: number, maxSide: number): ImageCheckResult {
  // 8 signature + 25 IHDR chunk + 12 IEND chunk = 45 minimum
  if (bytes.byteLength < 45 || bytes.byteLength > maxBytes) {
    return { ok: false, why: 'bad-size' }
  }
  if (!isPngStart(bytes, 0)) {
    return { ok: false, why: 'bad-png-sig' }
  }

  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  let pos = 8
  let chunkIdx = 0
  let width = 0
  let height = 0
  let sawIend = false

  for (; chunkIdx < MAX_SEGMENTS && pos < bytes.byteLength; chunkIdx += 1) {
    if (pos + 12 > bytes.byteLength) {
      return { ok: false, why: 'truncated-chunk' }
    }
    const len = view.getUint32(pos, false)
    const type0 = bytes[pos + 4]!
    const type1 = bytes[pos + 5]!
    const type2 = bytes[pos + 6]!
    const type3 = bytes[pos + 7]!
    const chunkEnd = pos + 12 + len
    if (len > 0x7fffffff || chunkEnd > bytes.byteLength) {
      return { ok: false, why: 'chunk-out-of-bounds' }
    }

    const isIhdr = type0 === 0x49 && type1 === 0x48 && type2 === 0x44 && type3 === 0x52
    const isIend = type0 === 0x49 && type1 === 0x45 && type2 === 0x4e && type3 === 0x44

    if (chunkIdx === 0) {
      if (!isIhdr || len !== 13) return { ok: false, why: 'missing-ihdr' }
      width = view.getUint32(pos + 8, false)
      height = view.getUint32(pos + 12, false)
      if (width < 1 || height < 1 || width > maxSide || height > maxSide) {
        return { ok: false, why: 'dimensions-out-of-range' }
      }
    } else if (isIhdr) {
      return { ok: false, why: 'duplicate-ihdr' }
    }

    pos = chunkEnd
    if (isIend) {
      if (len !== 0 || pos !== bytes.byteLength) return { ok: false, why: 'bad-iend' }
      sawIend = true
      break
    }
  }

  if (!sawIend || width < 1 || height < 1) {
    return { ok: false, why: 'missing-iend' }
  }

  const dataUrl = `data:image/png;base64,${Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength).toString('base64')}`
  return {
    ok: true,
    image: { mime: 'image/png', width, height, bytes: bytes.byteLength, dataUrl }
  }
}

export function validateThumbImage(
  bytes: Uint8Array,
  maxBytes: number = CC_CAPS.maxThumbBytes,
  maxSide: number = CC_CAPS.maxThumbSide
): ImageCheckResult {
  if (bytes.byteLength === 0 || bytes.byteLength > maxBytes) {
    return { ok: false, why: 'bad-size' }
  }
  if (isJpegStart(bytes, 0)) {
    return validateJpeg(bytes, maxBytes, maxSide)
  }
  if (isPngStart(bytes, 0)) {
    return validatePng(bytes, maxBytes, maxSide)
  }
  return { ok: false, why: 'unknown-format' }
}

/**
 * Finds the first JPEG or PNG signature within the first `maxHeaderScan` bytes (default 1024, for .hhi/.sgi/.bpi/.rmi)
 * and validates the image from that offset (§4.4).
 */
export function extractEmbeddedThumbImage(
  bytes: Uint8Array,
  maxHeaderScan: number = 1024,
  maxBytes: number = CC_CAPS.maxThumbBytes,
  maxSide: number = CC_CAPS.maxThumbSide
): ImageCheckResult {
  const limit = Math.min(bytes.byteLength, maxHeaderScan)
  for (let offset = 0; offset < limit; offset += 1) {
    if (isJpegStart(bytes, offset)) {
      const slice = bytes.subarray(offset)
      return validateJpeg(slice, maxBytes, maxSide)
    }
    if (isPngStart(bytes, offset)) {
      const slice = bytes.subarray(offset)
      return validatePng(slice, maxBytes, maxSide)
    }
  }
  return { ok: false, why: 'no-signature' }
}

/**
 * Decodes EA's live 1.130 `.hhi`/`.sgi`/`.bpi` Tray thumbnail format:
 * 24-byte header (`u32 payloadLen`, `u32 0`, 8-byte magic `8efc24489b780e3c`, `u32 2`, `u32 0`)
 * followed by a JPEG+ALFA payload XOR-masked with a fixed 8-byte key (plus optional trailing zero padding after FFD9).
 */
export function extractEaTrayXorThumbImage(
  bytes: Uint8Array,
  maxBytes: number = CC_CAPS.maxThumbBytes,
  maxSide: number = CC_CAPS.maxThumbSide
): ImageCheckResult {
  if (bytes.byteLength <= 24) {
    return { ok: false, why: 'too-short' }
  }
  const view = new DataView(bytes.buffer, bytes.byteOffset, 24)
  const payloadLen = view.getUint32(0, true)
  const reserved = view.getUint32(4, true)
  if (reserved !== 0 || payloadLen !== bytes.byteLength - 24) {
    return { ok: false, why: 'bad-tray-header' }
  }
  for (let i = 0; i < 8; i += 1) {
    if (bytes[8 + i] !== EA_TRAY_IMG_MAGIC[i]) {
      return { ok: false, why: 'bad-tray-magic' }
    }
  }
  if (payloadLen > maxBytes) {
    return { ok: false, why: 'bad-size' }
  }

  const decoded = new Uint8Array(payloadLen)
  for (let i = 0; i < payloadLen; i += 1) {
    decoded[i] = bytes[24 + i]! ^ EA_TRAY_IMG_XOR_KEY[i & 7]!
  }

  // Strip trailing zero-padding (or a short trailing footer within 64 bytes) after JPEG EOI (FFD9).
  let end = decoded.byteLength
  while (end > 2 && decoded[end - 1] === 0x00) {
    end -= 1
  }
  if (!(end >= 2 && decoded[end - 2] === 0xff && decoded[end - 1] === 0xd9)) {
    const scanStart = Math.max(2, end - 64)
    for (let pos = end - 2; pos >= scanStart; pos -= 1) {
      if (decoded[pos] === 0xff && decoded[pos + 1] === 0xd9) {
        end = pos + 2
        break
      }
    }
  }
  const trimmed = end !== decoded.byteLength ? decoded.subarray(0, end) : decoded

  return validateThumbImage(trimmed, maxBytes, maxSide)
}

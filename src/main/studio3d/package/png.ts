import { deflateSync, inflateSync } from 'node:zlib'
import { COMPILER_CAPS, type RgbaImage } from './types.ts'

const PNG_SIGNATURE = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])
const MAX_PNG_BYTES = 16 * 1024 * 1024

const CRC_TABLE = (() => {
  const table = new Uint32Array(256)
  for (let n = 0; n < 256; n += 1) {
    let c = n
    for (let k = 0; k < 8; k += 1) {
      c = (c & 1) !== 0 ? 0xedb88320 ^ (c >>> 1) : c >>> 1
    }
    table[n] = c >>> 0
  }
  return table
})()

function crc32(bytes: Uint8Array, start: number, length: number): number {
  let c = 0xffffffff
  for (let i = start; i < start + length; i += 1) {
    c = CRC_TABLE[(c ^ bytes[i]!) & 0xff]! ^ (c >>> 8)
  }
  return (c ^ 0xffffffff) >>> 0
}

function paethPredictor(a: number, b: number, c: number): number {
  const p = a + b - c
  const pa = Math.abs(p - a)
  const pb = Math.abs(p - b)
  const pc = Math.abs(p - c)
  if (pa <= pb && pa <= pc) return a
  if (pb <= pc) return b
  return c
}

/** Pure-TS 8-bit non-interlaced PNG decoder (color types 0, 2, 3, 4, 6) with strict dimension and size caps. */
export function decodePng(
  bytes: Uint8Array,
  limits: { maxWidth?: number; maxHeight?: number } = {}
): RgbaImage {
  const maxWidth = limits.maxWidth ?? COMPILER_CAPS.maxTextureWidth
  const maxHeight = limits.maxHeight ?? COMPILER_CAPS.maxTextureHeight

  if (bytes.length < 33 || bytes.length > MAX_PNG_BYTES) {
    throw new Error(`Invalid PNG byte length: ${bytes.length}`)
  }
  for (let i = 0; i < 8; i += 1) {
    if (bytes[i] !== PNG_SIGNATURE[i]) {
      throw new Error('Invalid PNG signature')
    }
  }

  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  let offset = 8
  let width = 0
  let height = 0
  let bitDepth = 0
  let colorType = 0
  let hasIhdr = false
  let sawIend = false
  let palette: Uint8Array | null = null
  let trns: Uint8Array | null = null
  const idatChunks: Uint8Array[] = []
  let totalIdatBytes = 0

  while (offset + 12 <= bytes.length) {
    const length = view.getUint32(offset, false)
    const typeStart = offset + 4
    const dataStart = offset + 8
    const crcPos = dataStart + length
    if (crcPos + 4 > bytes.length) {
      throw new Error('Truncated PNG chunk')
    }

    const expectedCrc = view.getUint32(crcPos, false)
    const actualCrc = crc32(bytes, typeStart, 4 + length)
    if (actualCrc !== expectedCrc) {
      throw new Error('PNG chunk CRC mismatch')
    }

    const type = String.fromCharCode(
      bytes[typeStart]!,
      bytes[typeStart + 1]!,
      bytes[typeStart + 2]!,
      bytes[typeStart + 3]!
    )

    if (type === 'IHDR') {
      if (hasIhdr || offset !== 8 || length !== 13) throw new Error('Invalid PNG IHDR chunk (must be first chunk)')
      width = view.getUint32(dataStart, false)
      height = view.getUint32(dataStart + 4, false)
      bitDepth = bytes[dataStart + 8]!
      colorType = bytes[dataStart + 9]!
      const compression = bytes[dataStart + 10]!
      const filter = bytes[dataStart + 11]!
      const interlace = bytes[dataStart + 12]!
      if (width < 1 || width > maxWidth || height < 1 || height > maxHeight) {
        throw new Error(`PNG dimensions ${width}x${height} exceed limit ${maxWidth}x${maxHeight}`)
      }
      if (bitDepth !== 8) {
        throw new Error(`Unsupported PNG bit depth: ${bitDepth} (only 8-bit is supported)`)
      }
      if (compression !== 0 || filter !== 0 || interlace !== 0) {
        throw new Error('Unsupported PNG compression, filter, or interlace method')
      }
      hasIhdr = true
    } else if (type === 'PLTE') {
      if (length === 0 || length % 3 !== 0 || length > 256 * 3) {
        throw new Error('Invalid PNG PLTE chunk')
      }
      palette = bytes.subarray(dataStart, dataStart + length)
    } else if (type === 'tRNS') {
      trns = bytes.subarray(dataStart, dataStart + length)
    } else if (type === 'IDAT') {
      totalIdatBytes += length
      if (totalIdatBytes > MAX_PNG_BYTES) throw new Error('PNG IDAT exceeds size limit')
      idatChunks.push(bytes.subarray(dataStart, dataStart + length))
    } else if (type === 'IEND') {
      sawIend = true
      break
    }

    offset = crcPos + 4
  }

  if (!hasIhdr || !sawIend || idatChunks.length === 0) {
    throw new Error('Incomplete PNG file')
  }

  let bytesPerPixel: number
  if (colorType === 0) bytesPerPixel = 1
  else if (colorType === 2) bytesPerPixel = 3
  else if (colorType === 3) bytesPerPixel = 1
  else if (colorType === 4) bytesPerPixel = 2
  else if (colorType === 6) bytesPerPixel = 4
  else throw new Error(`Unsupported PNG color type: ${colorType}`)

  if (colorType === 3 && palette === null) {
    throw new Error('Indexed PNG is missing PLTE chunk')
  }

  const compressed = new Uint8Array(totalIdatBytes)
  let pos = 0
  for (const chunk of idatChunks) {
    compressed.set(chunk, pos)
    pos += chunk.length
  }

  const stride = width * bytesPerPixel
  const expectedRaw = height * (1 + stride)
  const inflated = inflateSync(compressed, { maxOutputLength: expectedRaw + 16 })
  if (inflated.length !== expectedRaw) {
    throw new Error(`PNG decompressed length ${inflated.length} does not match expected ${expectedRaw}`)
  }

  const raw = new Uint8Array(height * stride)
  for (let y = 0; y < height; y += 1) {
    const filterType = inflated[y * (1 + stride)]!
    const srcRow = y * (1 + stride) + 1
    const dstRow = y * stride
    const prevRow = (y - 1) * stride
    for (let x = 0; x < stride; x += 1) {
      const filt = inflated[srcRow + x]!
      const a = x >= bytesPerPixel ? raw[dstRow + x - bytesPerPixel]! : 0
      const b = y > 0 ? raw[prevRow + x]! : 0
      const c = y > 0 && x >= bytesPerPixel ? raw[prevRow + x - bytesPerPixel]! : 0
      let recon: number
      if (filterType === 0) recon = filt
      else if (filterType === 1) recon = (filt + a) & 0xff
      else if (filterType === 2) recon = (filt + b) & 0xff
      else if (filterType === 3) recon = (filt + ((a + b) >>> 1)) & 0xff
      else if (filterType === 4) recon = (filt + paethPredictor(a, b, c)) & 0xff
      else throw new Error(`Invalid PNG scanline filter type: ${filterType}`)
      raw[dstRow + x] = recon
    }
  }

  const rgba = new Uint8Array(width * height * 4)
  for (let i = 0; i < width * height; i += 1) {
    const dst = i * 4
    if (colorType === 6) {
      rgba[dst] = raw[dst]!
      rgba[dst + 1] = raw[dst + 1]!
      rgba[dst + 2] = raw[dst + 2]!
      rgba[dst + 3] = raw[dst + 3]!
    } else if (colorType === 2) {
      const src = i * 3
      rgba[dst] = raw[src]!
      rgba[dst + 1] = raw[src + 1]!
      rgba[dst + 2] = raw[src + 2]!
      rgba[dst + 3] = 255
    } else if (colorType === 0) {
      const v = raw[i]!
      rgba[dst] = v
      rgba[dst + 1] = v
      rgba[dst + 2] = v
      rgba[dst + 3] = 255
    } else if (colorType === 4) {
      const src = i * 2
      const v = raw[src]!
      rgba[dst] = v
      rgba[dst + 1] = v
      rgba[dst + 2] = v
      rgba[dst + 3] = raw[src + 1]!
    } else {
      const idx = raw[i]!
      const pOffset = idx * 3
      if (pOffset + 2 >= palette!.length) {
        throw new Error(`PNG palette index ${idx} out of range`)
      }
      rgba[dst] = palette![pOffset]!
      rgba[dst + 1] = palette![pOffset + 1]!
      rgba[dst + 2] = palette![pOffset + 2]!
      rgba[dst + 3] = trns !== null && idx < trns.length ? trns[idx]! : 255
    }
  }

  return { width, height, rgba }
}

function makePngChunk(type: string, data: Uint8Array): Uint8Array {
  const chunk = new Uint8Array(12 + data.length)
  const view = new DataView(chunk.buffer, chunk.byteOffset, chunk.byteLength)
  view.setUint32(0, data.length >>> 0, false)
  chunk[4] = type.charCodeAt(0)
  chunk[5] = type.charCodeAt(1)
  chunk[6] = type.charCodeAt(2)
  chunk[7] = type.charCodeAt(3)
  chunk.set(data, 8)
  const crc = crc32(chunk, 4, 4 + data.length)
  view.setUint32(8 + data.length, crc, false)
  return chunk
}

/** Pure-TS 8-bit RGBA PNG encoder (filter type 0 + zlib deflate). */
export function encodePng(img: RgbaImage): Uint8Array {
  if (img.width < 1 || img.height < 1 || img.rgba.length !== img.width * img.height * 4) {
    throw new Error('Invalid RGBA image for PNG encoding')
  }
  const ihdr = new Uint8Array(13)
  const ihdrView = new DataView(ihdr.buffer)
  ihdrView.setUint32(0, img.width >>> 0, false)
  ihdrView.setUint32(4, img.height >>> 0, false)
  ihdr[8] = 8 // bit depth
  ihdr[9] = 6 // RGBA
  ihdr[10] = 0
  ihdr[11] = 0
  ihdr[12] = 0

  const stride = img.width * 4
  const scanlines = new Uint8Array(img.height * (1 + stride))
  for (let y = 0; y < img.height; y += 1) {
    scanlines[y * (1 + stride)] = 0
    scanlines.set(img.rgba.subarray(y * stride, (y + 1) * stride), y * (1 + stride) + 1)
  }
  const compressed = deflateSync(scanlines)

  const cIhdr = makePngChunk('IHDR', ihdr)
  const cIdat = makePngChunk('IDAT', compressed)
  const cIend = makePngChunk('IEND', new Uint8Array(0))

  const out = new Uint8Array(8 + cIhdr.length + cIdat.length + cIend.length)
  out.set(PNG_SIGNATURE, 0)
  out.set(cIhdr, 8)
  out.set(cIdat, 8 + cIhdr.length)
  out.set(cIend, 8 + cIhdr.length + cIdat.length)
  return out
}

import { COMPILER_CAPS, type RgbaImage } from './types.ts'

export type DstFormat = 'DST1' | 'DST5'

export interface EncodedDstResult {
  bytes: Uint8Array
  width: number
  height: number
  mipCount: number
  blockCount: number
  format: DstFormat
}

const DDS_HEADER_SIZE = 128
const DDS_MAGIC = 0x20534444 // "DDS " LE
const DDSD_CAPS = 0x1
const DDSD_HEIGHT = 0x2
const DDSD_WIDTH = 0x4
const DDSD_PIXELFORMAT = 0x1000
const DDSD_MIPMAPCOUNT = 0x20000
const DDSD_LINEARSIZE = 0x80000
const DDPF_FOURCC = 0x4
const DDSCAPS_COMPLEX = 0x8
const DDSCAPS_TEXTURE = 0x1000
const DDSCAPS_MIPMAP = 0x400000

const FOURCC_DST1 = 0x31545344 // "DST1" LE
const FOURCC_DST5 = 0x35545344 // "DST5" LE

/** Encodes 8-bit RGB to RGB565 uint16. */
export function rgbTo565(r: number, g: number, b: number): number {
  const r5 = Math.round((Math.max(0, Math.min(255, r)) * 31) / 255) & 0x1f
  const g6 = Math.round((Math.max(0, Math.min(255, g)) * 63) / 255) & 0x3f
  const b5 = Math.round((Math.max(0, Math.min(255, b)) * 31) / 255) & 0x1f
  return (r5 << 11) | (g6 << 5) | b5
}

/** Expands RGB565 uint16 to 8-bit [r, g, b] matching studio3d-formats.md §6.3. */
export function expand565(c: number): [number, number, number] {
  const r5 = (c >>> 11) & 0x1f
  const g6 = (c >>> 5) & 0x3f
  const b5 = c & 0x1f
  return [
    Math.round((r5 * 255) / 31),
    Math.round((g6 * 255) / 63),
    Math.round((b5 * 255) / 31)
  ]
}

/** Counts total 4x4 blocks across a full mipmap chain (§6.2). */
export function countMipBlocks(width: number, height: number, mipCount: number): number {
  let total = 0
  for (let level = 0; level < mipCount; level += 1) {
    const w = Math.max(1, width >>> level)
    const h = Math.max(1, height >>> level)
    total += Math.ceil(w / 4) * Math.ceil(h / 4)
  }
  return total
}

/** Computes how many mip levels exist down to 1x1 (capped at COMPILER_CAPS.maxMipLevels). */
export function computeMipCount(width: number, height: number): number {
  let count = 1
  let w = width
  let h = height
  while ((w > 1 || h > 1) && count < COMPILER_CAPS.maxMipLevels) {
    w = Math.max(1, w >>> 1)
    h = Math.max(1, h >>> 1)
    count += 1
  }
  return count
}

/** Validates an RGBA image against Studio 3D caps and buffer length. */
export function validateRgbaImage(img: RgbaImage, label = 'texture'): void {
  if (!Number.isInteger(img.width) || img.width < 1 || img.width > COMPILER_CAPS.maxTextureWidth) {
    throw new Error(`${label} width ${String(img.width)} must be an integer in 1..${COMPILER_CAPS.maxTextureWidth}`)
  }
  if (!Number.isInteger(img.height) || img.height < 1 || img.height > COMPILER_CAPS.maxTextureHeight) {
    throw new Error(`${label} height ${String(img.height)} must be an integer in 1..${COMPILER_CAPS.maxTextureHeight}`)
  }
  const expected = img.width * img.height * 4
  if (!(img.rgba instanceof Uint8Array) || img.rgba.length !== expected) {
    throw new Error(`${label} RGBA length must be ${expected}, got ${img.rgba?.length ?? 0}`)
  }
}

/** Generates a box-filtered mipmap chain starting with level 0 (`img`) down to 1x1. */
export function generateMipmaps(img: RgbaImage, maxLevels = COMPILER_CAPS.maxMipLevels): RgbaImage[] {
  validateRgbaImage(img)
  const levels: RgbaImage[] = [{ width: img.width, height: img.height, rgba: new Uint8Array(img.rgba) }]
  let prev = levels[0]!
  while ((prev.width > 1 || prev.height > 1) && levels.length < maxLevels) {
    const w = Math.max(1, prev.width >>> 1)
    const h = Math.max(1, prev.height >>> 1)
    const out = new Uint8Array(w * h * 4)
    for (let oy = 0; oy < h; oy += 1) {
      const sy0 = oy * 2
      const syEnd = oy === h - 1 ? prev.height - 1 : Math.min(prev.height - 1, sy0 + 1)
      for (let ox = 0; ox < w; ox += 1) {
        const sx0 = ox * 2
        const sxEnd = ox === w - 1 ? prev.width - 1 : Math.min(prev.width - 1, sx0 + 1)
        let r = 0
        let g = 0
        let b = 0
        let a = 0
        let count = 0
        for (let sy = sy0; sy <= syEnd; sy += 1) {
          for (let sx = sx0; sx <= sxEnd; sx += 1) {
            const idx = (sy * prev.width + sx) * 4
            r += prev.rgba[idx]!
            g += prev.rgba[idx + 1]!
            b += prev.rgba[idx + 2]!
            a += prev.rgba[idx + 3]!
            count += 1
          }
        }
        const dst = (oy * w + ox) * 4
        out[dst] = Math.round(r / count)
        out[dst + 1] = Math.round(g / count)
        out[dst + 2] = Math.round(b / count)
        out[dst + 3] = Math.round(a / count)
      }
    }
    prev = { width: w, height: h, rgba: out }
    levels.push(prev)
  }
  return levels
}

/** Returns true if any pixel has alpha < 255. */
export function hasTransparency(img: RgbaImage): boolean {
  for (let i = 3; i < img.rgba.length; i += 4) {
    if (img.rgba[i]! < 255) return true
  }
  return false
}

/** Packs a standard tangent-space normal map (R=X, G=Y, B=Z) into Sims 4 DST5 layout (X->A, Y->RGB, §6.3). */
export function packNormalMapRgba(normal: RgbaImage): RgbaImage {
  validateRgbaImage(normal, 'normal map')
  const out = new Uint8Array(normal.rgba.length)
  for (let i = 0; i < normal.rgba.length; i += 4) {
    const nx = normal.rgba[i]!
    const ny = normal.rgba[i + 1]!
    out[i] = ny
    out[i + 1] = ny
    out[i + 2] = ny
    out[i + 3] = nx
  }
  return { width: normal.width, height: normal.height, rgba: out }
}

/**
 * Encodes one 4x4 RGBA block (64 bytes) into an 8-byte BC1 opaque block (`c0 > c1` guaranteed).
 */
export function encodeBc1Block(blockRgba: Uint8Array, out: Uint8Array, outOffset: number): void {
  let meanR = 0
  let meanG = 0
  let meanB = 0
  let minR = 255
  let minG = 255
  let minB = 255
  let maxR = 0
  let maxG = 0
  let maxB = 0

  for (let s = 0; s < 16; s += 1) {
    const r = blockRgba[s * 4]!
    const g = blockRgba[s * 4 + 1]!
    const b = blockRgba[s * 4 + 2]!
    meanR += r
    meanG += g
    meanB += b
    if (r < minR) minR = r
    if (g < minG) minG = g
    if (b < minB) minB = b
    if (r > maxR) maxR = r
    if (g > maxG) maxG = g
    if (b > maxB) maxB = b
  }
  meanR /= 16
  meanG /= 16
  meanB /= 16

  let c0: number
  let c1: number

  if (minR === maxR && minG === maxG && minB === maxB) {
    const exact = rgbTo565(minR, minG, minB)
    if (exact < 0xffff) {
      c0 = exact + 1
      c1 = exact
    } else {
      c0 = 0xffff
      c1 = 0xfffe
    }
  } else {
    // Principal-axis endpoint selection via 3x3 covariance power iteration.
    let cxx = 0
    let cxy = 0
    let cxz = 0
    let cyy = 0
    let cyz = 0
    let czz = 0
    for (let s = 0; s < 16; s += 1) {
      const dr = blockRgba[s * 4]! - meanR
      const dg = blockRgba[s * 4 + 1]! - meanG
      const db = blockRgba[s * 4 + 2]! - meanB
      cxx += dr * dr
      cxy += dr * dg
      cxz += dr * db
      cyy += dg * dg
      cyz += dg * db
      czz += db * db
    }
    let ax = maxR - minR
    let ay = maxG - minG
    let az = maxB - minB
    for (let iter = 0; iter < 4; iter += 1) {
      const nx = cxx * ax + cxy * ay + cxz * az
      const ny = cxy * ax + cyy * ay + cyz * az
      const nz = cxz * ax + cyz * ay + czz * az
      const len = Math.hypot(nx, ny, nz)
      if (len < 1e-6) break
      ax = nx / len
      ay = ny / len
      az = nz / len
    }

    let minDot = Infinity
    let maxDot = -Infinity
    let minIdx = 0
    let maxIdx = 0
    for (let s = 0; s < 16; s += 1) {
      const dot =
        (blockRgba[s * 4]! - meanR) * ax +
        (blockRgba[s * 4 + 1]! - meanG) * ay +
        (blockRgba[s * 4 + 2]! - meanB) * az
      if (dot < minDot) {
        minDot = dot
        minIdx = s
      }
      if (dot > maxDot) {
        maxDot = dot
        maxIdx = s
      }
    }

    c0 = rgbTo565(blockRgba[maxIdx * 4]!, blockRgba[maxIdx * 4 + 1]!, blockRgba[maxIdx * 4 + 2]!)
    c1 = rgbTo565(blockRgba[minIdx * 4]!, blockRgba[minIdx * 4 + 1]!, blockRgba[minIdx * 4 + 2]!)
    if (c0 < c1) {
      const tmp = c0
      c0 = c1
      c1 = tmp
    } else if (c0 === c1) {
      if (c0 < 0xffff) c0 += 1
      else c1 = 0xfffe
    }
  }

  const [r0, g0, b0] = expand565(c0)
  const [r1, g1, b1] = expand565(c1)
  const palR = [r0, r1, Math.round((2 * r0 + r1) / 3), Math.round((r0 + 2 * r1) / 3)]
  const palG = [g0, g1, Math.round((2 * g0 + g1) / 3), Math.round((g0 + 2 * g1) / 3)]
  const palB = [b0, b1, Math.round((2 * b0 + b1) / 3), Math.round((b0 + 2 * b1) / 3)]

  let indices = 0
  for (let s = 0; s < 16; s += 1) {
    const r = blockRgba[s * 4]!
    const g = blockRgba[s * 4 + 1]!
    const b = blockRgba[s * 4 + 2]!
    let bestIdx = 0
    let bestErr = Infinity
    for (let k = 0; k < 4; k += 1) {
      const dr = r - palR[k]!
      const dg = g - palG[k]!
      const db = b - palB[k]!
      const err = dr * dr + dg * dg + db * db
      if (err < bestErr) {
        bestErr = err
        bestIdx = k
      }
    }
    indices = (indices | (bestIdx << (2 * s))) >>> 0
  }

  out[outOffset] = c0 & 0xff
  out[outOffset + 1] = (c0 >>> 8) & 0xff
  out[outOffset + 2] = c1 & 0xff
  out[outOffset + 3] = (c1 >>> 8) & 0xff
  out[outOffset + 4] = indices & 0xff
  out[outOffset + 5] = (indices >>> 8) & 0xff
  out[outOffset + 6] = (indices >>> 16) & 0xff
  out[outOffset + 7] = (indices >>> 24) & 0xff
}

function evalAlphaPalette(
  alphas: readonly number[],
  a0: number,
  a1: number
): { err: number; indices: number[] } {
  const pal = new Array<number>(8)
  pal[0] = a0
  pal[1] = a1
  if (a0 > a1) {
    for (let i = 1; i <= 6; i += 1) {
      pal[1 + i] = Math.round(((7 - i) * a0 + i * a1) / 7)
    }
  } else {
    for (let i = 1; i <= 4; i += 1) {
      pal[1 + i] = Math.round(((5 - i) * a0 + i * a1) / 5)
    }
    pal[6] = 0
    pal[7] = 255
  }

  let totalErr = 0
  const indices = new Array<number>(16)
  for (let s = 0; s < 16; s += 1) {
    const a = alphas[s]!
    let bestIdx = 0
    let bestDiff = Infinity
    for (let k = 0; k < 8; k += 1) {
      const diff = Math.abs(a - pal[k]!)
      if (diff < bestDiff) {
        bestDiff = diff
        bestIdx = k
      }
    }
    totalErr += bestDiff * bestDiff
    indices[s] = bestIdx
  }
  return { err: totalErr, indices }
}

/**
 * Encodes one 4x4 RGBA block (64 bytes) into a 16-byte BC3 block (8-byte alpha + 8-byte BC1 color).
 */
export function encodeBc3Block(blockRgba: Uint8Array, out: Uint8Array, outOffset: number): void {
  const alphas = new Array<number>(16)
  let minA = 255
  let maxA = 0
  let minInterior = 255
  let maxInterior = 0

  for (let s = 0; s < 16; s += 1) {
    const a = blockRgba[s * 4 + 3]!
    alphas[s] = a
    if (a < minA) minA = a
    if (a > maxA) maxA = a
    if (a > 0 && a < 255) {
      if (a < minInterior) minInterior = a
      if (a > maxInterior) maxInterior = a
    }
  }

  let a0 = maxA
  let a1 = minA
  let best = evalAlphaPalette(alphas, a0, a1)

  if ((minA === 0 || maxA === 255) && minInterior <= maxInterior) {
    const alt = evalAlphaPalette(alphas, minInterior, maxInterior)
    if (alt.err < best.err) {
      a0 = minInterior
      a1 = maxInterior
      best = alt
    }
  }

  out[outOffset] = a0 & 0xff
  out[outOffset + 1] = a1 & 0xff

  let bits = 0n
  for (let s = 0; s < 16; s += 1) {
    bits |= BigInt(best.indices[s]! & 0x7) << BigInt(3 * s)
  }
  for (let b = 0; b < 6; b += 1) {
    out[outOffset + 2 + b] = Number((bits >> BigInt(8 * b)) & 0xffn)
  }

  encodeBc1Block(blockRgba, out, outOffset + 8)
}

function extractBlock4x4(img: RgbaImage, bx: number, by: number, scratch: Uint8Array): void {
  for (let row = 0; row < 4; row += 1) {
    const y = Math.min(img.height - 1, by * 4 + row)
    for (let col = 0; col < 4; col += 1) {
      const x = Math.min(img.width - 1, bx * 4 + col)
      const src = (y * img.width + x) * 4
      const dst = (row * 4 + col) * 4
      scratch[dst] = img.rgba[src]!
      scratch[dst + 1] = img.rgba[src + 1]!
      scratch[dst + 2] = img.rgba[src + 2]!
      scratch[dst + 3] = img.rgba[src + 3]!
    }
  }
}

/** Shuffles a sequential BC1 block stream (8*n bytes) into Sims 4 DST1 planes (§6.2). */
export function shuffleDst1(bc1Stream: Uint8Array, blockCount: number): Uint8Array {
  if (bc1Stream.length !== blockCount * 8) {
    throw new Error(`Expected ${blockCount * 8} BC1 bytes for ${blockCount} blocks, got ${bc1Stream.length}`)
  }
  const out = new Uint8Array(bc1Stream.length)
  const plane2 = blockCount * 4
  for (let i = 0; i < blockCount; i += 1) {
    const src = i * 8
    const p1 = i * 4
    const p2 = plane2 + i * 4
    out[p1] = bc1Stream[src]!
    out[p1 + 1] = bc1Stream[src + 1]!
    out[p1 + 2] = bc1Stream[src + 2]!
    out[p1 + 3] = bc1Stream[src + 3]!
    out[p2] = bc1Stream[src + 4]!
    out[p2 + 1] = bc1Stream[src + 5]!
    out[p2 + 2] = bc1Stream[src + 6]!
    out[p2 + 3] = bc1Stream[src + 7]!
  }
  return out
}

/** Shuffles a sequential BC3 block stream (16*n bytes) into Sims 4 DST5 planes (§6.2). */
export function shuffleDst5(bc3Stream: Uint8Array, blockCount: number): Uint8Array {
  if (bc3Stream.length !== blockCount * 16) {
    throw new Error(`Expected ${blockCount * 16} BC3 bytes for ${blockCount} blocks, got ${bc3Stream.length}`)
  }
  const out = new Uint8Array(bc3Stream.length)
  const plane2 = blockCount * 2
  const plane3 = blockCount * 6
  const plane4 = blockCount * 12
  for (let i = 0; i < blockCount; i += 1) {
    const src = i * 16
    // Plane 1: bytes 0-1 (alpha0, alpha1)
    const p1 = i * 2
    out[p1] = bc3Stream[src]!
    out[p1 + 1] = bc3Stream[src + 1]!
    // Plane 2: bytes 8-11 (c0, c1)
    const p2 = plane2 + i * 4
    out[p2] = bc3Stream[src + 8]!
    out[p2 + 1] = bc3Stream[src + 9]!
    out[p2 + 2] = bc3Stream[src + 10]!
    out[p2 + 3] = bc3Stream[src + 11]!
    // Plane 3: bytes 2-7 (alpha indices)
    const p3 = plane3 + i * 6
    out[p3] = bc3Stream[src + 2]!
    out[p3 + 1] = bc3Stream[src + 3]!
    out[p3 + 2] = bc3Stream[src + 4]!
    out[p3 + 3] = bc3Stream[src + 5]!
    out[p3 + 4] = bc3Stream[src + 6]!
    out[p3 + 5] = bc3Stream[src + 7]!
    // Plane 4: bytes 12-15 (color indices)
    const p4 = plane4 + i * 4
    out[p4] = bc3Stream[src + 12]!
    out[p4 + 1] = bc3Stream[src + 13]!
    out[p4 + 2] = bc3Stream[src + 14]!
    out[p4 + 3] = bc3Stream[src + 15]!
  }
  return out
}

/** Encodes an RGBA image into a complete Sims 4 DST1 or DST5 resource (128-byte DDS header + shuffled mip chain). */
export function encodeDstImage(
  img: RgbaImage,
  options: { format?: DstFormat; mipmaps?: boolean } = {}
): EncodedDstResult {
  validateRgbaImage(img)
  const transparent = hasTransparency(img)
  if (options.format === 'DST1' && transparent) {
    throw new Error('Cannot encode a transparent image as opaque DST1 (use DST5 to preserve alpha)')
  }
  const format: DstFormat = options.format ?? (transparent ? 'DST5' : 'DST1')
  const useMips = options.mipmaps !== false
  const levels = useMips ? generateMipmaps(img) : [img]
  const mipCount = levels.length
  const blockBytes = format === 'DST1' ? 8 : 16
  const blockCount = countMipBlocks(img.width, img.height, mipCount)

  const linearStream = new Uint8Array(blockCount * blockBytes)
  const scratch = new Uint8Array(64)
  let blockIndex = 0
  for (const level of levels) {
    const blocksX = Math.ceil(level.width / 4)
    const blocksY = Math.ceil(level.height / 4)
    for (let by = 0; by < blocksY; by += 1) {
      for (let bx = 0; bx < blocksX; bx += 1) {
        extractBlock4x4(level, bx, by, scratch)
        const offset = blockIndex * blockBytes
        if (format === 'DST1') {
          encodeBc1Block(scratch, linearStream, offset)
        } else {
          encodeBc3Block(scratch, linearStream, offset)
        }
        blockIndex += 1
      }
    }
  }

  const shuffled = format === 'DST1' ? shuffleDst1(linearStream, blockCount) : shuffleDst5(linearStream, blockCount)

  const out = new Uint8Array(DDS_HEADER_SIZE + shuffled.length)
  const view = new DataView(out.buffer, out.byteOffset, out.byteLength)

  const flags =
    DDSD_CAPS |
    DDSD_HEIGHT |
    DDSD_WIDTH |
    DDSD_PIXELFORMAT |
    DDSD_LINEARSIZE |
    (mipCount > 1 ? DDSD_MIPMAPCOUNT : 0)
  const topMipBytes = Math.ceil(img.width / 4) * Math.ceil(img.height / 4) * blockBytes
  const caps = DDSCAPS_TEXTURE | (mipCount > 1 ? DDSCAPS_COMPLEX | DDSCAPS_MIPMAP : 0)

  view.setUint32(0, DDS_MAGIC, true)
  view.setUint32(4, 124, true) // dwSize
  view.setUint32(8, flags >>> 0, true)
  view.setUint32(12, img.height >>> 0, true)
  view.setUint32(16, img.width >>> 0, true)
  view.setUint32(20, topMipBytes >>> 0, true)
  view.setUint32(24, 1, true) // dwDepth: 1 in every live EA DST1/DST5 header (1.129)
  view.setUint32(28, mipCount >>> 0, true)
  view.setUint32(76, 32, true) // ddspf.dwSize
  view.setUint32(80, DDPF_FOURCC, true)
  view.setUint32(84, format === 'DST1' ? FOURCC_DST1 : FOURCC_DST5, true)
  view.setUint32(108, caps >>> 0, true)

  out.set(shuffled, DDS_HEADER_SIZE)

  return {
    bytes: out,
    width: img.width,
    height: img.height,
    mipCount,
    blockCount,
    format
  }
}

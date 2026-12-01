// @vitest-environment node
import { describe, expect, it } from 'vitest'
import {
  computeMipCount,
  countMipBlocks,
  encodeBc1Block,
  encodeBc3Block,
  encodeDstImage,
  expand565,
  generateMipmaps,
  packNormalMapRgba,
  rgbTo565,
  shuffleDst1,
  shuffleDst5
} from './bc.ts'

describe('BC1 / BC3 & Sims 4 DST encoder', () => {
  it('matches the hand-built DST1 2-block shuffle example in studio3d-formats.md §6.2', () => {
    const raw = new Uint8Array([
      // Block A: endpoints A0..A3, indices a0..a3
      0xa0, 0xa1, 0xa2, 0xa3, 0x0a, 0x1a, 0x2a, 0x3a,
      // Block B: endpoints B0..B3, indices b0..b3
      0xb0, 0xb1, 0xb2, 0xb3, 0x0b, 0x1b, 0x2b, 0x3b
    ])
    const shuffled = shuffleDst1(raw, 2)
    expect(Array.from(shuffled)).toEqual([
      0xa0, 0xa1, 0xa2, 0xa3, 0xb0, 0xb1, 0xb2, 0xb3,
      0x0a, 0x1a, 0x2a, 0x3a, 0x0b, 0x1b, 0x2b, 0x3b
    ])
  })

  it('shuffles DST5 into the exact 4 planes (2n alpha endpoints, 4n color endpoints, 6n alpha idx, 4n color idx)', () => {
    const blockA = Uint8Array.from({ length: 16 }, (_, i) => 0x10 + i)
    const blockB = Uint8Array.from({ length: 16 }, (_, i) => 0x20 + i)
    const raw = new Uint8Array(32)
    raw.set(blockA, 0)
    raw.set(blockB, 16)

    const s = shuffleDst5(raw, 2)
    // Plane 1 (offset 0, 4 bytes): A[0..1], B[0..1]
    expect(Array.from(s.subarray(0, 4))).toEqual([0x10, 0x11, 0x20, 0x21])
    // Plane 2 (offset 4, 8 bytes): A[8..11], B[8..11]
    expect(Array.from(s.subarray(4, 12))).toEqual([0x18, 0x19, 0x1a, 0x1b, 0x28, 0x29, 0x2a, 0x2b])
    // Plane 3 (offset 12, 12 bytes): A[2..7], B[2..7]
    expect(Array.from(s.subarray(12, 24))).toEqual([
      0x12, 0x13, 0x14, 0x15, 0x16, 0x17,
      0x22, 0x23, 0x24, 0x25, 0x26, 0x27
    ])
    // Plane 4 (offset 24, 8 bytes): A[12..15], B[12..15]
    expect(Array.from(s.subarray(24, 32))).toEqual([0x1c, 0x1d, 0x1e, 0x1f, 0x2c, 0x2d, 0x2e, 0x2f])
  })

  it('always emits c0 > c1 for BC1 opaque blocks (including solid black, solid white, and solid mid-gray)', () => {
    for (const [r, g, b] of [
      [0, 0, 0],
      [255, 255, 255],
      [128, 128, 128],
      [238, 192, 64]
    ] as const) {
      const block = new Uint8Array(64)
      for (let s = 0; s < 16; s += 1) {
        block[s * 4] = r
        block[s * 4 + 1] = g
        block[s * 4 + 2] = b
        block[s * 4 + 3] = 255
      }
      const out = new Uint8Array(8)
      encodeBc1Block(block, out, 0)
      const view = new DataView(out.buffer)
      const c0 = view.getUint16(0, true)
      const c1 = view.getUint16(2, true)
      expect(c0).toBeGreaterThan(c1)

      // Verify all 16 texels pick the exact RGB565 endpoint
      const expected = rgbTo565(r, g, b)
      const expectedIdx = c0 === expected ? 0 : 1
      const indices = view.getUint32(4, true)
      for (let s = 0; s < 16; s += 1) {
        expect((indices >>> (2 * s)) & 3).toBe(expectedIdx)
      }
      expect(expand565(expectedIdx === 0 ? c0 : c1)).toEqual(expand565(expected))
    }
  })

  it('encodes BC3 alpha endpoints and 48-bit index stream cleanly', () => {
    const block = new Uint8Array(64)
    for (let s = 0; s < 16; s += 1) {
      block[s * 4] = 200
      block[s * 4 + 1] = 100
      block[s * 4 + 2] = 50
      block[s * 4 + 3] = Math.round((s * 255) / 15)
    }
    const out = new Uint8Array(16)
    encodeBc3Block(block, out, 0)
    const a0 = out[0]!
    const a1 = out[1]!
    expect(a0).toBe(255)
    expect(a1).toBe(0)
    // Color block inside BC3 still satisfies c0 > c1
    const view = new DataView(out.buffer)
    expect(view.getUint16(8, true)).toBeGreaterThan(view.getUint16(10, true))
  })

  it('generates full mipmaps down to 1x1 and counts blocks accurately', () => {
    const img = { width: 16, height: 8, rgba: new Uint8Array(16 * 8 * 4).fill(200) }
    const mips = generateMipmaps(img)
    expect(mips.map((m) => [m.width, m.height])).toEqual([
      [16, 8],
      [8, 4],
      [4, 2],
      [2, 1],
      [1, 1]
    ])
    expect(computeMipCount(16, 8)).toBe(5)
    // Blocks per level: 4*2=8, 2*1=2, 1*1=1, 1*1=1, 1*1=1 -> total 13
    expect(countMipBlocks(16, 8, 5)).toBe(13)
  })

  it('writes a spec-compliant 128-byte DDS header for DST1 and DST5', () => {
    const rgba = new Uint8Array(16 * 16 * 4)
    for (let i = 0; i < rgba.length; i += 4) {
      rgba[i] = 230
      rgba[i + 1] = 180
      rgba[i + 2] = 40
      rgba[i + 3] = 255
    }
    const dst1 = encodeDstImage({ width: 16, height: 16, rgba })
    expect(dst1.format).toBe('DST1')
    expect(dst1.mipCount).toBe(5)
    expect(dst1.blockCount).toBe(16 + 4 + 1 + 1 + 1)
    expect(dst1.bytes.length).toBe(128 + dst1.blockCount * 8)

    const v = new DataView(dst1.bytes.buffer)
    expect(String.fromCharCode(...dst1.bytes.subarray(0, 4))).toBe('DDS ')
    expect(v.getUint32(4, true)).toBe(124)
    expect(v.getUint32(8, true)).toBe(0xa1007)
    expect(v.getUint32(12, true)).toBe(16)
    expect(v.getUint32(16, true)).toBe(16)
    expect(v.getUint32(20, true)).toBe(16 * 8)
    // dwDepth is 1 in every live EA DST1/DST5 header (Sims 4 1.129, ClientDeltaBuild0), not 0.
    expect(v.getUint32(24, true)).toBe(1)
    expect(v.getUint32(28, true)).toBe(5)
    expect(v.getUint32(76, true)).toBe(32)
    expect(v.getUint32(80, true)).toBe(0x4)
    expect(String.fromCharCode(...dst1.bytes.subarray(84, 88))).toBe('DST1')
    expect(v.getUint32(108, true)).toBe(0x401008)

    // With alpha < 255 it auto-selects DST5
    rgba[3] = 128
    const dst5 = encodeDstImage({ width: 16, height: 16, rgba })
    expect(dst5.format).toBe('DST5')
    expect(String.fromCharCode(...dst5.bytes.subarray(84, 88))).toBe('DST5')
    expect(dst5.bytes.length).toBe(128 + dst5.blockCount * 16)
    expect(new DataView(dst5.bytes.buffer).getUint32(24, true)).toBe(1)
  })

  it('packs Sims 4 normal maps with X in alpha and Y in RGB', () => {
    const packed = packNormalMapRgba({
      width: 1,
      height: 1,
      rgba: new Uint8Array([100, 180, 255, 255])
    })
    expect(Array.from(packed.rgba)).toEqual([180, 180, 180, 100])
  })

  it('rejects textures exceeding 1024x1024 cap', () => {
    expect(() =>
      encodeDstImage({ width: 1025, height: 4, rgba: new Uint8Array(1025 * 4 * 4) })
    ).toThrow(/1024/)
  })

  it('refuses forcing DST1 on a transparent image instead of silently dropping alpha', () => {
    const rgba = new Uint8Array(4 * 4 * 4).fill(255)
    rgba[3] = 120
    expect(() => encodeDstImage({ width: 4, height: 4, rgba }, { format: 'DST1' })).toThrow(/alpha|DST5/i)
  })
})

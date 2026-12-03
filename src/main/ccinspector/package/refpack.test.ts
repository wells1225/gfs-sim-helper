// @vitest-environment node
// RefPack / QFS (0xFFFF) unit tests: every control-code class, overlapping copies, headers, and every bounds rule.
import { describe, expect, it } from 'vitest'
import { decodeRefPack } from './refpack.ts'

function makeHeader(uncompressedSize: number, opts: { fourByte?: boolean; compressedSize?: number } = {}): number[] {
  const fourByte = opts.fourByte ?? false
  const hasComp = opts.compressedSize !== undefined
  const flags = (fourByte ? 0x80 : 0x00) | 0x10 | (hasComp ? 0x01 : 0x00)
  const out = [flags, 0xfb]
  const pushSize = (n: number): void => {
    if (fourByte) {
      out.push((n >>> 24) & 0xff, (n >>> 16) & 0xff, (n >>> 8) & 0xff, n & 0xff)
    } else {
      out.push((n >>> 16) & 0xff, (n >>> 8) & 0xff, n & 0xff)
    }
  }
  if (hasComp) pushSize(opts.compressedSize!)
  pushSize(uncompressedSize)
  return out
}

describe('decodeRefPack (§4.2)', () => {
  it('decodes 2-byte control codes (0x00..0x7F) and stop code with trailing literals', () => {
    // Emit 'ABC' (3 literals), copy len 3 from dist 3 -> 'ABC', then stop with 2 literals 'XY' -> 'ABCABCXY' (8 bytes)
    // 2-byte cmd: plain=3 (0x03), copyLen=3 -> ((3-3)<<2)=0, dist=3 -> dist-1=2 => b0=0x03, b1=0x02
    const bytes = new Uint8Array([
      ...makeHeader(8),
      0x03,
      0x02,
      0x41,
      0x42,
      0x43,
      0xfe, // stop + 2 literals
      0x58,
      0x59
    ])
    const res = decodeRefPack(bytes, 8)
    expect(res.ok).toBe(true)
    if (res.ok) {
      expect(Buffer.from(res.bytes).toString('ascii')).toBe('ABCABCXY')
    }
  })

  it('decodes 3-byte control codes (0x80..0xBF)', () => {
    // Literal run of 4 bytes 'ABCD' (0xE0), then 3-byte cmd: plain=1 ('E'), copyLen=5 (b0=0x80|(5-4)=0x81),
    // dist=5 -> dist-1=4, b1=(1<<6)|0=0x40, b2=4 -> copies 'ABCDE' -> 'ABCDEABCDE' (10 bytes), then stop 0xFC
    const bytes = new Uint8Array([
      ...makeHeader(10),
      0xe0,
      0x41,
      0x42,
      0x43,
      0x44,
      0x81,
      0x40,
      0x04,
      0x45,
      0xfc
    ])
    const res = decodeRefPack(bytes, 10)
    expect(res.ok).toBe(true)
    if (res.ok) {
      expect(Buffer.from(res.bytes).toString('ascii')).toBe('ABCDEABCDE')
    }
  })

  it('decodes 4-byte control codes (0xC0..0xDF) and overlapping RLE copies (dist < copyLen)', () => {
    // 4-byte cmd: plain=2 ('A','B'), copyLen=6 -> (6-5)=1 (b3=1, high bits 0), dist=2 -> dist-1=1 (b1=0,b2=1)
    // Output: 'AB' + 6 overlapping bytes from dist 2 = 'ABABABAB' (8 bytes), then stop 0xFC
    const bytes = new Uint8Array([...makeHeader(8), 0xc2, 0x00, 0x01, 0x01, 0x41, 0x42, 0xfc])
    const res = decodeRefPack(bytes, 8)
    expect(res.ok).toBe(true)
    if (res.ok) {
      expect(Buffer.from(res.bytes).toString('ascii')).toBe('ABABABAB')
    }
  })

  it('decodes literal-run control codes (0xE0..0xFB) and 4-byte / compressed-size headers', () => {
    const payload = Buffer.from('0123456789AB', 'ascii') // 12 bytes = (2+1)*4 => 0xE2
    const bytes = new Uint8Array([
      ...makeHeader(12, { fourByte: true, compressedSize: 14 }),
      0xe2,
      ...payload,
      0xfc
    ])
    const res = decodeRefPack(bytes, 12)
    expect(res.ok).toBe(true)
    if (res.ok) {
      expect(Buffer.from(res.bytes).toString('ascii')).toBe('0123456789AB')
    }
  })

  it('fails cleanly on every bounds rule without throwing', () => {
    // truncated-header
    expect(decodeRefPack(new Uint8Array([0x10]), 0)).toEqual({ ok: false, why: 'truncated-header' })
    expect(decodeRefPack(new Uint8Array([0x10, 0xfb, 0x00, 0x01]), 1)).toEqual({
      ok: false,
      why: 'truncated-header'
    })
    // bad-magic
    expect(decodeRefPack(new Uint8Array([0x10, 0xfa, 0x00, 0x00, 0x00, 0xfc]), 0)).toEqual({
      ok: false,
      why: 'bad-magic'
    })
    // size-mismatch
    expect(decodeRefPack(new Uint8Array([...makeHeader(4), 0xe0, 1, 2, 3, 4, 0xfc]), 5)).toEqual({
      ok: false,
      why: 'size-mismatch'
    })
    // too-big (at cap + 1)
    expect(decodeRefPack(new Uint8Array([...makeHeader(17), 0xfc]), 17, 16)).toEqual({ ok: false, why: 'too-big' })
    // truncated-input (missing literal bytes)
    expect(decodeRefPack(new Uint8Array([...makeHeader(4), 0xe0, 1, 2]), 4)).toEqual({
      ok: false,
      why: 'truncated-input'
    })
    // bad-backref (dist > outPos)
    expect(decodeRefPack(new Uint8Array([...makeHeader(4), 0x01, 0x05, 0x41, 0xfc]), 4)).toEqual({
      ok: false,
      why: 'bad-backref'
    })
    // output-overflow (copy past declaredSize)
    expect(decodeRefPack(new Uint8Array([...makeHeader(3), 0x01, 0x00, 0x41, 0xfc]), 3)).toEqual({
      ok: false,
      why: 'output-overflow'
    })
    // output-short (stop before declaredSize reached)
    expect(decodeRefPack(new Uint8Array([...makeHeader(5), 0xfd, 0x41]), 5)).toEqual({
      ok: false,
      why: 'output-short'
    })
    // no-stop (EOF before 0xFC..0xFF)
    expect(decodeRefPack(new Uint8Array([...makeHeader(4), 0xe0, 1, 2, 3, 4]), 4)).toEqual({
      ok: false,
      why: 'no-stop'
    })
  })
})

// Pure RefPack / QFS (DBPF compression 0xFFFF) decompressor (docs/plan/v0.8.0-cc-inspector.md §4.2).
// Fail-soft: never throws; every read, copy, and loop is strictly bounded.
import { CC_CAPS } from '../../../shared/ccinspector.ts'

export type RefPackFailure =
  | 'truncated-header'
  | 'bad-magic'
  | 'size-mismatch'
  | 'too-big'
  | 'truncated-input'
  | 'bad-backref'
  | 'output-overflow'
  | 'output-short'
  | 'no-stop'

export type RefPackResult = { ok: true; bytes: Uint8Array } | { ok: false; why: RefPackFailure }

export function decodeRefPack(
  input: Uint8Array,
  expectedSize: number,
  maxBytes: number = CC_CAPS.maxResourceBytes
): RefPackResult {
  if (!Number.isInteger(expectedSize) || expectedSize < 0 || expectedSize > maxBytes) {
    return { ok: false, why: 'too-big' }
  }
  if (input.byteLength < 2) {
    return { ok: false, why: 'truncated-header' }
  }

  const flags = input[0]!
  const magic = input[1]!
  if (magic !== 0xfb) {
    return { ok: false, why: 'bad-magic' }
  }

  const sizeWidth = (flags & 0x80) !== 0 ? 4 : 3
  const hasCompressedSize = (flags & 0x01) !== 0
  let inPos = 2 + (hasCompressedSize ? sizeWidth : 0)
  if (inPos + sizeWidth > input.byteLength) {
    return { ok: false, why: 'truncated-header' }
  }

  let declaredSize = 0
  for (let i = 0; i < sizeWidth; i += 1) {
    declaredSize = declaredSize * 256 + input[inPos + i]!
  }
  inPos += sizeWidth

  if (declaredSize > maxBytes) {
    return { ok: false, why: 'too-big' }
  }
  if (declaredSize !== expectedSize) {
    return { ok: false, why: 'size-mismatch' }
  }

  const out = new Uint8Array(declaredSize)
  let outPos = 0
  const maxSteps = input.byteLength + 1

  for (let step = 0; step < maxSteps; step += 1) {
    if (inPos >= input.byteLength) {
      return { ok: false, why: 'no-stop' }
    }

    const b0 = input[inPos]!
    inPos += 1

    let plain = 0
    let copyLen = 0
    let dist = 0
    let stop = false

    if (b0 <= 0x7f) {
      if (inPos >= input.byteLength) return { ok: false, why: 'truncated-input' }
      const b1 = input[inPos]!
      inPos += 1
      plain = b0 & 0x03
      copyLen = ((b0 & 0x1c) >>> 2) + 3
      dist = ((b0 & 0x60) << 3) + b1 + 1
    } else if (b0 <= 0xbf) {
      if (inPos + 2 > input.byteLength) return { ok: false, why: 'truncated-input' }
      const b1 = input[inPos]!
      const b2 = input[inPos + 1]!
      inPos += 2
      plain = (b1 & 0xc0) >>> 6
      copyLen = (b0 & 0x3f) + 4
      dist = ((b1 & 0x3f) << 8) + b2 + 1
    } else if (b0 <= 0xdf) {
      if (inPos + 3 > input.byteLength) return { ok: false, why: 'truncated-input' }
      const b1 = input[inPos]!
      const b2 = input[inPos + 1]!
      const b3 = input[inPos + 2]!
      inPos += 3
      plain = b0 & 0x03
      copyLen = ((b0 & 0x0c) << 6) + b3 + 5
      dist = ((b0 & 0x10) << 12) + (b1 << 8) + b2 + 1
    } else if (b0 <= 0xfb) {
      plain = ((b0 & 0x1f) + 1) * 4
    } else {
      plain = b0 & 0x03
      stop = true
    }

    if (inPos + plain > input.byteLength) {
      return { ok: false, why: 'truncated-input' }
    }
    if (outPos + plain > declaredSize) {
      return { ok: false, why: 'output-overflow' }
    }
    for (let i = 0; i < plain; i += 1) {
      out[outPos + i] = input[inPos + i]!
    }
    inPos += plain
    outPos += plain

    if (copyLen > 0) {
      if (dist < 1 || dist > outPos) {
        return { ok: false, why: 'bad-backref' }
      }
      if (outPos + copyLen > declaredSize) {
        return { ok: false, why: 'output-overflow' }
      }
      for (let i = 0; i < copyLen; i += 1) {
        out[outPos + i] = out[outPos - dist + i]!
      }
      outPos += copyLen
    }

    if (stop) {
      if (outPos !== declaredSize) {
        return { ok: false, why: 'output-short' }
      }
      return { ok: true, bytes: out }
    }
  }

  return { ok: false, why: 'no-stop' }
}

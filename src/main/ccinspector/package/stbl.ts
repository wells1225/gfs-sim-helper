// Fail-soft English STBL decoder and CC name sanitization (docs/plan/v0.8.0-cc-inspector.md §4.3).
import { CC_CAPS } from '../../../shared/ccinspector.ts'
import { decodeStbl } from '../../studio3d/package/decode.ts'

const ENGLISH_LOCALE_BYTE = 0x00

export function isEnglishStblInstance(instance: bigint): boolean {
  const topByte = Number((BigInt.asUintN(64, instance) >> 56n) & 0xffn)
  return topByte === ENGLISH_LOCALE_BYTE
}

/** Trims whitespace, strips control characters, and caps length at CC_CAPS.maxNameChars without splitting surrogates. */
export function sanitizeCcName(raw: string): string | null {
  let cleaned = ''
  for (let i = 0; i < raw.length; i += 1) {
    const code = raw.charCodeAt(i)
    if (code < 0x20 || code === 0x7f || (code >= 0x80 && code <= 0x9f)) {
      cleaned += ' '
    } else {
      cleaned += raw[i]!
    }
  }
  const collapsed = cleaned.replace(/\s+/g, ' ').trim()
  if (collapsed.length === 0) return null
  if (collapsed.length <= CC_CAPS.maxNameChars) return collapsed
  let clipped = collapsed.slice(0, CC_CAPS.maxNameChars)
  const lastCode = clipped.charCodeAt(clipped.length - 1)
  if (lastCode >= 0xd800 && lastCode <= 0xdbff) {
    clipped = clipped.slice(0, -1)
  }
  return clipped.trimEnd() || null
}

export type StblDecodeResult =
  | { ok: true; strings: Map<number, string>; truncated: boolean }
  | { ok: false; why: string }

export const DEFAULT_MAX_STBL_STRINGS = 100_000

export function decodeEnglishStbl(
  bytes: Uint8Array,
  target?: Map<number, string>,
  maxStrings: number = DEFAULT_MAX_STBL_STRINGS
): StblDecodeResult {
  try {
    const decoded = decodeStbl(bytes)
    const map = target ?? new Map<number, string>()
    let truncated = false
    for (const entry of decoded.entries) {
      const clean = sanitizeCcName(entry.text)
      if (clean !== null && !map.has(entry.key >>> 0)) {
        if (map.size >= maxStrings) {
          truncated = true
          break
        }
        map.set(entry.key >>> 0, clean)
      }
    }
    return { ok: true, strings: map, truncated }
  } catch (err) {
    return { ok: false, why: err instanceof Error ? err.message : 'stbl-decode-failed' }
  }
}

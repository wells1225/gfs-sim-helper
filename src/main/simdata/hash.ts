import { FNV32_OFFSET, FNV32_PRIME, SIMDATA_RESOURCE_TYPE, SimDataError } from './types.ts'

const utf8 = new TextEncoder()

/**
 * FNV-1 32-bit hash (multiply then XOR) of the lowercased string's UTF-8 bytes.
 * Agrees with `maker/pack.ts` `fnv32()` (UTF-16 code units) on every ASCII string.
 */
export function fnv32Utf8(text: string): number {
  const bytes = utf8.encode(text.toLowerCase())
  let h = FNV32_OFFSET
  for (const byte of bytes) {
    h = Math.imul(h, FNV32_PRIME) >>> 0
    h = (h ^ byte) >>> 0
  }
  return h >>> 0
}

/** 24-bit folded FNV-1: `((h >> 24) ^ h) & 0x00FFFFFF` with `h = fnv32(lowercase(text))`. */
export function fnv24(text: string): number {
  const h = fnv32Utf8(text)
  return ((h >>> 24) ^ h) & 0x00ffffff
}

/** True for non-empty printable ASCII (0x20..0x7E). */
export function isPrintableAscii(text: string): boolean {
  if (text.length === 0) return false
  for (let i = 0; i < text.length; i += 1) {
    const code = text.charCodeAt(i)
    if (code < 0x20 || code > 0x7e) return false
  }
  return true
}

/** Schema, column and table names must be printable ASCII so every FNV variant agrees on them. */
export function assertSimDataName(text: string, label: string): void {
  if (typeof text !== 'string' || !isPrintableAscii(text)) {
    throw new SimDataError(`${label} must be non-empty printable ASCII`)
  }
}

/**
 * Tuning types whose instances need a companion SimData resource for v0.7.0 Theme Packs
 * (docs/research/v070-spikes.md §2.1). Group = fnv24(type name).
 */
export const SIMDATA_TUNING_TYPES = [
  'trait',
  'buff',
  'career',
  'career_level',
  'career_track',
  'zone_modifier',
  'object',
  'statistic',
  'reward',
  'aspiration',
  'aspiration_track',
  'pie_menu_category',
  'mood',
  'relbit',
  'objective',
  'recipe',
  'snippet',
  'holiday_tradition',
  'situation_job',
  'venue',
  'club_seed',
  'developmental_milestone',
  'action'
] as const

export type SimDataTuningType = (typeof SIMDATA_TUNING_TYPES)[number]

/** SimData group for a tuning type: `fnv24(lowercase(type))`. Never 0x00000000 or 0x80000000. */
export function simDataGroup(tuningType: SimDataTuningType): number {
  if (!(SIMDATA_TUNING_TYPES as readonly string[]).includes(tuningType)) {
    throw new SimDataError(`unknown SimData tuning type "${String(tuningType)}"`)
  }
  return fnv24(tuningType)
}

export interface SimDataResourceKey {
  type: number
  group: number
  instance: bigint
}

/** Resource key for the SimData paired with a tuning instance; the instance ID is copied unchanged. */
export function simDataResourceKey(tuningType: SimDataTuningType, tuningInstance: bigint): SimDataResourceKey {
  if (typeof tuningInstance !== 'bigint' || tuningInstance <= 0n || tuningInstance > 0xffffffffffffffffn) {
    throw new SimDataError('tuning instance must be a non-zero unsigned 64-bit bigint')
  }
  return { type: SIMDATA_RESOURCE_TYPE, group: simDataGroup(tuningType), instance: tuningInstance }
}

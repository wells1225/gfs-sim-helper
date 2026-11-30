// Seeds and instance IDs for a Theme Pack's tunings (plan §4.2, §4.3; audit item D). The hashes are the ones
// `admitThemePack` checks, so a tuning compiled here passes its instance-width and instance-hash rules.
import { fnv32, fnv64HighBit } from '../../maker/pack.ts'
import {
  THEMEPACK_CLASS_PATTERN,
  THEMEPACK_ID_PATTERN,
  THEMEPACK_ID_RANGES,
  THEMEPACK_NAMESPACE_PREFIX,
  THEMEPACK_STRINGS_OWNER,
  THEMEPACK_TUNING_TYPES,
  themePackIdWidth,
  type ThemePackTuningType
} from '../../../shared/themepack.ts'

/** Printable ASCII, 0x20..0x7E, so the UTF-8 and UTF-16 FNV hashes of a seed agree (audit A6). */
export const PRINTABLE_ASCII = /^[\x20-\x7e]+$/

const TUNING_NAME_MAX = 128

/**
 * A tuning's `n=` name: 1..128 printable ASCII characters, no leading or trailing space, and none of `" ' & < >`,
 * so it reads back from an XML attribute and names its SimData table exactly as given.
 */
export function isThemePackTuningName(name: unknown): name is string {
  return (
    typeof name === 'string' &&
    name.length <= TUNING_NAME_MAX &&
    PRINTABLE_ASCII.test(name) &&
    name.trim() === name &&
    !/["'&<>]/.test(name)
  )
}

export const isThemePackTuningType = (tuningType: unknown): tuningType is ThemePackTuningType =>
  typeof tuningType === 'string' && Object.hasOwn(THEMEPACK_TUNING_TYPES, tuningType)

/** `simshelper:pack:<packId>:<tuningId>:<tuningName>`. Throws when any part would break the seed rules. */
export function makeThemePackTuningSeed(packId: string, tuningId: string, tuningName: string): string {
  if (typeof packId !== 'string' || !THEMEPACK_ID_PATTERN.test(packId)) throw new Error('packId is not a lowercase slug')
  if (typeof tuningId !== 'string' || !THEMEPACK_ID_PATTERN.test(tuningId) || tuningId === THEMEPACK_STRINGS_OWNER) {
    throw new Error('tuningId is not a lowercase slug, or is the reserved strings owner')
  }
  if (!isThemePackTuningName(tuningName)) {
    throw new Error('tuningName is not a printable ASCII tuning name')
  }
  const seed = `${THEMEPACK_NAMESPACE_PREFIX}${packId}:${tuningId}:${tuningName}`
  if (!PRINTABLE_ASCII.test(seed)) throw new Error('the seed is not printable ASCII')
  return seed
}

/** The instance ID for a seed at the width its type and class require. Throws for an unadmitted type. */
export function themePackTuningInstance(seed: string, tuningType: ThemePackTuningType, tuningClass: string): bigint {
  if (typeof seed !== 'string' || !PRINTABLE_ASCII.test(seed)) throw new Error('the seed is not printable ASCII')
  const width = themePackIdWidth(tuningType, tuningClass)
  if (width === 64) return fnv64HighBit(seed)
  if (width === 32) return BigInt((fnv32(seed) | 0x80000000) >>> 0)
  return BigInt(((fnv32(seed) & 0x3fffffff) | 0x40000000) >>> 0)
}

/** Whether an instance sits in the custom range for its type and class. Never throws; bad input is false. */
export function isValidThemePackInstance(instance: bigint, tuningType: ThemePackTuningType, tuningClass: string): boolean {
  if (typeof instance !== 'bigint' || !isThemePackTuningType(tuningType)) return false
  if (typeof tuningClass !== 'string' || !THEMEPACK_CLASS_PATTERN.test(tuningClass)) return false
  const range = THEMEPACK_ID_RANGES[themePackIdWidth(tuningType, tuningClass)]
  return instance >= range.min && instance <= range.max
}

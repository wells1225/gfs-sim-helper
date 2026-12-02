// Name seeds, instance IDs and string keys for the objects in a Theme Pack (plan §4.2). Every object resource's seed is
// `simshelper:pack:<packId>:<objectId>:<rest>` and its instance is fnv64HighBit(seed) (OBJD and COBJ: fnv64Bit62), so two objects in one pack can
// never share a seed or an instance: their seeds differ in the object id, which is unique across the pack.
import { fnv32, fnv64Bit62, fnv64HighBit } from '../../maker/pack.ts'
import { THEMEPACK_ID_PATTERN, THEMEPACK_NAMESPACE_PREFIX, THEMEPACK_STRINGS_OWNER } from '../../../shared/themepack.ts'

const PRINTABLE_ASCII = /^[\x20-\x7e]+$/

/** A pack id: a lowercase ASCII slug. */
export function isPackId(value: unknown): value is string {
  return typeof value === 'string' && THEMEPACK_ID_PATTERN.test(value)
}

/** An object id: a lowercase ASCII slug that is not the reserved `strings` owner. */
export function isPackObjectId(value: unknown): value is string {
  return isPackId(value) && value !== THEMEPACK_STRINGS_OWNER
}

/** Non-empty printable ASCII (0x20..0x7E). */
export function isPrintableAsciiText(value: unknown): value is string {
  return typeof value === 'string' && PRINTABLE_ASCII.test(value)
}

/** `simshelper:pack:<packId>:<objectId>:<part>[:<suffix>]`. Throws on a bad id or a part that is not printable ASCII. */
export function packObjectSeed(packId: string, objectId: string, part: string, suffix?: string): string {
  if (!isPackId(packId)) throw new Error('packId is not a Theme Pack id')
  if (!isPackObjectId(objectId)) throw new Error('objectId is not a Theme Pack object id')
  if (!isPrintableAsciiText(part)) throw new Error('seed part must be non-empty printable ASCII')
  if (suffix !== undefined && !isPrintableAsciiText(suffix)) throw new Error('seed suffix must be non-empty printable ASCII')
  const rest = suffix === undefined ? part : `${part}:${suffix}`
  return `${THEMEPACK_NAMESPACE_PREFIX}${packId}:${objectId}:${rest}`
}

/** The 64-bit instance non-catalog object resources (MODL, MLOD, DST, LITE) use (rule 24): fnv64 with bit 63 set. OBJD and COBJ use packCatalogObjectInstance (bit 62). */
export function packObjectInstance(seed: string): bigint {
  if (!isPrintableAsciiText(seed) || !seed.startsWith(THEMEPACK_NAMESPACE_PREFIX)) {
    throw new Error(`a Theme Pack seed must be printable ASCII starting with "${THEMEPACK_NAMESPACE_PREFIX}"`)
  }
  return fnv64HighBit(seed)
}

/**
 * The 64-bit catalog instance of an object's OBJD and COBJ: fnv64 of the seed with bit 63 clear and bit 62 set. Live
 * Sims 4 1.129: with bit 63 set, every swatch chip places the first swatch's texture; with it clear swatches switch.
 */
export function packCatalogObjectInstance(seed: string): bigint {
  if (!isPrintableAsciiText(seed) || !seed.startsWith(THEMEPACK_NAMESPACE_PREFIX)) {
    throw new Error(`a Theme Pack seed must be printable ASCII starting with "${THEMEPACK_NAMESPACE_PREFIX}"`)
  }
  return fnv64Bit62(seed)
}

/**
 * The STBL key of a pack string (plan §3): fnv32(`simshelper:pack:<packId>:strings:<key>`). The pack's one shared
 * STBL carries every key, so the build step merges each object's strings into it unchanged.
 */
export function packStringKey(packId: string, key: string): number {
  if (!isPackId(packId)) throw new Error('packId is not a Theme Pack id')
  if (!isPrintableAsciiText(key)) throw new Error('string key must be non-empty printable ASCII')
  return fnv32(`${THEMEPACK_NAMESPACE_PREFIX}${packId}:${THEMEPACK_STRINGS_OWNER}:${key}`)
}

/** The manifest keys of an object's catalog title and description: `<objectId>:title` and `<objectId>:description`. */
export function objectStringKeyNames(objectId: string): { title: string; description: string } {
  return { title: `${objectId}:title`, description: `${objectId}:description` }
}

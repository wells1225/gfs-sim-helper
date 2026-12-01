import { fnv32, fnv32HighBit, fnv64, fnv64Bit62, fnv64HighBit, STBL_GROUP, stblInstanceId } from '../../maker/pack.ts'
import { STUDIO3D_NAMESPACE_PREFIX } from './types.ts'

export { fnv32, fnv32HighBit, fnv64, fnv64Bit62, fnv64HighBit, STBL_GROUP, stblInstanceId }

/** Returns true when `text` is non-empty printable ASCII (0x20..0x7E). */
export function isPrintableAscii(text: string): boolean {
  if (typeof text !== 'string' || text.length === 0) return false
  for (let i = 0; i < text.length; i += 1) {
    const code = text.charCodeAt(i)
    if (code < 0x20 || code > 0x7e) return false
  }
  return true
}

/** Throws if `text` is empty or contains non-ASCII / control characters (studio3d-formats.md §9). */
export function assertAsciiName(text: string, label: string): void {
  if (!isPrintableAscii(text)) {
    throw new Error(`${label} must be non-empty printable ASCII`)
  }
}

/** Builds a namespaced ASCII seed for Studio 3D generated resources. */
export function makeStudio3dSeed(projectId: string, kind: string, suffix?: string): string {
  assertAsciiName(projectId, 'projectId')
  assertAsciiName(kind, 'kind')
  if (suffix !== undefined) {
    assertAsciiName(suffix, 'suffix')
    return `${STUDIO3D_NAMESPACE_PREFIX}${projectId}:${kind}:${suffix}`
  }
  return `${STUDIO3D_NAMESPACE_PREFIX}${projectId}:${kind}`
}

/** Derives a 64-bit high-bit FNV-1 instance ID from a namespaced Studio 3D ASCII seed. */
export function studio3dInstance(seed: string): bigint {
  assertAsciiName(seed, 'seed')
  if (!seed.startsWith(STUDIO3D_NAMESPACE_PREFIX)) {
    throw new Error(`Studio 3D instance seed must start with "${STUDIO3D_NAMESPACE_PREFIX}"`)
  }
  return fnv64HighBit(seed)
}

/**
 * The catalog (OBJD and COBJ) instance for a namespaced Studio 3D seed: fnv64Bit62, bit 63 clear and bit 62 set.
 * Live Sims 4 1.129: with bit 63 set the second swatch places the first swatch's texture; with it clear swatches switch.
 * Every other object resource (MODL, MLOD, DST, LITE, catalog group, STBL) keeps studio3dInstance.
 */
export function studio3dCatalogInstance(seed: string): bigint {
  assertAsciiName(seed, 'seed')
  if (!seed.startsWith(STUDIO3D_NAMESPACE_PREFIX)) {
    throw new Error(`Studio 3D instance seed must start with "${STUDIO3D_NAMESPACE_PREFIX}"`)
  }
  return fnv64Bit62(seed)
}

/** Derives a 64-bit STBL instance ID (locale byte in top byte) from a namespaced Studio 3D ASCII seed. */
export function studio3dStblInstance(seed: string, localeByte = 0x00): bigint {
  assertAsciiName(seed, 'seed')
  if (!seed.startsWith(STUDIO3D_NAMESPACE_PREFIX)) {
    throw new Error(`Studio 3D STBL seed must start with "${STUDIO3D_NAMESPACE_PREFIX}"`)
  }
  return stblInstanceId(seed, localeByte)
}

/** Derives a 32-bit FNV-1 hash from a validated ASCII name. */
export function studio3dHash32(name: string): number {
  assertAsciiName(name, 'name')
  return fnv32(name)
}

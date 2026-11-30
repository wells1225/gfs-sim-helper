// A Theme Pack lamp's own light. The game keys a lamp's LITE by its MODL instance at group 0 (spikes §1.3 #6), and
// admitThemePack allows a LITE only there (rule 25), with the MODL's own seed (rule 24: instance = fnv64HighBit(seed)).
// The bytes come from Studio 3D's LITE encoder unchanged; this file only fixes the key and the seed.
import { THEMEPACK_OBJECT_TYPES } from '../../../shared/themepack.ts'
import { encodeLiteResource, lampLights } from '../../studio3d/package/lite.ts'
import type { BoundingBox3D, DonorLightConfig, TGIKey } from '../../studio3d/package/types.ts'

export { encodeLiteResource, lampLights, LITE_VERSION } from '../../studio3d/package/lite.ts'

/** The LITE group the game reads a lamp's light from. */
export const PACK_LITE_GROUP = 0

export interface PackLampLite {
  key: TGIKey
  data: Uint8Array
  /** The MODL's seed: the LITE shares the MODL's instance, so it shares its seed. */
  nameSeed: string
}

/** Encodes the LITE for a lamp whose MODL is `modlKey` (seeded by `modlSeed`), with the donor's light fitted to `bounds`. */
export function packLampLite(input: {
  modlKey: TGIKey
  modlSeed: string
  rcolVersion: number
  light: DonorLightConfig
  bounds: BoundingBox3D
}): PackLampLite {
  if (input.modlKey.type !== THEMEPACK_OBJECT_TYPES.MODL) throw new Error('a lamp LITE is keyed by a MODL')
  const key: TGIKey = { type: THEMEPACK_OBJECT_TYPES.LITE, group: PACK_LITE_GROUP, instance: input.modlKey.instance }
  const data = encodeLiteResource({
    key,
    rcolVersion: input.rcolVersion,
    version: input.light.version,
    lights: lampLights(input.light, input.bounds)
  })
  return { key, data, nameSeed: input.modlSeed }
}

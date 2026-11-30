// @vitest-environment node
import { describe, expect, it } from 'vitest'
import { THEMEPACK_OBJECT_TYPES as T } from '../../../shared/themepack.ts'
import { decodeLite } from '../../studio3d/package/decode.ts'
import { shippedDonorProfile } from '../../studio3d/package/templates/donors-1128.ts'
import { PACK_LITE_GROUP, packLampLite } from './lite.ts'
import { packObjectInstance, packObjectSeed } from './seeds.ts'

describe('packLampLite', () => {
  const donor = shippedDonorProfile('lamp')
  const modlSeed = packObjectSeed('tp2-golden', 'lamp', 'modl')
  const modlKey = { type: T.MODL, group: donor.rcol.groups.modl, instance: packObjectInstance(modlSeed) }
  const bounds = { min: [-0.1, 0, -0.1] as [number, number, number], max: [0.1, 0.5, 0.1] as [number, number, number] }

  it('keys the LITE at the MODL instance in group 0 and carries the MODL seed', () => {
    const lite = packLampLite({ modlKey, modlSeed, rcolVersion: donor.rcol.rcolVersion, light: donor.light!, bounds })
    expect(lite.key).toEqual({ type: T.LITE, group: PACK_LITE_GROUP, instance: modlKey.instance })
    expect(PACK_LITE_GROUP).toBe(0)
    expect(lite.nameSeed).toBe(modlSeed)
    const decoded = decodeLite(lite.data, lite.key)
    expect(decoded.lights).toHaveLength(donor.light!.lights.length)
    expect(decoded.recordCount).toBe(0)
  })

  it('scales the light height to the lamp top', () => {
    const lite = packLampLite({ modlKey, modlSeed, rcolVersion: donor.rcol.rcolVersion, light: donor.light!, bounds })
    const y = decodeLite(lite.data, lite.key).lights[0]!.position[1]
    const want = donor.light!.lights[0]!.position[1] * (0.5 / donor.light!.referenceTop)
    expect(y).toBeCloseTo(want, 5)
  })

  it('refuses a key that is not a MODL', () => {
    expect(() =>
      packLampLite({ modlKey: { ...modlKey, type: T.OBJD }, modlSeed, rcolVersion: donor.rcol.rcolVersion, light: donor.light!, bounds })
    ).toThrow(/MODL/)
  })
})

// @vitest-environment node
// encodeSwatchMlod must stay byte-identical to the MLOD Studio 3D's live-checked compileSwatchPackage emits.
import { describe, expect, it } from 'vitest'
import { decodePackage } from '../../studio3d/package/decode.ts'
import { fnv32, makeStudio3dSeed, studio3dInstance } from '../../studio3d/package/hash.ts'
import { createGoldenCubeInput } from '../../studio3d/package/k1-cube.ts'
import { compileSwatchPackage } from '../../studio3d/package/swatch.ts'
import { RESOURCE_TYPES, type TGIKey } from '../../studio3d/package/types.ts'
import { encodeSwatchMlod, type SwatchMaterial } from './swatch-mlod.ts'
import { flatImage, swatch } from './test-fixtures.ts'

describe('encodeSwatchMlod', () => {
  it("matches compileSwatchPackage's MLOD bytes for every LOD", () => {
    const base = createGoldenCubeInput({ textureSize: 8 })
    const normal = flatImage([128, 128, 255, 255])
    const swatches = [
      swatch('gold', [238, 192, 64, 255], { normal }),
      swatch('teal', [40, 160, 160, 255], { normal }),
      swatch('plum', [120, 60, 110, 255])
    ]
    const input = { ...base, allowPlaceholderDonor: true, compress: false, swatches }
    const result = compileSwatchPackage(input, { allowUncheckedSwatches: true })
    if (!result.ok) throw new Error(result.reasons.join('; '))

    const { projectId, donor } = input
    const dstKey = (kind: string, name: string): TGIKey => ({
      type: RESOURCE_TYPES.DST,
      group: donor.rcol.groups.dst,
      instance: studio3dInstance(makeStudio3dSeed(projectId, kind, name))
    })
    const sharedNormal = dstKey('dst-normal', 'gold')
    const materials: SwatchMaterial[] = swatches.map((sw) => ({
      materialNameHash: fnv32(`${projectId}_mat_${sw.name}`),
      variantHash: fnv32(`${projectId}_${sw.name}`),
      diffuseKey: dstKey('dst-diffuse', sw.name),
      ...(sw.normal !== undefined ? { normalKey: sharedNormal } : {})
    }))

    const mlods = decodePackage(result.bytes).resources.filter((r) => r.entry.type === RESOURCE_TYPES.MLOD)
    expect(mlods).toHaveLength(3)
    for (const mesh of input.lods) {
      const mlodKey: TGIKey = {
        type: RESOURCE_TYPES.MLOD,
        group: donor.rcol.groups.mlodByLod[mesh.lod],
        instance: studio3dInstance(makeStudio3dSeed(projectId, 'modl'))
      }
      const packed = mlods.find((r) => r.entry.group === mlodKey.group && r.entry.instance === mlodKey.instance)
      expect(packed).toBeDefined()
      const ours = encodeSwatchMlod({
        mlodKey,
        meshNameHash: fnv32(mesh.name!),
        mtstNameHash: fnv32(`${projectId}_mtst`),
        mesh,
        materials,
        rcol: donor.rcol
      })
      expect(Buffer.from(ours).equals(Buffer.from(packed!.entry.data))).toBe(true)
    }
  })
})

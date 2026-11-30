// The multi-color MLOD layout Studio 3D ships (src/main/studio3d/package/swatch.ts, live-checked by Tyler on
// 2026-11-29): [MLOD, VRTF, VBUF, IBUF, MTST, MATD 0..k-1], the mesh's material ref on the MTST, the MTST default ref 0,
// and one entry per color at MTST_SWATCH_STATE pointing at that color's MATD under the s4pi reading.
//
// swatch.ts keeps its encoder private and is outside this PR's ownership (plan §6), so this file assembles the same
// chunks from the exported rcol.ts encoders. It writes no binary layout of its own. swatch-mlod.test.ts checks it is
// byte-identical to the MLOD compileSwatchPackage emits. Follow-up: export encodeSwatchMlod from swatch.ts in its own
// small PR, then delete this file.
//
// rcol.ts encodeMlodResource has an MTST path too, but it writes the default ref as chunk 5, not the 0 the game uses.
import { MTST_SWATCH_STATE } from '../../studio3d/package/swatch.ts'
import {
  computeMeshBounds,
  encodeIbufChunk,
  encodeMatdChunk,
  encodeMlodChunk,
  encodeMtstChunk,
  encodeRcolContainer,
  encodeVbufChunk,
  encodeVrtfChunk,
  privateChunkRef,
  type MatdParamInput,
  type RcolChunkEntry
} from '../../studio3d/package/rcol.ts'
import {
  MATD_PARAM_HASHES,
  PRIMITIVE_TYPE,
  RESOURCE_TYPES,
  VRTF_USAGE,
  type DonorRcolConfig,
  type MeshLodInput,
  type TGIKey
} from '../../studio3d/package/types.ts'

/** The chunk index of the MTST, and of color i's MATD (MTST_CHUNK + 1 + i). */
export const MTST_CHUNK = 4

export interface SwatchMaterial {
  materialNameHash: number
  /** fnv32 of the color's OBJD MaterialVariant. */
  variantHash: number
  diffuseKey: TGIKey
  normalKey?: TGIKey
  specularKey?: TGIKey
}

/** One MLOD resource whose mesh points at an MTST holding one MATD per color. */
export function encodeSwatchMlod(input: {
  mlodKey: TGIKey
  meshNameHash: number
  mtstNameHash: number
  mesh: MeshLodInput
  materials: readonly SwatchMaterial[]
  rcol: DonorRcolConfig
}): Uint8Array {
  const { rcol, mesh, materials } = input
  const vertexCount = mesh.positions.length / 3
  const at = (type: number): TGIKey => ({ type, group: rcol.chunkKeyGroup, instance: input.mlodKey.instance })

  const matdChunks: RcolChunkEntry[] = materials.map((m) => {
    const params: MatdParamInput[] = [{ fieldHash: MATD_PARAM_HASHES.DiffuseMap, kind: 'texture', key: m.diffuseKey }]
    if (m.normalKey !== undefined) params.push({ fieldHash: MATD_PARAM_HASHES.NormalMap, kind: 'texture', key: m.normalKey })
    if (m.specularKey !== undefined) params.push({ fieldHash: MATD_PARAM_HASHES.SpecularMap, kind: 'texture', key: m.specularKey })
    return {
      key: at(RESOURCE_TYPES.MATD),
      data: encodeMatdChunk({
        version: rcol.matdVersion,
        materialNameHash: m.materialNameHash,
        shaderHash: rcol.shaderHash,
        isVideoSurface: rcol.isVideoSurface,
        isPaintingSurface: rcol.isPaintingSurface,
        paramBlockTag: rcol.matdTag,
        unknown1: rcol.matdUnknown1,
        unknown2: rcol.matdUnknown2,
        unknown3: rcol.matdUnknown3,
        params
      })
    }
  })
  const mtstChunk: RcolChunkEntry = {
    key: at(RESOURCE_TYPES.MTST),
    data: encodeMtstChunk({
      version: rcol.mtstVersion,
      nameHash: input.mtstNameHash,
      defaultMaterialRef: 0,
      entries: materials.map((m, i) => ({
        materialRef: privateChunkRef(MTST_CHUNK + 1 + i),
        state: MTST_SWATCH_STATE,
        materialVariant: m.variantHash
      }))
    })
  }
  const mlodChunk: RcolChunkEntry = {
    key: input.mlodKey,
    data: encodeMlodChunk({
      version: rcol.mlodVersion,
      meshes: [
        {
          nameHash: input.meshNameHash,
          materialRef: privateChunkRef(MTST_CHUNK),
          vertexFormatRef: privateChunkRef(1),
          vertexBufferRef: privateChunkRef(2),
          indexBufferRef: privateChunkRef(3),
          primitiveType: PRIMITIVE_TYPE.TriangleList,
          meshFlags: rcol.meshFlags,
          streamOffset: 0,
          startVertex: 0,
          startIndex: 0,
          minVertexIndex: 0,
          vertexCount,
          primitiveCount: mesh.indices.length / 3,
          bounds: computeMeshBounds(mesh.positions)
        }
      ]
    })
  }
  const geometry: RcolChunkEntry[] = [
    {
      key: at(RESOURCE_TYPES.VRTF),
      data: encodeVrtfChunk({
        version: rcol.vrtfVersion,
        stride: 32,
        extendedFormat: 0,
        elements: [
          { usage: VRTF_USAGE.Position, usageIndex: 0, format: rcol.vrtfFormatCodes.positionFloat3, offset: 0 },
          { usage: VRTF_USAGE.Normal, usageIndex: 0, format: rcol.vrtfFormatCodes.normalFloat3, offset: 12 },
          { usage: VRTF_USAGE.UV, usageIndex: 0, format: rcol.vrtfFormatCodes.uvFloat2, offset: 24 }
        ]
      })
    },
    { key: at(RESOURCE_TYPES.VBUF), data: encodeVbufChunk(mesh, { version: rcol.vbufVersion, flags: 0, swizzleInfo: 0 }) },
    {
      key: at(RESOURCE_TYPES.IBUF),
      data: encodeIbufChunk(mesh.indices, vertexCount, { version: rcol.ibufVersion, flags: rcol.ibufFlags, displayListUsage: 0 })
    }
  ]
  return encodeRcolContainer({
    version: rcol.rcolVersion,
    publicChunks: 1,
    unused: 0,
    chunks: [mlodChunk, ...geometry, mtstChunk, ...matdChunks],
    externalKeys: []
  })
}

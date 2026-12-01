import {
  type CompileObjectInput,
  type DonorProfile,
  MESH_FLAGS,
  type MeshLodInput,
  RESOURCE_TYPES,
  type RgbaImage,
  SHADER_HASHES,
  VRTF_FORMAT
} from './types.ts'

/**
 * Clean-room K1 decor donor profile.
 * Contains integer constants and wrapper defaults from docs/research/studio3d-formats.md only — ZERO EA bytes.
 * Before shipping to a real game, Tyler runs `scripts/studio3d/measure-donor.ts` against a base-game decor object
 * and passes the measured JSON via `--donor <file>` to confirm all K1-marked versions, format codes, and keys.
 */
export const K1_DECOR_DONOR_PROFILE: DonorProfile = {
  id: 'k1-decor-placeholder',
  gameVersion: null,
  isPlaceholder: true,
  archetypeCategory: 'decor',
  // Unmeasured K1 placeholders — replace via `scripts/studio3d/measure-donor.ts` before live-game testing.
  rigKey: { type: RESOURCE_TYPES.RIG, group: 0x00000000, instance: 0x0000000000000001n },
  slotKey: { type: RESOURCE_TYPES.RSLT, group: 0x00000000, instance: 0x0000000000000002n },
  footprintKey: { type: RESOURCE_TYPES.FTPT, group: 0x00000000, instance: 0x0000000000000003n },
  tuningName: 'placeholder_k1_tuning',
  tuningId: 0n,
  components: [],
  objdUnknown1: 0,
  objdUnknown2: 0,
  objdUnknown3: 0n,
  objdUnknown4: [],
  thumbnailGeometryState: 0,
  positiveEnvScore: 1.0,
  negativeEnvScore: 0.0,
  envScoreEmotionTags: [],
  envScoreEmotionTags32: [],
  envScores: [],
  cobj: {
    version: 0x19,
    commonBlockVersion: 0x0b,
    auralMaterialsVersion: 0x01,
    auralMaterials: [0, 0, 0],
    auralPropertiesVersion: 0x02,
    auralQuality: 0,
    auralAmbientObject: 0,
    ambienceFileInstanceId: 0n,
    isOverrideAmbience: 0,
    auralUnknown01: 0,
    unused: [0, 0, 0],
    placementFlagsHigh: 0,
    placementFlagsLow: 0,
    slotTypeSet: 0n,
    slotDecoSize: 1,
    stateUsage: 0,
    fenceHeight: 0,
    isStackable: 0,
    canItemDepreciate: 1,
    devCategoryFlags: 0,
    productStyles: [],
    packId: 0,
    packFlags: 1, // hide pack icon for base-game compatible CC
    tags: [],
    sellingPoints: [],
    fallbackObjectKey: { type: 0, group: 0, instance: 0n },
    variantThumbImageHash: 0n
  },
  rcol: {
    rcolVersion: 3,
    modlVersion: 0x300,
    modlOpaque20: new Array<number>(20).fill(0),
    mlodVersion: 0x202,
    vrtfVersion: 2,
    vbufVersion: 0x101,
    ibufVersion: 0x101,
    ibufFlags: 0x1, // DifferencedIndices (delta encoding, §5.7)
    matdVersion: 0x103,
    matdTag: 'MTRL',
    matdUnknown1: 0,
    matdUnknown2: 0,
    matdUnknown3: 0,
    isVideoSurface: 0,
    isPaintingSurface: 0,
    mtstVersion: 0x300,
    shaderHash: SHADER_HASHES.Phong,
    meshFlags: MESH_FLAGS.Pickable | MESH_FLAGS.ShadowCaster,
    lodIds: [0x00000000, 0x00000001, 0x00000002],
    lodDistances: [
      [-1.0, 20.0],
      [20.0, 50.0],
      [50.0, 1000.0]
    ],
    vrtfFormatCodes: {
      positionFloat3: VRTF_FORMAT.Float3,
      normalFloat3: VRTF_FORMAT.Float3,
      uvFloat2: VRTF_FORMAT.Float2
    },
    groups: {
      // Live Sims 4 1.129 swatch test: OBJD/COBJ at group 0x80000000 with a bit-63 instance show every chip but place
      // the first swatch's texture for all of them. Group 0 with a bit-63-clear, bit-62-set instance
      // (studio3dCatalogInstance / packCatalogObjectInstance) switches cleanly in Buy Mode, on the lot and after reload.
      objd: 0x00000000,
      cobj: 0x00000000,
      modl: 0x00000000,
      mlodByLod: [0x00000000, 0x00000001, 0x00000002],
      dst: 0x00000000,
      stbl: 0x80000000
    },
    chunkKeyGroup: 0x00000000
  },
  envelope: {
    min: [-0.5, 0.0, -0.5],
    max: [0.5, 1.0, 0.5]
  }
}

/**
 * Generates a 12-triangle, 24-vertex unit-centered cube resting on y = 0 (Y-up, outward CCW winding, top-left UVs).
 * Default size: 0.5m x 0.5m x 0.5m -> x in [-0.25, 0.25], y in [0, 0.5], z in [-0.25, 0.25].
 */
export function buildCubeGeometry(sizeMeters = 0.5): Omit<MeshLodInput, 'lod'> {
  const h = sizeMeters / 2
  const y0 = 0
  const y1 = sizeMeters

  // 6 faces x 4 vertices = 24 vertices (flat normals per face, CCW outward winding, UV (0,0) top-left to (1,1) bottom-right).
  const faces: {
    normal: [number, number, number]
    corners: [[number, number, number], [number, number, number], [number, number, number], [number, number, number]]
  }[] = [
    // +Z (Front)
    { normal: [0, 0, 1], corners: [[-h, y1, h], [-h, y0, h], [h, y0, h], [h, y1, h]] },
    // -Z (Back)
    { normal: [0, 0, -1], corners: [[h, y1, -h], [h, y0, -h], [-h, y0, -h], [-h, y1, -h]] },
    // +X (Right)
    { normal: [1, 0, 0], corners: [[h, y1, h], [h, y0, h], [h, y0, -h], [h, y1, -h]] },
    // -X (Left)
    { normal: [-1, 0, 0], corners: [[-h, y1, -h], [-h, y0, -h], [-h, y0, h], [-h, y1, h]] },
    // +Y (Top)
    { normal: [0, 1, 0], corners: [[-h, y1, -h], [-h, y1, h], [h, y1, h], [h, y1, -h]] },
    // -Y (Bottom)
    { normal: [0, -1, 0], corners: [[-h, y0, h], [-h, y0, -h], [h, y0, -h], [h, y0, h]] }
  ]

  const faceUvs: [[number, number], [number, number], [number, number], [number, number]] = [
    [0, 0],
    [0, 1],
    [1, 1],
    [1, 0]
  ]

  const positions = new Float32Array(24 * 3)
  const normals = new Float32Array(24 * 3)
  const uvs = new Float32Array(24 * 2)
  const indices = new Uint16Array(12 * 3)

  for (let f = 0; f < 6; f += 1) {
    const face = faces[f]!
    const baseV = f * 4
    for (let c = 0; c < 4; c += 1) {
      const v = baseV + c
      const corner = face.corners[c]!
      positions[v * 3] = corner[0]
      positions[v * 3 + 1] = corner[1]
      positions[v * 3 + 2] = corner[2]
      normals[v * 3] = face.normal[0]
      normals[v * 3 + 1] = face.normal[1]
      normals[v * 3 + 2] = face.normal[2]
      uvs[v * 2] = faceUvs[c]![0]
      uvs[v * 2 + 1] = faceUvs[c]![1]
    }
    const baseI = f * 6
    indices[baseI] = baseV
    indices[baseI + 1] = baseV + 1
    indices[baseI + 2] = baseV + 2
    indices[baseI + 3] = baseV
    indices[baseI + 4] = baseV + 2
    indices[baseI + 5] = baseV + 3
  }

  return { positions, normals, uvs, indices }
}

/**
 * Generates a procedural golden orientation texture (warm gold checkerboard + bright top-left marker
 * so UV orientation and face winding are immediately visible during live K1 testing).
 */
export function buildGoldenCubeTexture(size = 128): RgbaImage {
  const rgba = new Uint8Array(size * size * 4)
  const cell = Math.max(4, size >> 3)
  for (let y = 0; y < size; y += 1) {
    for (let x = 0; x < size; x += 1) {
      const off = (y * size + x) * 4
      const isBorder = x < 4 || y < 4 || x >= size - 4 || y >= size - 4
      const isTopLeftMarker = x >= 8 && x < size / 4 && y >= 8 && y < size / 4
      const checker = (((x / cell) | 0) + ((y / cell) | 0)) % 2 === 0

      if (isTopLeftMarker) {
        // Warm ivory marker at UV (0, 0) top-left corner
        rgba[off] = 255
        rgba[off + 1] = 248
        rgba[off + 2] = 210
        rgba[off + 3] = 255
      } else if (isBorder) {
        // Deep bronze frame
        rgba[off] = 148
        rgba[off + 1] = 104
        rgba[off + 2] = 28
        rgba[off + 3] = 255
      } else if (checker) {
        // Bright gold
        rgba[off] = 238
        rgba[off + 1] = 192
        rgba[off + 2] = 64
        rgba[off + 3] = 255
      } else {
        // Burnished gold
        rgba[off] = 212
        rgba[off + 1] = 160
        rgba[off + 2] = 44
        rgba[off + 3] = 255
      }
    }
  }
  return { width: size, height: size, rgba }
}

/** Builds a complete CompileObjectInput for Spike K1 ("Golden Cube"). */
export function createGoldenCubeInput(options: {
  donor?: DonorProfile
  projectId?: string
  title?: string
  description?: string
  price?: number
  sizeMeters?: number
  textureSize?: number
} = {}): CompileObjectInput {
  const geom = buildCubeGeometry(options.sizeMeters ?? 0.5)
  const diffuse = buildGoldenCubeTexture(options.textureSize ?? 128)
  const donor = options.donor ?? K1_DECOR_DONOR_PROFILE

  return {
    projectId: options.projectId ?? 'k1-golden-cube',
    title: options.title ?? 'Golden Cube (K1)',
    description: options.description ?? 'Sims Helper 3D Creator Spike K1 test cube.',
    price: options.price ?? 50,
    lods: [
      { lod: 0, name: 'k1_cube_lod0', ...geom },
      { lod: 1, name: 'k1_cube_lod1', ...geom },
      { lod: 2, name: 'k1_cube_lod2', ...geom }
    ],
    swatches: [
      {
        name: 'gold',
        colorArgb: 0xffeec040,
        diffuse,
        diffuseFormat: 'DST1',
        sortPriority: 0
      }
    ],
    donor
  }
}

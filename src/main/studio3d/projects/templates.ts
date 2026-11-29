// Picture mode (PR 3D-4): her picture on a wall painting or a rug. The mesh is a thin box built here in TS, the
// texture is her picture fitted to a power-of-two size, and the donor profile says which base-game object the
// catalog entry borrows its rig, slots, footprint and tuning from.
//
// Donors: donor-archetypes-1.129.json (measured on game 1.129.39.1030 from ClientFullBuild0.package on 2026-11-30,
// numbers only, no EA bytes) gives each archetype's resource keys, tuning, components, catalog fields, shader, MLOD
// version and bounds: paintWallQA2x1x2_01_set1 for the wall painting, rugC2x2_01_set1 for the rug. It does not yet
// cover every field the compiler writes (BORROWED_FROM_K1 below), so both profiles stay placeholders:
// compileObjectPackage refuses a placeholder, and nothing built from one reaches Mods until those are measured too
// and a painting and a rug have loaded in the game the way the K1 cube did.
import type { Studio3dArchetype, Vec3 } from '../../../shared/model.ts'
import {
  type CompileObjectInput,
  type DonorProfile,
  K1_DECOR_DONOR_PROFILE,
  type MeshLodInput,
  type RgbaImage
} from '../package/index.ts'

export type PictureArchetype = Extract<Studio3dArchetype, 'wall-painting' | 'rug'>

export const PICTURE_ARCHETYPES: readonly PictureArchetype[] = ['wall-painting', 'rug']

export function isPictureArchetype(value: unknown): value is PictureArchetype {
  return value === 'wall-painting' || value === 'rug'
}

/** DonorProfile fields the measured file does not cover yet; they still come from the K1 placeholder. */
export const BORROWED_FROM_K1 = [
  'objdUnknown1',
  'objdUnknown2',
  'objdUnknown3',
  'objdUnknown4',
  'thumbnailGeometryState',
  'positiveEnvScore',
  'negativeEnvScore',
  'envScoreEmotionTags',
  'cobj.ambienceFileInstanceId',
  'cobj.isOverrideAmbience',
  'cobj.auralUnknown01',
  'cobj.unused',
  'cobj.packId',
  'cobj.packFlags',
  'cobj.fallbackObjectKey',
  'cobj.variantThumbImageHash',
  'rcol.modlOpaque20',
  'rcol.matdUnknown1-3',
  'rcol.isVideoSurface',
  'rcol.isPaintingSurface',
  'rcol.mtstVersion',
  'rcol.lodIds (the donors have 4 and 2 LOD ids, the compiler writes 3)',
  'rcol.lodDistances',
  'rcol.vrtfFormatCodes',
  'rcol.groups',
  'rcol.chunkKeyGroup'
] as const

const MEASURED_FORMAT_1129 = {
  gameVersion: '1.129.39.1030',
  rcol: {
    rcolVersion: 3,
    modlVersion: 0x300,
    mlodVersion: 0x204,
    vrtfVersion: 2,
    vbufVersion: 0x101,
    ibufVersion: 2,
    ibufFlags: 1,
    matdVersion: 0x103,
    matdTag: 'MTRL' as const
  }
} as const

const tgi = (type: number, instance: bigint) => ({ type, group: 0, instance })

interface MeasuredDonor {
  id: string
  rigKey: DonorProfile['rigKey']
  slotKey: DonorProfile['slotKey']
  footprintKey: DonorProfile['footprintKey']
  tuningName: string
  tuningId: bigint
  components: readonly number[]
  cobj: Pick<
    DonorProfile['cobj'],
    | 'auralMaterials'
    | 'auralQuality'
    | 'auralAmbientObject'
    | 'placementFlagsHigh'
    | 'placementFlagsLow'
    | 'slotTypeSet'
    | 'slotDecoSize'
    | 'stateUsage'
    | 'fenceHeight'
    | 'isStackable'
    | 'canItemDepreciate'
    | 'devCategoryFlags'
    | 'tags'
    | 'sellingPoints'
    | 'productStyles'
  >
  shaderHash: number
  meshFlags: number
  envelope: { min: Vec3; max: Vec3 }
}

const COBJ_1129 = { version: 0x18, commonBlockVersion: 9, auralMaterialsVersion: 1, auralPropertiesVersion: 2 } as const

const MEASURED_PAINTING: MeasuredDonor = {
  id: 'paintWallQA2x1x2_01_set1@1.129.39.1030',
  rigKey: tgi(0x8eaf13de, 0xde6f093068c5c614n),
  slotKey: tgi(0, 0n),
  footprintKey: tgi(0xd382bf57, 0xde6f093068c5c614n),
  tuningName: 'object_painting',
  tuningId: 0x3a69n,
  components: [0x222e5f81, 0xee17c6ad, 0xc807312a, 0x5e19d274, 0x0555bf01, 0x73cb32c9, 0x3fc40859],
  cobj: {
    auralMaterials: [0x9375c65e, 0x9375c65e, 0x811c9dc5],
    auralQuality: 0x811c9dc5,
    auralAmbientObject: 0x811c9dc5,
    placementFlagsHigh: 0,
    placementFlagsLow: 6,
    slotTypeSet: 0n,
    slotDecoSize: 0,
    stateUsage: 0,
    fenceHeight: 1,
    isStackable: 1,
    canItemDepreciate: 1,
    devCategoryFlags: 0xa0,
    tags: [446, 201, 95, 107, 484, 894],
    sellingPoints: [{ commodity: 739, amount: 2 }],
    productStyles: [{ type: 0x9f5cff10, group: 0, instance: 0x9609n }]
  },
  shaderHash: 0xb9105a6d,
  meshFlags: 0x850,
  envelope: { min: [-0.7143, -0.1585, 0], max: [0.7143, 1.6556, 0.0681] }
}

const MEASURED_RUG: MeasuredDonor = {
  id: 'rugC2x2_01_set1@1.129.39.1030',
  rigKey: tgi(0x8eaf13de, 0x67980e6e0dc13db6n),
  slotKey: tgi(0xd3044521, 0x67980e6e0dc13db6n),
  footprintKey: tgi(0xd382bf57, 0x2a622e59047fdca8n),
  tuningName: 'object_rug',
  tuningId: 0x3a6en,
  components: [0x222e5f81, 0xee17c6ad, 0xc807312a, 0x2ef1e401, 0x5e19d274, 0x0555bf01, 0x73cb32c9, 0x3fc40859],
  cobj: {
    auralMaterials: [0x8fcd7364, 0x8fcd7364, 0x811c9dc5],
    auralQuality: 0x811c9dc5,
    auralAmbientObject: 0x811c9dc5,
    placementFlagsHigh: 0,
    placementFlagsLow: 0,
    slotTypeSet: 0n,
    slotDecoSize: 0,
    stateUsage: 0,
    fenceHeight: 1,
    isStackable: 1,
    canItemDepreciate: 1,
    devCategoryFlags: 0x80,
    tags: [198, 293, 90],
    sellingPoints: [],
    productStyles: [{ type: 0x9f5cff10, group: 0, instance: 0x5c04n }]
  },
  shaderHash: 0x2a72b9a1,
  meshFlags: 0x850,
  // The donor rug is a single plane at y = 0.006; the envelope runs down to the floor so a thin box fits.
  envelope: { min: [-0.925, 0, -0.925], max: [0.925, 0.006, 0.925] }
}

/** The measured donor laid over the K1 base. Stays a placeholder while BORROWED_FROM_K1 is not empty. */
function measuredOverK1(measured: MeasuredDonor): DonorProfile {
  const base = K1_DECOR_DONOR_PROFILE
  return {
    ...base,
    id: measured.id,
    gameVersion: MEASURED_FORMAT_1129.gameVersion,
    isPlaceholder: true,
    rigKey: measured.rigKey,
    slotKey: measured.slotKey,
    footprintKey: measured.footprintKey,
    tuningName: measured.tuningName,
    tuningId: measured.tuningId,
    components: measured.components,
    envScoreEmotionTags32: [],
    envScores: [],
    cobj: { ...base.cobj, ...COBJ_1129, ...measured.cobj },
    rcol: { ...base.rcol, ...MEASURED_FORMAT_1129.rcol, shaderHash: measured.shaderHash, meshFlags: measured.meshFlags },
    envelope: measured.envelope
  }
}

export interface PictureTemplate {
  archetype: PictureArchetype
  /** The longest side of the picture, in metres. The other side follows her picture's shape. */
  longSideM: number
  /** How thick the box is: the painting's depth off the wall, or the rug's height off the floor. */
  thicknessM: number
  /** Painting: the height of the picture's centre above the donor's origin. Rug: 0 (it lies on the floor). */
  centreHeightM: number
  price: number
  description: string
  donor: DonorProfile
}

// Sizes sit inside the measured donor bounds: the painting donor spans x ±0.714, y -0.159 to 1.656 (its origin is
// where it hangs, not the floor), z 0 to 0.068; the rug donor is 1.85 m square. The live checklist (plan §3.2
// layer 5) still has to confirm them in game.
export const PICTURE_TEMPLATES: Readonly<Record<PictureArchetype, PictureTemplate>> = {
  'wall-painting': {
    archetype: 'wall-painting',
    longSideM: 1.2,
    thicknessM: 0.03,
    centreHeightM: 0.75,
    price: 120,
    description: 'A wall painting made from your own picture with Sims Helper.',
    donor: measuredOverK1(MEASURED_PAINTING)
  },
  rug: {
    archetype: 'rug',
    longSideM: 1.8,
    thicknessM: 0.005,
    centreHeightM: 0,
    price: 150,
    description: 'A rug made from your own picture with Sims Helper.',
    donor: measuredOverK1(MEASURED_RUG)
  }
}

/** The donor each archetype installs with. Tests pass their own measured-looking profile. */
export type DonorFor = (archetype: PictureArchetype) => DonorProfile

export const shippedDonorFor: DonorFor = (archetype) => PICTURE_TEMPLATES[archetype].donor

/** True when this archetype can go into her game: every field of its donor was measured on a real base-game object. */
export function isInstallable(donor: DonorProfile): boolean {
  return donor.isPlaceholder !== true
}

export interface PictureGeometry extends Omit<MeshLodInput, 'lod' | 'indices'> {
  indices: Uint16Array
  bounds: { min: Vec3; max: Vec3 }
}

type Corner = [number, number, number]
type Uv = [number, number]

/**
 * A thin box, 6 faces, 24 vertices, 12 triangles, counter-clockwise seen from outside, UVs top-left origin.
 * The face she looks at shows her whole picture; the edges repeat the picture's edge pixels.
 */
export function buildPictureGeometry(archetype: PictureArchetype, aspect: { width: number; height: number }): PictureGeometry {
  const t = PICTURE_TEMPLATES[archetype]
  const ratio = aspect.width > 0 && aspect.height > 0 ? aspect.width / aspect.height : 1
  const w = ratio >= 1 ? t.longSideM : t.longSideM * ratio
  const h = ratio >= 1 ? t.longSideM / ratio : t.longSideM
  const hx = w / 2
  const d = t.thicknessM
  const e = 0.002 // a sliver of the picture's edge for the sides

  // Picture-space corners: (u, v) on the face she looks at; a painting stands up the wall, a rug lies flat.
  const at =
    archetype === 'wall-painting'
      ? (u: number, v: number, depth: number): Corner => [-hx + u * w, t.centreHeightM + h / 2 - v * h, depth]
      : (u: number, v: number, depth: number): Corner => [-hx + u * w, depth, -h / 2 + v * h]
  const front = d // the face she sees: the front of a painting, the top of a rug
  const back = 0

  const outward: Vec3 = archetype === 'wall-painting' ? [0, 0, 1] : [0, 1, 0]
  const inward: Vec3 = [-outward[0], -outward[1], -outward[2]] as Vec3
  const up: Vec3 = archetype === 'wall-painting' ? [0, 1, 0] : [0, 0, -1]
  const down: Vec3 = [-up[0], -up[1], -up[2]] as Vec3

  // Each face: four corners in picture space (u, v, depth) and their UVs, in the order TL, BL, BR, TR as seen from outside.
  const faces: { normal: Vec3; corners: [number, number, number][]; uvs: Uv[] }[] = [
    { normal: outward, corners: [[0, 0, front], [0, 1, front], [1, 1, front], [1, 0, front]], uvs: [[0, 0], [0, 1], [1, 1], [1, 0]] },
    { normal: inward, corners: [[1, 0, back], [1, 1, back], [0, 1, back], [0, 0, back]], uvs: [[1, 0], [1, 1], [0, 1], [0, 0]] },
    { normal: [1, 0, 0], corners: [[1, 0, front], [1, 1, front], [1, 1, back], [1, 0, back]], uvs: [[1 - e, 0], [1 - e, 1], [1, 1], [1, 0]] },
    { normal: [-1, 0, 0], corners: [[0, 0, back], [0, 1, back], [0, 1, front], [0, 0, front]], uvs: [[0, 0], [0, 1], [e, 1], [e, 0]] },
    { normal: up, corners: [[0, 0, back], [0, 0, front], [1, 0, front], [1, 0, back]], uvs: [[0, 0], [0, e], [1, e], [1, 0]] },
    { normal: down, corners: [[0, 1, front], [0, 1, back], [1, 1, back], [1, 1, front]], uvs: [[0, 1 - e], [0, 1], [1, 1], [1, 1 - e]] }
  ]

  const positions = new Float32Array(24 * 3)
  const normals = new Float32Array(24 * 3)
  const uvs = new Float32Array(24 * 2)
  const indices = new Uint16Array(36)
  faces.forEach((face, f) => {
    face.corners.forEach(([u, v, depth], c) => {
      const i = f * 4 + c
      positions.set(at(u, v, depth), i * 3)
      normals.set(face.normal, i * 3)
      uvs.set(face.uvs[c]!, i * 2)
    })
    const b = f * 4
    indices.set([b, b + 1, b + 2, b, b + 2, b + 3], f * 6)
  })
  // Winding follows the corner order; flip any face whose triangle normal points against its stated normal.
  for (let f = 0; f < 6; f += 1) {
    const [a, b, c] = [indices[f * 6]!, indices[f * 6 + 1]!, indices[f * 6 + 2]!]
    const p = (k: number): Vec3 => [positions[k * 3]!, positions[k * 3 + 1]!, positions[k * 3 + 2]!]
    const [pa, pb, pc] = [p(a), p(b), p(c)]
    const ab = [pb[0] - pa[0], pb[1] - pa[1], pb[2] - pa[2]]
    const ac = [pc[0] - pa[0], pc[1] - pa[1], pc[2] - pa[2]]
    const n = [ab[1]! * ac[2]! - ab[2]! * ac[1]!, ab[2]! * ac[0]! - ab[0]! * ac[2]!, ab[0]! * ac[1]! - ab[1]! * ac[0]!]
    const want = faces[f]!.normal
    if (n[0]! * want[0] + n[1]! * want[1] + n[2]! * want[2] < 0) {
      const o = f * 6
      indices.set([indices[o]!, indices[o + 2]!, indices[o + 1]!, indices[o + 3]!, indices[o + 5]!, indices[o + 4]!], o)
    }
  }

  const min: Vec3 = [Infinity, Infinity, Infinity]
  const max: Vec3 = [-Infinity, -Infinity, -Infinity]
  for (let i = 0; i < 24; i += 1) {
    for (let k = 0; k < 3; k += 1) {
      const value = positions[i * 3 + k]!
      if (value < min[k]!) min[k] = value
      if (value > max[k]!) max[k] = value
    }
  }
  return { positions, normals, uvs, indices, bounds: { min, max } }
}

const TEXTURE_SIDE_AT_MOST = 1024
const TEXTURE_SIDE_AT_LEAST = 4

/** The power of two nearest `side`, kept within 4..1024. */
function powerOfTwoNear(side: number): number {
  const target = Math.min(TEXTURE_SIDE_AT_MOST, Math.max(TEXTURE_SIDE_AT_LEAST, side))
  const below = 2 ** Math.floor(Math.log2(target))
  const above = Math.min(TEXTURE_SIDE_AT_MOST, below * 2)
  return target - below <= above - target ? below : above
}

/**
 * Her picture resampled (bilinear) to power-of-two sides of at most 1024, the size the game's textures use.
 * Fully opaque: a painting or rug never shows through, so a DST1 texture is enough.
 */
export function fitTexture(image: RgbaImage): RgbaImage {
  const width = powerOfTwoNear(image.width)
  const height = powerOfTwoNear(image.height)
  const out = new Uint8Array(width * height * 4)
  const src = image.rgba
  const sample = (x: number, y: number, k: number): number => src[(y * image.width + x) * 4 + k]!
  for (let y = 0; y < height; y += 1) {
    const sy = Math.min(image.height - 1, Math.max(0, ((y + 0.5) * image.height) / height - 0.5))
    const y0 = Math.floor(sy)
    const y1 = Math.min(image.height - 1, y0 + 1)
    const fy = sy - y0
    for (let x = 0; x < width; x += 1) {
      const sx = Math.min(image.width - 1, Math.max(0, ((x + 0.5) * image.width) / width - 0.5))
      const x0 = Math.floor(sx)
      const x1 = Math.min(image.width - 1, x0 + 1)
      const fx = sx - x0
      const o = (y * width + x) * 4
      for (let k = 0; k < 3; k += 1) {
        const top = sample(x0, y0, k) * (1 - fx) + sample(x1, y0, k) * fx
        const bottom = sample(x0, y1, k) * (1 - fx) + sample(x1, y1, k) * fx
        out[o + k] = Math.round(top * (1 - fy) + bottom * fy)
      }
      out[o + 3] = 255
    }
  }
  return { width, height, rgba: out }
}

/** The average color of her picture, as the catalog swatch chip (0xAARRGGBB, fully opaque). */
export function averageArgb(image: RgbaImage): number {
  let r = 0
  let g = 0
  let b = 0
  const count = image.width * image.height
  for (let i = 0; i < count; i += 1) {
    r += image.rgba[i * 4]!
    g += image.rgba[i * 4 + 1]!
    b += image.rgba[i * 4 + 2]!
  }
  const n = Math.max(1, count)
  return ((0xff << 24) | (Math.round(r / n) << 16) | (Math.round(g / n) << 8) | Math.round(b / n)) >>> 0
}

/** Everything compileObjectPackage needs for one picture creation. LOD1 and LOD2 reuse the 12-triangle box. */
export function pictureCompileInput(options: {
  projectId: string
  title: string
  archetype: PictureArchetype
  aspect: { width: number; height: number }
  texture: RgbaImage
  donor: DonorProfile
}): CompileObjectInput {
  const t = PICTURE_TEMPLATES[options.archetype]
  const { bounds: _bounds, ...geom } = buildPictureGeometry(options.archetype, options.aspect)
  const name = options.archetype === 'wall-painting' ? 'painting' : 'rug'
  return {
    projectId: options.projectId,
    title: options.title,
    description: t.description,
    price: t.price,
    lods: [
      { lod: 0, name: `${name}_lod0`, ...geom },
      { lod: 1, name: `${name}_lod1`, ...geom },
      { lod: 2, name: `${name}_lod2`, ...geom }
    ],
    swatches: [{ name: 'original', colorArgb: averageArgb(options.texture), diffuse: options.texture, diffuseFormat: 'DST1', sortPriority: 0 }],
    donor: options.donor
  }
}

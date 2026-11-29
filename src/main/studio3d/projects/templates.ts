// Picture mode (PR 3D-4): her picture on a wall painting or a rug. The mesh is a thin box built here in TS, the
// texture is her picture fitted to a power-of-two size, and the donor profile says which base-game object the
// catalog entry borrows its rig, slots, footprint and tuning from.
//
// Donors: the format versions below are the ones measured on game 1.129.39.1030 from the K1 decor donor
// (COBJ 0x18, common block 9, aural properties 2, MLOD 0x205, IBUF 2, MATD 0x103 MTRL). The keys, tuning,
// shader and placement fields of a wall painting and a rug are not measured yet, so both profiles stay
// placeholders: compileObjectPackage refuses a placeholder, and nothing built from one ever reaches Mods.
// When Tyler's measured file lands, each block is replaced by its measured profile (isPlaceholder false).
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

/** The format fields measured on 1.129.39.1030 (k1-donor-profile.json). Keys and tuning are not in here. */
const MEASURED_FORMAT_1129 = {
  gameVersion: '1.129.39.1030',
  cobj: { version: 0x18, commonBlockVersion: 9, auralMaterialsVersion: 1, auralPropertiesVersion: 2 },
  rcol: {
    rcolVersion: 3,
    modlVersion: 0x300,
    mlodVersion: 0x205,
    vrtfVersion: 2,
    vbufVersion: 0x101,
    ibufVersion: 2,
    ibufFlags: 1,
    matdVersion: 0x103,
    matdTag: 'MTRL' as const
  }
} as const

function placeholderDonor(id: string, envelope: { min: Vec3; max: Vec3 }): DonorProfile {
  const base = K1_DECOR_DONOR_PROFILE
  return {
    ...base,
    id,
    gameVersion: MEASURED_FORMAT_1129.gameVersion,
    isPlaceholder: true,
    cobj: { ...base.cobj, ...MEASURED_FORMAT_1129.cobj },
    rcol: { ...base.rcol, ...MEASURED_FORMAT_1129.rcol },
    envelope
  }
}

export interface PictureTemplate {
  archetype: PictureArchetype
  /** The longest side of the picture, in metres. The other side follows her picture's shape. */
  longSideM: number
  /** How thick the box is: the painting's depth off the wall, or the rug's height off the floor. */
  thicknessM: number
  /** Painting: the height of the picture's centre above the floor. Rug: 0 (it lies on the floor). */
  centreHeightM: number
  price: number
  description: string
  donor: DonorProfile
}

// Sizes and placement are first guesses until the live checklist (plan §3.2 layer 5) confirms them in game.
export const PICTURE_TEMPLATES: Readonly<Record<PictureArchetype, PictureTemplate>> = {
  'wall-painting': {
    archetype: 'wall-painting',
    longSideM: 0.8,
    thicknessM: 0.03,
    centreHeightM: 1.45,
    price: 120,
    description: 'A wall painting made from your own picture with Sims Helper.',
    donor: placeholderDonor('wall-painting-placeholder-1.129', { min: [-0.6, 0.5, 0], max: [0.6, 2.4, 0.1] })
  },
  rug: {
    archetype: 'rug',
    longSideM: 2.0,
    thicknessM: 0.01,
    centreHeightM: 0,
    price: 150,
    description: 'A rug made from your own picture with Sims Helper.',
    donor: placeholderDonor('rug-placeholder-1.129', { min: [-1.5, 0, -1.5], max: [1.5, 0.05, 1.5] })
  }
}

/** The donor each archetype installs with. Tests pass their own measured-looking profile. */
export type DonorFor = (archetype: PictureArchetype) => DonorProfile

export const shippedDonorFor: DonorFor = (archetype) => PICTURE_TEMPLATES[archetype].donor

/** True when this archetype can go into her game: its donor was measured on a real base-game object. */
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

// The Modular builder's kit (PR 3D-13): clean parametric shapes, one flat color per part, built in plain TypeScript.
// No AI, no download and no GPU, so it works on every PC. The renderer builds the live preview from it and main
// builds the very same mesh again from her parts to check and compile it, so this file stays free of the DOM, React,
// three and the '@/' alias. Y-up metres, standing on y = 0, +Z is the front.
//
// Every shape is sized inside the measured donor envelope of its kind, with the seat or table top at the donor's
// height whatever size she picks; src/main/studio3d/modular/kit.test.ts checks every kind, style and size against the
// compiler's own fit rules.
import type { Studio3dArchetype, Studio3dModularPart, Vec3 } from '../../../shared/model.ts'

export const MODULAR_KIT_ID = 'sims-helper-kit-1'

export type ModularArchetype = Exclude<Studio3dArchetype, 'wall-painting' | 'rug'>

export const MODULAR_ARCHETYPES: readonly ModularArchetype[] = [
  'table-plant',
  'floor-plant',
  'tabletop-decor',
  'lamp',
  'side-table',
  'dining-chair',
  'armchair'
]

export function isModularArchetype(value: unknown): value is ModularArchetype {
  return typeof value === 'string' && (MODULAR_ARCHETYPES as readonly string[]).includes(value)
}

/** Small, Medium, Large. Furniture keeps its seat or top height; only its width and depth change. */
export const MODULAR_SIZES = [0.9, 0.95, 1] as const
export type ModularSize = (typeof MODULAR_SIZES)[number]

export interface ModularMaterial {
  id: string
  name: string
  hex: string // '#rrggbb'
}

/** Cozy colors, one texture cell each (a 4 x 4 grid). */
export const MODULAR_MATERIALS: readonly ModularMaterial[] = [
  { id: 'oak', name: 'Oak', hex: '#c49a6c' },
  { id: 'walnut', name: 'Walnut', hex: '#6b4a32' },
  { id: 'cream', name: 'Cream', hex: '#f1e6d2' },
  { id: 'linen', name: 'Linen', hex: '#d9cbb3' },
  { id: 'sage', name: 'Sage', hex: '#9caf88' },
  { id: 'leaf', name: 'Leaf green', hex: '#4f7a3a' },
  { id: 'terracotta', name: 'Terracotta', hex: '#c2673f' },
  { id: 'blush', name: 'Blush', hex: '#e6b7b0' },
  { id: 'mustard', name: 'Mustard', hex: '#d1a33c' },
  { id: 'sky', name: 'Sky blue', hex: '#9cc3de' },
  { id: 'navy', name: 'Navy', hex: '#2f4565' },
  { id: 'charcoal', name: 'Charcoal', hex: '#3b3b3f' },
  { id: 'white', name: 'White', hex: '#f7f7f5' },
  { id: 'brass', name: 'Brass', hex: '#b8913d' },
  { id: 'lilac', name: 'Lilac', hex: '#b9a7d1' },
  { id: 'rose', name: 'Rose', hex: '#b5536a' }
]

export function modularMaterial(id: string): ModularMaterial | null {
  return MODULAR_MATERIALS.find((m) => m.id === id) ?? null
}

export interface ModularStyle {
  id: string
  name: string
}

export interface ModularSlot {
  id: string
  name: string // what she reads above the choices, e.g. 'Shade'
  styles: readonly ModularStyle[]
  defaultStyle: string
  defaultMaterial: string
}

export interface ModularKind {
  archetype: ModularArchetype
  name: string
  slots: readonly ModularSlot[]
}

const slot = (id: string, name: string, styles: [string, string][], defaultMaterial: string): ModularSlot => ({
  id,
  name,
  styles: styles.map(([sid, sname]) => ({ id: sid, name: sname })),
  defaultStyle: styles[0]![0],
  defaultMaterial
})

const POTS: [string, string][] = [
  ['straight', 'Straight'],
  ['tapered', 'Tapered'],
  ['bowl', 'Bowl']
]

export const MODULAR_KINDS: Readonly<Record<ModularArchetype, ModularKind>> = {
  'table-plant': {
    archetype: 'table-plant',
    name: 'Table plant',
    slots: [
      slot('pot', 'Pot', POTS, 'terracotta'),
      slot(
        'plant',
        'Plant',
        [
          ['bush', 'Round bush'],
          ['leaves', 'Tall leaves'],
          ['succulent', 'Succulent']
        ],
        'leaf'
      )
    ]
  },
  'floor-plant': {
    archetype: 'floor-plant',
    name: 'Floor plant',
    slots: [
      slot('pot', 'Pot', POTS, 'cream'),
      slot(
        'plant',
        'Plant',
        [
          ['bush', 'Big bush'],
          ['leaves', 'Tall leaves'],
          ['tree', 'Little tree']
        ],
        'leaf'
      )
    ]
  },
  'tabletop-decor': {
    archetype: 'tabletop-decor',
    name: 'Vase',
    slots: [
      slot(
        'vase',
        'Vase',
        [
          ['straight', 'Straight'],
          ['bulb', 'Round'],
          ['bottle', 'Bottle']
        ],
        'sky'
      ),
      slot(
        'extra',
        'In the vase',
        [
          ['none', 'Nothing'],
          ['flowers', 'Flowers'],
          ['branch', 'A branch']
        ],
        'blush'
      )
    ]
  },
  lamp: {
    archetype: 'lamp',
    name: 'Table lamp',
    slots: [
      slot(
        'base',
        'Base',
        [
          ['round', 'Round'],
          ['square', 'Square'],
          ['cone', 'Cone']
        ],
        'brass'
      ),
      slot(
        'stem',
        'Stem',
        [
          ['slim', 'Slim'],
          ['chunky', 'Chunky']
        ],
        'brass'
      ),
      slot(
        'shade',
        'Shade',
        [
          ['drum', 'Drum'],
          ['empire', 'Classic'],
          ['dome', 'Dome']
        ],
        'cream'
      )
    ]
  },
  'side-table': {
    archetype: 'side-table',
    name: 'Side table',
    slots: [
      slot(
        'top',
        'Top',
        [
          ['round', 'Round'],
          ['square', 'Square']
        ],
        'oak'
      ),
      slot(
        'legs',
        'Legs',
        [
          ['four', 'Four legs'],
          ['pedestal', 'One stand']
        ],
        'oak'
      ),
      slot(
        'shelf',
        'Shelf',
        [
          ['none', 'No shelf'],
          ['low', 'Low shelf']
        ],
        'oak'
      )
    ]
  },
  'dining-chair': {
    archetype: 'dining-chair',
    name: 'Dining chair',
    slots: [
      slot(
        'seat',
        'Seat',
        [
          ['square', 'Square'],
          ['round', 'Round']
        ],
        'oak'
      ),
      slot(
        'legs',
        'Legs',
        [
          ['straight', 'Straight'],
          ['tapered', 'Tapered']
        ],
        'walnut'
      ),
      slot(
        'back',
        'Back',
        [
          ['solid', 'Solid'],
          ['slats', 'Slats'],
          ['low', 'Low']
        ],
        'oak'
      )
    ]
  },
  armchair: {
    archetype: 'armchair',
    name: 'Armchair',
    slots: [
      slot('seat', 'Seat', [['box', 'Cushioned']], 'sage'),
      slot(
        'arms',
        'Arms',
        [
          ['track', 'Straight'],
          ['padded', 'Padded'],
          ['none', 'No arms']
        ],
        'sage'
      ),
      slot(
        'back',
        'Back',
        [
          ['tall', 'Tall'],
          ['low', 'Low']
        ],
        'sage'
      ),
      slot(
        'legs',
        'Legs',
        [
          ['short', 'Little legs'],
          ['none', 'No legs']
        ],
        'walnut'
      )
    ]
  }
}

/** Her choices in the builder: one style and one color per slot, and a size. */
export interface ModularDesign {
  archetype: ModularArchetype
  size: ModularSize
  styles: Readonly<Record<string, string>>
  materials: Readonly<Record<string, string>>
}

export function defaultDesign(archetype: ModularArchetype): ModularDesign {
  const kind = MODULAR_KINDS[archetype]
  return {
    archetype,
    size: 1,
    styles: Object.fromEntries(kind.slots.map((s) => [s.id, s.defaultStyle])),
    materials: Object.fromEntries(kind.slots.map((s) => [s.id, s.defaultMaterial]))
  }
}

/** The parts the create request carries: one per slot, in slot order. The kit places every part itself. */
export function partsFromDesign(design: ModularDesign): Studio3dModularPart[] {
  return MODULAR_KINDS[design.archetype].slots.map((s) => ({
    partId: `${s.id}:${design.styles[s.id] ?? s.defaultStyle}`,
    position: [0, 0, 0],
    rotationDeg: 0,
    scale: design.size,
    materialId: design.materials[s.id] ?? s.defaultMaterial
  }))
}

/**
 * Reads parts back into a design, or null when they are not exactly what this kit makes: an unknown kit, kind,
 * slot, style, size or color, a slot missing, doubled or out of order, or a part moved or turned.
 */
export function designFromParts(archetype: unknown, kitId: unknown, parts: unknown): ModularDesign | null {
  if (!isModularArchetype(archetype) || kitId !== MODULAR_KIT_ID || !Array.isArray(parts)) return null
  const kind = MODULAR_KINDS[archetype]
  if (parts.length !== kind.slots.length) return null
  const styles: Record<string, string> = {}
  const materials: Record<string, string> = {}
  let size: ModularSize | null = null
  for (let i = 0; i < kind.slots.length; i += 1) {
    const s = kind.slots[i]!
    const part: unknown = parts[i]
    if (typeof part !== 'object' || part === null || Array.isArray(part)) return null
    const p = part as Record<string, unknown>
    if (typeof p.partId !== 'string' || !p.partId.startsWith(`${s.id}:`)) return null
    const style = p.partId.slice(s.id.length + 1)
    if (!s.styles.some((st) => st.id === style)) return null
    const position = p.position
    if (!Array.isArray(position) || position.length !== 3 || !position.every((v) => v === 0)) return null
    if (p.rotationDeg !== 0) return null
    const scale = MODULAR_SIZES.find((v) => v === p.scale)
    if (scale === undefined || (size !== null && size !== scale)) return null
    size = scale
    if (typeof p.materialId !== 'string' || modularMaterial(p.materialId) === null) return null
    styles[s.id] = style
    materials[s.id] = p.materialId
  }
  return size === null ? null : { archetype, size, styles, materials }
}

// ── Geometry

export interface ModularMesh {
  positions: Float32Array
  normals: Float32Array
  uvs: Float32Array
  indices: Uint32Array
  bounds: { min: Vec3; max: Vec3 }
}

export interface ModularTexture {
  width: number
  height: number
  rgba: Uint8Array
}

const GRID = 4
const CELL = 16
const SEGMENTS = [24, 12, 8] as const
const RINGS = [10, 6, 4] as const

class MeshBuilder {
  p: number[] = []
  n: number[] = []
  uv: number[] = []
  i: number[] = []
  readonly segments: number
  readonly rings: number
  constructor(segments: number, rings: number) {
    this.segments = segments
    this.rings = rings
  }

  private vertex(pos: Vec3, normal: Vec3, uv: readonly [number, number]): number {
    this.p.push(pos[0], pos[1], pos[2])
    this.n.push(normal[0], normal[1], normal[2])
    this.uv.push(uv[0], uv[1])
    return this.p.length / 3 - 1
  }

  /** One flat triangle, wound so its face points along `normal`. */
  tri(a: Vec3, b: Vec3, c: Vec3, normal: Vec3, uv: readonly [number, number]): void {
    const cross = crossOf(sub(b, a), sub(c, a))
    if (Math.hypot(...cross) < 1e-12) return
    const [x, y, z] = dot(cross, normal) >= 0 ? [a, b, c] : [a, c, b]
    this.i.push(this.vertex(x, normal, uv), this.vertex(y, normal, uv), this.vertex(z, normal, uv))
  }

  box(min: Vec3, max: Vec3, uv: readonly [number, number]): void {
    const [x0, y0, z0] = min
    const [x1, y1, z1] = max
    const quad = (a: Vec3, b: Vec3, c: Vec3, d: Vec3, normal: Vec3): void => {
      this.tri(a, b, c, normal, uv)
      this.tri(a, c, d, normal, uv)
    }
    quad([x0, y1, z0], [x1, y1, z0], [x1, y1, z1], [x0, y1, z1], [0, 1, 0])
    quad([x0, y0, z0], [x1, y0, z0], [x1, y0, z1], [x0, y0, z1], [0, -1, 0])
    quad([x0, y0, z1], [x1, y0, z1], [x1, y1, z1], [x0, y1, z1], [0, 0, 1])
    quad([x0, y0, z0], [x1, y0, z0], [x1, y1, z0], [x0, y1, z0], [0, 0, -1])
    quad([x1, y0, z0], [x1, y1, z0], [x1, y1, z1], [x1, y0, z1], [1, 0, 0])
    quad([x0, y0, z0], [x0, y1, z0], [x0, y1, z1], [x0, y0, z1], [-1, 0, 0])
  }

  /**
   * Turns a profile of [radius, height] points (bottom to top) around the up axis at (cx, cz). Closes the bottom
   * and the top with flat caps where the profile does not already end on the axis.
   */
  lathe(profile: readonly (readonly [number, number])[], uv: readonly [number, number], cx = 0, cz = 0): void {
    const seg = this.segments
    const at = (r: number, y: number, k: number): Vec3 => {
      const a = (2 * Math.PI * k) / seg
      return [cx + r * Math.sin(a), y, cz + r * Math.cos(a)]
    }
    for (let j = 0; j + 1 < profile.length; j += 1) {
      const [r0, y0] = profile[j]!
      const [r1, y1] = profile[j + 1]!
      const len = Math.hypot(y1 - y0, r1 - r0)
      if (len < 1e-9) continue
      const nr = (y1 - y0) / len
      const ny = -(r1 - r0) / len
      for (let k = 0; k < seg; k += 1) {
        const mid = (2 * Math.PI * (k + 0.5)) / seg
        const normal: Vec3 = [nr * Math.sin(mid), ny, nr * Math.cos(mid)]
        const a = at(r0, y0, k)
        const b = at(r0, y0, k + 1)
        const c = at(r1, y1, k + 1)
        const d = at(r1, y1, k)
        this.tri(a, b, c, normal, uv)
        this.tri(a, c, d, normal, uv)
      }
    }
    const [rb, yb] = profile[0]!
    const [rt, yt] = profile[profile.length - 1]!
    for (let k = 0; k < seg; k += 1) {
      if (rb > 1e-9) this.tri([cx, yb, cz], at(rb, yb, k + 1), at(rb, yb, k), [0, -1, 0], uv)
      if (rt > 1e-9) this.tri([cx, yt, cz], at(rt, yt, k), at(rt, yt, k + 1), [0, 1, 0], uv)
    }
  }

  cylinder(r: number, y0: number, y1: number, uv: readonly [number, number], cx = 0, cz = 0): void {
    this.lathe(
      [
        [r, y0],
        [r, y1]
      ],
      uv,
      cx,
      cz
    )
  }

  /** A ball (or an egg when ry differs from r) centred at (cx, cy, cz). */
  sphere(r: number, cy: number, uv: readonly [number, number], cx = 0, cz = 0, ry = r): void {
    const profile: [number, number][] = []
    for (let j = 0; j <= this.rings; j += 1) {
      const t = -Math.PI / 2 + (Math.PI * j) / this.rings
      profile.push([j === 0 || j === this.rings ? 0 : r * Math.cos(t), cy + ry * Math.sin(t)])
    }
    this.lathe(profile, uv, cx, cz)
  }

  cone(r: number, y0: number, y1: number, uv: readonly [number, number], cx = 0, cz = 0): void {
    this.lathe(
      [
        [r, y0],
        [0, y1]
      ],
      uv,
      cx,
      cz
    )
  }

  finish(): ModularMesh {
    const positions = Float32Array.from(this.p)
    const min: Vec3 = [Infinity, Infinity, Infinity]
    const max: Vec3 = [-Infinity, -Infinity, -Infinity]
    for (let v = 0; v < positions.length; v += 3) {
      for (let axis = 0; axis < 3; axis += 1) {
        const value = positions[v + axis]!
        if (value < min[axis]!) min[axis] = value
        if (value > max[axis]!) max[axis] = value
      }
    }
    return {
      positions,
      normals: Float32Array.from(this.n),
      uvs: Float32Array.from(this.uv),
      indices: Uint32Array.from(this.i),
      bounds: { min, max }
    }
  }
}

function sub(a: Vec3, b: Vec3): Vec3 {
  return [a[0] - b[0], a[1] - b[1], a[2] - b[2]]
}
function crossOf(a: Vec3, b: Vec3): Vec3 {
  return [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]]
}
function dot(a: Vec3, b: Vec3): number {
  return a[0] * b[0] + a[1] * b[1] + a[2] * b[2]
}

/** The texture cell centre for a color, top-left origin. */
export function materialUv(materialId: string): [number, number] {
  const index = Math.max(
    0,
    MODULAR_MATERIALS.findIndex((m) => m.id === materialId)
  )
  return [((index % GRID) + 0.5) / GRID, (Math.floor(index / GRID) + 0.5) / GRID]
}

/** The 64 x 64 palette texture every kit mesh samples: one flat 16 px cell per color. */
export function modularTexture(): ModularTexture {
  const size = GRID * CELL
  const rgba = new Uint8Array(size * size * 4)
  MODULAR_MATERIALS.forEach((m, index) => {
    const r = parseInt(m.hex.slice(1, 3), 16)
    const g = parseInt(m.hex.slice(3, 5), 16)
    const b = parseInt(m.hex.slice(5, 7), 16)
    const x0 = (index % GRID) * CELL
    const y0 = Math.floor(index / GRID) * CELL
    for (let y = y0; y < y0 + CELL; y += 1) {
      for (let x = x0; x < x0 + CELL; x += 1) {
        const o = (y * size + x) * 4
        rgba[o] = r
        rgba[o + 1] = g
        rgba[o + 2] = b
        rgba[o + 3] = 255
      }
    }
  })
  return { width: size, height: size, rgba }
}

type Uv = readonly [number, number]
type Build = (m: MeshBuilder, style: string, s: number, uv: Uv, styles: Readonly<Record<string, string>>) => void

function pot(m: MeshBuilder, style: string, k: number, uv: Uv): void {
  // k scales a 0.13 m table pot up to a floor pot.
  if (style === 'tapered')
    m.lathe(
      [
        [0.06 * k, 0],
        [0.09 * k, 0.13 * k]
      ],
      uv
    )
  else if (style === 'bowl')
    m.lathe(
      [
        [0.05 * k, 0],
        [0.09 * k, 0.07 * k],
        [0.095 * k, 0.13 * k]
      ],
      uv
    )
  else m.cylinder(0.08 * k, 0, 0.13 * k, uv)
}

const VASE_TOP: Readonly<Record<string, number>> = {
  straight: 0.22,
  bulb: 0.25,
  bottle: 0.27
}

/** Each slot's shapes, built at size `s` (1 = Large). */
const BUILDERS: Readonly<Record<ModularArchetype, Readonly<Record<string, Build>>>> = {
  'table-plant': {
    pot: (m, style, s, uv) => pot(m, style, s, uv),
    plant: (m, style, s, uv) => {
      if (style === 'leaves') {
        for (const [x, z] of [
          [0, 0],
          [0.045, 0.02],
          [-0.045, 0.02],
          [0.02, -0.045],
          [-0.02, -0.045]
        ] as const) {
          m.cone(0.025 * s, 0.12 * s, 0.42 * s, uv, x * s, z * s)
        }
      } else if (style === 'succulent') {
        m.lathe(
          [
            [0.1 * s, 0.13 * s],
            [0.11 * s, 0.16 * s],
            [0.07 * s, 0.2 * s],
            [0, 0.23 * s]
          ],
          uv
        )
      } else {
        m.sphere(0.12 * s, 0.25 * s, uv)
      }
    }
  },
  'floor-plant': {
    pot: (m, style, s, uv) => pot(m, style, 2.6 * s, uv),
    plant: (m, style, s, uv) => {
      if (style === 'leaves') {
        for (const [x, z] of [
          [0, 0],
          [0.11, 0.04],
          [-0.11, 0.04],
          [0.04, -0.11],
          [-0.04, -0.11]
        ] as const) {
          m.cone(0.05 * s, 0.32 * s, 1.25 * s, uv, x * s, z * s)
        }
      } else if (style === 'tree') {
        m.cylinder(0.03 * s, 0.33 * s, 0.86 * s, uv)
        m.sphere(0.24 * s, 1.05 * s, uv)
      } else {
        m.sphere(0.3 * s, 0.72 * s, uv)
        m.sphere(0.22 * s, 1.0 * s, uv)
      }
    }
  },
  'tabletop-decor': {
    vase: (m, style, s, uv) => {
      if (style === 'bulb')
        m.lathe(
          [
            [0.05 * s, 0],
            [0.1 * s, 0.08 * s],
            [0.08 * s, 0.17 * s],
            [0.04 * s, 0.22 * s],
            [0.05 * s, 0.25 * s]
          ],
          uv
        )
      else if (style === 'bottle')
        m.lathe(
          [
            [0.06 * s, 0],
            [0.065 * s, 0.15 * s],
            [0.02 * s, 0.22 * s],
            [0.02 * s, 0.27 * s]
          ],
          uv
        )
      else m.cylinder(0.07 * s, 0, 0.22 * s, uv)
    },
    extra: (m, style, s, uv, styles) => {
      const top = (VASE_TOP[styles.vase ?? 'straight'] ?? 0.22) * s
      if (style === 'flowers') {
        for (const [x, z, h] of [
          [0, 0, 0.11],
          [0.045, 0.015, 0.08],
          [-0.04, -0.02, 0.09]
        ] as const) {
          m.cylinder(0.005 * s, top - 0.03 * s, top + h * s, uv, x * s, z * s)
          m.sphere(0.035 * s, top + h * s, uv, x * s, z * s)
        }
      } else if (style === 'branch') {
        m.cone(0.01 * s, top - 0.03 * s, top + 0.14 * s, uv)
        m.sphere(0.02 * s, top + 0.08 * s, uv, 0.03 * s, 0, 0.035 * s)
      }
    }
  },
  lamp: {
    base: (m, style, s, uv) => {
      if (style === 'square') m.box([-0.08 * s, 0, -0.08 * s], [0.08 * s, 0.035 * s, 0.08 * s], uv)
      else if (style === 'cone')
        m.lathe(
          [
            [0.1 * s, 0],
            [0.06 * s, 0.06 * s]
          ],
          uv
        )
      else m.cylinder(0.09 * s, 0, 0.035 * s, uv)
    },
    stem: (m, style, s, uv) => {
      if (style === 'chunky')
        m.lathe(
          [
            [0.04 * s, 0.035 * s],
            [0.065 * s, 0.15 * s],
            [0.05 * s, 0.3 * s],
            [0.025 * s, 0.44 * s]
          ],
          uv
        )
      else m.cylinder(0.012 * s, 0.035 * s, 0.44 * s, uv)
    },
    shade: (m, style, s, uv) => {
      if (style === 'empire')
        m.lathe(
          [
            [0.19 * s, 0.4 * s],
            [0.11 * s, 0.64 * s]
          ],
          uv
        )
      else if (style === 'dome')
        m.lathe(
          [
            [0.19 * s, 0.4 * s],
            [0.18 * s, 0.48 * s],
            [0.14 * s, 0.57 * s],
            [0.07 * s, 0.64 * s],
            [0, 0.66 * s]
          ],
          uv
        )
      else m.cylinder(0.15 * s, 0.4 * s, 0.64 * s, uv)
    }
  },
  // The donor's top is at 0.741 m and its slot sits on the top's centre; the front of the knee room (x within
  // ±0.2 m, z from 0.12 m, y 0.15 to 0.6 m) stays empty.
  'side-table': {
    top: (m, style, s, uv) => {
      if (style === 'square') m.box([-0.32 * s, 0.711, -0.3 * s], [0.32 * s, 0.741, 0.3 * s], uv)
      else m.cylinder(0.3 * s, 0.711, 0.741, uv)
    },
    legs: (m, style, s, uv, styles) => {
      if (style === 'pedestal') {
        m.lathe(
          [
            [0.17, 0],
            [0.15, 0.04],
            [0.05, 0.06]
          ],
          uv
        )
        m.cylinder(0.045, 0.06, 0.711, uv)
        return
      }
      for (const [x, z] of sideTableLegs(styles.top ?? 'round', s)) m.box([x - 0.0175, 0, z - 0.0175], [x + 0.0175, 0.711, z + 0.0175], uv)
    },
    shelf: (m, style, s, uv, styles) => {
      if (style !== 'low') return
      if (styles.legs === 'pedestal') {
        m.cylinder(0.2, 0.1, 0.13, uv)
        return
      }
      const [x, z] = sideTableLegs(styles.top ?? 'round', s)[0]!
      m.box([-Math.abs(x), 0.1, -Math.abs(z)], [Math.abs(x), 0.13, Math.abs(z)], uv)
    }
  },
  // Seat top at the donor's 0.481 m; the back stays behind z = -0.06 m, out of the space a Sim sits in.
  'dining-chair': {
    seat: (m, style, s, uv) => {
      if (style === 'round') m.cylinder(0.22 * s, 0.441, 0.481, uv)
      else m.box([-0.21 * s, 0.441, -0.21 * s], [0.21 * s, 0.481, 0.21 * s], uv)
    },
    legs: (m, style, s, uv) => {
      for (const x of [-0.17 * s, 0.17 * s]) {
        for (const z of [-0.16 * s, 0.16 * s]) {
          if (style === 'tapered')
            m.lathe(
              [
                [0.016, 0],
                [0.024, 0.441]
              ],
              uv,
              x,
              z
            )
          else m.box([x - 0.0175, 0, z - 0.0175], [x + 0.0175, 0.441, z + 0.0175], uv)
        }
      }
    },
    back: (m, style, s, uv) => {
      const z0 = -0.21 * s - 0.03
      const z1 = -0.21 * s
      const w = 0.2 * s
      if (style === 'slats') {
        m.box([-w, 0.85, z0], [w, 0.95, z1], uv)
        for (const x of [-w + 0.02, -0.1 * s, 0, 0.1 * s, w - 0.02]) m.box([x - 0.02, 0.481, z0 + 0.005], [x + 0.02, 0.85, z1 - 0.005], uv)
      } else {
        m.box([-w, 0.481, z0], [w, style === 'low' ? 0.75 : 0.95, z1], uv)
      }
    }
  },
  // Seat top at the donor's 0.425 m; arms and back stay outside the space a Sim sits in (x within ±0.18 m, from
  // z = -0.06 m forward, above 0.475 m), and the arm tops sit above the seat band so the seat is the one flat place.
  armchair: {
    seat: (m, _style, s, uv, styles) => m.box([-0.3 * s, armchairFloor(styles), -0.3], [0.3 * s, 0.425, 0.3], uv),
    arms: (m, style, s, uv, styles) => {
      if (style === 'none') return
      const y0 = armchairFloor(styles)
      for (const side of [-1, 1]) {
        const inner = 0.3 * s
        const outer = 0.42 * s
        const lo = Math.min(side * inner, side * outer)
        const hi = Math.max(side * inner, side * outer)
        if (style === 'padded') {
          m.box([lo + 0.01 * side, y0, -0.3], [hi - 0.01 * side, 0.5, 0.28], uv)
          m.box([lo, 0.5, -0.3], [hi, 0.62, 0.3], uv)
        } else {
          m.box([lo, y0, -0.3], [hi, 0.62, 0.3], uv)
        }
      }
    },
    back: (m, style, s, uv, styles) => m.box([-0.42 * s, armchairFloor(styles), -0.44], [0.42 * s, style === 'low' ? 0.8 : 1.0, -0.3], uv),
    legs: (m, style, s, uv) => {
      if (style === 'none') return
      for (const x of [-0.36 * s, 0.36 * s]) for (const z of [-0.38, 0.27]) m.cylinder(0.025, 0, 0.12, uv, x, z)
    }
  }
}

function sideTableLegs(top: string, s: number): [number, number][] {
  // Round: legs stay under the top's edge and outside the knee room's width at every size.
  const [x, z] = top === 'square' ? [0.32 * s - 0.04, 0.3 * s - 0.04] : [0.22, 0.1]
  return [
    [x, z],
    [-x, z],
    [x, -z],
    [-x, -z]
  ]
}

function armchairFloor(styles: Readonly<Record<string, string>>): number {
  return styles.legs === 'none' ? 0 : 0.12
}

/** Builds one LOD of her design: 0 is the detailed one, 2 the lightest. */
export function buildModularMesh(design: ModularDesign, lod: 0 | 1 | 2 = 0): ModularMesh {
  const m = new MeshBuilder(SEGMENTS[lod], RINGS[lod])
  const kind = MODULAR_KINDS[design.archetype]
  const builders = BUILDERS[design.archetype]
  for (const s of kind.slots) {
    const style = design.styles[s.id] ?? s.defaultStyle
    builders[s.id]!(m, style, design.size, materialUv(design.materials[s.id] ?? s.defaultMaterial), design.styles)
  }
  return m.finish()
}

/** The color of the part she sees most, for her creation's color chip. */
export function mainMaterialHex(design: ModularDesign): string {
  const first = MODULAR_KINDS[design.archetype].slots[design.archetype === 'lamp' ? 2 : 0]!
  return modularMaterial(design.materials[first.id] ?? first.defaultMaterial)?.hex ?? '#808080'
}

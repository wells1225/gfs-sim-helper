// Makes every 3D object of a Theme Pack from its planned spec, with nothing but this app: the Modular builder's kit
// for the seven furniture and decor kinds, and Picture mode's thin box for wall paintings and rugs, each on its
// measured 1.128 donor. No paid call, no Blender and no download. The spec's title and prompt only pick from the
// kit's fixed styles and colors, so the same spec always makes the same object, and a retry makes it again exactly.
import { THEMEPACK_CAPS } from '../../../shared/themepack.ts'
import { checkModularFit, modularDonor, modularLods } from '../../studio3d/modular/templates.ts'
import { parseSwatchHex, tintTexture } from '../../studio3d/package/swatch.ts'
import type { MeshLodInput, RgbaImage, SwatchCompileInput } from '../../studio3d/package/types.ts'
import { averageArgb, buildPictureGeometry, shippedDonorFor, type PictureArchetype } from '../../studio3d/projects/templates.ts'
import {
  MODULAR_KINDS,
  defaultDesign,
  isModularArchetype,
  mainMaterialHex,
  modularMaterial,
  modularTexture,
  type ModularArchetype,
  type ModularDesign,
  type ModularSize
} from '../../../renderer/studio3d/builder/kit.ts'
import type { ThemePackObjectSource } from '../build.ts'
import type { ThemePackObjectSpec } from '../planner/types.ts'

/** Words in her pack's text that pick a kit color, checked in this order. */
const COLOR_WORDS: readonly (readonly [materialId: string, words: readonly string[]])[] = [
  ['walnut', ['walnut', 'dark wood', 'dark wooden', 'mahogany', 'espresso']],
  ['oak', ['oak', 'wood', 'wooden', 'pine', 'timber', 'maple', 'birch']],
  ['cream', ['cream', 'ivory', 'vanilla']],
  ['linen', ['linen', 'beige', 'tan', 'sand', 'wicker', 'rattan']],
  ['sage', ['sage', 'mint', 'olive']],
  ['leaf', ['green', 'leafy', 'emerald', 'forest']],
  ['terracotta', ['terracotta', 'clay', 'rust', 'orange', 'copper']],
  ['blush', ['blush', 'pink', 'peach']],
  ['mustard', ['mustard', 'yellow', 'sunny', 'gold', 'golden']],
  ['sky', ['sky', 'blue', 'baby blue', 'aqua', 'teal']],
  ['navy', ['navy', 'midnight', 'indigo']],
  ['charcoal', ['charcoal', 'black', 'grey', 'gray', 'iron', 'slate']],
  ['white', ['white', 'snow', 'porcelain']],
  ['brass', ['brass', 'bronze']],
  ['lilac', ['lilac', 'lavender', 'purple', 'violet']],
  ['rose', ['rose', 'red', 'crimson', 'berry', 'plaid', 'cherry']]
]

const SIZE_WORDS: readonly (readonly [ModularSize, readonly string[]])[] = [
  [0.9, ['small', 'tiny', 'mini', 'petite']],
  [0.95, ['medium']]
]

/** The other colors, in this order, after the original. Names are printable ASCII and unique. */
const SWATCH_PALETTE: readonly { name: string; hex: string }[] = [
  { name: 'Blush', hex: '#e6b7b0' },
  { name: 'Sage', hex: '#9caf88' },
  { name: 'Cream', hex: '#f1e6d2' },
  { name: 'Sky', hex: '#9cc3de' },
  { name: 'Lavender', hex: '#b9a7d1' },
  { name: 'Terracotta', hex: '#c2673f' },
  { name: 'Charcoal', hex: '#3b3b3f' },
  { name: 'Mustard', hex: '#d1a33c' },
  { name: 'Navy', hex: '#2f4565' }
]

const PICTURE_SIDE = 128
const PICTURE_ASPECT = { width: PICTURE_SIDE, height: PICTURE_SIDE }

const escapeWord = (word: string): string => word.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')

/** Where `word` first appears in `text` as a whole word, or -1. */
function wordAt(text: string, word: string): number {
  return new RegExp(`(?<![a-z])${escapeWord(word)}(?![a-z])`).exec(text)?.index ?? -1
}

/** Kit colors named in her text, in the order they first appear, each once. */
function colorsIn(text: string): string[] {
  const found: { id: string; at: number }[] = []
  for (const [id, words] of COLOR_WORDS) {
    const at = Math.min(...words.map((w) => wordAt(text, w)).filter((i) => i >= 0))
    if (Number.isFinite(at)) found.push({ id, at })
  }
  return found.sort((a, b) => a.at - b.at).map((f) => f.id)
}

/**
 * A design of this kind for her spec: each slot's style when its name or id is in her text, and her first color on the
 * main parts and her second on the rest. The plant's leaves stay green. Anything not named keeps the kit's default.
 */
export function themedDesign(archetype: ModularArchetype, spec: Pick<ThemePackObjectSpec, 'title' | 'prompt'>): ModularDesign {
  const text = `${spec.title} ${spec.prompt}`.toLowerCase()
  const kind = MODULAR_KINDS[archetype]
  const base = defaultDesign(archetype)
  const styles: Record<string, string> = { ...base.styles }
  const materials: Record<string, string> = { ...base.materials }

  for (const slot of kind.slots) {
    const named = slot.styles.find(
      (st) => st.id !== slot.defaultStyle && st.id !== 'none' && (wordAt(text, st.id) >= 0 || wordAt(text, st.name.toLowerCase()) >= 0)
    )
    if (named !== undefined) styles[slot.id] = named.id
  }

  const [main, accent] = colorsIn(text)
  const mainSlot = kind.slots[archetype === 'lamp' ? 2 : 0]!
  for (const slot of kind.slots) {
    if (slot.id === 'plant') continue
    const color = slot.defaultMaterial === mainSlot.defaultMaterial ? main : accent
    if (color !== undefined && modularMaterial(color) !== null) materials[slot.id] = color
  }

  const size: ModularSize = SIZE_WORDS.find(([, words]) => words.some((w) => wordAt(text, w) >= 0))?.[0] ?? 1
  return { archetype, size, styles, materials }
}

/** 1..THEMEPACK_CAPS.maxSwatchesPerObject. */
function swatchCount(spec: ThemePackObjectSpec): number {
  const n = Number.isFinite(spec.swatches) ? Math.trunc(spec.swatches) : 1
  return Math.min(THEMEPACK_CAPS.maxSwatchesPerObject, Math.max(1, n))
}

/** The original, then tints of its texture toward the palette's colors, skipping one too close to the original. */
function swatchesOf(count: number, original: SwatchCompileInput): SwatchCompileInput[] {
  const out: SwatchCompileInput[] = [{ ...original, sortPriority: 0 }]
  const chip = original.colorArgb & 0xffffff
  for (const color of SWATCH_PALETTE) {
    if (out.length >= count) break
    const argb = parseSwatchHex(color.hex)!
    if (closeColors(argb & 0xffffff, chip)) continue
    out.push({
      name: color.name,
      colorArgb: argb,
      diffuse: tintTexture(original.diffuse, color.hex),
      ...(original.diffuseFormat !== undefined ? { diffuseFormat: original.diffuseFormat } : {}),
      sortPriority: out.length
    })
  }
  // The palette always has more colors than the cap, so it never runs short; this keeps the count exact regardless.
  if (out.length !== count) throw new Error(`could not make ${count} colors`)
  return out
}

function closeColors(a: number, b: number): boolean {
  const d = (shift: number): number => Math.abs(((a >>> shift) & 0xff) - ((b >>> shift) & 0xff))
  return d(16) + d(8) + d(0) < 48
}

function modularSource(spec: ThemePackObjectSpec, archetype: ModularArchetype): ThemePackObjectSource {
  // Her themed design first; the kit's own default when hers ever fails the fit check.
  let design = themedDesign(archetype, spec)
  let lods = modularLods(design)
  if (!checkModularFit(archetype, lods).ok) {
    design = defaultDesign(archetype)
    lods = modularLods(design)
    const fit = checkModularFit(archetype, lods)
    if (!fit.ok) throw new Error(`the ${archetype} does not fit its donor: ${fit.detail}`)
  }
  const original: SwatchCompileInput = {
    name: 'Original',
    colorArgb: parseSwatchHex(mainMaterialHex(design)) ?? 0xff808080,
    diffuse: modularTexture()
  }
  return {
    id: spec.id,
    title: spec.title,
    description: spec.description,
    price: spec.price,
    lods,
    swatches: swatchesOf(swatchCount(spec), original),
    donor: modularDonor(archetype)
  }
}

type Rgb = readonly [number, number, number]

function rgbOf(materialId: string): Rgb {
  const hex = modularMaterial(materialId)?.hex ?? '#808080'
  return [parseInt(hex.slice(1, 3), 16), parseInt(hex.slice(3, 5), 16), parseInt(hex.slice(5, 7), 16)]
}

const mix = (a: Rgb, b: Rgb, t: number): Rgb => [0, 1, 2].map((k) => Math.round(a[k]! + (b[k]! - a[k]!) * t)) as unknown as Rgb

/**
 * A 128 x 128 opaque picture in her pack's colors. A painting: a soft sky over rolling hills, a sun, and a frame. A rug:
 * a border, a band inside it and a diamond in the middle.
 */
export function pictureTexture(archetype: PictureArchetype, spec: Pick<ThemePackObjectSpec, 'title' | 'prompt'>): RgbaImage {
  const named = colorsIn(`${spec.title} ${spec.prompt}`.toLowerCase())
  const defaults = archetype === 'wall-painting' ? ['sky', 'sage', 'mustard', 'walnut'] : ['terracotta', 'cream', 'navy', 'linen']
  const [c0, c1, c2, c3] = [...named, ...defaults.filter((d) => !named.includes(d))].slice(0, 4).map(rgbOf) as [Rgb, Rgb, Rgb, Rgb]
  const size = PICTURE_SIDE
  const rgba = new Uint8Array(size * size * 4)
  const white: Rgb = [255, 255, 255]
  for (let y = 0; y < size; y += 1) {
    for (let x = 0; x < size; x += 1) {
      let color: Rgb
      if (archetype === 'wall-painting') {
        const frame = x < 6 || y < 6 || x >= size - 6 || y >= size - 6
        const hill = 78 + 10 * Math.sin((x / size) * Math.PI * 2) + 6 * Math.sin((x / size) * Math.PI * 5 + 1)
        const sun = Math.hypot(x - 88, y - 36) < 14
        if (frame) color = c3
        else if (y > hill) color = mix(c1, [0, 0, 0], ((y - hill) / size) * 0.5)
        else if (sun) color = c2
        else color = mix(c0, white, 0.15 + (0.5 * y) / size)
      } else {
        const edge = Math.min(x, y, size - 1 - x, size - 1 - y)
        const diamond = Math.abs(x - size / 2 + 0.5) + Math.abs(y - size / 2 + 0.5) < 30
        if (edge < 10) color = c1
        else if (edge < 16) color = c2
        else if (diamond) color = (x + y) % 8 < 4 ? c2 : c3
        else color = (Math.floor(x / 8) + Math.floor(y / 8)) % 2 === 0 ? c0 : mix(c0, white, 0.12)
      }
      const o = (y * size + x) * 4
      rgba[o] = color[0]
      rgba[o + 1] = color[1]
      rgba[o + 2] = color[2]
      rgba[o + 3] = 255
    }
  }
  return { width: size, height: size, rgba }
}

function pictureSource(spec: ThemePackObjectSpec, archetype: PictureArchetype): ThemePackObjectSource {
  const { bounds: _bounds, ...geometry } = buildPictureGeometry(archetype, PICTURE_ASPECT)
  const name = archetype === 'wall-painting' ? 'painting' : 'rug'
  const lods: MeshLodInput[] = ([0, 1, 2] as const).map((lod) => ({ lod, name: `${name}_lod${lod}`, ...geometry }))
  const texture = pictureTexture(archetype, spec)
  const original: SwatchCompileInput = { name: 'Original', colorArgb: averageArgb(texture), diffuse: texture, diffuseFormat: 'DST1' }
  return {
    id: spec.id,
    title: spec.title,
    description: spec.description,
    price: spec.price,
    lods,
    swatches: swatchesOf(swatchCount(spec), original),
    donor: shippedDonorFor(archetype)
  }
}

/** Makes one planned object: its three LODs, its colors and its measured donor. Throws on a template it cannot make. */
export function generatePackObjectSource(spec: ThemePackObjectSpec): ThemePackObjectSource {
  const template: string = spec.template
  if (template === 'wall-painting' || template === 'rug') return pictureSource(spec, template)
  if (isModularArchetype(template)) return modularSource(spec, template)
  throw new Error(`no maker for the "${template}" template`)
}

/** Makes every planned object of a pack, in order. */
export function generatePackObjectSources(specs: readonly ThemePackObjectSpec[]): ThemePackObjectSource[] {
  return specs.map(generatePackObjectSource)
}

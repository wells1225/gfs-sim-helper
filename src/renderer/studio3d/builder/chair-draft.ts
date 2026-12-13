// Pure-TS helper that maps a Photo-to-3D chair prompt/title and optional sampled picture RGB
// to the closest available Modular builder materials so the user can explicitly choose
// "Build a usable chair" after a seat does-not-fit refusal.
import { TITLE_CHARS_AT_MOST } from '../words.ts'
import { defaultDesign, MODULAR_MATERIALS, type ModularDesign } from './kit.ts'

export type ChairArchetype = 'armchair' | 'dining-chair'

export interface SampledChairColors {
  body?: readonly [number, number, number] | null
  legs?: readonly [number, number, number] | null
}

export interface ChairDraft {
  requestId: number
  design: ModularDesign
  title: string
}

export interface ChairDraftInput {
  requestId: number
  archetype: ChairArchetype
  title: string
  hintText?: string
  sampledRgb?: SampledChairColors | null
}

type Rgb = readonly [number, number, number]

const MATERIAL_RGB: readonly { id: string; rgb: Rgb }[] = MODULAR_MATERIALS.map((m) => ({
  id: m.id,
  rgb: [parseInt(m.hex.slice(1, 3), 16), parseInt(m.hex.slice(3, 5), 16), parseInt(m.hex.slice(5, 7), 16)] as const
}))

/** Redmean perceptual RGB distance: accurate for fabric/wood/metal swatches with zero dependencies. */
function rgbDistance(a: Rgb, b: Rgb): number {
  const rMean = (a[0] + b[0]) * 0.5
  const dr = a[0] - b[0]
  const dg = a[1] - b[1]
  const db = a[2] - b[2]
  return Math.sqrt((2 + rMean / 256) * dr * dr + 4 * dg * dg + (2 + (255 - rMean) / 256) * db * db)
}

/** Closest modular material id to an RGB triple (0..255). */
export function nearestModularMaterial(rgb: Rgb): string {
  let best = MATERIAL_RGB[0]!.id
  let bestDist = Infinity
  for (const item of MATERIAL_RGB) {
    const dist = rgbDistance(rgb, item.rgb)
    if (dist < bestDist) {
      bestDist = dist
      best = item.id
    }
  }
  return best
}

// Ordered from most-specific multi-word phrases to single color/material words so e.g.
// "deep pink" / "rose pink" matches 'rose' before generic "pink" matches 'blush',
// and "dark wood" / "dark brown" matches 'walnut' before generic "wood".
const COLOR_PHRASES: readonly [RegExp, string][] = [
  [/\b(?:hot|deep|dark|bright)\s+(?:pink|rose)\b/i, 'rose'],
  [/\b(?:light|pale|soft|pastel|baby|dusty)\s+pink\b/i, 'blush'],
  [/\b(?:dark|espresso|espresso\s+brown|chocolate|mahogany|walnut)\s*(?:wood|wooden)?\b/i, 'walnut'],
  [/\b(?:light|natural|honey|golden|maple|pine|birch)\s+wood(?:en)?\b/i, 'oak'],
  [/\b(?:forest|dark|emerald|hunter|moss)\s+green\b/i, 'leaf'],
  [/\b(?:sage|mint|pastel|pale|light|olive|eucalyptus)\s*(?:green)?\b/i, 'sage'],
  [/\b(?:navy|dark|royal|cobalt|midnight|indigo|denim)\s*(?:blue)?\b/i, 'navy'],
  [/\b(?:sky|light|baby|powder|pastel|pale|aqua|turquoise)\s*(?:blue)?\b/i, 'sky'],
  [/\b(?:burnt\s+orange|rust|terracotta|copper|cognac|coral|clay|orange)\b/i, 'terracotta'],
  [/\b(?:off[\s-]?white|cream|ivory|eggshell|vanilla|pearl)\b/i, 'cream'],
  [/\b(?:linen|beige|oatmeal|taupe|sand|khaki|tan)\b/i, 'linen'],
  [/\b(?:brass|gold|golden|gilt|champagne|bronze)\b/i, 'brass'],
  [/\b(?:mustard|yellow|ochre|marigold|amber)\b/i, 'mustard'],
  [/\b(?:lilac|lavender|purple|violet|plum|mauve|periwinkle)\b/i, 'lilac'],
  [/\b(?:rose|magenta|fuchsia|berry|burgundy|wine|crimson|maroon|red)\b/i, 'rose'],
  [/\b(?:blush|pink|peach)\b/i, 'blush'],
  [/\b(?:oak|wood|wooden|timber)\b/i, 'oak'],
  [/\b(?:brown|chestnut)\b/i, 'walnut'],
  [/\b(?:green|leaf)\b/i, 'leaf'],
  [/\b(?:blue|teal)\b/i, 'sky'],
  [/\b(?:charcoal|black|ebony|iron|graphite|slate|dark\s+gr[ae]y|gr[ae]y|steel|metal)\b/i, 'charcoal'],
  [/\b(?:white|snow|alabaster|silver|chrome)\b/i, 'white']
]

function matchColor(phrase: string): string | null {
  for (const [pattern, materialId] of COLOR_PHRASES) {
    if (pattern.test(phrase)) return materialId
  }
  return null
}

const LEG_PHRASES: readonly RegExp[] = [
  /\b(?:with|on|and)\s+([a-z]+(?:\s+[a-z]+){0,2})\s+(?:legs?|feet|foot|base|frame)\b/gi,
  /(?:,\s*|\b)([a-z]+(?:\s+[a-z]+){0,1})\s+(?:legs?|feet|foot|base|frame)\b/gi,
  /\b(?:legs?|feet|foot|base|frame)\s+(?:in|of|are)?\s*([a-z]+(?:\s+[a-z]+){0,2})\b/gi
]

/** Infers closest modular fabric and legs material ids from a prompt, filename, or title. */
export function inferChairMaterialsFromText(text: string): { fabric: string | null; legs: string | null } {
  const clean = text.replace(/[_-]+/g, ' ').replace(/\s+/g, ' ').trim()
  if (clean === '') return { fabric: null, legs: null }

  let legs: string | null = null
  let remaining = clean
  for (const pattern of LEG_PHRASES) {
    pattern.lastIndex = 0
    for (const match of remaining.matchAll(pattern)) {
      const candidate = matchColor(match[1] ?? '')
      if (candidate !== null) {
        if (legs === null) legs = candidate
        remaining = remaining.replace(match[0], ' ')
      }
    }
  }

  const fabric = matchColor(remaining)
  return { fabric, legs }
}

/** Builds a valid, fit-checked ModularDesign draft for an armchair or dining chair. */
export function buildChairDraftFromPhoto(input: ChairDraftInput): ChairDraft {
  const base = defaultDesign(input.archetype)
  const parts = Array.from(
    new Set([input.hintText, input.title].map((s) => (typeof s === 'string' ? s.trim() : '')).filter((s) => s !== ''))
  )
  const fromText = inferChairMaterialsFromText(parts.join(' | '))

  const fabric =
    fromText.fabric ?? (input.sampledRgb?.body ? nearestModularMaterial(input.sampledRgb.body) : base.materials.seat!)
  const legs =
    fromText.legs ?? (input.sampledRgb?.legs ? nearestModularMaterial(input.sampledRgb.legs) : base.materials.legs!)

  const materials: Record<string, string> = {
    ...base.materials,
    seat: fabric,
    back: fabric,
    legs
  }
  if (input.archetype === 'armchair') {
    materials.arms = fabric
  }

  const cleanTitle = input.title.trim().slice(0, TITLE_CHARS_AT_MOST)
  return {
    requestId: input.requestId,
    design: { ...base, materials },
    title: cleanTitle
  }
}

function medianRgb(samples: readonly Rgb[]): Rgb | null {
  if (samples.length === 0) return null
  const channel = (idx: 0 | 1 | 2): number => {
    const vals = samples.map((s) => s[idx]).sort((a, b) => a - b)
    return vals[Math.floor(vals.length / 2)]!
  }
  return [channel(0), channel(1), channel(2)]
}

/**
 * Samples representative body and legs RGB colors from a data-URL thumbnail in the renderer.
 * Purely local (HTML canvas); safely returns null in non-browser environments or on decode error.
 */
export async function sampleChairColorsFromThumbnail(thumbnailUrl: string): Promise<SampledChairColors | null> {
  if (typeof document === 'undefined' || typeof Image === 'undefined' || !thumbnailUrl.startsWith('data:image/')) {
    return null
  }
  try {
    const img = await new Promise<HTMLImageElement>((resolve, reject) => {
      const el = new Image()
      el.onload = () => resolve(el)
      el.onerror = () => reject(new Error('decode failed'))
      el.src = thumbnailUrl
    })
    const side = 64
    const canvas = document.createElement('canvas')
    canvas.width = side
    canvas.height = side
    const ctx = canvas.getContext('2d')
    if (ctx === null) return null
    ctx.drawImage(img, 0, 0, side, side)
    const data = ctx.getImageData(0, 0, side, side).data

    // Estimate border background median from top + left/right margins.
    const borderSamples: Rgb[] = []
    for (let y = 0; y < side; y += 1) {
      for (let x = 0; x < side; x += 1) {
        if (y >= 4 && x >= 4 && x < side - 4) continue
        const off = (y * side + x) * 4
        if (data[off + 3]! < 128) continue
        borderSamples.push([data[off]!, data[off + 1]!, data[off + 2]!])
      }
    }
    const bg = medianRgb(borderSamples)

    const bodySamples: Rgb[] = []
    const legSamples: Rgb[] = []
    for (let y = Math.floor(side * 0.18); y < Math.floor(side * 0.92); y += 1) {
      for (let x = Math.floor(side * 0.2); x < Math.floor(side * 0.8); x += 1) {
        const off = (y * side + x) * 4
        if (data[off + 3]! < 128) continue
        const px: Rgb = [data[off]!, data[off + 1]!, data[off + 2]!]
        if (bg !== null && rgbDistance(px, bg) < 35) continue
        if (y < Math.floor(side * 0.72)) bodySamples.push(px)
        else legSamples.push(px)
      }
    }

    const body = bodySamples.length >= 12 ? medianRgb(bodySamples) : null
    const legs = legSamples.length >= 8 ? medianRgb(legSamples) : null
    return body !== null || legs !== null ? { body, legs } : null
  } catch {
    return null
  }
}

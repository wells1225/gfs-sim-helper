// Weight bands for the v0.10.0 CC performance check (docs/plan/v0.10.0-cc-perf-and-townie-fixer.md §5.1.4).
// Limits set from the L-P4 live measurements of EA's own files on Tylers_PC (Sims 4 1.130.60.1030), recorded in
// docs/research/v0100-live.md, with Tyler's T3/A2 band decision. Pure helpers. File size alone never sets a band.
import type { CcPerfFacts, CcWeight, CcWeightReason } from '../../../shared/ccv2.ts'

export const PERF_LIMITS = {
  /**
   * CAS mesh point count: >= heavy -> 'heavy', >= veryHeavy -> 'very-heavy'.
   * L-P4: EA's max across all 107,592 EA GEOMs is 13,578 (pack deltas), so zero EA CAS meshes band as heavy.
   */
  casPointsHeavy: 20_000,
  casPointsVeryHeavy: 50_000,
  /**
   * Object triangle count: >= heavy -> 'heavy', >= veryHeavy -> 'very-heavy'.
   * L-P4: EA base max 17,515, base-delta max 45,057, pack-delta max 54,475, so zero EA Build/Buy objects band as
   * heavy. (One unlinked world MLOD at 373,890 triangles is not a Build/Buy object and is outside this claim.)
   */
  objectTrianglesHeavy: 60_000,
  objectTrianglesVeryHeavy: 150_000,
  /**
   * Picture pixels (width * height): > heavy (above 2048x2048) -> 'heavy', > veryHeavy (above 4096x4096) -> 'very-heavy'.
   * Not "zero EA heavy": L-P4 found EA pictures up to 16,777,216 pixels (base deltas) and 8,388,608 (pack deltas),
   * which band as heavy. Tyler chose these limits on purpose so 4K CC textures are flagged (decision A2).
   */
  picturePixelsHeavy: 4_194_304,
  picturePixelsVeryHeavy: 16_777_216
} as const

const BAND_ORDER: Record<CcWeight, number> = {
  normal: 0,
  heavy: 1,
  'very-heavy': 2
}

export function bandForCasPoints(meshPoints: number): CcWeight {
  if (meshPoints >= PERF_LIMITS.casPointsVeryHeavy) return 'very-heavy'
  if (meshPoints >= PERF_LIMITS.casPointsHeavy) return 'heavy'
  return 'normal'
}

export function bandForObjectTriangles(triangles: number): CcWeight {
  if (triangles >= PERF_LIMITS.objectTrianglesVeryHeavy) return 'very-heavy'
  if (triangles >= PERF_LIMITS.objectTrianglesHeavy) return 'heavy'
  return 'normal'
}

export function bandForPicturePixels(pixels: number): CcWeight {
  if (pixels > PERF_LIMITS.picturePixelsVeryHeavy) return 'very-heavy'
  if (pixels > PERF_LIMITS.picturePixelsHeavy) return 'heavy'
  return 'normal'
}

function higherBand(a: CcWeight | null, b: CcWeight | null): CcWeight | null {
  if (a === null) return b
  if (b === null) return a
  return BAND_ORDER[b] > BAND_ORDER[a] ? b : a
}

export interface BandInput {
  meshPoints: number | null
  triangles: number | null
  picturePixels: number | null
}

/**
 * Computes `{ weight, why }` from measured mesh/picture counts.
 * Returns `{ weight: null, why: [] }` when nothing was measured.
 * `why` lists the reason(s) that put the result in its winning band; empty for 'normal' and null.
 */
export function computeBand(input: BandInput): { weight: CcWeight | null; why: CcWeightReason[] } {
  const casBand = input.meshPoints !== null ? bandForCasPoints(input.meshPoints) : null
  const objBand = input.triangles !== null ? bandForObjectTriangles(input.triangles) : null
  const meshBand = higherBand(casBand, objBand)
  const picBand = input.picturePixels !== null ? bandForPicturePixels(input.picturePixels) : null

  const weight = higherBand(meshBand, picBand)
  if (weight === null || weight === 'normal') {
    return { weight, why: [] }
  }

  const why: CcWeightReason[] = []
  if (meshBand === weight) why.push('mesh')
  if (picBand === weight) why.push('picture')
  return { weight, why }
}

/** Builds file-level CcPerfFacts from measured maxima and total stored picture bytes. */
export function buildFilePerfFacts(input: {
  meshPoints: number | null
  triangles: number | null
  pictureSide: number | null
  picturePixels: number | null
  pictureBytes: number | null
}): CcPerfFacts {
  const { weight, why } = computeBand({
    meshPoints: input.meshPoints,
    triangles: input.triangles,
    picturePixels: input.picturePixels
  })
  if (weight === null) {
    return {
      weight: null,
      why: [],
      meshPoints: null,
      triangles: null,
      pictureSide: null,
      pictureBytes: null
    }
  }
  return {
    weight,
    why,
    meshPoints: input.meshPoints,
    triangles: input.triangles,
    pictureSide: input.pictureSide,
    pictureBytes: input.pictureBytes
  }
}

/** Builds item-level CcPerfFacts from the item's own mesh count only (pictures are file-level only). */
export function buildItemPerfFacts(input: {
  meshPoints: number | null
  triangles: number | null
}): CcPerfFacts | null {
  const { weight, why } = computeBand({
    meshPoints: input.meshPoints,
    triangles: input.triangles,
    picturePixels: null
  })
  if (weight === null) return null
  return {
    weight,
    why,
    meshPoints: input.meshPoints,
    triangles: input.triangles,
    pictureSide: null,
    pictureBytes: null
  }
}

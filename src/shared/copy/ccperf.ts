// Plain-language copy for the v0.10.0 CC performance check (docs/plan/v0.10.0-cc-perf-and-townie-fixer.md §6).
// Plain words only: zero format jargon, zero file paths, and a heavy file is never called broken, bad, or a cause of crashes.
import type { CcWeight, CcWeightReason } from '../ccv2.ts'

/** The progress line while the build measures files (progress stage 'measuring'). */
export function measuringLabel(done: number, total: number | null): string {
  return total !== null
    ? `Checking how heavy your custom content is (${done.toLocaleString()} of ${total.toLocaleString()} files)...`
    : 'Checking how heavy your custom content is...'
}

export const PERF_HEAVY_FILTER_LABEL = 'Heavy files'
export const PERF_VERY_HEAVY_FILTER_LABEL = 'Very heavy files'
export const PERF_SORT_HEAVIEST_LABEL = 'Heaviest first'

export const PERF_PARTIAL_NOTICE =
  'Some files were not measured because there were many to check. Files that were not measured are still shown.'

export const PERF_UNMEASURED_TEXT = 'The app could not measure this file.'

export function weightBadgeLabel(weight: CcWeight | null): string | null {
  if (weight === 'very-heavy') return 'Very heavy'
  if (weight === 'heavy') return 'Heavy'
  return null
}

export function weightSummary(weight: CcWeight, why: readonly CcWeightReason[]): string {
  if (weight === 'normal') {
    return 'This file is a normal size for the game.'
  }
  const lead = weight === 'very-heavy' ? 'This file is very heavy.' : 'This file is heavy.'
  const hasMesh = why.includes('mesh')
  const hasPicture = why.includes('picture')
  if (hasMesh && !hasPicture) {
    return `${lead} It has very detailed shapes, which can make the game slower or slower to load.`
  }
  if (hasPicture && !hasMesh) {
    return `${lead} It has very large pictures, which can make the game slower or slower to load.`
  }
  return `${lead} It has very detailed shapes or very large pictures, which can make the game slower or slower to load.`
}

export function formatMeshPoints(points: number): string {
  return `about ${Math.round(points).toLocaleString('en-US')} points`
}

export function formatTriangles(triangles: number): string {
  return `about ${Math.round(triangles).toLocaleString('en-US')} triangles`
}

export function formatPictureSide(side: number): string {
  return `${side} × ${side}`
}

export function formatPictureBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`
}

export function itemShapePointsLine(points: number): string {
  return `This item's shape: ${formatMeshPoints(points)}`
}

export function fileShapePointsLine(points: number): string {
  return `Largest shape in this file: ${formatMeshPoints(points)}`
}

export function itemShapeTrianglesLine(triangles: number): string {
  return `This item's shape: ${formatTriangles(triangles)}`
}

export function fileShapeTrianglesLine(triangles: number): string {
  return `Largest object shape in this file: ${formatTriangles(triangles)}`
}

export function largestPictureLine(side: number): string {
  return `Largest picture: ${formatPictureSide(side)}`
}

export function pictureStorageLine(bytes: number): string {
  return `Pictures in this file: ${formatPictureBytes(bytes)}`
}

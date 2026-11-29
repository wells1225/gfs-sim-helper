import type { Studio3dProject, Studio3dSwatch, Studio3dSwatchSpec } from '../../../shared/model.ts'

/** The most colors one creation has, the original included. Same as main's STUDIO3D_SWATCHES_AT_MOST (a test checks). */
export const SWATCHES_AT_MOST = 8
/** Same as main's SWATCH_NAME_CODE_POINTS_AT_MOST. */
export const SWATCH_NAME_AT_MOST = 30
/**
 * Same as main's MULTI_SWATCH_LIVE_CHECKED: until Tyler has checked colors in the live game, Add to my game puts in
 * the original only, and the picker says so.
 */
export const COLORS_IN_GAME_YET = false

/** Soft, homey colors that suit Sims rooms. */
export const COZY_PALETTE: readonly Studio3dSwatchSpec[] = [
  { name: 'Blush', colorHex: '#e8b4b8' },
  { name: 'Sage', colorHex: '#a3b18a' },
  { name: 'Butter', colorHex: '#f2d388' },
  { name: 'Sky', colorHex: '#9cc3e0' },
  { name: 'Lavender', colorHex: '#b8a9d9' },
  { name: 'Terracotta', colorHex: '#c8775a' },
  { name: 'Cream', colorHex: '#f3e9d2' },
  { name: 'Mint', colorHex: '#a8dcc4' },
  { name: 'Plum', colorHex: '#7b4b6a' },
  { name: 'Charcoal', colorHex: '#4a4a4f' }
]

/** Her colors after the original, as main takes them in studio3d:create-preview. */
export function extraSpecs(swatches: readonly Studio3dSwatch[]): Studio3dSwatchSpec[] {
  return swatches.filter((s) => s.index !== 0).map((s) => ({ name: s.name, colorHex: s.colorHex }))
}

export function hasColor(project: Pick<Studio3dProject, 'swatches'>, colorHex: string): boolean {
  const lower = colorHex.toLowerCase()
  return project.swatches.some((s) => s.colorHex.toLowerCase() === lower)
}

/** A sensible starting color for "your own color": the first cozy color she does not have yet. */
export function nextFreeColor(project: Pick<Studio3dProject, 'swatches'>): string {
  return COZY_PALETTE.find((c) => !hasColor(project, c.colorHex))?.colorHex ?? '#ffffff'
}

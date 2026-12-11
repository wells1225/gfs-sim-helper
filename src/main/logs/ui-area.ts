import type { LogFrame } from '../../shared/model.ts'

export type UiArea = 'cas' | 'build-buy' | 'live' | 'gallery' | 'menu' | 'unknown'

export interface UiAreaPrefixRule {
  /** Lowercase ActionScript namespace/class prefix (e.g. `'widgets.cas.'`). */
  readonly prefix: string
  readonly area: Exclude<UiArea, 'unknown'>
}

export const MAX_UI_CLASS_PATH_CHARS = 256
export const MAX_UI_AREA_RULES = 256

/**
 * Verified ActionScript namespace/class prefix -> UI area lookup table (Fable #8 §2.3).
 *
 * Ships intentionally empty (every log resolves to `'unknown'`) until real `lastUIException.txt`
 * samples are measured in PR-D0.
 */
export const UI_AREA_PREFIX_TABLE: readonly UiAreaPrefixRule[] = []

/**
 * Normalizes an ActionScript `(AS)ns.Class::Name/method` string to its lowercase class path,
 * using bounded indexOf operations (no regexes) and rejecting OS file paths.
 */
export function normalizeActionScriptTarget(raw: string | null | undefined): string | null {
  if (!raw) return null
  const bounded = raw.length > MAX_UI_CLASS_PATH_CHARS ? raw.slice(0, MAX_UI_CLASS_PATH_CHARS) : raw
  let text = bounded.trim()
  if (text.length === 0) return null

  if (text.length >= 4 && text.slice(0, 4).toLowerCase() === '(as)') {
    text = text.slice(4).trim()
  }

  // Drop method name, call parens, debug path suffix ([C:\...\File.as:42]), and trailing whitespace.
  let cut = text.length
  for (const ch of ['/', '(', '[', ' ', '\t', '\r', '\n']) {
    const idx = text.indexOf(ch)
    if (idx !== -1 && idx < cut) cut = idx
  }
  const classPath = text.slice(0, cut).trim().toLowerCase()
  if (classPath.length === 0 || classPath.includes('\\')) return null

  return classPath
}

function matchPrefixTable(target: string, table: readonly UiAreaPrefixRule[]): UiArea {
  const limit = Math.min(table.length, MAX_UI_AREA_RULES)
  let bestLength = 0
  let bestArea: UiArea = 'unknown'

  for (let i = 0; i < limit; i += 1) {
    const rule = table[i]!
    const prefix = rule.prefix.trim().toLowerCase()
    if (prefix.length === 0 || prefix.length > MAX_UI_CLASS_PATH_CHARS) continue
    if (target.startsWith(prefix) && prefix.length > bestLength) {
      bestLength = prefix.length
      bestArea = rule.area
    }
  }

  return bestArea
}

/**
 * Maps a `lastUIException.txt` report's `categoryId` and frames (innermost last) to a coarse UI area.
 *
 * Defaults to `UI_AREA_PREFIX_TABLE` (empty until PR-D0 measurements land), so callers receive
 * `'unknown'` unless a verified table is populated or passed explicitly.
 */
export function uiAreaOf(
  categoryId: string | null | undefined,
  frames: readonly LogFrame[] | null | undefined,
  table: readonly UiAreaPrefixRule[] = UI_AREA_PREFIX_TABLE
): UiArea {
  if (table.length === 0) return 'unknown'

  const categoryTarget = normalizeActionScriptTarget(categoryId)
  if (categoryTarget !== null) {
    const fromCategory = matchPrefixTable(categoryTarget, table)
    if (fromCategory !== 'unknown') return fromCategory
  }

  if (frames && frames.length > 0) {
    // extractUiFrames orders frames innermost last.
    const innermost = frames[frames.length - 1]
    const frameTarget = normalizeActionScriptTarget(innermost?.path)
    if (frameTarget !== null) {
      return matchPrefixTable(frameTarget, table)
    }
  }

  return 'unknown'
}

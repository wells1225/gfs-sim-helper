import type { CatalogCheck, PerUpdateNote } from './catalog.ts'

/** How a catalog check's verified game version relates to the player's installed Sims 4 version. */
export type CatalogFit =
  | 'checked' // installed game version matches check.gameVersion: the verdict applies
  | 'not-checked-yet' // installed game version is newer than check.gameVersion: never show the old verdict
  | 'game-older' // installed game version is older than check.gameVersion: verdict does not apply
  | 'no-note' // no check on this entry, or game version is missing/unreadable

const VERSION_PATTERN = /^\d{1,3}(?:\.\d{1,6}){1,3}$/

/** Parses '1.130', '1.122.218', or '1.130.60.1030' into numeric parts, or null when malformed. */
export function parseGameVersion(version: string | null | undefined): number[] | null {
  if (typeof version !== 'string' || !VERSION_PATTERN.test(version)) return null
  return version.split('.').map(Number)
}

/**
 * Compares the installed game version against a catalog prefix over the prefix's parts only.
 * Returns -1 when installed is older, 0 when it matches the prefix, and 1 when installed is newer.
 */
export function compareToPrefix(installed: readonly number[], prefix: readonly number[]): -1 | 0 | 1 {
  for (let i = 0; i < prefix.length; i++) {
    const a = installed[i] ?? 0
    const b = prefix[i]!
    if (a !== b) return a < b ? -1 : 1
  }
  return 0
}

/** Lexicographic comparison of two parsed game version tuples (missing trailing parts count as 0). */
export function compareVersions(a: readonly number[], b: readonly number[]): -1 | 0 | 1 {
  const len = Math.max(a.length, b.length)
  for (let i = 0; i < len; i++) {
    const x = a[i] ?? 0
    const y = b[i] ?? 0
    if (x !== y) return x < y ? -1 : 1
  }
  return 0
}

/** Determines whether a catalog check applies to the player's installed Sims 4 version. */
export function fitOf(installedVersion: string | null | undefined, check: CatalogCheck | null | undefined): CatalogFit {
  if (!check) return 'no-note'
  const installed = parseGameVersion(installedVersion)
  const prefix = parseGameVersion(check.gameVersion)
  if (!installed || !prefix) return 'no-note'
  const cmp = compareToPrefix(installed, prefix)
  return cmp === 0 ? 'checked' : cmp > 0 ? 'not-checked-yet' : 'game-older'
}

/** Finds the PerUpdateNote matching the installed game version; longest versionPrefix wins. */
export function matchingUpdateNote(
  installedVersion: string | null | undefined,
  notes: readonly PerUpdateNote[]
): PerUpdateNote | null {
  const installed = parseGameVersion(installedVersion)
  if (!installed) return null
  let best: PerUpdateNote | null = null
  let bestParts = -1
  for (const note of notes) {
    const prefix = parseGameVersion(note.versionPrefix)
    if (!prefix) continue
    if (compareToPrefix(installed, prefix) !== 0) continue
    if (prefix.length > bestParts) {
      best = note
      bestParts = prefix.length
    }
  }
  return best
}

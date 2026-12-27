import type { ModFile, ModGroup, Scan } from '../../shared/model.ts'
import { fileMatchesKnownMod } from '../rules/rules.ts'
import { KNOWN_MODS, KNOWN_PATCHES, type KnownModSignature, type KnownPatch } from './catalog.ts'
import { compareToPrefix, parseGameVersion, type CatalogFit } from './version.ts'

export type SinceUpdateEvidence = 'curseforge-file-date' | 'file-dates' | 'catalog-cleared' | null

export interface SinceUpdateResult {
  newSinceUpdate: 'yes' | 'no' | 'unknown'
  evidence: SinceUpdateEvidence
  /** Best local timestamp (ms) for this mod, used to check whether a copy is newer than check.checkedOn. */
  modDateMs: number
}

export function timeOf(iso: string | null | undefined): number {
  return iso ? Date.parse(iso) : Number.NaN
}

function newestGroupTime(group: ModGroup, files: readonly ModFile[]): number {
  let newest = timeOf(group.curseForge?.fileDate)
  for (const file of files) {
    const t = timeOf(file.modifiedAt)
    if (!Number.isNaN(t) && (Number.isNaN(newest) || t > newest)) {
      newest = t
    }
  }
  return newest
}

/**
 * How old the mod itself is against a game update timestamp. A script mod is watched by its scripts (any one older
 * than the update makes it old, as the crash verdict reads it), a UI mod made of packages only by the files named
 * like it (none named like it: unknown). Fresh CC she drops in the same folder never makes an old mod look new.
 * Other groups keep the newest file of the group.
 */
export function patchAge(
  group: ModGroup,
  files: readonly ModFile[],
  sig: KnownModSignature | null,
  gameUpdatedMs: number,
  catalog: readonly KnownModSignature[] = KNOWN_MODS
): { olderThanPatch: boolean; newerThanPatch: boolean; watchedMaxMs: number } {
  const none = { olderThanPatch: false, newerThanPatch: false, watchedMaxMs: Number.NaN }
  if (Number.isNaN(gameUpdatedMs)) return none
  const knownUiMods = catalog.filter((m) => m.category === 'ui')
  const scripts = files.filter((f) => f.kind === 'script')
  // Every known UI mod's own files, not only the first one the folder matched: fresh UI Cheats never hides an old
  // More Columns package beside it.
  const matchedUi = files.filter(
    (f) => (f.kind === 'package' || f.kind === 'script') && knownUiMods.some((uiMod) => fileMatchesKnownMod(f, uiMod))
  )
  let watched: readonly ModFile[] | null = null
  if (scripts.length > 0 || matchedUi.length > 0) {
    // An old UI package stays old beside a fresh unrelated script.
    watched = [...new Set([...scripts, ...matchedUi])]
  } else if (sig?.category === 'ui') {
    // Nothing named like the mod: unrelated CC never says how old the mod is.
    return none
  }
  if (watched === null) {
    const groupTime = newestGroupTime(group, files)
    if (Number.isNaN(groupTime)) return none
    return { olderThanPatch: groupTime < gameUpdatedMs, newerThanPatch: groupTime >= gameUpdatedMs, watchedMaxMs: groupTime }
  }
  const times = watched.map((f) => timeOf(f.modifiedAt)).filter((t) => !Number.isNaN(t))
  if (times.length === 0) return none
  const olderThanPatch = times.some((t) => t < gameUpdatedMs)
  const watchedMaxMs = Math.max(...times)
  return { olderThanPatch, newerThanPatch: !olderThanPatch, watchedMaxMs }
}

/**
 * Best game-update timestamp (ms) for comparing CurseForge fileDate / local file dates.
 * Prefers a verified EA release date from KNOWN_PATCHES (using the earlier of release day or app-noticed time),
 * and falls back to scan.facts.gameUpdatedAt when the installed version is not in KNOWN_PATCHES.
 */
export function patchAtOf(
  scan: Scan,
  knownPatches: readonly KnownPatch[] = KNOWN_PATCHES
): { ms: number; source: 'known-patch' | 'app-noticed' } | null {
  const installed = parseGameVersion(scan.game?.version)
  let matched: KnownPatch | undefined
  if (installed) {
    let bestParts = -1
    for (const patch of knownPatches) {
      const prefix = parseGameVersion(patch.version)
      if (!prefix) continue
      if (compareToPrefix(installed, prefix) === 0 && prefix.length > bestParts) {
        matched = patch
        bestParts = prefix.length
      }
    }
  }
  const noticed = timeOf(scan.facts.gameUpdatedAt)
  if (matched) {
    const released = Date.parse(`${matched.releasedOn}T00:00:00Z`)
    if (!Number.isNaN(released)) {
      return { ms: Number.isNaN(noticed) ? released : Math.min(released, noticed), source: 'known-patch' }
    }
  }
  return Number.isNaN(noticed) ? null : { ms: noticed, source: 'app-noticed' }
}

/** A cleared release can predate the game update. CurseForge's file date beats a fresh install time. */
export function isClearedForCopy(
  group: ModGroup,
  files: readonly ModFile[],
  sig: KnownModSignature | null,
  fit: CatalogFit,
  catalog: readonly KnownModSignature[] = KNOWN_MODS
): boolean {
  if (fit !== 'checked' || sig?.check?.verdict !== 'cleared') return false
  const { goodSince, goodVersion } = sig.check
  if (goodSince === undefined) return goodVersion === undefined
  const releaseMs = Date.parse(`${goodSince}T00:00:00Z`)
  const cf = timeOf(group.curseForge?.fileDate)
  if (!Number.isNaN(cf)) return cf >= releaseMs
  return patchAge(group, files, sig, releaseMs, catalog).newerThanPatch
}

/**
 * Computes whether a mod appears to have a new version since the game update.
 * Evidence priority:
 * 1. CurseForge local AddonGameInstance.json fileDate >= patchMs -> 'yes'
 * 2. Catalog 'cleared' for her game and installed copy -> 'no' with 'catalog-cleared'
 * 3. CurseForge local fileDate < patchMs -> 'no' (files are not consulted: CF app may stamp install time on disk)
 * 4. Local watched file dates (patchAge) -> 'yes' / 'no'
 * 5. Otherwise -> 'unknown'
 */
export function sinceUpdateOf(
  group: ModGroup,
  files: readonly ModFile[],
  sig: KnownModSignature | null,
  patchMs: number,
  clearedForCopy: boolean,
  catalog: readonly KnownModSignature[] = KNOWN_MODS
): SinceUpdateResult {
  if (Number.isNaN(patchMs)) return { newSinceUpdate: 'unknown', evidence: null, modDateMs: Number.NaN }
  const cf = timeOf(group.curseForge?.fileDate)
  if (!Number.isNaN(cf) && cf >= patchMs) {
    return { newSinceUpdate: 'yes', evidence: 'curseforge-file-date', modDateMs: cf }
  }
  if (clearedForCopy) {
    return { newSinceUpdate: 'no', evidence: 'catalog-cleared', modDateMs: cf }
  }
  if (!Number.isNaN(cf)) {
    return { newSinceUpdate: 'no', evidence: 'curseforge-file-date', modDateMs: cf }
  }
  const { olderThanPatch, newerThanPatch, watchedMaxMs } = patchAge(group, files, sig, patchMs, catalog)
  if (newerThanPatch) return { newSinceUpdate: 'yes', evidence: 'file-dates', modDateMs: watchedMaxMs }
  if (olderThanPatch) return { newSinceUpdate: 'no', evidence: 'file-dates', modDateMs: watchedMaxMs }
  return { newSinceUpdate: 'unknown', evidence: null, modDateMs: Number.NaN }
}

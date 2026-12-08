import type { ModGroup, Scan } from '../../shared/model.ts'
import type { PatchDayPageKind } from '../../shared/patchday.ts'
import {
  CURSEFORGE_LINK_MODE,
  isAllowedStatusUrl,
  KNOWN_MODS,
  matchingSignatures,
  PER_UPDATE_NOTES,
  type CurseForgeLinkMode,
  type KnownModSignature,
  type PerUpdateNote
} from './catalog.ts'
import { matchingUpdateNote } from './version.ts'

const MAX_ADDON_ID = 2_000_000_000
const SEARCH_TERM = /^[A-Za-z0-9 .'-]{2,60}$/

/** Builds https://www.curseforge.com/projects/<addonId> from a local AddonGameInstance.json id, else null. */
export function curseForgeProjectUrl(addonId: unknown): string | null {
  if (typeof addonId !== 'number' || !Number.isSafeInteger(addonId) || addonId <= 0 || addonId > MAX_ADDON_ID) {
    return null
  }
  return isAllowedStatusUrl(`https://www.curseforge.com/projects/${addonId}`)
}

/**
 * CurseForge Sims 4 search fallback, built only from a reviewed catalog search constant or CurseForge's own add-on
 * display name — never from local file names.
 */
export function curseForgeSearchUrl(term: unknown): string | null {
  if (typeof term !== 'string') return null
  const trimmed = term.trim().replace(/\s+/g, ' ')
  if (!SEARCH_TERM.test(trimmed)) return null
  return isAllowedStatusUrl(`https://www.curseforge.com/sims4/search?search=${encodeURIComponent(trimmed)}`)
}

/** Resolves the CurseForge URL for a mod group according to the configured link mode. */
export function curseForgePageFor(
  group: ModGroup,
  sig: KnownModSignature | null,
  mode: CurseForgeLinkMode = CURSEFORGE_LINK_MODE
): string | null {
  if (mode === 'off') return null
  if (mode === 'project') return curseForgeProjectUrl(group.curseForge?.addonId)
  return curseForgeSearchUrl(sig?.curseForgeSearch ?? (group.source === 'curseforge' ? group.label : null))
}

/** Lists which Patch Day page kinds have a valid allow-listed URL for this row (no raw URLs leave main). */
export function canOpenKindsFor(
  group: ModGroup,
  sig: KnownModSignature | null,
  mode: CurseForgeLinkMode = CURSEFORGE_LINK_MODE
): PatchDayPageKind[] {
  const kinds: PatchDayPageKind[] = []
  if (sig && isAllowedStatusUrl(sig.checkUrl) !== null) kinds.push('catalog')
  if (curseForgePageFor(group, sig, mode) !== null) kinds.push('curseforge')
  if (sig?.removalRisk && isAllowedStatusUrl(sig.removalRisk.sourceUrl) !== null) kinds.push('removal-source')
  return kinds
}

/** Resolves the source URL for the whole-update note matching the installed game version, else null. */
export function resolveUpdateNotePage(
  gameVersion: string | null | undefined,
  notes: readonly PerUpdateNote[] = PER_UPDATE_NOTES
): string | null {
  const note = matchingUpdateNote(gameVersion, notes)
  return note ? isAllowedStatusUrl(note.sourceUrl) : null
}

export type StatusPageWhich = PatchDayPageKind | 'update-note'

/**
 * Resolves the one allow-listed URL main may open for a Patch Day row or update note.
 * The renderer passes only identifiers ({ groupId, which, knownModId? }), never a URL.
 */
export function resolveStatusPage(
  scan: Scan | null,
  groupId: unknown,
  which: unknown,
  knownModId?: unknown,
  options?: {
    mode?: CurseForgeLinkMode
    catalog?: readonly KnownModSignature[]
    notes?: readonly PerUpdateNote[]
  }
): string | null {
  if (which === 'update-note') {
    return resolveUpdateNotePage(scan?.game?.version, options?.notes ?? PER_UPDATE_NOTES)
  }
  if (!scan || typeof groupId !== 'string') return null
  if (which !== 'catalog' && which !== 'curseforge' && which !== 'removal-source') return null

  const group = scan.inventory.groups.find((g) => g.id === groupId)
  if (!group) return null

  const files = scan.inventory.files.filter((f) => f.groupId === group.id)
  const matched = matchingSignatures(group, files, options?.catalog ?? KNOWN_MODS)

  let sig: KnownModSignature | null
  if (knownModId !== undefined && knownModId !== null) {
    if (typeof knownModId !== 'string') return null
    sig = matched.find((s) => s.id === knownModId) ?? null
    if (!sig) return null
  } else {
    sig = matched[0] ?? null
  }

  if (which === 'catalog') return sig ? isAllowedStatusUrl(sig.checkUrl) : null
  if (which === 'curseforge') return curseForgePageFor(group, sig, options?.mode ?? CURSEFORGE_LINK_MODE)
  return sig?.removalRisk ? isAllowedStatusUrl(sig.removalRisk.sourceUrl) : null
}

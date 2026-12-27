import type { ModFile, ModGroup } from '../../shared/model.ts'
import { safeWebLink } from '../share/links.ts'
import {
  CATALOG_CHECKED_FOR,
  CURSEFORGE_LINK_MODE,
  KNOWN_MODS,
  KNOWN_PATCHES,
  PER_UPDATE_NOTES,
  SCARLETS_REALM_URL
} from './catalog-data.ts'

export {
  CATALOG_CHECKED_FOR,
  CURSEFORGE_LINK_MODE,
  KNOWN_MODS,
  KNOWN_PATCHES,
  PER_UPDATE_NOTES,
  SCARLETS_REALM_URL
}

export type KnownModCategory = 'ui' | 'script' | 'core-library'
export type CatalogVerdict = 'broken' | 'updated' | 'cleared'
/** 'MAJOR.MINOR' ('1.130') or, for a hotfix-specific check, 'MAJOR.MINOR.BUILD' ('1.122.218'). */
export type GameVersionPrefix = string
/** 'YYYY-MM-DD', the day the source was last verified. */
export type CheckedOn = string
export type CurseForgeLinkMode = 'project' | 'search' | 'off'

export interface CatalogCheck {
  /** Game version this status was verified against ('1.130' or '1.122.218'). */
  gameVersion: GameVersionPrefix
  verdict: CatalogVerdict
  /** Optional version the creator says is fixed or cleared ('2026.6.0'). Shown only, never matched. */
  goodVersion?: string
  /** Release day (YYYY-MM-DD, inclusive UTC) required for a version-specific clearance. */
  goodSince?: string
  /** Creator page, EA forum core/broken list reply, or Scarlet's Realm. */
  sourceUrl: string
  checkedOn: CheckedOn
}

export interface RemovalRisk {
  /** Plain-language warning ("may", never "will"). */
  note: string
  /** Verified source URL (stays in main; opened by id only). */
  sourceUrl: string
  checkedOn: CheckedOn
}

export interface PerUpdateNote {
  versionPrefix: GameVersionPrefix
  kind: 'wait-for-ea' | 'heads-up'
  title: string
  body: string
  sourceUrl: string
  checkedOn: CheckedOn
}

export interface KnownPatch {
  version: GameVersionPrefix
  releasedOn: CheckedOn
  sourceUrl: string
}

export interface KnownModSignature {
  id: string
  displayName: string
  category: KnownModCategory
  /** Substrings matched case-insensitively against group label or normalized relPath. */
  patterns: readonly string[]
  /** Script zip entry prefixes/substrings (optional, case-insensitive). */
  scriptEntryPatterns?: readonly string[]
  /**
   * A core library only: its own .ts4script file name (lower-case, without the extension), and its own top-level
   * module in that zip. Only a script that is the library matches it; a snippet .package or a mod that only mentions
   * the library in its name never does.
   */
  libraryOwnName?: RegExp
  libraryTopModules?: readonly string[]
  checkUrl: string
  patchNote: string
  /** The creator has paused updates: added to every report line for this mod, whatever its status. */
  hiatusNote?: string
  /** Last verified patch check; null or omitted means not yet checked. */
  check?: CatalogCheck | null
  /** Sourced removal warning; never a heuristic. */
  removalRisk?: RemovalRisk | null
  /** Reviewed CurseForge search term used only when CURSEFORGE_LINK_MODE is 'search'. */
  curseForgeSearch?: string
}

export const ALLOWED_STATUS_HOSTS = new Set<string>([
  'scarletsrealm.com',
  'www.scarletsrealm.com',
  'patreon.com',
  'www.patreon.com',
  'curseforge.com',
  'www.curseforge.com',
  'scumbumbomods.com',
  'www.scumbumbomods.com',
  'lot51.cc',
  'www.lot51.cc',
  'deaderpool-mccc.com',
  'www.deaderpool-mccc.com',
  'wickedwhimsmod.com',
  'www.wickedwhimsmod.com',
  'wonderfulwhims.com',
  'www.wonderfulwhims.com',
  'turbodriver.itch.io',
  'basementalcc.com',
  'www.basementalcc.com',
  'sacrificialmods.com',
  'www.sacrificialmods.com',
  'simrealist.com',
  'www.simrealist.com',
  'pandasama.com',
  'www.pandasama.com',
  'twistedmexi.com',
  'www.twistedmexi.com',
  'forums.ea.com'
])

/** Hosts allowed for catalog check, patch-date, update-note and removal-risk source URLs. */
export const SOURCE_HOSTS: ReadonlySet<string> = ALLOWED_STATUS_HOSTS

/** Validates that a link is a clean HTTPS URL on the exact allowed status/creator host list. */
export function isAllowedStatusUrl(raw: unknown): string | null {
  if (typeof raw !== 'string') return null
  const safe = safeWebLink(raw)
  if (!safe) return null
  if (!ALLOWED_STATUS_HOSTS.has(safe.host)) return null
  return safe.url
}

const ALPHA_NUM = /[a-z0-9]/
const PREFIX_BOUNDARY = /[\s/-]/

/**
 * Matches a catalog pattern against a lower-cased filename, label, or zip entry path.
 * Short patterns (<= 4 chars, e.g. 'mccc', 'lms_', 'snb_') need delimiters so unrelated CC filenames like
 * 'summer_lms_sunhat.package', 'palms_tree.package', or 'simccc_chair.package' do not false-match.
 */
export function patternMatchesText(text: string, pat: string): boolean {
  if (pat.length > 4) return text.includes(pat)
  const isPrefix = pat.endsWith('_')
  let idx = text.indexOf(pat)
  while (idx !== -1) {
    const before = idx === 0 ? '' : text[idx - 1]!
    const after = idx + pat.length >= text.length ? '' : text[idx + pat.length]!
    const startOk = idx === 0 || (isPrefix ? PREFIX_BOUNDARY.test(before) : !ALPHA_NUM.test(before))
    const endOk = isPrefix || after === '' || !ALPHA_NUM.test(after)
    if (startOk && endOk) return true
    idx = text.indexOf(pat, idx + 1)
  }
  return false
}

function normalizedText(text: string): string {
  return text.toLowerCase().replaceAll('\\', '/')
}

function baseName(relPath: string): string {
  const path = normalizedText(relPath)
  return path.slice(path.lastIndexOf('/') + 1)
}

/**
 * A script that is the core library itself: its file name starts like the library's own, or its zip carries the
 * library's own top-level module. A .package (a snippet that needs the library), a name or module that only mentions
 * it ("needs_xml_injector", "my_mod/xml_injector_adapter.pyc"), and the folder never count.
 */
export function isLibraryScriptFile(file: ModFile, sig: KnownModSignature): boolean {
  if (file.kind !== 'script' || !sig.libraryOwnName) return false
  if (sig.libraryOwnName.test(baseName(file.relPath).replace(/\.ts4script$/, ''))) return true
  const top = sig.libraryTopModules ?? []
  return (
    file.script.status === 'ok' &&
    file.script.entries.some((e) => top.includes(normalizedText(e).replace(/^\/+/, '').split('/')[0]!))
  )
}

/** The same test from a path alone, for a group whose files were not read: only its own .ts4script name counts. */
function isLibraryScriptPath(relPath: string, sig: KnownModSignature): boolean {
  const name = baseName(relPath)
  return !!sig.libraryOwnName && name.endsWith('.ts4script') && sig.libraryOwnName.test(name.slice(0, -'.ts4script'.length))
}

/**
 * Matches a ModGroup (and its files) against KNOWN_MODS. Returns the first matching signature or null. Only file
 * names and script zip entries count, plus the name CurseForge gives the mod. A folder name never counts, so CC she
 * keeps in a "UI Cheats" folder is never taken for the UI mod.
 */
export function matchKnownMod(
  group: ModGroup,
  groupFiles: readonly ModFile[],
  catalog: readonly KnownModSignature[] = KNOWN_MODS
): KnownModSignature | null {
  return matchingSignatures(group, groupFiles, catalog)[0] ?? null
}

/**
 * Every known UI mod in a group, by the same rules as matchKnownMod: a folder can hold UI Cheats and More Columns
 * side by side, and each needs its own check.
 */
export function matchKnownUiMods(
  group: ModGroup,
  groupFiles: readonly ModFile[],
  catalog: readonly KnownModSignature[] = KNOWN_MODS
): KnownModSignature[] {
  return matchingSignatures(group, groupFiles, catalog).filter((sig) => sig.category === 'ui')
}

/**
 * Every signature the group's installed mod file names, script entries or CurseForge name match, in KNOWN_MODS order.
 * Only .package and .ts4script files count: a mod still sitting in its zip is not installed, and a group with none
 * installed matches nothing, not even by its CurseForge name.
 */
export function matchingSignatures(
  group: ModGroup,
  groupFiles: readonly ModFile[],
  catalog: readonly KnownModSignature[] = KNOWN_MODS
): KnownModSignature[] {
  const installedPaths =
    groupFiles.length > 0
      ? groupFiles.filter((f) => f.kind === 'package' || f.kind === 'script').map((f) => f.relPath)
      : group.files.filter((p) => /\.(package|ts4script)$/i.test(p))
  const installedNames = installedPaths.map(baseName)
  // Nothing installed (a CurseForge download still in its zip): its CurseForge name alone never makes it a mod.
  if (installedNames.length === 0) return []
  const cfLabel = group.source === 'curseforge' ? [normalizedText(group.label)] : []
  const haystacks: string[] = [...cfLabel, ...installedNames]
  const scriptEntries: string[] = []
  for (const file of groupFiles) {
    if (file.kind === 'script' && file.script.status === 'ok') {
      for (const entry of file.script.entries) {
        scriptEntries.push(normalizedText(entry))
      }
    }
  }

  return catalog.filter((sig) => {
    // A core library is matched only by a script that is it, by its own file name or top-level module. A snippet
    // .package named after it, or a CurseForge add-on whose name mentions it, is a mod that needs it, never the library.
    if (sig.category === 'core-library') {
      return groupFiles.length > 0 ? groupFiles.some((f) => isLibraryScriptFile(f, sig)) : installedPaths.some((p) => isLibraryScriptPath(p, sig))
    }
    return (
      sig.patterns.some((pat) => haystacks.some((h) => patternMatchesText(h, pat))) ||
      (sig.scriptEntryPatterns?.some((pat) => scriptEntries.some((entry) => patternMatchesText(entry, pat))) ?? false)
    )
  })
}

/** Returns true when a group matches a known UI-breaking mod signature. */
export function isKnownUiMod(group: ModGroup, groupFiles: readonly ModFile[]): KnownModSignature | null {
  const matched = matchKnownMod(group, groupFiles)
  return matched?.category === 'ui' ? matched : null
}

import type { ModFile, ModGroup } from '../../shared/model.ts'
import { safeWebLink } from '../share/links.ts'

export type KnownModCategory = 'ui' | 'script' | 'core-library'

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
}

const PANCAKE_HIATUS_NOTE =
  'Its creator paused updates on November 2, 2026, so a fix for a new Sims 4 patch may not come.'

export const SCARLETS_REALM_URL = 'https://scarletsrealm.com/the-mod-list/'

export const KNOWN_MODS: readonly KnownModSignature[] = [
  {
    id: 'ui-cheats',
    displayName: 'UI Cheats Extension',
    category: 'ui',
    patterns: ['ui_cheats_extension', 'ui cheats', 'uicheats', 'weerbesu_ui_cheats'],
    scriptEntryPatterns: ['ui_cheats'],
    checkUrl: 'https://www.patreon.com/weerbesu',
    patchNote: 'UI Cheats changes Live Mode menus and almost always needs an update after a Sims 4 patch.'
  },
  {
    id: 'more-columns',
    displayName: 'More Columns in CAS',
    category: 'ui',
    patterns: ['more_cas_columns', 'more columns in cas', 'morecolumns', 'weerbesu_more_cas_columns'],
    checkUrl: 'https://www.patreon.com/weerbesu',
    patchNote: 'More Columns in CAS changes Create-a-Sim menus and frequently breaks after game updates.'
  },
  {
    id: 'better-buildbuy',
    displayName: 'Better BuildBuy',
    category: 'ui',
    patterns: ['betterbuildbuy', 'better buildbuy', 'tmex-betterbuildbuy', 'tmex_betterbuildbuy'],
    scriptEntryPatterns: ['tmex_betterbuildbuy', 'betterbuildbuy'],
    checkUrl: 'https://www.patreon.com/TwistedMexi',
    patchNote: 'Better BuildBuy modifies Build Mode UI and commonly needs a patch-day update.'
  },
  {
    id: 'tool',
    displayName: 'T.O.O.L. Mod',
    category: 'ui',
    patterns: ['tmex-tool', 'tmex_tool', 't.o.o.l', 'twistedmexi tool'],
    scriptEntryPatterns: ['tmex_tool'],
    checkUrl: 'https://www.patreon.com/TwistedMexi',
    patchNote: 'T.O.O.L. hooks into Build Mode and menu UI and often breaks after patches.'
  },
  {
    id: 'color-sliders',
    displayName: 'Color Sliders for Sims 4',
    category: 'ui',
    patterns: ['colorsliders', 'color sliders', 'color_sliders', 'thepancake1-colorsliders', 'pancake1_colorsliders'],
    checkUrl: 'https://www.patreon.com/thepancake1',
    patchNote: 'Color Sliders alters CAS UI files and regularly breaks after CAS or UI patches.',
    hiatusNote: PANCAKE_HIATUS_NOTE
  },
  {
    id: 'expandable-catalog',
    displayName: 'Expandable BuildBuy Catalog',
    category: 'ui',
    patterns: ['expandablebuildbuy', 'expandable buildbuy', 'tmex-expandable'],
    checkUrl: 'https://www.patreon.com/TwistedMexi',
    patchNote: 'Expandable BuildBuy Catalog modifies Build Mode UI and can blank the catalog when outdated.'
  },
  {
    id: 'more-traits-cas',
    displayName: 'More Traits in CAS',
    category: 'ui',
    patterns: ['more_traits_in_cas', 'more traits in cas', 'moretraitsincas'],
    checkUrl: 'https://www.patreon.com/thepancake1',
    patchNote: 'More Traits in CAS modifies Create-a-Sim UI panels and often needs a fresh version after updates.',
    hiatusNote: PANCAKE_HIATUS_NOTE
  },
  {
    id: 'xml-injector',
    displayName: 'XML Injector',
    category: 'core-library',
    patterns: ['xmlinjector', 'xml_injector', 'xml injector', 'scumbumbo_xmlinjector'],
    scriptEntryPatterns: ['xml_injector'],
    libraryOwnName: /^(?:scumbumbo[_ -]?)?xml[_ -]?injector(?:[_ -]?script)?(?:[_ .-]?v?\d+(?:[._-]\d+)*)?$/,
    libraryTopModules: ['xml_injector', 'xml_injector.py', 'xml_injector.pyc'],
    checkUrl: 'https://scumbumbomods.com/xml-injector',
    patchNote: 'XML Injector is a shared library that many other mods depend on — keep it up to date first.'
  },
  {
    id: 'lot51-core',
    displayName: 'Lot 51 Core Library',
    category: 'core-library',
    patterns: ['lot51_core', 'lot51 core', 'lot51core'],
    scriptEntryPatterns: ['lot51_core'],
    libraryOwnName: /^lot51[_ -]?core(?:[_ -]?library)?(?:[_ .-]?v?\d+(?:[._-]\d+)*)?$/,
    libraryTopModules: ['lot51_core', 'lot51_core.py', 'lot51_core.pyc'],
    checkUrl: 'https://lot51.cc/core',
    patchNote: 'Lot 51 Core Library powers many gameplay mods — if it is outdated, dependent mods stop working.'
  },
  {
    id: 'sims4communitylib',
    displayName: 'Sims 4 Community Library',
    category: 'core-library',
    patterns: ['sims4communitylib', 's4cl', 'sims 4 community library'],
    scriptEntryPatterns: ['sims4communitylib'],
    libraryOwnName: /^(?:sims4communitylib|s4cl)(?:[_ .-]?v?\d+(?:[._-]\d+)*)?$/,
    libraryTopModules: ['sims4communitylib', 'sims4communitylib.py', 'sims4communitylib.pyc'],
    checkUrl: 'https://www.curseforge.com/sims4/mods/sims-4-community-library',
    patchNote: 'Sims 4 Community Library is a core dependency for several major script mods.'
  },
  {
    id: 'mccc',
    displayName: 'MC Command Center',
    category: 'script',
    patterns: ['mc_cmd_center', 'mc command center', 'mccc', 'mc_woohoo'],
    scriptEntryPatterns: ['mc_cmd_center', 'mc_settings'],
    checkUrl: 'https://deaderpool-mccc.com/',
    patchNote: 'MC Command Center is a large script mod; check Deaderpool after every Sims 4 update.'
  },
  {
    id: 'better-exceptions',
    displayName: 'Better Exceptions',
    category: 'script',
    patterns: ['betterexceptions', 'better exceptions', 'tmex-betterexceptions'],
    scriptEntryPatterns: ['tmex_betterexceptions', 'betterexceptions'],
    checkUrl: 'https://www.patreon.com/TwistedMexi',
    patchNote: 'Better Exceptions is a diagnostic script mod; keep it updated so scans stay accurate.'
  },
  {
    id: 'wickedwhims',
    displayName: 'WickedWhims',
    category: 'script',
    patterns: ['wickedwhims', 'wicked whims', 'turbodriver_wickedwhims'],
    scriptEntryPatterns: ['wickedwhims'],
    checkUrl: 'https://turbodriver.itch.io/wickedwhims',
    patchNote: 'WickedWhims is a major script mod that frequently updates alongside Sims 4 patches.'
  },
  {
    id: 'wonderfulwhims',
    displayName: 'WonderfulWhims',
    category: 'script',
    patterns: ['wonderfulwhims', 'wonderful whims', 'turbodriver_wonderfulwhims'],
    scriptEntryPatterns: ['wonderfulwhims'],
    checkUrl: 'https://turbodriver.itch.io/wonderfulwhims',
    patchNote: 'WonderfulWhims is a major script mod; check for a fresh version after game updates.'
  },
  {
    id: 'basemental',
    displayName: 'Basemental Mods',
    category: 'script',
    patterns: ['basemental'],
    scriptEntryPatterns: ['basemental'],
    checkUrl: 'https://basementalcc.com/',
    patchNote: 'Basemental script mods commonly need an update after major Sims 4 patches.'
  },
  {
    id: 'lumpinou-rpo',
    displayName: 'Lumpinou RPO / Toolbox',
    category: 'script',
    patterns: ['lumpinou', 'woohoo_wellness', 'rpo_collection'],
    scriptEntryPatterns: ['lumpinou'],
    checkUrl: 'https://www.patreon.com/lumpinou',
    patchNote: 'Lumpinou gameplay mods rely on script modules and often receive quick patch updates.'
  },
  {
    id: 'sacrificial',
    displayName: 'Sacrificial Mods',
    category: 'script',
    patterns: ['sacrificial', 'extremeviolence', 'lifetragedies', 'passionate_romance'],
    scriptEntryPatterns: ['sacrificial'],
    checkUrl: 'https://www.sacrificialmods.com/downloads.html',
    patchNote: 'Sacrificial script mods need both their .ts4script and matching .package files updated together.'
  },
  {
    id: 'simrealist',
    displayName: 'SimRealist Mods',
    category: 'script',
    patterns: ['simrealist', 'snbank', 'privatepractice', 'mortem', 'r_e_simrealist'],
    scriptEntryPatterns: ['simrealist', 'snb_'],
    checkUrl: 'https://www.simrealist.com/',
    patchNote: 'SimRealist checks each of its mods after a Sims 4 patch and lists which ones still work.'
  },
  {
    id: 'littlemssam',
    displayName: 'LittleMsSam Mods',
    category: 'script',
    patterns: ['littlemssam', 'lms_'],
    scriptEntryPatterns: ['littlemssam', 'lms_'],
    checkUrl: 'https://www.curseforge.com/members/littlemssam/projects',
    patchNote: 'LittleMsSam updates small gameplay tweaks frequently after patches.'
  },
  {
    id: 'pandasama',
    displayName: 'PandaSama Mods',
    category: 'script',
    patterns: ['pandasama', 'realistic_childbirth'],
    scriptEntryPatterns: ['pandasama'],
    checkUrl: 'https://www.pandasama.com/',
    patchNote: 'PandaSama gameplay mods often need XML Injector and a fresh update after patches.'
  }
]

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
  'www.pandasama.com'
])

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
export function matchKnownMod(group: ModGroup, groupFiles: readonly ModFile[]): KnownModSignature | null {
  return matchingSignatures(group, groupFiles)[0] ?? null
}

/**
 * Every known UI mod in a group, by the same rules as matchKnownMod: a folder can hold UI Cheats and More Columns
 * side by side, and each needs its own check.
 */
export function matchKnownUiMods(group: ModGroup, groupFiles: readonly ModFile[]): KnownModSignature[] {
  return matchingSignatures(group, groupFiles).filter((sig) => sig.category === 'ui')
}

/**
 * Every signature the group's installed mod file names, script entries or CurseForge name match, in KNOWN_MODS order.
 * Only .package and .ts4script files count: a mod still sitting in its zip is not installed, and a group with none
 * installed matches nothing, not even by its CurseForge name.
 */
function matchingSignatures(group: ModGroup, groupFiles: readonly ModFile[]): KnownModSignature[] {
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

  return KNOWN_MODS.filter((sig) => {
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

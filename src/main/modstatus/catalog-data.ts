import type {
  CurseForgeLinkMode,
  GameVersionPrefix,
  KnownModSignature,
  KnownPatch,
  PerUpdateNote
} from './catalog.ts'

const PANCAKE_HIATUS_NOTE =
  'Its creator paused updates on November 2, 2026, so a fix for a new Sims 4 patch may not come.'

export const SCARLETS_REALM_URL = 'https://scarletsrealm.com/the-mod-list/'

/** Newest Sims 4 game version the bundled catalog has been checked against. */
export const CATALOG_CHECKED_FOR: GameVersionPrefix | null = '1.130'

/** How main builds CurseForge mod links from local AddonGameInstance.json metadata. */
export const CURSEFORGE_LINK_MODE: CurseForgeLinkMode = 'project'

/** Verified EA patch release dates (docs/research/v100-sonnet-verification.md B5). */
export const KNOWN_PATCHES: readonly KnownPatch[] = [
  {
    version: '1.129',
    releasedOn: '2026-10-27',
    sourceUrl:
      'https://forums.ea.com/discussions/the-sims-4-mods-and-custom-content-en/broken-and-updated-sims-4-mods-and-cc-patch-1-129-oct-27-2026/13830311'
  },
  {
    version: '1.130',
    releasedOn: '2026-12-01',
    sourceUrl:
      'https://forums.ea.com/discussions/the-sims-4-mods-and-custom-content-en/broken-and-updated-sims-4-mods-and-cc-patch-1-130-dec-1-2026/13826347'
  }
]

/** Whole-update advisories (empty for 1.130: no EA-side break is backed). */
export const PER_UPDATE_NOTES: readonly PerUpdateNote[] = []

export const KNOWN_MODS: readonly KnownModSignature[] = [
  {
    id: 'ui-cheats',
    displayName: 'UI Cheats Extension',
    category: 'ui',
    patterns: ['ui_cheats_extension', 'ui cheats', 'uicheats', 'weerbesu_ui_cheats'],
    scriptEntryPatterns: ['ui_cheats'],
    checkUrl: 'https://www.patreon.com/weerbesu',
    patchNote: 'UI Cheats changes Live Mode menus and almost always needs an update after a Sims 4 patch.',
    check: null,
    removalRisk: null
  },
  {
    id: 'more-columns',
    displayName: 'More Columns in CAS',
    category: 'ui',
    patterns: ['more_cas_columns', 'more columns in cas', 'morecolumns', 'weerbesu_more_cas_columns'],
    checkUrl: 'https://www.patreon.com/weerbesu',
    patchNote: 'More Columns in CAS changes Create-a-Sim menus and frequently breaks after game updates.',
    check: null,
    removalRisk: null
  },
  {
    id: 'better-buildbuy',
    displayName: 'Better BuildBuy',
    category: 'ui',
    patterns: ['betterbuildbuy', 'better buildbuy', 'tmex-betterbuildbuy', 'tmex_betterbuildbuy'],
    scriptEntryPatterns: ['tmex_betterbuildbuy', 'betterbuildbuy'],
    checkUrl: 'https://www.patreon.com/TwistedMexi',
    patchNote: 'Better BuildBuy modifies Build Mode UI and commonly needs a patch-day update.',
    check: null,
    removalRisk: null
  },
  {
    id: 'tool',
    displayName: 'T.O.O.L. Mod',
    category: 'ui',
    patterns: ['tmex-tool', 'tmex_tool', 't.o.o.l', 'twistedmexi tool'],
    scriptEntryPatterns: ['tmex_tool'],
    checkUrl: 'https://www.patreon.com/TwistedMexi',
    patchNote: 'T.O.O.L. hooks into Build Mode and menu UI and often breaks after patches.',
    check: null,
    removalRisk: null
  },
  {
    id: 'color-sliders',
    displayName: 'Color Sliders for Sims 4',
    category: 'ui',
    patterns: ['colorsliders', 'color sliders', 'color_sliders', 'thepancake1-colorsliders', 'pancake1_colorsliders'],
    checkUrl: 'https://www.patreon.com/thepancake1',
    patchNote: 'Color Sliders alters CAS UI files and regularly breaks after CAS or UI patches.',
    hiatusNote: PANCAKE_HIATUS_NOTE,
    check: null,
    removalRisk: null
  },
  {
    id: 'expandable-catalog',
    displayName: 'Expandable BuildBuy Catalog',
    category: 'ui',
    patterns: ['expandablebuildbuy', 'expandable buildbuy', 'tmex-expandable'],
    checkUrl: 'https://www.patreon.com/TwistedMexi',
    patchNote: 'Expandable BuildBuy Catalog modifies Build Mode UI and can blank the catalog when outdated.',
    check: null,
    removalRisk: null
  },
  {
    id: 'more-traits-cas',
    displayName: 'More Traits in CAS',
    category: 'ui',
    patterns: ['more_traits_in_cas', 'more traits in cas', 'moretraitsincas'],
    checkUrl: 'https://www.patreon.com/thepancake1',
    patchNote: 'More Traits in CAS modifies Create-a-Sim UI panels and often needs a fresh version after updates.',
    hiatusNote: PANCAKE_HIATUS_NOTE,
    check: null,
    removalRisk: null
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
    patchNote: 'XML Injector is a shared library that many other mods depend on — keep it up to date first.',
    check: null,
    removalRisk: null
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
    patchNote: 'Lot 51 Core Library powers many gameplay mods — if it is outdated, dependent mods stop working.',
    check: null,
    removalRisk: null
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
    patchNote: 'Sims 4 Community Library is a core dependency for several major script mods.',
    curseForgeSearch: 'Sims 4 Community Library',
    check: null,
    removalRisk: null
  },
  {
    id: 'mccc',
    displayName: 'MC Command Center',
    category: 'script',
    patterns: ['mc_cmd_center', 'mc command center', 'mccc', 'mc_woohoo'],
    scriptEntryPatterns: ['mc_cmd_center', 'mc_settings'],
    checkUrl: 'https://deaderpool-mccc.com/',
    patchNote: 'MC Command Center is a large script mod; check Deaderpool after every Sims 4 update.',
    check: {
      gameVersion: '1.130',
      verdict: 'cleared',
      goodVersion: '2026.6.0',
      goodSince: '2026-10-25',
      sourceUrl:
        'https://forums.ea.com/discussions/the-sims-4-mods-and-custom-content-en/broken-and-updated-sims-4-mods-and-cc-patch-1-130-dec-1-2026/13826347/replies/13826364',
      checkedOn: '2026-12-02'
    },
    removalRisk: null
  },
  {
    id: 'better-exceptions',
    displayName: 'Better Exceptions',
    category: 'script',
    patterns: ['betterexceptions', 'better exceptions', 'tmex-betterexceptions'],
    scriptEntryPatterns: ['tmex_betterexceptions', 'betterexceptions'],
    checkUrl: 'https://twistedmexi.com/',
    patchNote: 'Better Exceptions is a diagnostic script mod; keep it updated so scans stay accurate.',
    check: null,
    removalRisk: null
  },
  {
    id: 'wickedwhims',
    displayName: 'WickedWhims',
    category: 'script',
    patterns: ['wickedwhims', 'wicked whims', 'turbodriver_wickedwhims'],
    scriptEntryPatterns: ['wickedwhims'],
    checkUrl: 'https://turbodriver.itch.io/wickedwhims',
    patchNote: 'WickedWhims is a major script mod that frequently updates alongside Sims 4 patches.',
    check: null,
    removalRisk: null
  },
  {
    id: 'wonderfulwhims',
    displayName: 'WonderfulWhims',
    category: 'script',
    patterns: ['wonderfulwhims', 'wonderful whims', 'turbodriver_wonderfulwhims'],
    scriptEntryPatterns: ['wonderfulwhims'],
    checkUrl: 'https://turbodriver.itch.io/wonderfulwhims',
    patchNote: 'WonderfulWhims is a major script mod; check for a fresh version after game updates.',
    check: null,
    removalRisk: null
  },
  {
    id: 'basemental',
    displayName: 'Basemental Mods',
    category: 'script',
    patterns: ['basemental'],
    scriptEntryPatterns: ['basemental'],
    checkUrl: 'https://basementalcc.com/',
    patchNote: 'Basemental script mods commonly need an update after major Sims 4 patches.',
    check: null,
    removalRisk: null
  },
  {
    id: 'lumpinou-rpo',
    displayName: 'Lumpinou RPO / Toolbox',
    category: 'script',
    patterns: ['lumpinou', 'woohoo_wellness', 'rpo_collection'],
    scriptEntryPatterns: ['lumpinou'],
    checkUrl: 'https://www.patreon.com/lumpinou',
    patchNote: 'Lumpinou gameplay mods rely on script modules and often receive quick patch updates.',
    check: null,
    removalRisk: null
  },
  {
    id: 'sacrificial',
    displayName: 'Sacrificial Mods',
    category: 'script',
    patterns: ['sacrificial', 'extremeviolence', 'lifetragedies', 'passionate_romance'],
    scriptEntryPatterns: ['sacrificial'],
    checkUrl: 'https://www.sacrificialmods.com/downloads.html',
    patchNote: 'Sacrificial script mods need both their .ts4script and matching .package files updated together.',
    check: null,
    removalRisk: null
  },
  {
    id: 'simrealist',
    displayName: 'SimRealist Mods',
    category: 'script',
    patterns: ['simrealist', 'snbank', 'privatepractice', 'mortem', 'r_e_simrealist'],
    scriptEntryPatterns: ['simrealist', 'snb_'],
    checkUrl: 'https://www.simrealist.com/',
    patchNote: 'SimRealist checks each of its mods after a Sims 4 patch and lists which ones still work.',
    check: null,
    removalRisk: null
  },
  {
    id: 'littlemssam',
    displayName: 'LittleMsSam Mods',
    category: 'script',
    patterns: ['littlemssam', 'lms_'],
    scriptEntryPatterns: ['littlemssam', 'lms_'],
    checkUrl: 'https://www.curseforge.com/members/littlemssam/projects',
    patchNote: 'LittleMsSam updates small gameplay tweaks frequently after patches.',
    curseForgeSearch: 'LittleMsSam',
    check: null,
    removalRisk: null
  },
  {
    id: 'pandasama',
    displayName: 'PandaSama Mods',
    category: 'script',
    patterns: ['pandasama', 'realistic_childbirth'],
    scriptEntryPatterns: ['pandasama'],
    checkUrl: 'https://www.pandasama.com/',
    patchNote: 'PandaSama gameplay mods often need XML Injector and a fresh update after patches.',
    check: null,
    removalRisk: null
  }
]

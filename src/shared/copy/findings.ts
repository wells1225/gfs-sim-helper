// The words she reads on each finding card. One function per rule, built from counts and mod names only:
// paths, module names and category ids belong in Finding.evidence, never here.
import type { LogKind, ModGroup } from '../model.ts'

export interface FindingWords {
  title: string
  detail: string
}

/** A mod as she knows it: its CurseForge name, its folder in Mods, or its file name. */
export type ModName = Pick<ModGroup, 'label' | 'source'>

function capitalize(text: string): string {
  return text.charAt(0).toUpperCase() + text.slice(1)
}

function modPhrase(mod: ModName): { name: string; it: 'it' | 'they'; itObject: 'it' | 'them' } {
  if (mod.source === 'folder') return { name: `the mods in your “${mod.label}” folder`, it: 'they', itObject: 'them' }
  if (mod.source === 'loose') return { name: `“${mod.label}”`, it: 'it', itObject: 'it' }
  return { name: mod.label, it: 'it', itObject: 'it' }
}

function itThem(count: number): 'it' | 'them' {
  return count === 1 ? 'it' : 'them'
}

export function modsOffWords(input: { modsOff: boolean; scriptModsOff: boolean }): FindingWords {
  const saveWarning = "Don't save your game until mods are back on. Saving now may remove CC and mod items from your save."
  if (input.modsOff && input.scriptModsOff) {
    return {
      title: 'Your mods and script mods are turned off',
      detail: `The game turns mods off after most updates, so this is common on patch day. ${saveWarning}`
    }
  }
  if (input.modsOff) {
    return {
      title: 'Your mods are turned off',
      detail: `The game's “Enable Custom Content and Mods” setting is off, so none of your mods are loading. ${saveWarning}`
    }
  }
  return {
    title: 'Script mods are turned off',
    detail: `The game's “Script Mods Allowed” setting is off, so no script mods can run. ${saveWarning}`
  }
}

export function folderInOneDriveWords(): FindingWords {
  return {
    title: 'Your Sims folder is inside OneDrive',
    detail:
      'OneDrive keeps syncing files while the game is using them, which can make mods go missing or keep the game from starting. Many players have this and never notice, but if something seems wrong it is worth testing with OneDrive paused while you play.'
  }
}

export function twoSimsFoldersWords(input: { folderCount: number }): FindingWords {
  return {
    title: 'There is more than one Sims 4 folder on this PC',
    detail: `We found ${input.folderCount} Sims 4 folders. The game only uses one of them, so it is worth making sure we are checking the one your game really uses.`
  }
}

const LOG_PHRASE: Record<Exclude<LogKind, 'crash'>, string> = {
  exception: 'Your last exception log',
  uiException: 'Your UI exception log',
  betterExceptions: 'Your Better Exceptions report',
  mccc: "MCCC's error log"
}

export function logNamesModWords(input: { mod: ModName; logKinds: Exclude<LogKind, 'crash'>[] }): FindingWords {
  const mod = modPhrase(input.mod)
  const kinds = [...new Set(input.logKinds)]
  const logs = kinds.length === 1 ? `${LOG_PHRASE[kinds[0]!]} mentions` : 'Your error logs mention'
  return {
    title: `${capitalize(mod.name)} may be causing errors`,
    detail: `${logs} a file from ${mod.name}, so ${mod.it} may be part of the problem. That is a strong clue, not proof: one mod's error can show up while a different mod is the real cause. Setting ${mod.itObject} aside for a while is a safe way to test.`
  }
}

export function scriptTooDeepWords(input: { count: number }): FindingWords {
  const one = input.count === 1
  return {
    title: one
      ? 'A script mod is buried too deep in folders'
      : `${input.count} script mods are buried too deep in folders`,
    detail: `The game only runs script mods that sit right in the Mods folder or one folder down. Right now it is skipping ${one ? 'this one' : 'these'}. Moving ${itThem(input.count)} nearer the top of your mods folder fixes that.`
  }
}

export function packageTooDeepWords(input: { count: number; maxDepth: number }): FindingWords {
  const one = input.count === 1
  const reach =
    input.maxDepth === 0
      ? 'only looks in the Mods folder itself, not in folders inside it'
      : input.maxDepth === 1
        ? 'only looks one folder down inside Mods'
        : `only looks ${input.maxDepth} folders down inside Mods`
  return {
    title: one ? 'A CC file is too deep in folders to load' : `${input.count} CC files are too deep in folders to load`,
    detail: `On this PC the game ${reach}. ${one ? 'This package file sits' : 'These package files sit'} deeper, so the game skips ${itThem(input.count)}. Moving ${itThem(input.count)} into a folder nearer the top of your mods folder lets the game find ${itThem(input.count)}.`
  }
}

export function archiveInModsWords(input: { count: number }): FindingWords {
  const one = input.count === 1
  return {
    title: one ? 'A zipped file is in your mods folder' : `${input.count} zipped files are in your mods folder`,
    detail: `The game can't open .zip, .rar or .7z files, so whatever is inside ${one ? 'it' : 'them'} isn't loading. To use ${one ? 'the mod inside, unzip it' : 'the mods inside, unzip them'} into your mods folder. Otherwise ${one ? 'it is' : 'they are'} safe to set aside.`
  }
}

export function brokenPackageWords(input: { count: number }): FindingWords {
  const one = input.count === 1
  return {
    title: one ? 'A mod file is broken' : `${input.count} mod files are broken`,
    detail: `${one ? 'This file looks' : 'These files look'} damaged or incomplete, so the game may be unable to read ${itThem(input.count)}. Broken CC and mods like this can make the game crash. Setting ${itThem(input.count)} aside is safe, and you can download a fresh copy from where you got ${itThem(input.count)}.`
  }
}

const GAME_NAME = { sims2: 'The Sims 2', sims3: 'The Sims 3', simcity: 'SimCity' } as const

export function wrongGamePackageWords(input: { count: number; games: ('sims2' | 'sims3' | 'simcity' | 'unknown')[] }): FindingWords {
  const one = input.count === 1
  const known = [...new Set(input.games)]
  const made =
    known.length === 1 && known[0] !== 'unknown' ? `made for ${GAME_NAME[known[0]!]}` : 'made for a different game, like The Sims 3'
  return {
    title: one ? 'A CC file is from a different Sims game' : `${input.count} CC files are from a different Sims game`,
    detail: `${one ? 'This package file was' : 'These package files were'} ${made}. The Sims 4 can't use ${itThem(input.count)}, and files like this can mess up your game. Setting ${itThem(input.count)} aside is safe.`
  }
}

export function duplicateFilesWords(input: { extraCount: number }): FindingWords {
  const one = input.extraCount === 1
  return {
    title: one ? 'A mod file is in your mods folder twice' : `${input.extraCount} mod files are extra copies`,
    detail: `${one ? 'One file is an exact copy of another file' : `${input.extraCount} files are exact copies of other files`} in your mods folder. Two copies of the same mod can clash and cause errors. Setting the extra ${one ? 'copy' : 'copies'} aside leaves one of each in place.`
  }
}

export function scriptOlderThanUpdateWords(input: { count: number }): FindingWords {
  const one = input.count === 1
  return {
    title: one
      ? 'A script mod is older than your last game update'
      : `${input.count} script mods are older than your last game update`,
    detail: `Script mods made before a game update sometimes stop working until their creator updates them. This is only a hint, not proof: plenty of older script mods still work fine. If the game keeps crashing, check ${one ? 'this one' : 'these'} for an update first.`
  }
}

export function staleThumbnailCacheWords(): FindingWords {
  return {
    title: 'The thumbnail cache is older than your latest mod change',
    detail:
      'Clearing the cache after changing mods is a quick thing worth trying: it can help the game show them properly. The game rebuilds these files on its own, so nothing is lost.'
  }
}

export function crashWithoutCauseWords(input: { crashCount: number; hasMods: boolean }): FindingWords {
  const logPhrase = input.crashCount === 1 ? 'log only says' : 'logs only say'
  if (!input.hasMods) {
    return {
      title: 'The game crashed, and there are no mods in your mods folder',
      detail: `The crash ${logPhrase} when the game closed, not why. There are no mods in your mods folder right now, so a mod is unlikely to be the cause. Try Repair in the EA app to check your game files.`
    }
  }
  return {
    title: "The game crashed, but it didn't say which mod",
    detail: `The crash ${logPhrase} when the game closed, not why, so the game did not say which mod (if any) caused it. The 50/50 test can find it step by step, starting with script mods.`
  }
}

export function brokenResourceCfgWords(input: { problem: 'missing' | 'zero-depth' | 'unreadable' }): FindingWords {
  if (input.problem === 'missing') {
    return {
      title: 'Resource.cfg is missing from your mods folder',
      detail:
        'The Sims 4 uses a tiny file called Resource.cfg to know which folders inside Mods to load. Putting a fresh copy back helps your mods load properly.'
    }
  }
  if (input.problem === 'zero-depth') {
    return {
      title: 'Resource.cfg is stopping mods in subfolders from loading',
      detail:
        'Right now your Resource.cfg file only loads files sitting right at the top of Mods, so anything inside a subfolder is skipped. Repairing it restores the standard Sims 4 setting.'
    }
  }
  return {
    title: 'Resource.cfg could not be read properly',
    detail:
      'Your Resource.cfg file could not be opened, which can stop custom content and mods from loading. Close The Sims 4 and anything else using your Mods folder, restart your PC, then run a fresh check-up so the helper can look again.'
  }
}

export function knownUiModWords(input: { mod: ModName; reason: 'broken-ui' | 'ui-log' | 'outdated' }): FindingWords {
  const mod = modPhrase(input.mod)
  if (input.reason === 'ui-log') {
    return {
      title: `${capitalize(mod.name)} is a UI mod that often breaks menus`,
      detail: `Your game wrote a UI error log and ${mod.name} changes the game's menus or buttons. Setting ${mod.itObject} aside is the fastest way to see if your menus come back, while keeping your clothes and furniture untouched.`
    }
  }
  if (input.reason === 'broken-ui') {
    return {
      title: `${capitalize(mod.name)} changes menus and often breaks after updates`,
      detail: `When buttons or menus look blank or scrambled, UI mods like ${mod.name} are the #1 cause. Setting ${mod.itObject} aside safely tests if that fixes your screen while leaving your clothes and furniture untouched.`
    }
  }
  return {
    title: `${capitalize(mod.name)} may need an update after your game patch`,
    detail: `${capitalize(mod.name)} changes the game's UI and looks older than your latest Sims 4 update. UI mods almost always need a fresh version after a patch. Setting ${mod.itObject} aside until updated prevents broken menus.`
  }
}

export function missingDependencyWords(input: {
  libraryName: string
  dependentCount: number
  kind: 'library' | 'companion-package'
  modLabel?: string
}): FindingWords {
  if (input.kind === 'companion-package') {
    const label = input.modLabel ?? 'A script mod'
    return {
      title: `${label} looks like it is missing its package file`,
      detail: `This script mod usually comes with matching .package files from the same download, and none were found beside it. Re-download the mod and copy both the .ts4script and .package files into Mods.`
    }
  }
  const modsPhrase = input.dependentCount === 1 ? 'One of your mods' : `${input.dependentCount} of your mods`
  return {
    title: `${input.libraryName} looks missing`,
    detail: `${modsPhrase} appears to need ${input.libraryName} to work properly, and we didn't spot it in your mods folder. Downloading the latest ${input.libraryName} from its creator usually brings missing menus and interactions back.`
  }
}

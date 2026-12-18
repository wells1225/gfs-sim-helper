// The v1 rules. Each is a pure function from a scan to its findings (none, one, or one per group for log-names-mod).
import * as words from '../../shared/copy/findings.ts'
import type { FindingWords } from '../../shared/copy/findings.ts'
import type { Certainty, Finding, LogKind, ModFile, ModGroup, RelPath, RuleId, Scan, Severity } from '../../shared/model.ts'
import {
  isLibraryScriptFile,
  KNOWN_MODS,
  type KnownModSignature,
  matchKnownMod,
  matchKnownUiMods,
  patternMatchesText
} from '../modstatus/catalog.ts'
import { buildEntryIndex, type EntryOwner, matchHint } from './hints.ts'
import { culpritPackage } from './v09/culprit.ts'
import { cloudOnlyFiles, eaLaunchError } from './v09/savesafety.ts'
import { riskyScript, strayProgram } from './v09/scriptsafety.ts'

export type ScanInput = Omit<Scan, 'findings'>
export type Rule = (scan: ScanInput) => Finding[]

const RULE_KIND: Record<RuleId, { severity: Severity; certainty: Certainty }> = {
  'mods-off': { severity: 'stop', certainty: 'file-problem' },
  'broken-resource-cfg': { severity: 'stop', certainty: 'file-problem' },
  // A OneDrive path alone is normal (sol-crash-causes-rules.md, cause 13). The scan has no placeholder or access
  // evidence yet, so this stays a note; raise it only when such evidence is read.
  'folder-in-onedrive': { severity: 'info', certainty: 'worth-testing' },
  'two-sims-folders': { severity: 'warn', certainty: 'worth-testing' },
  'log-names-mod': { severity: 'warn', certainty: 'worth-testing' }, // frame-to-file match is inferred (fable-files-logs-safety.md)
  'known-ui-mod': { severity: 'warn', certainty: 'likely' },
  'missing-dependency': { severity: 'warn', certainty: 'likely' },
  'script-too-deep': { severity: 'warn', certainty: 'file-problem' },
  'package-too-deep': { severity: 'warn', certainty: 'file-problem' },
  'archive-in-mods': { severity: 'warn', certainty: 'file-problem' },
  'broken-package': { severity: 'warn', certainty: 'file-problem' },
  'wrong-game-package': { severity: 'warn', certainty: 'file-problem' },
  'duplicate-files': { severity: 'warn', certainty: 'file-problem' },
  'script-older-than-update': { severity: 'info', certainty: 'worth-testing' },
  'stale-thumbnail-cache': { severity: 'info', certainty: 'worth-testing' }, // a date compare, not a recorded mod change
  'crash-without-cause': { severity: 'warn', certainty: 'worth-testing' },
  'ea-launch-error': { severity: 'info', certainty: 'likely' },
  'risky-script': { severity: 'stop', certainty: 'likely' },
  'culprit-package': { severity: 'warn', certainty: 'likely' },
  'stray-program': { severity: 'warn', certainty: 'file-problem' },
  'cloud-only-files': { severity: 'warn', certainty: 'likely' }
}

export const DEFAULT_PACKAGE_DEPTH = 5 // what the game writes into a fresh Resource.cfg

function finding(
  rule: RuleId,
  text: FindingWords,
  parts: Partial<Pick<Finding, 'id' | 'evidence' | 'files' | 'groupIds' | 'fixes' | 'next'>> = {}
): Finding {
  return {
    id: parts.id ?? rule,
    rule,
    ...RULE_KIND[rule],
    title: text.title,
    detail: text.detail,
    evidence: parts.evidence ?? [],
    files: parts.files ?? [],
    groupIds: parts.groupIds ?? [],
    fixes: parts.fixes ?? [],
    next: parts.next ?? 'none'
  }
}

function groupIdsOf(files: readonly ModFile[]): string[] {
  return [...new Set(files.map((f) => f.groupId))]
}

function isMod(file: ModFile): boolean {
  return file.kind === 'package' || file.kind === 'script'
}

function timeOf(iso: string): number {
  return Date.parse(iso) // NaN for a bad date, which every comparison below treats as false
}

function isoOf(date: Date): string {
  return Number.isNaN(date.getTime()) ? 'unknown' : date.toISOString()
}

function depthNote(file: ModFile): string {
  return `${file.relPath} (${file.depth} ${file.depth === 1 ? 'folder' : 'folders'} deep)`
}

export const modsOff: Rule = (scan) => {
  const options = scan.facts.options
  if (options.status !== 'ok') return []
  const modsAreOff = options.mods === 'off' && scan.inventory.files.some(isMod)
  const scriptModsAreOff = options.scriptMods === 'off' && scan.inventory.files.some((f) => f.kind === 'script')
  if (!modsAreOff && !scriptModsAreOff) return []
  return [
    finding('mods-off', words.modsOffWords({ modsOff: modsAreOff, scriptModsOff: scriptModsAreOff }), {
      evidence: [
        ...(modsAreOff ? ['Options.ini: modsdisabled = 1'] : []),
        ...(scriptModsAreOff ? ['Options.ini: scriptmodsenabled = 0'] : [])
      ],
      fixes: [{ fix: 'turn-mods-on' }]
    })
  ]
}

export const folderInOneDrive: Rule = (scan) =>
  scan.folder.inOneDrive
    ? [finding('folder-in-onedrive', words.folderInOneDriveWords(), { evidence: [`Sims folder: ${scan.folder.path}`] })]
    : []

export const twoSimsFolders: Rule = (scan) => {
  if (scan.otherFolders.length === 0) return []
  return [
    finding('two-sims-folders', words.twoSimsFoldersWords({ folderCount: scan.otherFolders.length + 1 }), {
      evidence: [
        `Checking: ${scan.folder.path}`,
        ...scan.otherFolders.map((f) => `Also found: ${f.path} (newest file ${isoOf(f.newestFileAt)})`)
      ],
      next: 'pick-folder'
    })
  ]
}

type ErrorLogKind = Exclude<LogKind, 'crash'>

export const logNamesMod: Rule = (scan) => {
  const index = buildEntryIndex(scan.inventory.files)
  if (index.size === 0) return []
  type Named = { kinds: ErrorLogKind[]; owners: Map<RelPath, EntryOwner>; evidence: string[] }
  const named = new Map<string, Named>()
  for (const log of scan.logs) {
    if (log.kind === 'crash') continue // a crash log has no traceback, so it never names a mod
    const kind = log.kind
    const logTime = timeOf(log.fileModifiedAt)
    for (const hint of log.modHints) {
      // A log older than the named script file does not count for it (the mod was updated after the error).
      const owners = matchHint(hint, index).filter((owner) => !(logTime < timeOf(owner.modifiedAt)))
      if (owners.length === 0) continue
      const groupId = owners[0]!.groupId
      const entry: Named = named.get(groupId) ?? { kinds: [], owners: new Map(), evidence: [] }
      named.set(groupId, entry)
      entry.kinds.push(kind)
      for (const owner of owners) {
        entry.owners.set(owner.file, owner)
        entry.evidence.push(
          `${log.file}${log.categoryId ? ` (${log.categoryId})` : ''}: mod frame ${hint} matches ${owner.entry} in ${owner.file}`
        )
      }
    }
  }
  const groups = new Map<string, ModGroup>(scan.inventory.groups.map((g) => [g.id, g]))
  return [...named]
    .map(([groupId, found]) => {
      const group = groups.get(groupId)
      // Every file has a group (contracts.md). If one is ever missing, name the file, never the group id.
      const mod = group ?? { label: fileNameOf([...found.owners.keys()][0]!), source: 'loose' as const }
      return finding('log-names-mod', words.logNamesModWords({ mod, logKinds: found.kinds }), {
        id: `log-names-mod:${groupId}`,
        evidence: [...new Set(found.evidence)],
        files: [...found.owners.keys()],
        groupIds: [groupId],
        fixes: [{ fix: 'disable-group', groupId }]
      })
    })
    .sort((a, b) => {
      const byLabel = labelOf(groups, a).localeCompare(labelOf(groups, b), 'en', { sensitivity: 'base' })
      return byLabel !== 0 ? byLabel : a.id < b.id ? -1 : a.id > b.id ? 1 : 0
    })
}

function fileNameOf(relPath: RelPath): string {
  return relPath.slice(relPath.lastIndexOf('/') + 1).replace(/\.[^.]*$/, '')
}

function labelOf(groups: ReadonlyMap<string, ModGroup>, f: Finding): string {
  return groups.get(f.groupIds[0]!)?.label ?? f.groupIds[0]!
}

export const scriptTooDeep: Rule = (scan) => {
  const deep = scan.inventory.files.filter((f) => f.kind === 'script' && f.depth > 1)
  if (deep.length === 0) return []
  const files = deep.map((f) => f.relPath)
  return [
    finding('script-too-deep', words.scriptTooDeepWords({ count: deep.length }), {
      evidence: deep.map(depthNote),
      files,
      groupIds: groupIdsOf(deep),
      fixes: [{ fix: 'move-script-up', files }]
    })
  ]
}

export const packageTooDeep: Rule = (scan) => {
  const cfg = scan.inventory.resourceCfg
  if (cfg.status === 'unreadable') return []
  // A Resource.cfg that loads no folder at all is broken: broken-resource-cfg repairs it. Moving every package up
  // to the top of Mods instead would flatten all of her CC. A custom one that loads folders by name
  // (`Overrides/High/*.package`) loads more than its wildcard depth says, so nothing it loads is moved.
  if (cfg.status === 'ok' && (cfg.maxPackageDepth === 0 || cfg.hasNamedSubfolders)) return []
  const maxDepth = cfg.status === 'ok' ? cfg.maxPackageDepth : DEFAULT_PACKAGE_DEPTH
  const deep = scan.inventory.files.filter((f) => f.kind === 'package' && f.depth > maxDepth)
  if (deep.length === 0) return []
  const files = deep.map((f) => f.relPath)
  return [
    finding('package-too-deep', words.packageTooDeepWords({ count: deep.length, maxDepth }), {
      evidence: [
        cfg.status === 'ok'
          ? `Resource.cfg loads packages up to ${maxDepth} folders deep`
          : `Resource.cfg is missing; the game's default is ${maxDepth} folders deep`,
        ...deep.map(depthNote)
      ],
      files,
      groupIds: groupIdsOf(deep),
      fixes: [{ fix: 'move-package-up', files }]
    })
  ]
}

function setAsideRule(rule: RuleId, matched: ModFile[], text: FindingWords, evidence: (file: ModFile) => string): Finding[] {
  if (matched.length === 0) return []
  const files = matched.map((f) => f.relPath)
  return [finding(rule, text, { evidence: matched.map(evidence), files, groupIds: groupIdsOf(matched), fixes: [{ fix: 'set-aside-files', files }] })]
}

export const archiveInMods: Rule = (scan) => {
  const archives = scan.inventory.files.filter((f) => f.kind === 'archive')
  return setAsideRule('archive-in-mods', archives, words.archiveInModsWords({ count: archives.length }), (f) => f.relPath)
}

function brokenNote(file: ModFile): string | null {
  if (file.kind === 'package' && file.dbpf.status === 'broken') return `${file.relPath}: ${file.dbpf.problem} (${file.dbpf.detail})`
  if (file.kind === 'script' && file.script.status === 'broken') return `${file.relPath}: ${file.script.detail}`
  return null // 'unreadable' is never "broken": the file may only be locked
}

export const brokenPackage: Rule = (scan) => {
  const broken = scan.inventory.files.filter((f) => brokenNote(f) !== null)
  return setAsideRule('broken-package', broken, words.brokenPackageWords({ count: broken.length }), (f) => brokenNote(f)!)
}

export const wrongGamePackage: Rule = (scan) => {
  const wrong = scan.inventory.files.flatMap((f) => (f.kind === 'package' && f.dbpf.status === 'wrong-game' ? [{ file: f, dbpf: f.dbpf }] : []))
  return setAsideRule(
    'wrong-game-package',
    wrong.map((w) => w.file),
    words.wrongGamePackageWords({ count: wrong.length, games: wrong.map((w) => w.dbpf.game) }),
    (f) => {
      const dbpf = wrong.find((w) => w.file === f)!.dbpf
      return `${f.relPath}: package version ${dbpf.major}.${dbpf.minor} (${dbpf.game})`
    }
  )
}

const BACKUP_WORDS = new Set(['backup', 'backups', 'bak', 'copy', 'copies', 'old', 'older'])

/** 'BackupCopy' and 'my_old mods' are backup folders; 'Household' and 'Gold' are not. */
function isBackupFolderName(folder: string): boolean {
  const tokens = folder.replace(/(\p{Ll})(?=\p{Lu})/gu, '$1 ').split(/\P{L}+/u)
  return tokens.some((word) => BACKUP_WORDS.has(word.toLowerCase()))
}

function inBackupFolder(file: ModFile): boolean {
  return file.relPath.split('/').slice(0, -1).some(isBackupFolderName)
}

function byName(a: ModFile, b: ModFile): number {
  const left = a.relPath.toLowerCase()
  const right = b.relPath.toLowerCase()
  if (left !== right) return left < right ? -1 : 1
  return a.relPath < b.relPath ? -1 : a.relPath > b.relPath ? 1 : 0
}

export const duplicateFiles: Rule = (scan) => {
  const curseForgeGroups = new Set(scan.inventory.groups.filter((g) => g.source === 'curseforge').map((g) => g.id))
  const bySha = new Map<string, ModFile[]>()
  for (const file of scan.inventory.files) {
    if (!isMod(file) || file.hash.status !== 'hashed') continue
    const copies = bySha.get(file.hash.sha256)
    if (copies) copies.push(file)
    else bySha.set(file.hash.sha256, [file])
  }
  // Keep the CurseForge-tracked copy, then a copy not under a folder named as a backup, copy or old, then the shallower depth, then by name.
  const keepOrder = (a: ModFile, b: ModFile) =>
    Number(curseForgeGroups.has(b.groupId)) - Number(curseForgeGroups.has(a.groupId)) ||
    Number(inBackupFolder(a)) - Number(inBackupFolder(b)) ||
    a.depth - b.depth ||
    byName(a, b)
  const sets = [...bySha.values()].filter((copies) => copies.length > 1).map((copies) => [...copies].sort(keepOrder))
  if (sets.length === 0) return []
  sets.sort((a, b) => byName(a[0]!, b[0]!))
  const all = sets.flat()
  const extras = sets.flatMap((copies) => copies.slice(1))
  return [
    finding('duplicate-files', words.duplicateFilesWords({ extraCount: extras.length }), {
      evidence: sets.flatMap((copies) => [`Keeps: ${copies[0]!.relPath}`, ...copies.slice(1).map((f) => `Extra copy: ${f.relPath}`)]),
      files: all.map((f) => f.relPath),
      groupIds: groupIdsOf(all),
      fixes: [{ fix: 'set-aside-files', files: extras.map((f) => f.relPath) }]
    })
  ]
}

export const scriptOlderThanUpdate: Rule = (scan) => {
  const updatedAt = scan.facts.gameUpdatedAt
  if (updatedAt === null) return []
  const old = scan.inventory.files.filter((f) => f.kind === 'script' && timeOf(f.modifiedAt) < timeOf(updatedAt))
  if (old.length === 0) return []
  return [
    finding('script-older-than-update', words.scriptOlderThanUpdateWords({ count: old.length }), {
      evidence: [`Game updated: ${updatedAt}`, ...old.map((f) => `${f.relPath}: ${f.modifiedAt}`)],
      files: old.map((f) => f.relPath),
      groupIds: groupIdsOf(old)
    })
  ]
}

export const staleThumbnailCache: Rule = (scan) => {
  const cacheAt = scan.facts.thumbCacheAt
  if (cacheAt === null) return []
  let newest: ModFile | null = null
  let newestTime = -Infinity
  for (const file of scan.inventory.files) {
    if (!isMod(file)) continue
    const modified = timeOf(file.modifiedAt)
    if (Number.isNaN(modified)) continue
    if (newest === null || modified > newestTime) {
      newest = file
      newestTime = modified
    }
  }
  if (newest === null || !(newestTime > timeOf(cacheAt))) return []
  return [
    finding('stale-thumbnail-cache', words.staleThumbnailCacheWords(), {
      evidence: [`localthumbcache.package: ${cacheAt}`, `Newest mod: ${newest.relPath} (${newest.modifiedAt})`],
      fixes: [{ fix: 'clear-caches' }]
    })
  ]
}

export const crashWithoutCause: Rule = (scan) => {
  const crashes = scan.logs.filter((l) => l.kind === 'crash')
  if (crashes.length === 0 || logNamesMod(scan).length > 0) return []
  const hasMods = scan.inventory.files.some(isMod)
  return [
    finding('crash-without-cause', words.crashWithoutCauseWords({ crashCount: crashes.length, hasMods }), {
      evidence: crashes.map(
        (l) => `${l.file}: crash at ${l.createdLocal ?? l.fileModifiedAt}${l.gameVersion ? `, game ${l.gameVersion}` : ''}`
      ),
      next: hasMods ? 'fifty-fifty' : 'none'
    })
  ]
}

export const brokenResourceCfg: Rule = (scan) => {
  if (scan.inventory.modsDirState !== 'present') return []
  const cfg = scan.inventory.resourceCfg
  let problem: 'missing' | 'zero-depth' | 'unreadable'
  let evidence: string
  if (cfg.status === 'unreadable') {
    problem = 'unreadable'
    evidence = `Mods/Resource.cfg could not be read: ${cfg.detail}`
  } else if (cfg.status === 'ok' && cfg.maxPackageDepth === 0 && !cfg.hasNamedSubfolders) {
    // A custom file that loads named folders (PackedFile Overrides/*.package) is her choice, never replaced.
    problem = 'zero-depth'
    evidence = 'Mods/Resource.cfg loads packages only at the top of Mods, none in folders'
  } else if (cfg.status === 'missing' && scan.inventory.files.some(isMod)) {
    problem = 'missing'
    evidence = 'Mods/Resource.cfg is missing'
  } else {
    return []
  }
  // An unreadable file cannot be backed up before it is replaced, so the repair is refused: offer advice only.
  const fixes = problem === 'unreadable' ? [] : [{ fix: 'repair-resource-cfg' as const }]
  return [finding('broken-resource-cfg', words.brokenResourceCfgWords({ problem }), { evidence: [evidence], fixes })]
}

function filesByGroupOf(files: readonly ModFile[]): Map<string, ModFile[]> {
  const byGroup = new Map<string, ModFile[]>()
  for (const file of files) {
    const list = byGroup.get(file.groupId)
    if (list) list.push(file)
    else byGroup.set(file.groupId, [file])
  }
  return byGroup
}

function byGroupLabel(groups: ReadonlyMap<string, ModGroup>): (a: Finding, b: Finding) => number {
  return (a, b) => {
    const byLabel = labelOf(groups, a).localeCompare(labelOf(groups, b), 'en', { sensitivity: 'base' })
    return byLabel !== 0 ? byLabel : a.id < b.id ? -1 : a.id > b.id ? 1 : 0
  }
}

function baseNameOf(relPath: string): string {
  const path = relPath.toLowerCase().replaceAll('\\', '/')
  return path.slice(path.lastIndexOf('/') + 1)
}

/**
 * The file is the known mod by its own name or, for a script, by its zip entries. Folder names never count, so CC
 * she keeps in a "UI Cheats" folder is never taken for the UI mod.
 */
export function fileMatchesKnownMod(file: ModFile, sig: KnownModSignature): boolean {
  // A core library is only ever its own script: a snippet .package named after it is a mod that needs it.
  if (sig.category === 'core-library') return isLibraryScriptFile(file, sig)
  const name = baseNameOf(file.relPath)
  if (sig.patterns.some((pat) => patternMatchesText(name, pat))) return true
  if (file.kind === 'script' && file.script.status === 'ok' && sig.scriptEntryPatterns) {
    const entries = file.script.entries
    if (
      sig.scriptEntryPatterns.some((pat) =>
        entries.some((entry) => patternMatchesText(entry.toLowerCase().replaceAll('\\', '/'), pat))
      )
    ) {
      return true
    }
  }
  return false
}

/**
 * A known menu-changing mod, only when something says the menus are in trouble: she picked broken menus, the game
 * wrote a UI error log, or the mod is older than the game update. A healthy setup with UI Cheats stays quiet.
 * A group a log already names is left to log-names-mod, so one mod never gets two cards.
 * If a known UI mod sits inside a mixed top-level folder alongside unrelated CC/mods, only the matched UI files
 * are targeted via set-aside-files so clothes and furniture in that folder are never moved.
 */
export const knownUiMod: Rule = (scan) => {
  const brokenUi = scan.symptom === 'broken-ui'
  const uiLog = scan.logs.some((l) => l.kind === 'uiException')
  const updatedAt = scan.facts.gameUpdatedAt === null ? Number.NaN : timeOf(scan.facts.gameUpdatedAt)
  const byGroup = filesByGroupOf(scan.inventory.files)
  const candidates: {
    group: ModGroup
    sig: KnownModSignature
    files: ModFile[]
    matchedFiles: ModFile[]
    mixedFolder: boolean
    reason: 'broken-ui' | 'ui-log' | 'outdated'
  }[] = []
  for (const group of scan.inventory.groups) {
    const files = byGroup.get(group.id) ?? []
    const modFiles = files.filter(isMod)
    // Every known UI mod in the group gets its own check: fresh UI Cheats never hides an old More Columns beside it.
    const matchedUiSigs = matchKnownUiMods(group, files)
    const matchedEntries = matchedUiSigs.map((sig) => ({
      sig,
      matchedFiles: modFiles.filter((f) => fileMatchesKnownMod(f, sig))
    }))
    const hasOwnFileUiMatch = matchedEntries.some((entry) => entry.matchedFiles.length > 0)
    for (const { sig, matchedFiles } of matchedEntries) {
      // A folder with no file named like the mod: nothing says which files are the mod, so nothing is offered.
      if (group.source === 'folder' && matchedFiles.length === 0) continue
      // Drop label-only split UI matches with zero own files when another UI mod in the group owns installed files.
      if (hasOwnFileUiMatch && matchedFiles.length === 0) continue
      // Mixed when anything in the folder is not this mod, archives and other files too: moving the folder moves them.
      const matchedPaths = new Set(matchedFiles.map((f) => f.relPath.toLowerCase()))
      const allGroupPaths = new Set([...group.files.map((p) => p.toLowerCase()), ...files.map((f) => f.relPath.toLowerCase())])
      const mixedFolder = group.source === 'folder' && [...allGroupPaths].some((p) => !matchedPaths.has(p))
      const targetFiles = mixedFolder ? matchedFiles : modFiles
      // Same as Mod status: any of the mod's own files older than the update (a bad date or no update date never counts).
      const outdated = targetFiles.some((f) => timeOf(f.modifiedAt) < updatedAt)
      const reason = brokenUi ? 'broken-ui' : uiLog ? 'ui-log' : outdated ? 'outdated' : null
      if (reason === null) continue
      candidates.push({ group, sig, files: modFiles, matchedFiles, mixedFolder, reason })
    }
  }
  if (candidates.length === 0) return []
  const named = new Set(logNamesMod(scan).flatMap((f) => f.groupIds))
  return candidates
    .filter((c) => !named.has(c.group.id))
    .sort(
      (a, b) =>
        a.group.label.localeCompare(b.group.label, 'en', { sensitivity: 'base' }) ||
        a.sig.displayName.localeCompare(b.sig.displayName, 'en', { sensitivity: 'base' }) ||
        (a.group.id < b.group.id ? -1 : a.group.id > b.group.id ? 1 : 0)
    )
    .map(({ group, sig, files, matchedFiles, mixedFolder, reason }) => {
      const targetRelPaths = (mixedFolder ? matchedFiles : files).map((f) => f.relPath)
      const modName = mixedFolder ? { label: sig.displayName, source: 'curseforge' as const } : group
      return finding('known-ui-mod', words.knownUiModWords({ mod: modName, reason }), {
        // One id per mod in the group, so the next mod's card keeps its id after the first is set aside.
        id: `known-ui-mod:${group.id}:${sig.id}`,
        evidence: [
          `Known UI mod: ${sig.displayName}`,
          ...(mixedFolder ? [`Only targeting ${matchedFiles.length} matching UI file(s) inside mixed folder`] : []),
          reason === 'broken-ui'
            ? 'She said menus or buttons look broken'
            : reason === 'ui-log'
              ? `UI error log: ${scan.logs.filter((l) => l.kind === 'uiException').map((l) => l.file).join(', ')}`
              : `Game updated ${scan.facts.gameUpdatedAt}; a file of this mod is older`
        ],
        files: targetRelPaths,
        groupIds: [group.id],
        fixes: mixedFolder
          ? [{ fix: 'set-aside-files', files: targetRelPaths }]
          : [{ fix: 'disable-group', groupId: group.id }]
      })
    })
}

interface SharedLibrary {
  id: string // the catalog id
  name: string // what she reads
  refs: readonly string[] // lower-case names a dependent mentions in a file name or a script entry
}

const SHARED_LIBRARIES: readonly SharedLibrary[] = [
  {
    id: 'xml-injector',
    name: 'XML Injector',
    refs: ['xml_injector', 'xmlinjector']
  },
  {
    id: 'lot51-core',
    name: 'Lot 51 Core Library',
    refs: ['lot51_core', 'lot51core']
  }
]

// Known script mods that ship their .ts4script together with .package files from the same download.
const NEEDS_COMPANION_PACKAGE = new Set(['ui-cheats', 'better-buildbuy', 'tool', 'wickedwhims', 'wonderfulwhims', 'basemental', 'sacrificial'])

function lowerPath(relPath: string): string {
  return relPath.toLowerCase().replaceAll('\\', '/')
}

/** The file names the library by its own name or, for a script, its zip entries. The folders it sits in never count. */
function mentions(files: readonly ModFile[], refs: readonly string[]): boolean {
  return files.some((file) => {
    const name = baseNameOf(file.relPath)
    if (refs.some((ref) => name.includes(ref))) return true
    return file.kind === 'script' && file.script.status === 'ok' && file.script.entries.some((e) => refs.some((ref) => lowerPath(e).includes(ref)))
  })
}

/** A script that is the library itself, wherever it sits, by the catalog's own name and top-module test. */
function isLibraryScript(file: ModFile, library: SharedLibrary): boolean {
  const sig = KNOWN_MODS.find((m) => m.id === library.id)
  return !!sig && isLibraryScriptFile(file, sig)
}

/**
 * Read-only: a shared library that other mods mention but that is not installed, and a known script mod whose
 * .package files are missing. The library is installed when any script file is it by its own name or zip entries (a
 * "Script Mods" folder may hold it beside other mods). A snippet .package named after XML Injector is a mod that
 * needs it, never the library itself.
 */
export const missingDependency: Rule = (scan) => {
  const byGroup = filesByGroupOf(scan.inventory.files)
  const groups = new Map<string, ModGroup>(scan.inventory.groups.map((g) => [g.id, g]))
  const matched = new Map<string, KnownModSignature | null>()
  for (const group of scan.inventory.groups) matched.set(group.id, matchKnownMod(group, byGroup.get(group.id) ?? []))
  const out: Finding[] = []
  const installedModFiles = scan.inventory.files.filter(isMod)

  for (const library of SHARED_LIBRARIES) {
    // Only a script that is the library counts: a group named after it may hold a snippet beside an unrelated script.
    const installed = scan.inventory.files.some((f) => isLibraryScript(f, library))
    if (installed) continue
    // Only installed mods count as needing it: a zip or a notes file that mentions it needs nothing.
    const files = installedModFiles.filter((f) => mentions([f], library.refs)).map((f) => f.relPath)
    const dependents = scan.inventory.groups.filter((g) => mentions((byGroup.get(g.id) ?? []).filter(isMod), library.refs))
    if (dependents.length === 0) continue
    out.push(
      finding('missing-dependency', words.missingDependencyWords({ libraryName: library.name, dependentCount: dependents.length, kind: 'library' }), {
        id: `missing-dependency:${library.id}`,
        evidence: [`No ${library.name} script found in Mods`, ...files.map((f) => `Mentions ${library.name}: ${f}`)],
        files,
        groupIds: dependents.map((g) => g.id)
      })
    )
  }

  const companions: Finding[] = []
  for (const group of scan.inventory.groups) {
    const files = byGroup.get(group.id) ?? []
    const allScripts = files.filter((f) => f.kind === 'script')
    if (allScripts.length === 0) continue
    // Every known mod that needs a package and has a script here, not only the first one the folder matches.
    const primary = matched.get(group.id) ?? null
    const needing = KNOWN_MODS.filter(
      (sig) => NEEDS_COMPANION_PACKAGE.has(sig.id) && (sig.id === primary?.id || allScripts.some((f) => fileMatchesKnownMod(f, sig)))
    )
    for (const sig of needing) {
      // Only a package that is this mod counts, wherever it sits; unrelated CC beside the script is not its companion.
      if (scan.inventory.files.some((f) => f.kind === 'package' && fileMatchesKnownMod(f, sig))) continue
      const own = allScripts.filter((f) => fileMatchesKnownMod(f, sig))
      const scripts = (own.length > 0 ? own : allScripts).map((f) => f.relPath)
      const isPrimary = sig.id === primary?.id
      // A folder holding anything beside this mod's scripts is named by the mod itself, never by the folder.
      const onlyThisMod = own.length === 0 || own.length === allScripts.length
      const modLabel = isPrimary && onlyThisMod ? group.label : sig.displayName
      companions.push(
        finding('missing-dependency', words.missingDependencyWords({ libraryName: '', dependentCount: 1, kind: 'companion-package', modLabel }), {
          id: isPrimary ? `missing-dependency:companion:${group.id}` : `missing-dependency:companion:${group.id}:${sig.id}`,
          evidence: [`${sig.displayName}: no .package file found beside ${scripts.join(', ')}`],
          files: scripts,
          groupIds: [group.id]
        })
      )
    }
  }
  return [...out, ...companions.sort(byGroupLabel(groups))]
}

/** In the order findings of the same severity are shown. */
export const RULES: readonly (readonly [RuleId, Rule])[] = [
  ['ea-launch-error', eaLaunchError],
  ['risky-script', riskyScript],
  ['culprit-package', culpritPackage],
  ['stray-program', strayProgram],
  ['cloud-only-files', cloudOnlyFiles],
  ['mods-off', modsOff],
  ['broken-resource-cfg', brokenResourceCfg],
  ['folder-in-onedrive', folderInOneDrive],
  ['two-sims-folders', twoSimsFolders],
  ['log-names-mod', logNamesMod],
  ['known-ui-mod', knownUiMod],
  ['missing-dependency', missingDependency],
  ['script-too-deep', scriptTooDeep],
  ['package-too-deep', packageTooDeep],
  ['archive-in-mods', archiveInMods],
  ['broken-package', brokenPackage],
  ['wrong-game-package', wrongGamePackage],
  ['duplicate-files', duplicateFiles],
  ['script-older-than-update', scriptOlderThanUpdate],
  ['stale-thumbnail-cache', staleThumbnailCache],
  ['crash-without-cause', crashWithoutCause]
]

const SEVERITY_RANK: Record<Severity, number> = { stop: 0, warn: 1, info: 2 }

/** Every rule's findings, sorted stop, warn, info, then in RULES order. */
export function runAllRules(scan: ScanInput): Finding[] {
  return RULES.flatMap(([, rule]) => rule(scan)).sort((a, b) => SEVERITY_RANK[a.severity] - SEVERITY_RANK[b.severity])
}

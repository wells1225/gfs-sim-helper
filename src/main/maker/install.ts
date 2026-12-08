// Installs a built Mod Maker project into Mods/, one folder deep, as one 'install-mod' action: the packed files are
// staged in holding/<entryId>/, checked byte for byte, and moved in by runAction, which backs up first and keeps
// Undo. A new version never overwrites the old one: in the same action, every file of an older version in Mods is
// moved into holding/<entryId>/replaced/ first, so one Undo, or recovery after a crash, brings the old one back.
import { lstat, readdir, realpath } from 'node:fs/promises'
import { isAbsolute, join, relative, sep } from 'node:path'
import type { ActionKind, AutoFixIssue, FixOutcome, JournalEntry, MakerModFileSpec } from '../../shared/model.ts'
import { beginFolderWrite, endFolderWrite, sameFolder } from '../autofix/index.ts'
import { sha256File } from '../fs-read.ts'
import type { ActionPlan, AppContext } from '../ports.ts'
import { truncateCodePoints } from '../requests/names.ts'
import { findEntry } from '../safety/journal.ts'
import { isStrictIsoTime } from '../safety/manifest.ts'
import { oneAtATime } from '../safety/lock.ts'
import { isSafeId } from '../safety/where.ts'
import { isFiftyFiftyRunning, resolveSimsFolder } from './sims.ts'
import { MAKER_PROJECT_ID, withProjectLock, type MakerStore, type StoredMakerProject } from './store.ts'

export const MAKER_GROUP_PREFIX = 'maker:'
export const MAKER_FOLDER_PREFIX = 'Sims Helper - '

const TITLE_CODE_POINTS_AT_MOST = 70
const CONTROL_ANY = /[\u0000-\u001f\u007f-\u009f\u2028\u2029\u202a-\u202e\u2066-\u2069]/g
const WINDOWS_DEVICE = /^(?:con|prn|aux|nul|conin\$|conout\$|(?:com|lpt)[0-9\u00b9\u00b2\u00b3]) *(?:\..*)?$/i

const NOTHING_TO_DO: FixOutcome = { status: 'refused', refusal: { why: 'out-of-date', detail: 'nothing-to-do' } }
const FILE_CHANGED: FixOutcome = { status: 'refused', refusal: { why: 'out-of-date', detail: 'file-changed' } }
const NOT_STARTED: FixOutcome = { status: 'refused', refusal: { why: 'not-started' } }
const TMP_MARKER = '.sims-helper-tmp'

export function makerGroupId(projectId: string): string {
  return `${MAKER_GROUP_PREFIX}${projectId}`
}

function safeTitle(title: string, projectId: string): string {
  const cleaned = truncateCodePoints(
    String(title)
      .replace(CONTROL_ANY, ' ')
      .replace(/[<>:"/\\|?*]+/g, ' ')
      .replace(/\s+/g, ' ')
      .replace(/\.{2,}/g, '.')
      .replace(/^[. ]+|[. ]+$/g, ''),
    TITLE_CODE_POINTS_AT_MOST
  ).replace(/[. ]+$/g, '')
  if (cleaned === '' || cleaned.includes('..') || WINDOWS_DEVICE.test(cleaned)) return projectId
  return cleaned
}

/**
 * The one folder inside Mods/ a version goes into: 'Sims Helper - <title>' for version 1 and
 * 'Sims Helper - <title> v<N>' after. A .ts4script inside sits at depth 1, the deepest the game loads.
 */
export function safeMakerFolderName(title: string, projectId: string, version: number): string {
  const base = `${MAKER_FOLDER_PREFIX}${safeTitle(title, projectId)}`
  return Number.isSafeInteger(version) && version >= 2 ? `${base} v${version}` : base
}

const ACTIONS: Readonly<Record<ActionKind, true>> = {
  'turn-mods-on': true,
  'turn-mods-off': true,
  'clear-caches': true,
  'move-script-up': true,
  'move-package-up': true,
  'set-aside-files': true,
  'disable-group': true,
  'share-receive': true,
  'share-restore': true,
  'install-mod': true,
  'repair-resource-cfg': true,
  'townie-fix': true
}
const AUTO_FIX_ISSUES: Readonly<Record<AutoFixIssue, true>> = {
  crashing: true,
  'broken-ui': true,
  'mods-not-showing': true,
  'world-select-loop': true,
  other: true,
  'after-update': true // v0.11.0 Patch Day step 2: its History rows must read as whole entries
}
const STATUSES: readonly unknown[] = ['in-progress', 'done', 'undone', 'needs-attention']
const STEP_STATES: readonly unknown[] = ['pending', 'applied', 'reverted']

/** The same path rule prune reads History by: absolute, on any drive, with no '.' or '..' part. */
function isAbsolutePath(value: unknown): value is string {
  if (typeof value !== 'string' || value.length === 0 || value.includes('\0')) return false
  if (value.split(/[\\/]/).some((part) => part === '.' || part === '..')) return false
  return isAbsolute(value) || /^[A-Za-z]:[\\/]/.test(value)
}

const SHA256_HEX = /^[0-9a-f]{64}$/
const isHash = (value: unknown): boolean => typeof value === 'string' && SHA256_HEX.test(value)
const isNonNegInt = (value: unknown): value is number => typeof value === 'number' && Number.isSafeInteger(value) && value >= 0

function isWholeOrigin(value: unknown): boolean {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return false
  const origin = value as Record<string, unknown>
  switch (origin['by']) {
    case 'fix':
      return true
    case 'fifty-fifty':
      return typeof origin['sessionId'] === 'string' && origin['sessionId'].length > 0 && isNonNegInt(origin['round'])
    case 'share':
      return (
        typeof origin['shareId'] === 'string' &&
        origin['shareId'].length > 0 &&
        (origin['seq'] === null || isNonNegInt(origin['seq']))
      )
    case 'auto-fix':
      return (
        typeof origin['runId'] === 'string' &&
        origin['runId'].length > 0 &&
        typeof origin['issue'] === 'string' &&
        Object.hasOwn(AUTO_FIX_ISSUES, origin['issue'])
      )
    case 'play-set':
      return (
        (origin['setId'] === null || (typeof origin['setId'] === 'string' && origin['setId'].length > 0)) &&
        typeof origin['switchId'] === 'string' &&
        origin['switchId'].length > 0
      )
    default:
      return false
  }
}

function isWholeStep(value: unknown): boolean {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return false
  const step = value as Record<string, unknown>
  if (!STEP_STATES.includes(step['state'])) return false
  switch (step['kind']) {
    case 'move': {
      const { from, to, bytes, sha256 } = step
      return isAbsolutePath(from) && isAbsolutePath(to) && isNonNegInt(bytes) && isHash(sha256)
    }
    case 'edit':
      return isAbsolutePath(step['path']) && isAbsolutePath(step['savedCopy']) && isHash(step['beforeSha256']) && isHash(step['afterSha256'])
    case 'remove-cache':
      return isAbsolutePath(step['path'])
    default:
      return false
  }
}

/** An entry with every field install and fix read: one that parses but lacks one could hide an install. */
function isWholeEntry(entry: JournalEntry): boolean {
  const raw = entry as unknown as Record<string, unknown>
  const action = raw['action']
  const backupId = raw['backupId']
  const groupId = raw['groupId']
  const groupLabel = raw['groupLabel']
  const undoneAt = raw['undoneAt']
  if (typeof action !== 'string' || !Object.hasOwn(ACTIONS, action)) return false
  const needsGroup = action === 'install-mod' || action === 'disable-group'
  const validGroupId = needsGroup
    ? typeof groupId === 'string' && groupId.length > 0
    : groupId === null || (typeof groupId === 'string' && groupId.length > 0)
  return (
    STATUSES.includes(raw['status']) &&
    (raw['undo'] === 'can-undo' || raw['undo'] === 'cannot-undo') &&
    typeof raw['summary'] === 'string' &&
    isWholeOrigin(raw['origin']) &&
    isAbsolutePath(raw['folderPath']) &&
    isStrictIsoTime(raw['at']) &&
    (undoneAt === null || isStrictIsoTime(undoneAt)) &&
    validGroupId &&
    (groupLabel === null || typeof groupLabel === 'string') &&
    typeof raw['hasScript'] === 'boolean' &&
    (backupId === null || (typeof backupId === 'string' && isSafeId(backupId))) &&
    Array.isArray(raw['steps']) &&
    raw['steps'].every(isWholeStep)
  )
}

/**
 * Every History entry, newest first, or not ok when one file in the History folder cannot be trusted: a damaged
 * or half-written entry could hide an install of this mod that stopped part way. Reads only.
 */
export async function readJournalStrict(journalDir: string): Promise<{ ok: true; entries: JournalEntry[] } | { ok: false }> {
  try {
    const info = await lstat(journalDir)
    if (info.isSymbolicLink() || !info.isDirectory()) return { ok: false }
  } catch (err) {
    return (err as NodeJS.ErrnoException | null)?.code === 'ENOENT' ? { ok: true, entries: [] } : { ok: false }
  }
  let names: string[]
  try {
    names = await readdir(journalDir)
  } catch {
    return { ok: false }
  }
  const entries: JournalEntry[] = []
  for (const name of names) {
    if (name.includes(TMP_MARKER) || !name.endsWith('.json')) return { ok: false }
    try {
      const info = await lstat(join(journalDir, name))
      if (info.isSymbolicLink() || !info.isFile()) return { ok: false }
    } catch {
      return { ok: false }
    }
    const id = name.slice(0, -'.json'.length)
    if (!isSafeId(id)) return { ok: false }
    const found = await findEntry(journalDir, id)
    if (found === 'unreadable' || found === 'missing' || !isWholeEntry(found)) return { ok: false }
    entries.push(found)
  }
  // The order listEntries gives, which the first-match lookups here rely on.
  entries.sort((a, b) => (a.at === b.at ? (a.id < b.id ? 1 : -1) : a.at < b.at ? 1 : -1))
  return { ok: true, entries }
}

/** History as install and fix may act on it: read strictly from disk, and only when the safety layer can read it too. */
export async function readHistory(ctx: AppContext): Promise<JournalEntry[] | null> {
  const strict = await readJournalStrict(ctx.paths.journalDir)
  if (!strict.ok) return null
  try {
    await ctx.safety.listJournal()
  } catch {
    return null
  }
  return strict.entries
}

/** An entry of this mod that stopped part way: its own install, or an older set-aside of the group. */
function findUnsettled(journal: readonly JournalEntry[], groupId: string): JournalEntry | null {
  return (
    journal.find(
      (entry) =>
        (entry.action === 'install-mod' || entry.action === 'disable-group') &&
        entry.groupId === groupId &&
        (entry.status === 'needs-attention' || entry.status === 'in-progress')
    ) ?? null
  )
}

function modsPath(simsFolderPath: string, rel: string): string {
  return join(simsFolderPath, 'Mods', ...rel.split('/'))
}

/** '<folder>/<file>' when `path` is a file one folder deep in the Mods folder of `folderPath`, else null. */
function relInMods(folderPath: string, path: string): string | null {
  const parts = relative(join(folderPath, 'Mods'), path).split(sep)
  if (parts.length !== 2 || parts.some((part) => part === '' || part === '.' || part === '..')) return null
  return parts.join('/')
}

const fold = (text: string): string => text.toLowerCase()

/** One file of this mod in Mods now, byte for byte one the app put there. */
export interface ActiveMakerFile {
  rel: string // '<folder>/<file>'
  bytes: number
  sha256: string
  version: number | null // the built version these bytes are, when the store knows them
}

export type MakerInstallOnDisk =
  | {
      ok: true
      canonicalSims: string
      active: ActiveMakerFile[]
      /** Places the app put a file of this mod that now hold something else: never moved, never "installed". */
      conflicts: string[]
      activeVersion: number | null // the newest version whose whole file list is in one whole folder of Mods
      activeFolder: string | null // its folder
      activeEntryId: string | null // the done install that put the files of that folder there
      /** Folders missing a file that was put there: no version at all, never one with fewer files. */
      partialFolders: string[]
      latestFolder: string | null // the whole folder holding exactly the files of the newest built version
      latestEntryId: string | null // the done install that put those files there, when the journal says
    }
  | { ok: false }

/**
 * Which versions of this mod are in Mods now, read from the disk: every file a done install of this mod put in
 * this very Sims folder (by its real path), and the files the store recorded for it, each checked by size and
 * SHA-256 against what was put there. Reads only. Undo in History, an install the store could not record, and a
 * file she swapped are all seen here.
 */
export async function reconcileProjectInstall(
  simsFolderPath: string,
  journal: readonly JournalEntry[],
  stored: StoredMakerProject
): Promise<MakerInstallOnDisk> {
  let canonicalSims: string
  try {
    canonicalSims = await realpath(simsFolderPath)
  } catch {
    return { ok: false }
  }
  const groupId = makerGroupId(stored.project.id)
  const expected = new Map<string, { rel: string; specs: { bytes: number; sha256: string; entryId: string | null }[] }>()
  const expect = (rel: string, bytes: number, sha256: string, entryId: string | null): void => {
    const key = fold(rel)
    const known = expected.get(key) ?? { rel, specs: [] }
    known.specs.push({ bytes, sha256, entryId })
    expected.set(key, known)
  }

  const realOf = new Map<string, string | null>()
  const entryTargets: { id: string; files: { rel: string; bytes: number; sha256: string }[] }[] = [] // newest first
  for (const entry of journal) {
    if (entry.action !== 'install-mod' || entry.groupId !== groupId || entry.status !== 'done') continue
    if (!realOf.has(entry.folderPath)) realOf.set(entry.folderPath, await realpath(entry.folderPath).catch(() => null))
    if (realOf.get(entry.folderPath) !== canonicalSims) continue
    const files: { rel: string; bytes: number; sha256: string }[] = []
    for (const step of entry.steps) {
      if (step.kind !== 'move') continue
      const rel = relInMods(entry.folderPath, step.to)
      if (rel === null) continue
      expect(rel, step.bytes, step.sha256, entry.id)
      files.push({ rel, bytes: step.bytes, sha256: step.sha256 })
    }
    entryTargets.push({ id: entry.id, files })
  }
  if (stored.installedSimsFolder === canonicalSims) {
    stored.installedFiles.forEach((rel, i) => {
      const spec = stored.installedFileSpecs[i]!
      expect(rel, spec.bytes, spec.sha256, stored.project.lastEntryId)
    })
  }

  const active: (ActiveMakerFile & { entryId: string | null })[] = []
  const conflicts: string[] = []
  for (const { rel, specs } of expected.values()) {
    const folder = rel.split('/')[0]!
    const path = modsPath(simsFolderPath, rel)
    let size: number
    try {
      const dir = await lstat(join(simsFolderPath, 'Mods', folder))
      if (dir.isSymbolicLink() || !dir.isDirectory()) {
        conflicts.push(rel)
        continue
      }
      const info = await lstat(path)
      if (info.isSymbolicLink() || !info.isFile()) {
        conflicts.push(rel)
        continue
      }
      size = info.size
    } catch (err) {
      const code = (err as NodeJS.ErrnoException | null)?.code
      if (code !== 'ENOENT' && code !== 'ENOTDIR') conflicts.push(rel)
      continue
    }
    const sized = specs.filter((spec) => spec.bytes === size)
    const sha256 = sized.length === 0 ? null : await sha256File(path).catch(() => null)
    const match = sha256 === null ? undefined : [...sized].reverse().find((spec) => spec.sha256 === sha256)
    if (sha256 === null || match === undefined) {
      conflicts.push(rel)
      continue
    }
    active.push({ rel, bytes: size, sha256, version: null, entryId: match.entryId })
  }

  const folderOf = (rel: string): string => rel.split('/')[0]!
  const inFolder = (folder: string): typeof active => active.filter((file) => fold(folderOf(file.rel)) === fold(folder))
  const manifestIn = (folder: string, files: readonly { rel: string; bytes: number; sha256: string }[]): ManifestFile[] =>
    files
      .filter((file) => fold(folderOf(file.rel)) === fold(folder))
      .map((file) => ({ name: file.rel.split('/')[1]!, bytes: file.bytes, sha256: file.sha256 }))
  const storedHere = stored.installedSimsFolder === canonicalSims && stored.project.installedFolder !== null

  /**
   * What was put in this folder, and by which entry: the newest done install that put a file there, else the
   * install the store recorded there. Null when neither says.
   */
  const putIn = (folder: string): { entryId: string | null; files: ManifestFile[] } | null => {
    const put = entryTargets.find((entry) => entry.files.some((file) => fold(folderOf(file.rel)) === fold(folder)))
    if (put !== undefined) return { entryId: put.id, files: manifestIn(folder, put.files) }
    if (storedHere && fold(stored.project.installedFolder!) === fold(folder)) {
      return { entryId: stored.project.lastEntryId, files: stored.installedFileSpecs }
    }
    return null
  }

  // A folder is a built version only when it holds every file that was put there, and nothing else of this mod.
  // A folder missing one is partial: what is left is never taken for another version that has fewer files.
  // A folder containing unrecognized extra files is never treated as a clean latestFolder, so extra files are preserved.
  const folders = [...new Set(active.map((file) => folderOf(file.rel)))]
  const partialFolders: string[] = []
  const whole = new Map<string, ManifestFile[]>()
  for (const folder of folders) {
    const files = inFolder(folder)
    const here = manifestIn(folder, files)
    const put = putIn(folder)
    let dirEntries: string[] | null = null
    try {
      dirEntries = await readdir(join(simsFolderPath, 'Mods', folder))
    } catch {
      dirEntries = null
    }
    const expectedNames = new Set(here.map((file) => fold(file.name)))
    const hasExactDirEntries =
      dirEntries !== null &&
      dirEntries.length === expectedNames.size &&
      dirEntries.every((name) => expectedNames.has(fold(name)))
    let version: number | null = null
    if (put === null || !sameManifest(put.files, here)) {
      partialFolders.push(folder)
    } else {
      if (hasExactDirEntries) whole.set(folder, here)
      version = pickVersion(stored, versionsWith(stored, here), folder, storedHere)
    }
    for (const file of files) file.version = version
  }

  let activeVersion: number | null = null
  let activeFolder: string | null = null
  for (const file of active) {
    if (file.version !== null && (activeVersion === null || file.version > activeVersion)) {
      activeVersion = file.version
      activeFolder = folderOf(file.rel)
    }
  }
  if (activeFolder === null && active.length > 0) activeFolder = folderOf(active[active.length - 1]!.rel)

  // The newest built version is in a folder only when that folder is whole and holds exactly its files.
  let latestFolder: string | null = null
  for (const [folder, here] of whole) if (sameManifest(here, stored.project.files)) latestFolder = folder
  const entryFor = (folder: string): string | null => putIn(folder)?.entryId ?? null
  return {
    ok: true,
    canonicalSims,
    active: active.map(({ rel, bytes, sha256, version }) => ({ rel, bytes, sha256, version })),
    conflicts,
    activeVersion,
    activeFolder,
    activeEntryId: activeFolder === null ? null : entryFor(activeFolder),
    partialFolders,
    latestFolder,
    latestEntryId: latestFolder === null ? null : entryFor(latestFolder)
  }
}

interface ManifestFile {
  name: string
  bytes: number
  sha256: string
}

const manifestKeys = (files: readonly ManifestFile[]): string[] => files.map((f) => `${fold(f.name)}\0${f.bytes}\0${f.sha256}`).sort()

/** The same files both ways: as many, and each one by name in any letter case, size and SHA-256. */
function sameManifest(a: readonly ManifestFile[], b: readonly ManifestFile[]): boolean {
  if (a.length !== b.length) return false
  const left = manifestKeys(a)
  const right = manifestKeys(b)
  return left.every((key, i) => key === right[i])
}

/** The built versions whose whole file list is exactly these files. */
function versionsWith(stored: StoredMakerProject, files: readonly ManifestFile[]): number[] {
  return Object.entries(stored.versionFiles)
    .filter(([, built]) => sameManifest(built, files))
    .map(([key]) => Number(key))
}

/** One version of several with the very same files: the one the store recorded in this folder, else the newest. */
function pickVersion(stored: StoredMakerProject, versions: readonly number[], folder: string, storedHere: boolean): number | null {
  if (versions.length === 0) return null
  const recorded = stored.installedVersion
  if (storedHere && recorded !== null && versions.includes(recorded) && fold(stored.project.installedFolder!) === fold(folder)) return recorded
  return Math.max(...versions)
}

/** What fix saw in Mods, as one string: the active folder and version, and every verified file of this mod. */
export function installManifestKey(onDisk: Extract<MakerInstallOnDisk, { ok: true }>): string {
  return JSON.stringify([
    onDisk.canonicalSims,
    onDisk.activeVersion,
    onDisk.activeFolder === null ? null : fold(onDisk.activeFolder),
    onDisk.active.map((file) => [fold(file.rel), file.bytes, file.sha256]).sort(),
    [...onDisk.conflicts].map(fold).sort()
  ])
}

async function cleanupHolding(ctx: AppContext, holdingEntryDir: string): Promise<void> {
  try {
    await ctx.gate.run({ reason: 'mod-install', folderPath: null, ops: [{ op: 'remove', path: holdingEntryDir }] })
  } catch {
    // best effort; never hides the answer
  }
}

export async function installMakerProject(ctx: AppContext, store: MakerStore, req: { projectId: string }): Promise<FixOutcome> {
  const projectId = req && typeof req === 'object' && typeof req.projectId === 'string' ? req.projectId : ''
  if (!MAKER_PROJECT_ID.test(projectId)) {
    return await oneAtATime(ctx, async () => {
      await ctx.startupRecovery()
      return NOTHING_TO_DO
    })
  }
  // Locks are always taken in this order, the project first and then the one safety action at a time, as fix
  // takes them: never at the same time as a build or fix of this project, and an install waiting on one never
  // holds up Undo or another fix of hers.
  return await withProjectLock(ctx.paths.stateDir, projectId, () =>
    oneAtATime(ctx, async () => {
      await ctx.startupRecovery()
      return await installLocked(ctx, store, projectId)
    })
  )
}

async function installLocked(ctx: AppContext, store: MakerStore, projectId: string): Promise<FixOutcome> {
  const groupId = makerGroupId(projectId)

  if (await isFiftyFiftyRunning(ctx.paths.stateDir)) return { status: 'refused', refusal: { why: 'fifty-fifty-running' } }

  const simsFolderPath = await resolveSimsFolder(ctx)
  if (!simsFolderPath) return { status: 'refused', refusal: { why: 'backup', reason: 'sims-folder-missing' } }

  const game = await ctx.gameState().catch((): 'unknown' => 'unknown')
  if (game === 'running') return { status: 'refused', refusal: { why: 'backup', reason: 'game-running' } }
  if (game !== 'not-running') return { status: 'refused', refusal: { why: 'backup', reason: 'game-state-unknown' } }

  const got = await store.get(projectId)
  if (!got.ok) return NOT_STARTED
  const stored = got.stored
  if (stored === null || stored.project.files.length === 0 || stored.artifactVersion === null) return NOTHING_TO_DO
  const { project } = stored
  const stagedVersion = project.version

  // A History that cannot be read, or holds one entry that cannot, could hide an install of this mod: nothing is
  // staged or moved without all of it.
  const journal = await readHistory(ctx)
  if (journal === null) return NOT_STARTED
  const unsettled = findUnsettled(journal, groupId)
  if (unsettled) {
    return {
      status: 'stopped-part-way',
      entry: unsettled,
      detail: 'A previous install of this mod stopped partway through. Open History to undo it before trying again.'
    }
  }

  const onDisk = await reconcileProjectInstall(simsFolderPath, journal, stored)
  if (!onDisk.ok) return NOT_STARTED
  // A file where this mod was that is now something else is never moved: it may be another mod of hers.
  if (onDisk.conflicts.length > 0) return FILE_CHANGED
  const { canonicalSims, latestFolder } = onDisk
  const latestRels = new Set(latestFolder === null ? [] : project.files.map((file) => fold(`${latestFolder}/${file.name}`)))
  const older = onDisk.active.filter((file) => !latestRels.has(fold(file.rel)))

  const record = async (entryId: string, folder: string): Promise<void> => {
    await store.update(projectId, (current) => {
      if (current === null || current.project.version !== stagedVersion) return null
      current.project.status = 'installed'
      current.project.installedFolder = folder
      current.project.installedGroupId = groupId
      current.project.lastEntryId = entryId
      current.project.lastError = null
      current.project.updatedAt = ctx.clock.now().toISOString()
      current.installedVersion = stagedVersion
      current.installedSimsFolder = canonicalSims
      current.installedFiles = project.files.map((file) => `${folder}/${file.name}`)
      current.installedFileSpecs = project.files.map(({ name, kind, bytes, sha256 }): MakerModFileSpec => ({ name, kind, bytes, sha256 }))
      return current
    })
  }

  // The newest version is already in Mods, and no other version beside it: nothing to do. The store learns of it
  // if it missed the install (it could not be saved, say).
  if (latestFolder !== null && older.length === 0) {
    const entryId = onDisk.latestEntryId ?? project.lastEntryId
    const known = stored.installedVersion === stagedVersion && stored.installedSimsFolder === canonicalSims && project.installedFolder === latestFolder
    if (!known && entryId !== null) await record(entryId, latestFolder)
    return NOTHING_TO_DO
  }

  const entryId = ctx.newId()
  if (typeof entryId !== 'string' || !isSafeId(entryId)) return NOT_STARTED
  const holdingEntryDir = join(ctx.paths.holdingDir, entryId)
  // A holding folder that is already there belongs to another entry: never stage into it or remove it.
  try {
    await lstat(holdingEntryDir)
    return NOT_STARTED
  } catch (err) {
    if ((err as NodeJS.ErrnoException | null)?.code !== 'ENOENT') return NOT_STARTED
  }

  // Every older version in Mods goes into this entry's holding folder first, in the same action.
  const asideSteps: ActionPlan['steps'] = older.map((file) => ({
    kind: 'move' as const,
    from: modsPath(simsFolderPath, file.rel),
    to: join(holdingEntryDir, 'replaced', ...file.rel.split('/')),
    expect: { bytes: file.bytes, sha256: file.sha256 }
  }))

  let targetFolder: string
  let installSteps: ActionPlan['steps'] = []
  if (latestFolder !== null) {
    // The newest version is in Mods already, beside an older one: only the older one is set aside.
    targetFolder = latestFolder
  } else {
    // The packed files are checked before anything in Mods is touched.
    const artifacts = await store.readArtifacts(projectId, stored.artifactVersion, project.files)
    if (!artifacts.ok) return FILE_CHANGED

    // One folder deep, and into a clean directory that holds no existing or unrecognized files.
    const base = safeMakerFolderName(project.title, projectId, project.version)
    const candidates = [base, `${base}-${projectId.slice(-4)}`, `${base}-${projectId.slice(2)}`]
    let chosen: string | null = null
    for (const candidate of candidates) {
      const candidateDir = join(simsFolderPath, 'Mods', candidate)
      let taken = false
      try {
        const info = await lstat(candidateDir)
        if (info.isSymbolicLink() || !info.isDirectory()) {
          taken = true
        } else {
          const entries = await readdir(candidateDir)
          if (entries.length > 0) taken = true
        }
      } catch (err) {
        if ((err as NodeJS.ErrnoException | null)?.code !== 'ENOENT') taken = true
      }
      if (!taken) {
        chosen = candidate
        break
      }
    }
    if (chosen === null) return FILE_CHANGED
    targetFolder = chosen
    const targetModDir = join(simsFolderPath, 'Mods', targetFolder)
    const holdingModDir = join(holdingEntryDir, 'Mods', targetFolder)

    let staged
    try {
      staged = await ctx.gate.run({
        reason: 'mod-install',
        folderPath: null,
        ops: [
          { op: 'mkdir', path: holdingModDir },
          ...artifacts.files.map((file) => ({
            op: 'write' as const,
            path: join(holdingModDir, file.name),
            data: file.data,
            mode: 'create' as const
          }))
        ]
      })
    } catch {
      await cleanupHolding(ctx, holdingEntryDir)
      return NOT_STARTED
    }
    if (staged.status === 'refused') return { status: 'refused', refusal: { why: 'gate', refusal: staged.refusal } }
    if (staged.status === 'failed') {
      await cleanupHolding(ctx, holdingEntryDir)
      return NOT_STARTED
    }

    try {
      for (const file of artifacts.files) {
        const path = join(holdingModDir, file.name)
        const info = await lstat(path)
        if (!info.isFile() || info.size !== file.bytes || (await sha256File(path)) !== file.sha256) {
          await cleanupHolding(ctx, holdingEntryDir)
          return FILE_CHANGED
        }
      }
    } catch {
      await cleanupHolding(ctx, holdingEntryDir)
      return FILE_CHANGED
    }
    installSteps = artifacts.files.map((file) => ({
      kind: 'move' as const,
      from: join(holdingModDir, file.name),
      to: join(targetModDir, file.name),
      expect: { bytes: file.bytes, sha256: file.sha256 }
    }))
  }

  const plan: ActionPlan = {
    entryId,
    action: 'install-mod',
    summary: `Installed ${project.title}${project.version >= 2 ? ` (v${project.version})` : ''}`,
    origin: { by: 'fix' },
    folderPath: simsFolderPath,
    groupId,
    groupLabel: project.title,
    hasScript: project.hasScript,
    steps: [...asideSteps, ...installSteps]
  }

  // The moves into Mods count as a write to her folder, so a check-up waits for every file and never keeps a
  // half-installed mod as its baseline. Anything moved clears the check-up of that folder (never another's).
  let outcome: FixOutcome
  let changedDisk = false
  const forgetCheckUp = (): void => {
    if (ctx.session.scan && sameFolder(ctx.session.scan.folder.path, simsFolderPath)) ctx.session.scan = null
  }
  await beginFolderWrite(ctx, simsFolderPath)
  try {
    outcome = await ctx.safety.runAction(plan, (p) => ctx.emit(p))
    if (outcome.status !== 'refused') {
      changedDisk = true
      forgetCheckUp()
    }
  } catch {
    // What ran is unknown: holding/<entryId> may hold her old version now, so it is left for recovery and History.
    // A throw may come after some moves, so check-ups look again rather than trust a look from before.
    changedDisk = true
    forgetCheckUp()
    return NOT_STARTED
  } finally {
    endFolderWrite(ctx, simsFolderPath, changedDisk)
  }
  // A refused action moved nothing: the staged copy goes, and the old version never left Mods.
  if (outcome.status === 'refused') await cleanupHolding(ctx, holdingEntryDir)
  if (outcome.status === 'done') await record(outcome.entry.id, targetFolder)
  return outcome
}

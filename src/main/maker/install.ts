// Installs a built Mod Maker project into Mods/, one folder deep, as one 'install-mod' action: the packed files are
// staged in holding/<entryId>/, checked byte for byte, and moved in by runAction, which backs up first and keeps
// Undo. A new version never overwrites the old one: in the same action, every file of an older version in Mods is
// moved into holding/<entryId>/replaced/ first, so one Undo, or recovery after a crash, brings the old one back.
import { lstat, realpath } from 'node:fs/promises'
import { join, relative, sep } from 'node:path'
import type { FixOutcome, JournalEntry, MakerModFileSpec } from '../../shared/model.ts'
import { sha256File } from '../fs-read.ts'
import type { ActionPlan, AppContext } from '../ports.ts'
import { truncateCodePoints } from '../requests/names.ts'
import { oneAtATime } from '../safety/lock.ts'
import { exists, isSafeId } from '../safety/where.ts'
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
      activeVersion: number | null // the newest version with a file in Mods
      activeFolder: string | null // its folder
      latestFolder: string | null // the folder holding every file of the newest built version, when one does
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
  for (const entry of journal) {
    if (entry.action !== 'install-mod' || entry.groupId !== groupId || entry.status !== 'done') continue
    if (!realOf.has(entry.folderPath)) realOf.set(entry.folderPath, await realpath(entry.folderPath).catch(() => null))
    if (realOf.get(entry.folderPath) !== canonicalSims) continue
    for (const step of entry.steps) {
      if (step.kind !== 'move') continue
      const rel = relInMods(entry.folderPath, step.to)
      if (rel !== null) expect(rel, step.bytes, step.sha256, entry.id)
    }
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

  // A folder is the newest version every file in it belongs to: a file two versions share (the same .package,
  // say) never makes an older folder look newer.
  for (const folder of new Set(active.map((file) => file.rel.split('/')[0]!))) {
    const inFolder = active.filter((file) => file.rel.split('/')[0] === folder)
    const version = versionOf(
      stored,
      inFolder.map((file) => ({ name: file.rel.split('/')[1]!, sha256: file.sha256 }))
    )
    for (const file of inFolder) file.version = version
  }

  let activeVersion: number | null = null
  let activeFolder: string | null = null
  for (const file of active) {
    if (file.version !== null && (activeVersion === null || file.version > activeVersion)) {
      activeVersion = file.version
      activeFolder = file.rel.split('/')[0]!
    }
  }
  if (activeFolder === null && active.length > 0) activeFolder = active[active.length - 1]!.rel.split('/')[0]!

  let latestFolder: string | null = null
  let latestEntryId: string | null = null
  const latest = stored.project.files
  for (const folder of new Set(active.map((file) => file.rel.split('/')[0]!))) {
    const placed = latest.map((spec) => active.find((file) => fold(file.rel) === fold(`${folder}/${spec.name}`) && file.sha256 === spec.sha256))
    if (latest.length > 0 && placed.every((file) => file !== undefined)) {
      latestFolder = folder
      latestEntryId = placed[0]!.entryId
    }
  }
  return {
    ok: true,
    canonicalSims,
    active: active.map(({ rel, bytes, sha256, version }) => ({ rel, bytes, sha256, version })),
    conflicts,
    activeVersion,
    activeFolder,
    latestFolder,
    latestEntryId
  }
}

/** The newest built version that has every one of these files, by name and bytes. */
function versionOf(stored: StoredMakerProject, files: readonly { name: string; sha256: string }[]): number | null {
  let found: number | null = null
  for (const [key, built] of Object.entries(stored.versionFiles)) {
    const version = Number(key)
    const hasAll = files.every((one) => built.some((file) => fold(file.name) === fold(one.name) && file.sha256 === one.sha256))
    if (hasAll && (found === null || version > found)) found = version
  }
  return found
}

async function cleanupHolding(ctx: AppContext, holdingEntryDir: string): Promise<void> {
  try {
    await ctx.gate.run({ reason: 'mod-install', folderPath: null, ops: [{ op: 'remove', path: holdingEntryDir }] })
  } catch {
    // best effort; never hides the answer
  }
}

export function installMakerProject(ctx: AppContext, store: MakerStore, req: { projectId: string }): Promise<FixOutcome> {
  return oneAtATime(ctx, async (): Promise<FixOutcome> => {
    await ctx.startupRecovery()
    const projectId = req && typeof req === 'object' && typeof req.projectId === 'string' ? req.projectId : ''
    if (!MAKER_PROJECT_ID.test(projectId)) return NOTHING_TO_DO
    // Never at the same time as a build or fix of this project.
    return await withProjectLock(ctx.paths.stateDir, projectId, () => installLocked(ctx, store, projectId))
  })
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

  // A History that cannot be read could hide an install of this mod: nothing is moved without it.
  let journal: JournalEntry[]
  try {
    journal = await ctx.safety.listJournal()
  } catch {
    return NOT_STARTED
  }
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

    // One folder deep, and never onto a file that is already there.
    const base = safeMakerFolderName(project.title, projectId, project.version)
    const candidates = [base, `${base}-${projectId.slice(-4)}`, `${base}-${projectId.slice(2)}`]
    let chosen: string | null = null
    for (const candidate of candidates) {
      let taken = false
      for (const file of artifacts.files) if (await exists(join(simsFolderPath, 'Mods', candidate, file.name))) taken = true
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

  let outcome: FixOutcome
  try {
    outcome = await ctx.safety.runAction(plan, (p) => ctx.emit(p))
  } catch {
    // What ran is unknown: holding/<entryId> may hold her old version now, so it is left for recovery and History.
    return NOT_STARTED
  }
  // A refused action moved nothing: the staged copy goes, and the old version never left Mods.
  if (outcome.status === 'refused') await cleanupHolding(ctx, holdingEntryDir)
  if (outcome.status === 'done') await record(outcome.entry.id, targetFolder)
  return outcome
}

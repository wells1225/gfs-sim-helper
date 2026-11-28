// Installs a built Mod Maker project into Mods/, one folder deep, as an 'install-mod' action: the packed files are
// staged in holding/<entryId>/, checked byte for byte, and moved in by runAction, which backs up first and keeps
// Undo. A new version never overwrites the old one: the installed files are set aside first, and the new
// version goes into its own folder.
import { lstat } from 'node:fs/promises'
import { join, relative, sep } from 'node:path'
import type { FixOutcome, JournalEntry } from '../../shared/model.ts'
import { sha256File } from '../fs-read.ts'
import type { ActionPlan, AppContext } from '../ports.ts'
import { truncateCodePoints } from '../requests/names.ts'
import { oneAtATime } from '../safety/lock.ts'
import { exists, isSafeId } from '../safety/where.ts'
import { isFiftyFiftyRunning, resolveSimsFolder } from './sims.ts'
import { MAKER_PROJECT_ID, type MakerStore } from './store.ts'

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

function findUnsettled(journal: readonly JournalEntry[], groupId: string): JournalEntry | null {
  return (
    journal.find(
      (entry) =>
        entry.action === 'install-mod' &&
        entry.groupId === groupId &&
        (entry.status === 'needs-attention' || entry.status === 'in-progress')
    ) ?? null
  )
}

function modsPath(simsFolderPath: string, rel: string): string {
  return join(simsFolderPath, 'Mods', ...rel.split('/'))
}

/** Mods-relative paths ('<folder>/<file>') of this group's files on disk: the recorded ones and every done install's targets. */
async function installedOnDisk(
  simsFolderPath: string,
  groupId: string,
  journal: readonly JournalEntry[],
  recorded: readonly string[]
): Promise<string[]> {
  const modsDir = join(simsFolderPath, 'Mods')
  const found = new Map<string, string>()
  for (const rel of recorded) found.set(rel.toLowerCase(), rel)
  for (const entry of journal) {
    if (entry.action !== 'install-mod' || entry.groupId !== groupId || entry.status !== 'done') continue
    for (const step of entry.steps) {
      if (step.kind !== 'move') continue
      const parts = relative(modsDir, step.to).split(sep)
      if (parts.length !== 2 || parts.some((part) => part === '' || part === '.' || part === '..')) continue
      const rel = parts.join('/')
      if (!found.has(rel.toLowerCase()) && (await exists(modsPath(simsFolderPath, rel)))) found.set(rel.toLowerCase(), rel)
    }
  }
  return [...found.values()]
}

async function cleanupHolding(ctx: AppContext, holdingEntryDir: string): Promise<void> {
  try {
    await ctx.gate.run({ reason: 'mod-install', folderPath: null, ops: [{ op: 'remove', path: holdingEntryDir }] })
  } catch {
    // best effort; never hides the answer
  }
}

/** Puts set-aside versions back after the new one could not go in. True when every one is back. */
async function putBackSetAside(ctx: AppContext, entries: readonly JournalEntry[]): Promise<boolean> {
  let allBack = true
  for (const entry of entries) {
    try {
      const undone = await ctx.safety.undo(entry.id, (p) => ctx.emit(p))
      if (undone.status !== 'done') allBack = false
    } catch {
      allBack = false
    }
  }
  return allBack
}

export function installMakerProject(ctx: AppContext, store: MakerStore, req: { projectId: string }): Promise<FixOutcome> {
  return oneAtATime(ctx, async (): Promise<FixOutcome> => {
    await ctx.startupRecovery()

    const projectId = req && typeof req === 'object' && typeof req.projectId === 'string' ? req.projectId : ''
    if (!MAKER_PROJECT_ID.test(projectId)) return NOTHING_TO_DO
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

    const journal = await ctx.safety.listJournal().catch((): JournalEntry[] => [])
    const unsettled = findUnsettled(journal, groupId)
    if (unsettled) {
      return {
        status: 'stopped-part-way',
        entry: unsettled,
        detail: 'A previous install of this mod stopped partway through. Open History to undo it before trying again.'
      }
    }

    const recordedOnDisk: string[] = []
    for (const rel of stored.installedFiles) if (await exists(modsPath(simsFolderPath, rel))) recordedOnDisk.push(rel)

    if (stored.installedVersion === project.version && project.lastEntryId !== null) {
      const last = journal.find((entry) => entry.id === project.lastEntryId)
      if (last?.status === 'done' && recordedOnDisk.length > 0 && recordedOnDisk.length === stored.installedFiles.length) {
        return NOTHING_TO_DO
      }
    }

    // Every version of this mod in Mods now is set aside: the one the store recorded, and any an earlier install put
    // there that came back (an Undo of a set-aside, or an install the store could not record).
    const onDisk = await installedOnDisk(simsFolderPath, groupId, journal, recordedOnDisk)

    // The packed files are checked before anything in Mods is touched.
    const artifacts = await store.readArtifacts(projectId, stored.artifactVersion, project.files)
    if (!artifacts.ok) return FILE_CHANGED

    // One folder deep, and never onto a file that is already there.
    const base = safeMakerFolderName(project.title, projectId, project.version)
    const candidates = [base, `${base}-${projectId.slice(-4)}`, `${base}-${projectId.slice(2)}`]
    let targetFolder: string | null = null
    for (const candidate of candidates) {
      let taken = false
      for (const file of artifacts.files) if (await exists(join(simsFolderPath, 'Mods', candidate, file.name))) taken = true
      if (!taken) {
        targetFolder = candidate
        break
      }
    }
    if (targetFolder === null) return FILE_CHANGED
    const targetModDir = join(simsFolderPath, 'Mods', targetFolder)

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

    // The version in Mods now is set aside, so Undo of either step brings back what was there.
    let setAsideEntries: JournalEntry[] = []
    if (onDisk.length > 0) {
      const label = `${project.title}${stored.installedVersion ? ` (v${stored.installedVersion})` : ''}`
      let aside
      try {
        aside = await ctx.fixes.setAside(
          simsFolderPath,
          [{ id: groupId, label, source: 'folder', hasScript: project.hasScript, files: onDisk, bytes: 0, curseForge: null }],
          { by: 'fix' },
          (p) => ctx.emit(p)
        )
      } catch {
        await cleanupHolding(ctx, holdingEntryDir)
        return NOT_STARTED
      }
      if (aside.status === 'refused') {
        await cleanupHolding(ctx, holdingEntryDir)
        return { status: 'refused', refusal: aside.refusal }
      }
      if (aside.status === 'stopped-part-way') {
        await cleanupHolding(ctx, holdingEntryDir)
        return aside.entries[0] ? { status: 'stopped-part-way', entry: aside.entries[0], detail: aside.detail } : NOT_STARTED
      }
      setAsideEntries = aside.entries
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
      steps: artifacts.files.map((file) => ({
        kind: 'move' as const,
        from: join(holdingModDir, file.name),
        to: join(targetModDir, file.name),
        expect: { bytes: file.bytes, sha256: file.sha256 }
      }))
    }

    let outcome: FixOutcome
    try {
      outcome = await ctx.safety.runAction(plan, (p) => ctx.emit(p))
    } catch {
      outcome = NOT_STARTED
    }

    if (outcome.status === 'refused') {
      await cleanupHolding(ctx, holdingEntryDir)
      // Nothing of the new version went in. The old version goes back, or History shows where it is.
      if (setAsideEntries.length > 0 && !(await putBackSetAside(ctx, setAsideEntries))) {
        return {
          status: 'stopped-part-way',
          entry: setAsideEntries[0]!,
          detail: 'The new version could not be installed, and the old one is still set aside. Open History to put it back.'
        }
      }
      return outcome
    }

    if (outcome.status === 'done') {
      const doneEntry = outcome.entry
      const folder = targetFolder
      await store.update(projectId, (current) => {
        if (current === null) return null
        current.project.status = 'installed'
        current.project.installedFolder = folder
        current.project.installedGroupId = groupId
        current.project.lastEntryId = doneEntry.id
        current.project.lastError = null
        current.project.updatedAt = ctx.clock.now().toISOString()
        current.installedVersion = current.project.version
        current.installedFiles = artifacts.files.map((file) => `${folder}/${file.name}`)
        return current
      })
    }
    return outcome
  })
}

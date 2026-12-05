import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { CC_CAPS, CC_SNAPSHOT_ID_PATTERN } from '../../shared/ccinspector.ts'
import type { Handlers } from '../../shared/ipc.ts'
import { CC_INSPECTOR_READY, type BackupStatus, type DisabledGroup, type FixCall, type FixOutcome, type StartupRecovery } from '../../shared/model.ts'
import { ANY_FOLDER_KEY, beginFolderWrite, bumpFolderWriteEpoch, endFolderWrite, sameFolder } from '../autofix/index.ts'
import { getCcInspectorService } from '../ccinspector/service.ts'
import type { AppContext } from '../ports.ts'
import { oneAtATime } from '../safety/lock.ts'
import { isStrictIsoTime, normalizeIsoTime } from '../safety/manifest.ts'
import { isSafeId } from '../safety/where.ts'
import { copyBeforeChange } from '../savecopies/index.ts'
import { disabledGroupOf } from './index.ts'

export type FixChannel =
  | 'backup:status'
  | 'backup:summary'
  | 'backup:prune'
  | 'fix:apply'
  | 'journal:list'
  | 'journal:recovery'
  | 'journal:undo'
  | 'groups:disabled'

/**
 * Fails closed: only a missing file, or a file that plainly says the test is over, lets a fix through.
 * A file that is there but cannot be read or understood counts as a test in progress.
 */
export async function isFiftyFiftyRunning(stateDir: string): Promise<boolean> {
  let raw: string
  try {
    raw = await readFile(join(stateDir, 'fiftyfifty.json'), 'utf8')
  } catch (err) {
    return (err as NodeJS.ErrnoException | null)?.code !== 'ENOENT'
  }
  try {
    const parsed: unknown = JSON.parse(raw)
    if (!parsed || typeof parsed !== 'object') return true
    const phase = (parsed as { phase?: unknown }).phase
    return phase !== 'found' && phase !== 'stopped'
  } catch {
    return true
  }
}

export async function readSavedFolderPath(stateDir: string): Promise<string | null> {
  try {
    const raw = await readFile(join(stateDir, 'settings.json'), 'utf8')
    const parsed: unknown = JSON.parse(raw)
    if (parsed && typeof parsed === 'object' && 'folderPath' in parsed) {
      const folderPath = (parsed as { folderPath?: unknown }).folderPath
      if (typeof folderPath === 'string' && folderPath.length > 0) {
        return folderPath
      }
    }
    return null
  } catch {
    return null
  }
}

const SAFE_BACKUP_UNKNOWN = 'We could not check your safety copy right now.'

function sanitizeBackupStatus(status: BackupStatus): BackupStatus {
  if (!status || typeof status !== 'object') {
    return { state: 'unknown', detail: SAFE_BACKUP_UNKNOWN }
  }
  if (status.state === 'none') return { state: 'none' }
  if (status.state === 'unknown') return { state: 'unknown', detail: SAFE_BACKUP_UNKNOWN }
  if (status.state === 'verified' || status.state === 'stale') {
    if (typeof status.backupId === 'string' && isSafeId(status.backupId) && isStrictIsoTime(status.at)) {
      return { state: status.state, backupId: status.backupId, at: normalizeIsoTime(status.at) }
    }
  }
  return { state: 'unknown', detail: SAFE_BACKUP_UNKNOWN }
}

const FIX_IDS: readonly string[] = [
  'turn-mods-on',
  'repair-resource-cfg',
  'clear-caches',
  'move-script-up',
  'move-package-up',
  'set-aside-files',
  'disable-group',
  'enable-group'
]

/** One package id of a CC Inspector snapshot ('p12'). Narrower than CC_ID_PATTERN: items and Library items never pass. */
const CC_SET_ASIDE_PACKAGE_ID = /^p[0-9]{1,7}$/
const CC_SET_ASIDE_KEYS: readonly PropertyKey[] = ['via', 'fix', 'snapshotId', 'packageIds']

/** The window's message is not trusted: only the accepted FixCall shapes get through. */
export function isFixCall(call: unknown): call is FixCall {
  if (!call || typeof call !== 'object') return false
  const c = call as Record<string, unknown>
  if (c.via === 'finding') {
    return typeof c.findingId === 'string' && typeof c.fix === 'string' && FIX_IDS.includes(c.fix)
  }
  if (c.via === 'group') {
    return (
      typeof c.groupId === 'string' && (c.fix === 'disable-group' || c.fix === 'enable-group')
    )
  }
  if (c.via === 'cc-inspector') {
    // Plan v0.8.0 §7 step 1. Deny unless every clause holds; nothing here throws on a hostile value.
    // A plain object only: no array, no null-prototype or class instance (an IPC message is always plain).
    if (Array.isArray(call) || Object.getPrototypeOf(call) !== Object.prototype) return false
    // Exactly the four keys, each an own plain data property (no getter that could answer differently later).
    // Reflect.ownKeys also counts symbol and hidden keys, so no fifth key of any kind gets through.
    const keys = Reflect.ownKeys(call)
    if (keys.length !== CC_SET_ASIDE_KEYS.length) return false
    for (const key of CC_SET_ASIDE_KEYS) {
      const own = Object.getOwnPropertyDescriptor(call, key)
      if (!own || !('value' in own)) return false
    }
    if (c.fix !== 'set-aside-files') return false
    const snapshotId = c.snapshotId
    if (typeof snapshotId !== 'string' || !CC_SNAPSHOT_ID_PATTERN.test(snapshotId)) return false
    const ids: unknown = c.packageIds
    if (!Array.isArray(ids) || Object.getPrototypeOf(ids) !== Array.prototype) return false
    const count = ids.length
    if (!Number.isInteger(count) || count < 1 || count > CC_CAPS.maxSetAsidePackages) return false
    // Own keys are the indexes plus 'length': a hole leaves too few, an extra property too many.
    if (Reflect.ownKeys(ids).length !== count + 1) return false
    const seen = new Set<string>()
    for (let i = 0; i < count; i++) {
      const own = Object.getOwnPropertyDescriptor(ids, i)
      if (!own || !('value' in own)) return false
      const id: unknown = own.value
      if (typeof id !== 'string' || !CC_SET_ASIDE_PACKAGE_ID.test(id) || seen.has(id)) return false
      seen.add(id)
    }
    return true
  }
  return false
}

export interface FixHandlerOptions {
  /** Defaults to CC_INSPECTOR_READY; unit tests enable CC Inspector set-aside without flipping the shipped flag. */
  ccInspectorReady?: boolean
}

export function fixHandlers(ctx: AppContext, options: FixHandlerOptions = {}): Handlers<FixChannel> {
  const ccInspectorEnabled = options.ccInspectorReady ?? CC_INSPECTOR_READY
  /**
   * runAction throws only when its journal entry could not be written, before any file moved, so a throw here
   * becomes a calm refusal. The error text (it can hold her user name) never reaches the window.
   */
  async function applyCalmly(run: () => Promise<FixOutcome>): Promise<FixOutcome> {
    try {
      return await run()
    } catch {
      return { status: 'refused', refusal: { why: 'not-started' } }
    }
  }

  // index.ts starts the one recovery run (ctx.startupRecovery) after registerIpc and before the window opens.
  // It is lazy and runs once per context, so awaiting it here never starts a second run; the journal reads and
  // the changing calls below wait for it to finish. It never rejects.
  const recovery = (): Promise<StartupRecovery> => ctx.startupRecovery()

  return {
    async 'backup:status'() {
      await recovery()
      const folderPath = ctx.session.scan?.folder.path ?? (await readSavedFolderPath(ctx.paths.stateDir))
      if (!folderPath) {
        return { state: 'none' }
      }
      try {
        return sanitizeBackupStatus(await ctx.safety.backupStatus(folderPath))
      } catch {
        return { state: 'unknown', detail: SAFE_BACKUP_UNKNOWN }
      }
    },

    async 'backup:summary'() {
      await recovery()
      const folderPath = ctx.session.scan?.folder.path ?? (await readSavedFolderPath(ctx.paths.stateDir))
      try {
        const summary = await ctx.safety.backupSummary(folderPath)
        return {
          ...summary,
          status: sanitizeBackupStatus(summary.status)
        }
      } catch {
        return {
          status: { state: 'unknown', detail: SAFE_BACKUP_UNKNOWN },
          verifiedCount: 0,
          totalBytes: 0,
          reclaimableBytes: 0,
          reclaimableBackups: 0,
          canPrune: false
        }
      }
    },

    'backup:prune'() {
      return oneAtATime(ctx, async () => {
        await recovery()
        if (await isFiftyFiftyRunning(ctx.paths.stateDir)) {
          return { status: 'refused', why: 'fifty-fifty-running' }
        }
        const folderPath = ctx.session.scan?.folder.path ?? (await readSavedFolderPath(ctx.paths.stateDir))
        try {
          return await ctx.safety.pruneBackups(folderPath)
        } catch {
          return { status: 'failed', detail: 'Could not finish clearing old safety copies.' }
        }
      })
    },

    'fix:apply'(call: FixCall) {
      return oneAtATime(ctx, async () => {
        await recovery()
        if (!isFixCall(call)) {
          return { status: 'refused', refusal: { why: 'out-of-date', detail: 'unknown-finding' } }
        }
        if (await isFiftyFiftyRunning(ctx.paths.stateDir)) {
          return { status: 'refused', refusal: { why: 'fifty-fifty-running' } }
        }

        const scan = ctx.session.scan
        if (!scan) {
          return { status: 'refused', refusal: { why: 'out-of-date', detail: 'no-scan' } }
        }
        // v0.8.0 (plan §7 steps 2-5): CC Inspector set-aside resolves opaque package IDs from main's own snapshot.
        let ccSetAsideFiles: string[] | null = null
        if (call.via === 'cc-inspector') {
          if (!ccInspectorEnabled || !ctx.ccInspector) {
            return { status: 'refused', refusal: { why: 'out-of-date', detail: 'no-scan' } }
          }
          const svc = getCcInspectorService(ctx)
          if (svc && !svc.isCurrentSnapshot(call.snapshotId)) {
            return { status: 'refused', refusal: { why: 'out-of-date', detail: 'no-scan' } }
          }
          const resolved = ctx.ccInspector.resolveSetAside(call.snapshotId, call.packageIds)
          if (resolved === null) {
            return { status: 'refused', refusal: { why: 'out-of-date', detail: 'file-changed' } }
          }
          ccSetAsideFiles = resolved
        }
        // PR 15: a copy of her saves before a change, at most once a day. It never throws and never blocks the fix.
        await copyBeforeChange(ctx, scan.folder.path)
        // From the start of a change to her files until it returns, the folder counts as being written: a check-up
        // of it waits, and one that ran across the change is never published. One published meanwhile is dropped.
        const marked = async (run: () => Promise<FixOutcome>): Promise<FixOutcome> => {
          let changedDisk = false
          await beginFolderWrite(ctx, scan.folder.path)
          try {
            const outcome = await run()
            changedDisk = outcome.status === 'done' || outcome.status === 'stopped-part-way'
            return outcome
          } finally {
            endFolderWrite(ctx, scan.folder.path, changedDisk)
            const current = ctx.session.scan
            if (changedDisk && current && current.id !== scan.id && sameFolder(current.folder.path, scan.folder.path)) {
              ctx.session.scan = null
            }
          }
        }

        if (call.via === 'cc-inspector') {
          const files = ccSetAsideFiles!
          const outcome = await marked(() =>
            applyCalmly(() =>
              ctx.fixes.apply(scan, { fix: 'set-aside-files', files }, (progress) => ctx.emit(progress))
            )
          )
          if (outcome.status === 'done') {
            ctx.ccInspector?.markSetAside(call.snapshotId, call.packageIds)
          } else if (outcome.status === 'stopped-part-way') {
            const norm = (p: string): string => p.replaceAll('\\', '/').toLowerCase()
            const appliedFrom = new Set(
              outcome.entry.steps.flatMap((s) => (s.kind === 'move' && s.state === 'applied' ? [norm(s.from)] : []))
            )
            const movedIds = call.packageIds.filter((_id, i) => {
              const rel = files[i]
              return rel !== undefined && appliedFrom.has(norm(join(scan.folder.path, 'Mods', rel)))
            })
            if (movedIds.length > 0) {
              ctx.ccInspector?.markSetAside(call.snapshotId, movedIds)
            }
          }
          return outcome
        }

        if (call.via === 'finding') {
          const finding = scan.findings.find((f) => f.id === call.findingId)
          if (!finding) {
            return { status: 'refused', refusal: { why: 'out-of-date', detail: 'unknown-finding' } }
          }
          const request = finding.fixes.find((r) => r.fix === call.fix)
          if (!request) {
            return { status: 'refused', refusal: { why: 'out-of-date', detail: 'unknown-finding' } }
          }
          return marked(() => applyCalmly(() => ctx.fixes.apply(scan, request, (progress) => ctx.emit(progress))))
        }

        if (call.fix === 'disable-group') {
          const hasGroup = scan.inventory.groups.some((g) => g.id === call.groupId)
          if (!hasGroup) {
            return { status: 'refused', refusal: { why: 'out-of-date', detail: 'unknown-group' } }
          }
          return marked(() =>
            applyCalmly(() =>
              ctx.fixes.apply(scan, { fix: 'disable-group', groupId: call.groupId }, (progress) => ctx.emit(progress))
            )
          )
        }

        const inScan = scan.inventory.groups.some((g) => g.id === call.groupId)
        const disabled = inScan ? [] : await ctx.fixes.disabledGroups(scan.folder.path)
        if (!inScan && !disabled.some((d) => d.groupId === call.groupId)) {
          return { status: 'refused', refusal: { why: 'out-of-date', detail: 'unknown-group' } }
        }
        return marked(() =>
          ctx.fixes.apply(scan, { fix: 'enable-group', groupId: call.groupId }, (progress) => ctx.emit(progress))
        )
      })
    },

    async 'journal:list'() {
      await recovery()
      try {
        return await ctx.safety.listJournal()
      } catch {
        throw new Error('Could not read history')
      }
    },

    async 'journal:recovery'() {
      return recovery()
    },

    'journal:undo'(req) {
      return oneAtATime(ctx, async () => {
        await recovery()
        if (await isFiftyFiftyRunning(ctx.paths.stateDir)) {
          return { status: 'refused', refusal: { why: 'fifty-fifty-running' } }
        }
        if (!req || typeof req.entryId !== 'string' || req.entryId.length === 0) {
          return { status: 'refused', refusal: { why: 'out-of-date', detail: 'nothing-to-do' } }
        }
        let targetFolder: string | null = null
        try {
          targetFolder = (await ctx.safety.listJournal()).find((e) => e.id === req.entryId)?.folderPath ?? null
        } catch {
          targetFolder = null
        }
        let changedDisk = false
        let outcome: FixOutcome
        // While files go back, the folder counts as being written: a check-up of it waits for the undo to end. When
        // the history could not say which folder, every folder counts as being written until the undo ends.
        const writerScope = targetFolder ?? ANY_FOLDER_KEY
        await beginFolderWrite(ctx, writerScope)
        try {
          outcome = await ctx.safety.undo(req.entryId, (progress) => ctx.emit(progress))
          changedDisk = outcome.status === 'done' || outcome.status === 'stopped-part-way'
        } finally {
          endFolderWrite(ctx, writerScope, changedDisk)
        }
        // Files went back, so a check-up of that folder from before no longer matches it. Another folder's stays.
        if (outcome.status === 'done' || outcome.status === 'stopped-part-way') {
          if (targetFolder === null || !sameFolder(targetFolder, outcome.entry.folderPath)) {
            bumpFolderWriteEpoch(ctx, outcome.entry.folderPath)
          }
          const current = ctx.session.scan
          if (current && sameFolder(outcome.entry.folderPath, current.folder.path)) ctx.session.scan = null
        }
        return outcome
      })
    },

    async 'groups:disabled'() {
      await recovery()
      try {
        const folderPath = ctx.session.scan?.folder.path ?? (await readSavedFolderPath(ctx.paths.stateDir))
        if (folderPath) {
          return await ctx.fixes.disabledGroups(folderPath)
        }
        const journal = await ctx.safety.listJournal()
        const seen = new Set<string>()
        const result: DisabledGroup[] = []
        for (const entry of journal) {
          if (entry.action !== 'disable-group' || entry.status !== 'done' || entry.groupId === null) {
            continue
          }
          if (seen.has(entry.groupId)) continue
          seen.add(entry.groupId)
          result.push(disabledGroupOf(entry, entry.groupId))
        }
        return result
      } catch {
        throw new Error('Could not read set-aside mods')
      }
    }
  }
}

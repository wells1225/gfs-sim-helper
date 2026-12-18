import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import type { Handlers } from '../../shared/ipc.ts'
import type { LocateView, Progress, Settings, Symptom } from '../../shared/model.ts'
import {
  beginSnapshotCommit,
  endSnapshotCommit,
  folderWriteEpoch,
  hasActiveFolderWrite,
  waitForFolderWrites
} from '../autofix/index.ts'
import { locate } from '../locate/index.ts'
import type { AppContext } from '../ports.ts'
import { buildReport } from '../report/index.ts'
import { oneAtATime } from '../safety/lock.ts'
import { runScan, sameFolderPath } from './index.ts'
import {
  folderFingerprint,
  recordScanSnapshot,
  removeScanSnapshot,
  writeScanSnapshot,
  type RecordScanSnapshotOutcome
} from './snapshot.ts'

export type ScanChannel =
  | 'settings:get'
  | 'settings:update'
  | 'locate:run'
  | 'scan:run'
  | 'game:check'
  | 'report:build'
  | 'report:reveal'

const DEFAULT_SETTINGS: Settings = {
  welcome: 'not-seen',
  folderPath: null
}

const VALID_SYMPTOMS = new Set<Symptom>([
  'closes',
  'freezes',
  'wont-load',
  'broken-ui',
  'mods-not-showing',
  'world-select-loop',
  'one-save-or-lot',
  'not-sure'
])

const PROGRESS_THROTTLE_MS = 100
/** How many times a check-up looks again when her files change while it runs, before it gives up. */
const MAX_WRITE_RETRIES = 3

async function readSettings(settingsPath: string): Promise<Settings> {
  try {
    const raw = await readFile(settingsPath, 'utf8')
    const parsed = JSON.parse(raw) as unknown
    if (!parsed || typeof parsed !== 'object') {
      return { ...DEFAULT_SETTINGS }
    }
    const obj = parsed as Record<string, unknown>
    return {
      welcome: obj['welcome'] === 'seen' ? 'seen' : 'not-seen',
      folderPath: typeof obj['folderPath'] === 'string' && obj['folderPath'].trim() !== '' ? obj['folderPath'] : null
    }
  } catch {
    return { ...DEFAULT_SETTINGS }
  }
}

async function runLocate(ctx: AppContext): Promise<LocateView> {
  const found = await locate(ctx.host)
  return {
    folders: found.userFolders,
    game: found.gameInstall,
    gameRunning: found.gameRunning
  }
}

export function scanHandlers(ctx: AppContext): Handlers<ScanChannel> {
  const settingsPath = join(ctx.paths.stateDir, 'settings.json')
  let lastReportFile: string | null = null
  const snapshotTails = new Map<string, Promise<void>>()
  let scanSeq = 0
  let latestCompletedScanSeq = 0
  const latestCompletedFolderSeq = new Map<string, number>()
  /**
   * The last time she saved another Sims 4 folder: the check-up count then, and the folder she chose. A check-up that
   * started by then, of any other folder, is never published, so nothing acts on the folder she just moved away from.
   */
  let folderSwitch: { atSeq: number; folder: string } | null = null
  /** Settings are read, changed and written one save at a time, so one save never undoes another. */
  const settingsLock = {}

  async function withFolderSnapshotLock<T>(folderHash: string, task: () => Promise<T>): Promise<T> {
    const prev = snapshotTails.get(folderHash) ?? Promise.resolve()
    let release!: () => void
    const current = new Promise<void>((resolve) => {
      release = resolve
    })
    const tail = prev.then(() => current)
    snapshotTails.set(folderHash, tail)
    try {
      await prev
      return await task()
    } finally {
      release()
      if (snapshotTails.get(folderHash) === tail) {
        snapshotTails.delete(folderHash)
      }
    }
  }

  return {
    async 'settings:get'() {
      return await readSettings(settingsPath)
    },

    async 'settings:update'(patch) {
      if (!patch || typeof patch !== 'object' || Array.isArray(patch)) {
        throw new Error('Settings update must be an object')
      }
      const { welcome, folderPath } = patch as Record<string, unknown>
      if (welcome !== undefined && welcome !== 'seen' && welcome !== 'not-seen') {
        throw new Error('Unknown welcome value')
      }
      if (folderPath !== undefined && folderPath !== null && typeof folderPath !== 'string') {
        throw new Error('folderPath must be text or null')
      }

      // Her folders are looked for before the save waits its turn, so a quick save (Skip setup) never waits on it.
      let chosenFolder: string | null | undefined = folderPath === null ? null : undefined
      if (typeof folderPath === 'string') {
        const located = await runLocate(ctx)
        const matched = located.folders.find((f) => sameFolderPath(f.path, folderPath))
        if (!matched) {
          throw new Error('Selected folder was not found among your Sims 4 folders')
        }
        chosenFolder = matched.path
      }

      return await oneAtATime(settingsLock, async () => {
        const current = await readSettings(settingsPath)
        const next: Settings = { ...current }
        if (welcome !== undefined) {
          next.welcome = welcome
        }
        if (chosenFolder !== undefined) {
          next.folderPath = chosenFolder
        }

        const gateResult = await ctx.gate.run({
          reason: 'state',
          folderPath: null,
          ops: [
            { op: 'mkdir', path: ctx.paths.stateDir },
            {
              op: 'write',
              path: settingsPath,
              data: `${JSON.stringify(next, null, 2)}\n`,
              mode: 'replace'
            }
          ]
        })

        if (gateResult.status === 'refused') {
          throw new Error(`Could not save settings: ${gateResult.refusal.reason}`)
        }
        if (gateResult.status === 'failed') {
          throw new Error(`Could not save settings: ${gateResult.detail}`)
        }

        // Another folder is saved: the check-up of the old one (and any still running) must not be acted on.
        if (typeof chosenFolder === 'string') {
          const scanned = ctx.session.scan
          if (scanned && !sameFolderPath(scanned.folder.path, chosenFolder)) {
            ctx.session.scan = null
          }
          folderSwitch = { atSeq: scanSeq, folder: chosenFolder }
        }

        return next
      })
    },

    async 'locate:run'() {
      return await runLocate(ctx)
    },

    async 'scan:run'(req) {
      const seq = ++scanSeq
      await ctx.startupRecovery()
      const folderPath: unknown = req?.folderPath
      const located = await runLocate(ctx)
      const folder =
        typeof folderPath === 'string' ? located.folders.find((f) => sameFolderPath(f.path, folderPath)) : undefined
      if (!folder) {
        return {
          status: 'failed',
          why: 'folder-not-found',
          detail: 'That Sims 4 folder could not be found.'
        }
      }

      const symptom: Symptom = VALID_SYMPTOMS.has(req.symptom) ? req.symptom : 'not-sure'
      // She saved another folder after this check-up started: its look is of the folder she moved away from.
      const folderSwitchedAway = (): boolean =>
        folderSwitch !== null && seq <= folderSwitch.atSeq && !sameFolderPath(folder.path, folderSwitch.folder)
      const switchedAway = {
        status: 'failed',
        why: 'unexpected',
        detail: 'You chose another Sims 4 folder while the check-up was running. Try checking again.'
      } as const

      let lastStage: Progress['stage'] | null = null
      let lastEmitMs = -Infinity
      const emitProgress = (progress: Progress): void => {
        const nowMs = ctx.clock.now().getTime()
        const isStageChange = progress.stage !== lastStage
        const isDone = progress.total !== null && progress.done >= progress.total
        if (isStageChange || isDone || nowMs - lastEmitMs >= PROGRESS_THROTTLE_MS) {
          lastStage = progress.stage
          lastEmitMs = nowMs
          ctx.emit(progress)
        }
      }

      // An in-app change to her files that starts or finishes while this look runs (an undo, a fix, auto-fix) makes it
      // a look from before: it is thrown away, never published or returned, and the folder is looked at again once the
      // change has ended. External changes made outside this app are not tracked by the write epoch. A snapshot a
      // thrown-away look saved is put back before the snapshot lock is let go, so the next look to take the lock (this
      // one again, or another check-up) always compares against the real baseline.
      for (let attempt = 0; attempt < MAX_WRITE_RETRIES; attempt += 1) {
        await waitForFolderWrites(ctx, folder.path)
        const epochBefore = folderWriteEpoch(ctx, folder.path)
        const changedSince = (): boolean =>
          hasActiveFolderWrite(ctx, folder.path) || folderWriteEpoch(ctx, folder.path) !== epochBefore

        const result = await runScan(
          ctx.scan,
          {
            ...located,
            folder,
            symptom
          },
          emitProgress
        )
        if (result.status !== 'done') {
          // A look that failed because her files moved under it is tried again, not handed back as a failure.
          if (changedSince()) continue
          return result
        }
        if (changedSince()) {
          continue
        }

        const folderHash = folderFingerprint(result.scan.folder.path)
        const outcome = await withFolderSnapshotLock(folderHash, async () => {
          if (changedSince()) {
            return { kind: 'retry' as const }
          }
          if (folderSwitchedAway()) {
            return { kind: 'switched' as const }
          }
          const completedForFolder = latestCompletedFolderSeq.get(folderHash) ?? 0
          if (seq < completedForFolder) {
            return { kind: 'stale' as const, changes: null }
          }
          let recorded: RecordScanSnapshotOutcome | null = null
          // Saved as staged: until it is saved as accepted below, the file still gives back the last accepted
          // snapshot (or none), so a thrown-away look is never the baseline, even across a restart.
          const changes = await recordScanSnapshot(ctx.gate, ctx.paths.stateDir, result.scan, {
            redact: ctx.redact,
            staged: true,
            shouldWrite: () => !changedSince(),
            onRecordOutcome: (o) => {
              recorded = o
            }
          })
          const outcomeOf = recorded as RecordScanSnapshotOutcome | null
          const wrote = outcomeOf?.wrote === true
          // Thrown away: put back what was saved before (or nothing, when there was no accepted one) while the lock
          // is held. Only a save the gate really made is put back: a folder at the path fails the save, so it is
          // never removed. A put-back that fails still leaves the staged file, which reads as the old baseline.
          // True only when the gate put it back.
          const putBack = async (): Promise<boolean> => {
            if (!wrote || !outcomeOf) return false
            if (outcomeOf.prevState === 'ok' && outcomeOf.prevSnapshot) {
              return await writeScanSnapshot(ctx.gate, ctx.paths.stateDir, outcomeOf.prevSnapshot).catch(() => false)
            }
            return await removeScanSnapshot(ctx.gate, ctx.paths.stateDir, folderHash)
          }
          if (changedSince()) {
            await putBack()
            return { kind: 'retry' as const }
          }
          // Never the baseline nor published: she saved another folder while this look was being saved.
          if (folderSwitchedAway()) {
            await putBack()
            return { kind: 'switched' as const }
          }
          // Accepted: with no await after the last check, the seq moves, the look is published, and the folder is
          // marked as having its accepted look saved. A change to her files that starts now waits for that save, so
          // the save never runs across a change and a thrown-away look is never on disk as accepted, even across a
          // restart. If the save fails, the staged file still reads as the last accepted snapshot.
          beginSnapshotCommit(ctx, folder.path)
          try {
            latestCompletedFolderSeq.set(folderHash, seq)
            const scan = { ...result.scan, changes }
            // Equal is this same call trying again after a change to her files: its fresh look is published.
            if (seq >= latestCompletedScanSeq) {
              latestCompletedScanSeq = seq
              ctx.session.scan = scan
            }
            if (wrote && outcomeOf?.nextSnapshot) {
              await writeScanSnapshot(ctx.gate, ctx.paths.stateDir, outcomeOf.nextSnapshot).catch(() => false)
            }
            return { kind: 'ok' as const, scan }
          } finally {
            endSnapshotCommit(ctx, folder.path)
          }
        })
        // A folder switch can also finish during the accepted snapshot write. Returning the old
        // scan would put it back on the screen after the folder save cleared both sessions.
        if (outcome.kind === 'switched' || folderSwitchedAway()) return switchedAway
        if (outcome.kind === 'retry') {
          continue
        }
        if (outcome.kind === 'ok') {
          return { status: 'done', scan: outcome.scan }
        }
        // An older look that a newer one already replaced: handed back without changes, never published.
        if (changedSince()) {
          continue
        }
        return { status: 'done', scan: { ...result.scan, changes: null } }
      }

      return {
        status: 'failed',
        why: 'unexpected',
        detail: 'Your Mods folder changed while the check-up was running. Try checking again.'
      }
    },

    async 'game:check'() {
      return await ctx.gameState()
    },

    async 'report:build'(req) {
      await ctx.startupRecovery()
      // A report for one folder (the one a 50/50 test tested) never packs the check-up of another.
      const wanted: unknown = req && typeof req === 'object' ? (req as { folderPath?: unknown }).folderPath : undefined
      const folderMismatch =
        typeof wanted === 'string' &&
        wanted.length > 0 &&
        (ctx.session.scan === null || !sameFolderPath(ctx.session.scan.folder.path, wanted))
      if (!ctx.session.scan || folderMismatch) {
        return {
          status: 'failed',
          why: 'no-scan',
          detail: 'Run a check-up before creating a report.'
        }
      }

      const { result, file } = await buildReport(ctx, ctx.session.scan)
      if (result.status === 'saved' && file) {
        lastReportFile = file
      }
      return result
    },

    async 'report:reveal'() {
      if (lastReportFile) {
        ctx.reveal(lastReportFile)
      }
    }
  }
}

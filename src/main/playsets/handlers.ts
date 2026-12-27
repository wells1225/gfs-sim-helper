import {
  CORE_CAPS,
  PLAY_SETS_READY,
  type PlaySet,
  type PlaySetMove,
  type PlaySetOutcome,
  type PlaySetPlan,
  type PlaySetRefusal,
  type PlaySetsAnswer,
  type PlaySetsState
} from '../../shared/corebundle.ts'
import type { Handlers } from '../../shared/ipc.ts'
import type { FixOutcome, FixRefusal, JournalOrigin, Scan } from '../../shared/model.ts'
import { beginFolderWrite, endFolderWrite, sameFolder } from '../autofix/index.ts'
import { isFiftyFiftyRunning, readSavedFolderPath } from '../fixes/handlers.ts'
import { planOptionsEdit, readOptionsSnapshot } from '../fixes/options-ini.ts'
import type { AppContext, GateResult } from '../ports.ts'
import { oneAtATime } from '../safety/lock.ts'
import { withStoredCopyHashes } from '../safety/stored-hashes.ts'
import { copyBeforeChange } from '../savecopies/index.ts'
import {
  isPlaySetsRequest,
  refusalBeforeChange,
  type PlaySetGuardDeps,
  type PlaySetsChannel,
  type PlaySetsMovingChannel
} from './guard.ts'
import {
  countHeldByPlaySets,
  heldGroups,
  isEmptyWork,
  matchesSet,
  planPlaySet,
  planRestoreAll,
  snapshotMembers,
  type HeldGroup,
  type PlaySetWork
} from './plan.ts'
import { readPlaySetsFile, writePlaySetsFile, type PlaySetsFile, type PlaySetsRead } from './store.ts'

const NOT_READY_STATE: PlaySetsState = {
  ready: false,
  folderPath: null,
  sets: [],
  activeSetId: null,
  matchesActive: false,
  modsOff: null,
  interrupted: null,
  heldByPlaySets: 0
}

const NOT_READY_REFUSAL = { ok: false, refusal: { why: 'not-ready' } } as const

export interface PlaySetsHandlerOptions {
  /** Defaults to PLAY_SETS_READY; unit tests and screens switch Play Sets on without flipping the shipped flag. */
  enabled?: boolean
}

function refuse(why: Exclude<PlaySetRefusal['why'], 'fix'>): { ok: false; refusal: PlaySetRefusal } {
  return { ok: false, refusal: { why } as PlaySetRefusal }
}

function fixRefusal(refusal: FixRefusal): { ok: false; refusal: PlaySetRefusal } {
  return { ok: false, refusal: { why: 'fix', refusal } }
}

function gateFailure(result: Exclude<GateResult, { status: 'done' }>): { ok: false; refusal: PlaySetRefusal } {
  return result.status === 'refused'
    ? fixRefusal({ why: 'gate', refusal: result.refusal })
    : fixRefusal({ why: 'not-started' })
}

const NOT_STARTED: FixRefusal = { why: 'not-started' }

/** Reads the saved Sims folder fresh for each guard verdict (never cached across calls). */
async function guardDeps(ctx: AppContext, channel: PlaySetsMovingChannel, enabled: boolean): Promise<PlaySetGuardDeps> {
  const savedFolderPath = enabled ? await readSavedFolderPath(ctx.paths.stateDir) : null
  return {
    channel,
    ready: enabled,
    isRecovering: async () => (await ctx.startupRecovery()).status !== 'finished',
    isFiftyFiftyRunning: () => isFiftyFiftyRunning(ctx.paths.stateDir),
    get scan() {
      return ctx.session.scan
    },
    savedFolderPath
  }
}

function emptyPlan(setId: string): PlaySetPlan {
  return { setId, toSetAside: [], toPutBack: [], leftAlone: [], missing: [], newSince: [], reinstalled: [] }
}

/** The file for this folder, or a fresh one. A file for another Sims folder counts as none for this one. */
function fileFor(read: PlaySetsRead, folderPath: string): PlaySetsFile {
  if (read.status === 'ok' && sameFolder(read.file.folderPath, folderPath)) return read.file
  return { v: 1, folderPath, sets: [], activeSetId: null, modsOff: null, pending: null }
}

export function playSetsHandlers(ctx: AppContext, options: PlaySetsHandlerOptions = {}): Handlers<PlaySetsChannel> {
  const enabled = options.enabled ?? PLAY_SETS_READY

  async function recovered(): Promise<boolean> {
    try {
      return (await ctx.startupRecovery()).status === 'finished'
    } catch {
      return false
    }
  }

  async function journalHeld(folderPath: string): Promise<HeldGroup[]> {
    return heldGroups(await ctx.safety.listJournal(), folderPath)
  }

  /** The scan named by the request, when it is the current one and of the saved folder. */
  async function currentScan(scanId: string): Promise<Scan | null> {
    const scan = ctx.session.scan
    if (!scan || scan.id !== scanId) return null
    const saved = await readSavedFolderPath(ctx.paths.stateDir)
    if (!saved || !sameFolder(saved, scan.folder.path)) return null
    return scan
  }

  /** `read` is what was on disk before: a file that is not this folder's readable file is moved aside, never lost. */
  async function write(file: PlaySetsFile, read: PlaySetsRead): Promise<GateResult> {
    return writePlaySetsFile({ gate: ctx.gate, stateDir: ctx.paths.stateDir, newId: () => ctx.newId() }, file, read)
  }

  async function buildState(): Promise<PlaySetsState> {
    const folderPath = await readSavedFolderPath(ctx.paths.stateDir)
    if (!folderPath) return { ...NOT_READY_STATE, ready: true }
    const read = await readPlaySetsFile(ctx.paths.stateDir)
    const file = fileFor(read, folderPath)
    let held: HeldGroup[] = []
    try {
      held = await journalHeld(folderPath)
    } catch {
      held = []
    }
    const scan = ctx.session.scan
    const groupsInMods = scan && sameFolder(scan.folder.path, folderPath) ? scan.inventory.groups : null
    const active = file.activeSetId ? file.sets.find((s) => s.id === file.activeSetId) ?? null : null
    return {
      ready: true,
      folderPath,
      sets: file.sets,
      activeSetId: active ? active.id : null,
      matchesActive: active ? matchesSet(active, held, groupsInMods) : false,
      modsOff: file.modsOff ? { at: new Date(file.modsOff.at), entryId: file.modsOff.entryId } : null,
      interrupted: file.pending ? { switchId: file.pending.switchId, setId: file.pending.setId } : null,
      heldByPlaySets: countHeldByPlaySets(held)
    }
  }

  /** The changing state-file channels (save, rename, delete): recovery done, request shape checked. */
  async function editSets(
    channel: 'playsets:save' | 'playsets:rename' | 'playsets:delete',
    req: unknown,
    edit: (file: PlaySetsFile, folderPath: string) => Promise<PlaySetsFile | PlaySetRefusal['why']>
  ): Promise<PlaySetsAnswer<PlaySetsState>> {
    if (!enabled) return NOT_READY_REFUSAL
    if (!(await recovered())) return refuse('recovering')
    if (!isPlaySetsRequest(channel, req)) return refuse('bad-request')
    const folderPath = await readSavedFolderPath(ctx.paths.stateDir)
    if (!folderPath) return refuse('stale')
    const read = await readPlaySetsFile(ctx.paths.stateDir)
    const before = fileFor(read, folderPath)
    let next: PlaySetsFile | PlaySetRefusal['why']
    try {
      next = await edit(before, folderPath)
    } catch {
      return fixRefusal(NOT_STARTED)
    }
    if (typeof next === 'string') return refuse(next as Exclude<PlaySetRefusal['why'], 'fix'>)
    const written = await write(next, read)
    if (written.status !== 'done') return gateFailure(written)
    return { ok: true, value: await buildState() }
  }

  async function runMoves(
    folderPath: string,
    work: PlaySetWork,
    origin: JournalOrigin
  ): Promise<{ moves: PlaySetMove[]; changed: boolean }> {
    const moves: PlaySetMove[] = []
    let changed = false
    const emit = (progress: Parameters<AppContext['emit']>[0]) => ctx.emit(progress)

    // Put-backs first, each by its journal entry id. Never fixes.putBack: it works by group id and would also undo
    // entries she made herself.
    for (const { member, entryIds } of work.putBack) {
      for (const entryId of entryIds) {
        let outcome: FixOutcome
        try {
          outcome = await ctx.safety.undo(entryId, emit)
        } catch {
          outcome = { status: 'refused', refusal: NOT_STARTED }
        }
        if (outcome.status !== 'refused') changed = true
        moves.push({
          groupId: member.groupId,
          label: member.label,
          did: 'put-back',
          entryId,
          ok: outcome.status === 'done',
          refusal: outcome.status === 'refused' ? outcome.refusal : null
        })
      }
    }

    // Then set-asides, one group per call, so a group that refuses never stops the others.
    for (const group of work.setAside) {
      let entryId: string | null = null
      let ok = false
      let refusal: FixRefusal | null = null
      try {
        const outcome = await ctx.fixes.setAside(folderPath, [group], origin, emit)
        if (outcome.status === 'refused') {
          refusal = outcome.refusal
        } else {
          changed = changed || outcome.entries.length > 0
          entryId = outcome.entries[0]?.id ?? null
          ok = outcome.status === 'done' && entryId !== null
        }
      } catch {
        refusal = NOT_STARTED
      }
      moves.push({ groupId: group.id, label: group.label, did: 'set-aside', entryId, ok, refusal })
    }
    return { moves, changed }
  }

  /** Switch and Restore all: the shared body once the guard said yes and the scan was re-checked. */
  async function moveSets(
    scan: Scan,
    setId: string | null,
    planFor: (file: PlaySetsFile, held: HeldGroup[]) => PlaySetWork | 'unknown-set'
  ): Promise<PlaySetOutcome> {
    const folderPath = scan.folder.path
    const read = await readPlaySetsFile(ctx.paths.stateDir)
    const file = fileFor(read, folderPath)

    let held: HeldGroup[]
    try {
      held = await journalHeld(folderPath)
    } catch {
      return fixRefusal(NOT_STARTED)
    }
    const work = planFor(file, held)
    if (work === 'unknown-set') return refuse('unknown-set')

    if (isEmptyWork(work)) {
      // Already as asked. A leftover pending from a cut-off switch is settled here, so "Finish switching" ends clean.
      if (file.pending || file.activeSetId !== setId) {
        const settled = await write({ ...file, pending: null, activeSetId: setId }, read)
        if (settled.status !== 'done') return gateFailure(settled)
      }
      return refuse('nothing-to-do')
    }

    const switchId = ctx.newId()
    const startedAt = ctx.clock.now().toISOString()
    const withPending: PlaySetsFile = { ...file, pending: { switchId, setId, startedAt } }
    const pendingWritten = await write(withPending, read)
    if (pendingWritten.status !== 'done') return gateFailure(pendingWritten)

    // A copy of her saves before a change, at most once a day. It never throws and never blocks the change.
    await copyBeforeChange(ctx, folderPath)

    let changed = false
    let moves: PlaySetMove[] = []
    await beginFolderWrite(ctx, folderPath)
    try {
      const done = await withStoredCopyHashes(ctx.paths, () =>
        runMoves(folderPath, work, { by: 'play-set', setId, switchId })
      )
      moves = done.moves
      changed = done.changed
    } finally {
      endFolderWrite(ctx, folderPath, changed)
      const current = ctx.session.scan
      if (current && sameFolder(current.folder.path, folderPath)) ctx.session.scan = null
    }

    const finished: PlaySetsFile = { ...withPending, pending: null, activeSetId: setId }
    // If this write fails, pending stays and the screen offers "Finish switching": every move above is in History.
    await write(finished, { status: 'ok', file: withPending })
    return { ok: true, switchId, moves, plan: work.plan, state: await buildState() }
  }

  return {
    async 'playsets:state'() {
      if (!enabled) return NOT_READY_STATE
      await recovered()
      return buildState()
    },

    async 'playsets:preview'(req) {
      if (!enabled) return NOT_READY_REFUSAL
      if (!isPlaySetsRequest('playsets:preview', req)) return refuse('bad-request')
      if (!(await recovered())) return refuse('recovering')
      const scan = await currentScan(req.scanId)
      if (!scan) return refuse('stale')
      const file = fileFor(await readPlaySetsFile(ctx.paths.stateDir), scan.folder.path)
      const set = file.sets.find((s) => s.id === req.setId)
      if (!set) return refuse('unknown-set')
      let held: HeldGroup[]
      try {
        held = await journalHeld(scan.folder.path)
      } catch {
        return fixRefusal(NOT_STARTED)
      }
      return { ok: true, value: planPlaySet(scan.inventory.groups, held, set).plan }
    },

    'playsets:save'(req) {
      return oneAtATime(ctx, () =>
        editSets('playsets:save', req, async (file) => {
          const { scanId, name, replaceId } = req
          const scan = await currentScan(scanId)
          if (!scan) return 'stale'
          const trimmed = name.trim()
          const replacing = replaceId !== undefined ? file.sets.find((s) => s.id === replaceId) : undefined
          if (replaceId !== undefined && !replacing) return 'unknown-set'
          const clash = file.sets.find((s) => s.name.toLowerCase() === trimmed.toLowerCase())
          if (clash && clash.id !== replacing?.id) return 'name-taken'
          if (!replacing && file.sets.length >= CORE_CAPS.maxPlaySets) return 'too-many-sets'
          const members = snapshotMembers(scan.inventory.groups, await journalHeld(scan.folder.path))
          if (members.on.length + members.off.length > CORE_CAPS.maxSetMembers) return 'too-many-sets'
          // A duplicate ID makes the entire saved file unreadable. Bound attempts if the generator repeats.
          let id = replacing?.id
          for (let attempt = 0; id === undefined && attempt < 3; attempt++) {
            const candidate = ctx.newId()
            if (!file.sets.some((set) => set.id === candidate)) id = candidate
          }
          if (id === undefined) throw new Error('Could not allocate a unique play set ID')
          const now = ctx.clock.now()
          const set: PlaySet = {
            id,
            name: trimmed,
            createdAt: replacing?.createdAt ?? now,
            updatedAt: now,
            on: members.on,
            off: members.off
          }
          const sets = replacing ? file.sets.map((s) => (s.id === set.id ? set : s)) : [...file.sets, set]
          return { ...file, sets }
        })
      )
    },

    'playsets:rename'(req) {
      return oneAtATime(ctx, () =>
        editSets('playsets:rename', req, async (file) => {
          const target = file.sets.find((s) => s.id === req.setId)
          if (!target) return 'unknown-set'
          const trimmed = req.name.trim()
          const clash = file.sets.find((s) => s.name.toLowerCase() === trimmed.toLowerCase())
          if (clash && clash.id !== target.id) return 'name-taken'
          const now = ctx.clock.now()
          return { ...file, sets: file.sets.map((s) => (s.id === target.id ? { ...s, name: trimmed, updatedAt: now } : s)) }
        })
      )
    },

    'playsets:delete'(req) {
      // Changes only the state file. It never moves a mod: whatever this set held stays held, and stays in History.
      return oneAtATime(ctx, () =>
        editSets('playsets:delete', req, async (file) => {
          if (!file.sets.some((s) => s.id === req.setId)) return 'unknown-set'
          return {
            ...file,
            sets: file.sets.filter((s) => s.id !== req.setId),
            activeSetId: file.activeSetId === req.setId ? null : file.activeSetId
          }
        })
      )
    },

    'playsets:switch'(req): Promise<PlaySetOutcome> {
      return oneAtATime(ctx, async () => {
        const refusal = await refusalBeforeChange(await guardDeps(ctx, 'playsets:switch', enabled), req)
        if (refusal) return { ok: false, refusal }
        const scan = ctx.session.scan
        if (!scan || scan.id !== req.scanId) return refuse('stale')
        return moveSets(scan, req.setId, (file, held) => {
          const set = file.sets.find((s) => s.id === req.setId)
          if (!set) return 'unknown-set'
          return planPlaySet(scan.inventory.groups, held, set)
        })
      })
    },

    'playsets:restore-all'(req): Promise<PlaySetOutcome> {
      return oneAtATime(ctx, async () => {
        const refusal = await refusalBeforeChange(await guardDeps(ctx, 'playsets:restore-all', enabled), req)
        if (refusal) return { ok: false, refusal }
        const scan = ctx.session.scan
        if (!scan || scan.id !== req.scanId) return refuse('stale')
        return moveSets(scan, null, (_file, held) => planRestoreAll(scan.inventory.groups, held))
      })
    },

    'playsets:mods-off'(req): Promise<PlaySetOutcome> {
      return oneAtATime(ctx, async () => {
        const refusal = await refusalBeforeChange(await guardDeps(ctx, 'playsets:mods-off', enabled), req)
        if (refusal) return { ok: false, refusal }
        const scan = ctx.session.scan
        if (!scan || scan.id !== req.scanId) return refuse('stale')
        const folderPath = scan.folder.path

        const snapshot = await readOptionsSnapshot(folderPath)
        if (snapshot === null) return fixRefusal({ why: 'out-of-date', detail: 'file-changed' })
        const switchId = ctx.newId()
        const planned = planOptionsEdit(
          { folderPath, entryId: ctx.newId(), origin: { by: 'play-set', setId: null, switchId }, ...snapshot },
          'off'
        )
        if (planned.status === 'refused') {
          const r = planned.refusal
          if (r.why === 'out-of-date' && r.detail === 'nothing-to-do') return refuse('nothing-to-do')
          return fixRefusal(r)
        }

        await copyBeforeChange(ctx, folderPath)
        let outcome: FixOutcome
        let changed = false
        await beginFolderWrite(ctx, folderPath)
        try {
          try {
            outcome = await ctx.safety.runAction(planned.plan, (progress) => ctx.emit(progress))
          } catch {
            outcome = { status: 'refused', refusal: NOT_STARTED }
          }
          changed = outcome.status !== 'refused'
        } finally {
          endFolderWrite(ctx, folderPath, changed)
        }
        if (outcome.status === 'refused') return fixRefusal(outcome.refusal)

        const current = ctx.session.scan
        if (current && sameFolder(current.folder.path, folderPath)) ctx.session.scan = null
        const read = await readPlaySetsFile(ctx.paths.stateDir)
        const file = fileFor(read, folderPath)
        // The journal entry is the record; if this hint cannot be written, History still has "Use Turn mods back on".
        await write({ ...file, modsOff: { at: outcome.entry.at, entryId: outcome.entry.id } }, read)
        return { ok: true, switchId, moves: [], plan: emptyPlan(''), state: await buildState() }
      })
    },

    'playsets:mods-on'(req): Promise<PlaySetOutcome> {
      return oneAtATime(ctx, async () => {
        const refusal = await refusalBeforeChange(await guardDeps(ctx, 'playsets:mods-on', enabled), req)
        if (refusal) return { ok: false, refusal }
        const scan = ctx.session.scan
        if (!scan || scan.id !== req.scanId) return refuse('stale')
        const folderPath = scan.folder.path

        let outcome: FixOutcome
        let changed = false
        await beginFolderWrite(ctx, folderPath)
        try {
          try {
            // The forward fix is the dependable way back: the game rewrites Options.ini, so Undo of "off" goes unclear.
            outcome = await ctx.fixes.apply(scan, { fix: 'turn-mods-on' }, (progress) => ctx.emit(progress))
          } catch {
            outcome = { status: 'refused', refusal: NOT_STARTED }
          }
          changed = outcome.status !== 'refused'
        } finally {
          endFolderWrite(ctx, folderPath, changed)
        }
        const alreadyOn =
          outcome.status === 'refused' &&
          outcome.refusal.why === 'out-of-date' &&
          outcome.refusal.detail === 'nothing-to-do'
        if (outcome.status === 'refused' && !alreadyOn) return fixRefusal(outcome.refusal)

        if (changed) {
          const current = ctx.session.scan
          if (current && sameFolder(current.folder.path, folderPath)) ctx.session.scan = null
        }
        const read = await readPlaySetsFile(ctx.paths.stateDir)
        const file = fileFor(read, folderPath)
        // Mods already on and nothing remembered as off: there was nothing to do.
        if (alreadyOn && file.modsOff === null) return refuse('nothing-to-do')
        if (file.modsOff !== null) await write({ ...file, modsOff: null }, read)
        return { ok: true, switchId: ctx.newId(), moves: [], plan: emptyPlan(''), state: await buildState() }
      })
    }
  }
}

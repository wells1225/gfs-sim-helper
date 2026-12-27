import type { PlaySet, PlaySetMember, PlaySetPlan } from '../../shared/corebundle.ts'
import type { JournalEntry, ModGroup, RelPath } from '../../shared/model.ts'
import { sameFolder } from '../autofix/index.ts'

interface CleanupReturn {
  setAsideAt: number
  undoneAt: number
  bytes: number
}

/** One group that is set aside now, from the journal: every done disable-group entry for it, newest first. */
export interface HeldGroup {
  groupId: string
  label: string
  /** Entries a play set made. Put back by these ids, never by group id. */
  playSetEntryIds: string[]
  /** Applied move sources under Mods/ held by those play-set entries (deduped, case-insensitive). */
  playSetFiles: RelPath[]
  /** First active play-set hold and the folder's shared index of files returned by Clean-up Undo. */
  cleanup?: { heldSince: number; byPath: ReadonlyMap<string, CleanupReturn> }
  /** True when any other origin (fix, auto-fix, 50/50, ...) holds it too: then a play set never moves it. */
  heldByHer: boolean
}

/** What a switch does, beside the frozen PlaySetPlan: the exact groups to set aside and the entries to undo. */
export interface PlaySetWork {
  plan: PlaySetPlan
  setAside: ModGroup[]
  putBack: { member: PlaySetMember; entryIds: string[] }[]
}

function normalizeSlashes(p: string): string {
  return p.replaceAll('\\', '/').replace(/\/+$/, '')
}

function relPathKey(relPath: string): string {
  return relPath.replaceAll('\\', '/').replace(/^\/+/, '').toLowerCase()
}

function relPathUnderMods(folderPath: string, filePath: string): RelPath | null {
  const modsPrefix = `${normalizeSlashes(folderPath).toLowerCase()}/mods/`
  const normalized = filePath.replaceAll('\\', '/')
  if (!normalized.toLowerCase().startsWith(modsPrefix)) return null
  const rel = normalized.slice(modsPrefix.length).replace(/^\/+/, '')
  return rel.length > 0 ? rel : null
}

/** Clean-up entries have no group id. Replay them oldest first so a later move cancels an earlier Undo. */
function cleanupReturns(journal: readonly JournalEntry[], folderPath: string): Map<string, CleanupReturn> {
  const byPath = new Map<string, CleanupReturn>()
  for (let i = journal.length - 1; i >= 0; i--) {
    const entry = journal[i]!
    if (entry.action !== 'set-aside-files' || !sameFolder(entry.folderPath, folderPath)) continue
    const setAsideAt = Date.parse(entry.at)
    const undoneAt = entry.status === 'undone' && entry.undoneAt ? Date.parse(entry.undoneAt) : null
    for (const step of entry.steps) {
      if (step.kind !== 'move') continue
      const rel = relPathUnderMods(folderPath, step.from)
      if (rel === null) continue
      const key = relPathKey(rel)
      if (entry.origin.by !== 'play-set' && undoneAt !== null && step.state === 'reverted') {
        byPath.set(key, { setAsideAt, undoneAt, bytes: step.bytes })
      } else {
        byPath.delete(key)
      }
    }
  }
  return byPath
}

/**
 * Every group set aside in this folder now, read from the journal (the truth; the state file is only a hint).
 * `journal` is newest first, as listJournal gives it.
 */
export function heldGroups(journal: readonly JournalEntry[], folderPath: string): HeldGroup[] {
  const byId = new Map<string, HeldGroup>()
  const seenFiles = new Map<string, Set<string>>()
  const returned = cleanupReturns(journal, folderPath)
  for (const entry of journal) {
    if (entry.action !== 'disable-group' || entry.status !== 'done' || entry.groupId === null) continue
    if (!sameFolder(entry.folderPath, folderPath)) continue
    let held = byId.get(entry.groupId)
    if (!held) {
      held = {
        groupId: entry.groupId,
        label: entry.groupLabel ?? 'A mod',
        playSetEntryIds: [],
        playSetFiles: [],
        heldByHer: false
      }
      byId.set(entry.groupId, held)
    }
    if (entry.origin.by === 'play-set') {
      held.playSetEntryIds.push(entry.id)
      // Newest first, so the last entry gives the start of this hold.
      if (returned.size > 0) held.cleanup = { heldSince: Date.parse(entry.at), byPath: returned }
      let keys = seenFiles.get(entry.groupId)
      if (!keys) {
        keys = new Set<string>()
        seenFiles.set(entry.groupId, keys)
      }
      for (const step of entry.steps) {
        if (step.kind !== 'move' || step.state !== 'applied') continue
        const rel = relPathUnderMods(folderPath, step.from)
        if (rel === null) continue
        const key = relPathKey(rel)
        if (!keys.has(key)) {
          keys.add(key)
          held.playSetFiles.push(rel)
        }
      }
    } else {
      held.heldByHer = true
    }
  }
  return [...byId.values()]
}

/** Distinct groups a play set is holding now. */
export function countHeldByPlaySets(held: readonly HeldGroup[]): number {
  return held.filter((h) => h.playSetEntryIds.length > 0).length
}

function member(groupId: string, label: string): PlaySetMember {
  return { groupId, label }
}

/** Only files already away at switch-off and returned since can explain a partial group (P10). */
function onlyCleanupReturns(held: HeldGroup, current: ModGroup): boolean {
  if (!held.cleanup || held.playSetFiles.length === 0 || current.files.length === 0) return false
  const { heldSince, byPath } = held.cleanup
  let bytes = 0
  for (const path of current.files) {
    const file = byPath.get(relPathKey(path))
    if (!file || !(file.setAsideAt < heldSince && heldSince < file.undoneAt)) return false
    bytes += file.bytes
  }
  return bytes === current.bytes
}

/**
 * The pure plan for switching to `set` (plan §5.4.3), from the scan's groups in Mods and what the journal holds.
 * - toSetAside: in Mods now, off in the set (and not held by her or reinstalled).
 * - toPutBack: held only by a play set, not off in the set, and not reinstalled.
 * - leftAlone: held by any origin other than a play set. Never moved, either way.
 * - missing: in the set, neither in Mods nor held.
 * - newSince: in Mods, in neither list of the set. They stay on.
 * - reinstalled: any held path is back, or the group is in Mods unless Clean-up Undo explains every file.
 *   The Mods copy wins even when an update changed filenames.
 */
export function planPlaySet(groupsInMods: readonly ModGroup[], held: readonly HeldGroup[], set: PlaySet): PlaySetWork {
  const inMods = new Map(groupsInMods.map((g) => [g.id, g]))
  const heldById = new Map(held.map((h) => [h.groupId, h]))
  const offIds = new Set(set.off.map((m) => m.groupId))
  const inSet = new Set([...set.on.map((m) => m.groupId), ...offIds])
  const modsFileKeys = new Set<string>()
  for (const group of groupsInMods) {
    for (const file of group.files) modsFileKeys.add(relPathKey(file))
  }

  const plan: PlaySetPlan = {
    setId: set.id,
    toSetAside: [],
    toPutBack: [],
    leftAlone: [],
    missing: [],
    newSince: [],
    reinstalled: []
  }
  const setAside: ModGroup[] = []
  const putBack: PlaySetWork['putBack'] = []
  const reinstalledIds = new Set<string>()
  const putBackIds = new Set<string>()

  for (const h of held) {
    if (h.heldByHer) {
      plan.leftAlone.push(member(h.groupId, h.label))
      continue
    }
    const now = inMods.get(h.groupId)
    const heldPathIsBack = h.playSetFiles.some((f) => modsFileKeys.has(relPathKey(f)))
    if (heldPathIsBack || (now && !onlyCleanupReturns(h, now))) {
      plan.reinstalled.push(member(h.groupId, now?.label ?? h.label))
      reinstalledIds.add(h.groupId)
      continue
    }
    if (!offIds.has(h.groupId)) {
      const m = member(h.groupId, h.label)
      plan.toPutBack.push(m)
      putBack.push({ member: m, entryIds: [...h.playSetEntryIds] })
      putBackIds.add(h.groupId)
    }
  }

  for (const group of groupsInMods) {
    const h = heldById.get(group.id)
    if (h) {
      if (h.heldByHer || reinstalledIds.has(group.id) || putBackIds.has(group.id)) continue
      // Still OFF in the target set: set aside the files returned by Clean-up Undo.
      if (offIds.has(group.id)) {
        plan.toSetAside.push(member(group.id, group.label))
        setAside.push(group)
      }
      continue
    }
    if (offIds.has(group.id)) {
      plan.toSetAside.push(member(group.id, group.label))
      setAside.push(group)
    } else if (!inSet.has(group.id)) {
      plan.newSince.push(member(group.id, group.label))
    }
  }

  const seenMissing = new Set<string>()
  for (const m of [...set.on, ...set.off]) {
    if (inMods.has(m.groupId) || heldById.has(m.groupId) || seenMissing.has(m.groupId)) continue
    seenMissing.add(m.groupId)
    plan.missing.push(member(m.groupId, m.label))
  }

  return { plan, setAside, putBack }
}

/** "Restore all": every group a play set holds goes back, except those she holds too or that are back in Mods. */
export function planRestoreAll(groupsInMods: readonly ModGroup[], held: readonly HeldGroup[]): PlaySetWork {
  const work = planPlaySet(groupsInMods, held, {
    id: '',
    name: 'restore-all',
    createdAt: new Date(0),
    updatedAt: new Date(0),
    on: [],
    off: []
  })
  // Restore all only puts back: nothing is set aside, and Mods groups outside any set are not news here.
  return {
    plan: { ...work.plan, toSetAside: [], newSince: [], missing: [] },
    setAside: [],
    putBack: work.putBack
  }
}

export function isEmptyWork(work: PlaySetWork): boolean {
  return work.setAside.length === 0 && work.putBack.length === 0
}

/**
 * Whether her mods still look the way the active set left them. With a scan of this folder: the plan for the set
 * is empty. Without one, from the journal alone: every group a play set holds is off in the set, and every group off
 * in the set is held by someone.
 */
export function matchesSet(set: PlaySet, held: readonly HeldGroup[], groupsInMods: readonly ModGroup[] | null): boolean {
  if (groupsInMods) return isEmptyWork(planPlaySet(groupsInMods, held, set))
  const offIds = new Set(set.off.map((m) => m.groupId))
  const heldIds = new Set(held.map((h) => h.groupId))
  for (const h of held) if (h.playSetEntryIds.length > 0 && !h.heldByHer && !offIds.has(h.groupId)) return false
  for (const id of offIds) if (!heldIds.has(id)) return false
  return true
}

/** A snapshot of what is on and off now, for "Save this set" (plan §5.4.3). Off is every group held, any origin. */
export function snapshotMembers(
  groupsInMods: readonly ModGroup[],
  held: readonly HeldGroup[]
): { on: PlaySetMember[]; off: PlaySetMember[] } {
  const inMods = new Set(groupsInMods.map((g) => g.id))
  return {
    on: groupsInMods.map((g) => member(g.id, g.label)),
    off: held.filter((h) => !inMods.has(h.groupId)).map((h) => member(h.groupId, h.label))
  }
}

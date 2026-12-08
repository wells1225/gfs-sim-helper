import type { DisabledGroup, FixRefusal, JournalEntry, Scan } from '../../../shared/model.ts'
import { UNEXPECTED_COPY, refusalMessage, setAsideRefusalMessage, type RefusalCopy } from '../../fixes/words.ts'
import type { PatchGuardNoticeCopy } from '../../patchguard/words.ts'

export type ScriptStatus = 'in-mods' | 'set-aside' | 'needs-attention'
export type BulkMode = 'set-aside' | 'put-back'

export interface ScriptItem {
  groupId: string
  label: string
  status: ScriptStatus
  /** Who set it aside: only 'fix' or 'auto-fix' can be put back from this screen. Null while it is still in Mods. */
  origin: DisabledGroup['origin'] | null
  fileCount: number | null
  bytes: number | null
  olderThanUpdate: boolean
}

export interface BusyState {
  mode: BulkMode
  index: number
  total: number
  label: string
}

export type Problem =
  | { kind: 'refused'; mode: BulkMode; label: string; refusal: FixRefusal; doneCount: number }
  | { kind: 'stopped'; mode: BulkMode; label: string; detail: string; doneCount: number }
  | { kind: 'unexpected'; mode: BulkMode; doneCount: number }

export type WaitingNotice =
  | { kind: 'enabled'; label: string }
  | { kind: 'cleared'; label: string }
  | { kind: 'refused'; copy: PatchGuardNoticeCopy }
  | { kind: 'fix-refused'; refusal: FixRefusal }
  | { kind: 'stopped'; detail: string }
  | { kind: 'unexpected' }

export function sameFolder(a: string, b: string): boolean {
  const norm = (p: string) => p.replaceAll('\\', '/').replace(/\/+$/, '').toLowerCase()
  return norm(a) === norm(b)
}

export function plural(count: number, one: string, many: string): string {
  return count === 1 ? `1 ${one}` : `${count.toLocaleString()} ${many}`
}

export function alreadyDoneNote(mode: BulkMode, doneCount: number): string | null {
  if (doneCount === 0) return null
  return mode === 'set-aside'
    ? `${plural(doneCount, 'script mod was', 'script mods were')} already set aside before this stopped. History can undo them anytime.`
    : `${plural(doneCount, 'script mod was', 'script mods were')} already put back before this stopped.`
}

export function buildScriptItems(scan: Scan | null, disabled: DisabledGroup[], entries: JournalEntry[]): ScriptItem[] {
  if (!scan) return []
  const folderPath = scan.folder.path
  const disabledById = new Map(disabled.map((d) => [d.groupId, d]))
  const entriesById = new Map(entries.map((e) => [e.id, e]))
  const stuckById = new Map<string, JournalEntry>()
  for (const entry of entries) {
    if (entry.action !== 'disable-group' || entry.groupId === null) continue
    if (entry.status !== 'needs-attention' && entry.status !== 'in-progress') continue
    if (!sameFolder(entry.folderPath, folderPath) || stuckById.has(entry.groupId)) continue
    stuckById.set(entry.groupId, entry)
  }

  const updatedAt = scan.facts.gameUpdatedAt ? Date.parse(scan.facts.gameUpdatedAt) : Number.NaN
  const newestByGroup = new Map<string, number>()
  for (const file of scan.inventory.files) {
    const at = Date.parse(file.modifiedAt)
    if (Number.isNaN(at)) continue
    newestByGroup.set(file.groupId, Math.max(newestByGroup.get(file.groupId) ?? at, at))
  }

  const result: ScriptItem[] = []
  const seen = new Set<string>()

  for (const group of scan.inventory.groups) {
    if (!group.hasScript) continue
    seen.add(group.id)
    const disabledEntry = disabledById.get(group.id) ?? null
    let newest = newestByGroup.get(group.id) ?? Number.NaN
    const cfAt = group.curseForge ? Date.parse(group.curseForge.fileDate) : Number.NaN
    if (!Number.isNaN(cfAt)) newest = Number.isNaN(newest) ? cfAt : Math.max(newest, cfAt)
    result.push({
      groupId: group.id,
      label: group.label,
      status: stuckById.has(group.id) ? 'needs-attention' : disabledEntry ? 'set-aside' : 'in-mods',
      origin: disabledEntry?.origin ?? null,
      fileCount: group.files.length,
      bytes: group.bytes,
      olderThanUpdate: !Number.isNaN(updatedAt) && !Number.isNaN(newest) && newest < updatedAt
    })
  }

  // Set aside after the last check-up: still listed here so she can put them back.
  for (const entry of disabled) {
    if (seen.has(entry.groupId)) continue
    const journalEntry = entriesById.get(entry.entryId)
    if (!journalEntry || !journalEntry.hasScript || !sameFolder(journalEntry.folderPath, folderPath)) continue
    seen.add(entry.groupId)
    result.push({
      groupId: entry.groupId,
      label: entry.label,
      status: stuckById.has(entry.groupId) ? 'needs-attention' : 'set-aside',
      origin: entry.origin,
      fileCount: null,
      bytes: null,
      olderThanUpdate: false
    })
  }

  for (const [groupId, entry] of stuckById) {
    if (seen.has(groupId) || !entry.hasScript) continue
    seen.add(groupId)
    result.push({
      groupId,
      label: entry.groupLabel ?? 'A script mod',
      status: 'needs-attention',
      origin: null,
      fileCount: null,
      bytes: null,
      olderThanUpdate: false
    })
  }

  return result.sort((a, b) => a.label.localeCompare(b.label, undefined, { sensitivity: 'base' }))
}

export function splitScriptItems(items: ScriptItem[]) {
  const inMods = items.filter((i) => i.status === 'in-mods')
  const setAside = items.filter((i) => i.status === 'set-aside')
  const canPutBack = setAside.filter((i) => i.origin === 'fix' || i.origin === 'auto-fix')
  const byFiftyFifty = setAside.filter((i) => i.origin === 'fifty-fifty')
  const needsAttention = items.filter((i) => i.status === 'needs-attention')
  return { inMods, setAside, canPutBack, byFiftyFifty, needsAttention }
}

export function buildSummaryParts(
  inMods: ScriptItem[],
  setAside: ScriptItem[],
  needsAttention: ScriptItem[]
): string[] {
  const parts = [plural(inMods.length, 'script mod in Mods', 'script mods in Mods'), `${setAside.length} set aside`]
  if (needsAttention.length > 0) parts.push(plural(needsAttention.length, 'needs attention', 'need attention'))
  return parts
}

export function problemCopyOf(problem: Problem | null): RefusalCopy | null {
  if (!problem) return null
  if (problem.kind === 'unexpected') return UNEXPECTED_COPY
  if (problem.kind === 'stopped') {
    return {
      title:
        problem.mode === 'set-aside'
          ? `Stopped partway while setting aside ${problem.label}`
          : `Stopped partway while putting ${problem.label} back`,
      detail: problem.detail || 'Open History to review or undo what moved.',
      canRetry: false,
      tone: 'warn'
    }
  }
  return problem.mode === 'set-aside'
    ? setAsideRefusalMessage(problem.refusal, problem.label)
    : refusalMessage(problem.refusal)
}

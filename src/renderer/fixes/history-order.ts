import type { JournalEntry } from '../../shared/model.ts'

export interface HistoryBlockedFile {
  /** Step index inside the held entry's `steps` array. */
  readonly stepIndex: number
  /** The file path the held entry placed (`step.to`) that a newer entry took. */
  readonly path: string
  /** The direct newer entry that touched this file. */
  readonly by: JournalEntry
  /** The newest undoable entry at the end of the chain from `by` (equals `by` when not chained). */
  readonly undoFirst: JournalEntry
}

export interface HistoryUndoBlocker {
  /** The newest undoable entry that must be undone before this entry (following any chain). */
  readonly by: JournalEntry
  /** Direct newer entries that overlap at least one applied move step of this entry, newest first. */
  readonly direct: readonly JournalEntry[]
  /** Applied move steps of this entry that are held by a newer entry. */
  readonly files: readonly HistoryBlockedFile[]
}

/** Normalizes a path for case- and slash-insensitive comparison, matching main's Windows path comparisons. */
export function historyPathKey(filePath: string): string {
  return filePath.replaceAll('\\', '/').replace(/\/+$/, '').toLowerCase()
}

/** True when a journal entry can still be undone in History. */
export function canStillUndo(entry: JournalEntry): boolean {
  return entry.undo === 'can-undo' && entry.status !== 'undone'
}

interface TakerStep {
  entryIdx: number
  isTownieOut: boolean
}

interface RawFileHold {
  stepIndex: number
  path: string
  takerIdx: number
}

/**
 * Pure History Undo-ordering helper (Fable #9 §3.2).
 *
 * Entry E is held by a newer entry N when both can still be undone and either:
 *   (a) N is a `townie-fix` and an applied move of E ends (`to`) where an applied "original out" step of N
 *       starts (`from`), with the same `sha256`; or
 *   (b) E is a `townie-fix` and an applied move of N starts (`from`) where an applied "checked copy in" step
 *       of E ends (`to`), with the same `sha256`.
 *
 * When a chain exists (E held by N, N held by M), `by` names the newest undoable entry in the chain (M).
 * Returns a map keyed by held `entry.id`; entries free to undo are absent.
 */
export function findHistoryUndoBlockers(entries: readonly JournalEntry[]): ReadonlyMap<string, HistoryUndoBlocker> {
  // Keep only undoable entries and sort oldest -> newest.
  // When two entries share an exact timestamp, `journal:list` puts the newer one earlier in `entries`,
  // so a larger original index is treated as older.
  const indexed = entries
    .map((entry, inputIdx) => ({ entry, inputIdx }))
    .filter((item) => canStillUndo(item.entry))
    .sort((a, b) => {
      if (a.entry.at !== b.entry.at) return a.entry.at < b.entry.at ? -1 : 1
      return b.inputIdx - a.inputIdx
    })

  const sorted = indexed.map((item) => item.entry)
  const count = sorted.length
  if (count < 2) return new Map()

  // Index every applied move that takes a file from `step.from` by `(pathKey(from), sha256)`.
  const takersByKey = new Map<string, TakerStep[]>()
  for (let entryIdx = 0; entryIdx < count; entryIdx += 1) {
    const entry = sorted[entryIdx]!
    for (const step of entry.steps) {
      if (step.kind !== 'move' || step.state !== 'applied' || step.swap?.role === 'in') continue
      const key = `${historyPathKey(step.from)}\0${step.sha256}`
      let list = takersByKey.get(key)
      if (!list) {
        list = []
        takersByKey.set(key, list)
      }
      list.push({
        entryIdx,
        isTownieOut: entry.action === 'townie-fix' && step.swap?.role === 'out'
      })
    }
  }

  // Find direct holding relationships from older entries to newer entries.
  const directHolderIndices: Set<number>[] = Array.from({ length: count }, () => new Set<number>())
  const rawFiles: RawFileHold[][] = Array.from({ length: count }, () => [])

  for (let entryIdx = 0; entryIdx < count; entryIdx += 1) {
    const entry = sorted[entryIdx]!
    for (let stepIndex = 0; stepIndex < entry.steps.length; stepIndex += 1) {
      const step = entry.steps[stepIndex]!
      if (step.kind !== 'move' || step.state !== 'applied' || step.swap?.role === 'out') continue
      const key = `${historyPathKey(step.to)}\0${step.sha256}`
      const takers = takersByKey.get(key)
      if (!takers) continue

      const isTownieIn = entry.action === 'townie-fix' && step.swap?.role === 'in'
      let newestDirectForStep = -1
      for (const taker of takers) {
        if (taker.entryIdx <= entryIdx) continue
        if (sorted[taker.entryIdx]!.id === entry.id) continue
        if (!taker.isTownieOut && !isTownieIn) continue
        directHolderIndices[entryIdx]!.add(taker.entryIdx)
        if (taker.entryIdx > newestDirectForStep) newestDirectForStep = taker.entryIdx
      }
      if (newestDirectForStep !== -1) {
        rawFiles[entryIdx]!.push({ stepIndex, path: step.to, takerIdx: newestDirectForStep })
      }
    }
  }

  // Because every edge goes strictly from older to newer (entryIdx < takerIdx), the graph is a DAG.
  // Walk newest -> oldest to resolve the newest reachable undo-first entry for every held entry.
  const newestBlockerIdx: (number | null)[] = new Array(count).fill(null)
  const result = new Map<string, HistoryUndoBlocker>()

  for (let i = count - 1; i >= 0; i -= 1) {
    const directSet = directHolderIndices[i]!
    if (directSet.size === 0) continue

    let newestIdx = -1
    for (const holderIdx of directSet) {
      const terminal = newestBlockerIdx[holderIdx] ?? holderIdx
      if (terminal > newestIdx) newestIdx = terminal
    }
    newestBlockerIdx[i] = newestIdx

    const directSorted = [...directSet].sort((a, b) => b - a).map((idx) => sorted[idx]!)
    const files: HistoryBlockedFile[] = rawFiles[i]!.map((f) => ({
      stepIndex: f.stepIndex,
      path: f.path,
      by: sorted[f.takerIdx]!,
      undoFirst: sorted[newestBlockerIdx[f.takerIdx] ?? f.takerIdx]!
    }))

    result.set(sorted[i]!.id, {
      by: sorted[newestIdx]!,
      direct: directSorted,
      files
    })
  }

  return result
}

/** Returns the newest undoable entry that must be undone before `entryId`, or null when `entryId` is free to undo. */
export function undoFirstEntry(entries: readonly JournalEntry[], entryId: string): JournalEntry | null {
  return findHistoryUndoBlockers(entries).get(entryId)?.by ?? null
}

import type { AutoFixIssue, IsoTime, JournalEntry } from '../../shared/model.ts'

export type HistoryRow =
  | { kind: 'fix'; entry: JournalEntry }
  | {
      kind: 'auto-fix'
      runId: string
      issue: AutoFixIssue
      latestAt: IsoTime
      entries: JournalEntry[]
      canUndoCount: number
      interruptedCount: number
      allUndone: boolean
      needsAttention: boolean
      hasCacheClear: boolean
    }
  | {
      kind: 'fifty-fifty'
      sessionId: string
      latestAt: IsoTime
      entries: JournalEntry[]
      roundCount: number
      canUndoCount: number
      allUndone: boolean
      needsAttention: boolean
    }
  | {
      kind: 'play-set'
      switchId: string
      setId: string | null
      latestAt: IsoTime
      entries: JournalEntry[]
      canUndoCount: number
      allUndone: boolean
      needsAttention: boolean
    }

/**
 * Orders journal entries newest first and folds every entry belonging to the same
 * 50/50 session or auto-fix run into a single row positioned at its newest entry.
 */
export function groupHistoryEntries(entries: readonly JournalEntry[]): HistoryRow[] {
  const sorted = [...entries].sort((a, b) => {
    if (a.at === b.at) return 0
    return a.at > b.at ? -1 : 1
  })

  const rows: HistoryRow[] = []
  const sessionIndex = new Map<string, number>()
  const autoFixIndex = new Map<string, number>()
  const playSetIndex = new Map<string, number>()

  for (const entry of sorted) {
    if (entry.origin.by === 'fifty-fifty') {
      const { sessionId } = entry.origin
      const existingIdx = sessionIndex.get(sessionId)
      if (existingIdx !== undefined) {
        const row = rows[existingIdx]!
        if (row.kind === 'fifty-fifty') {
          row.entries.push(entry)
        }
      } else {
        sessionIndex.set(sessionId, rows.length)
        rows.push({
          kind: 'fifty-fifty',
          sessionId,
          latestAt: entry.at,
          entries: [entry],
          roundCount: 0,
          canUndoCount: 0,
          allUndone: false,
          needsAttention: false
        })
      }
    } else if (entry.origin.by === 'auto-fix') {
      const { runId, issue } = entry.origin
      const existingIdx = autoFixIndex.get(runId)
      if (existingIdx !== undefined) {
        const row = rows[existingIdx]!
        if (row.kind === 'auto-fix') {
          row.entries.push(entry)
        }
      } else {
        autoFixIndex.set(runId, rows.length)
        rows.push({
          kind: 'auto-fix',
          runId,
          issue,
          latestAt: entry.at,
          entries: [entry],
          canUndoCount: 0,
          interruptedCount: 0,
          allUndone: false,
          needsAttention: false,
          hasCacheClear: false
        })
      }
    } else if (entry.origin.by === 'play-set') {
      const { switchId, setId } = entry.origin
      const existingIdx = playSetIndex.get(switchId)
      if (existingIdx !== undefined) {
        const row = rows[existingIdx]!
        if (row.kind === 'play-set') {
          row.entries.push(entry)
        }
      } else {
        playSetIndex.set(switchId, rows.length)
        rows.push({
          kind: 'play-set',
          switchId,
          setId,
          latestAt: entry.at,
          entries: [entry],
          canUndoCount: 0,
          allUndone: false,
          needsAttention: false
        })
      }
    } else {
      rows.push({ kind: 'fix', entry })
    }
  }

  for (const row of rows) {
    if (row.kind === 'fifty-fifty') {
      const rounds = new Set<number>()
      let canUndoCount = 0
      let undoableTotal = 0
      let undoneCount = 0
      let needsAttention = false

      for (const entry of row.entries) {
        if (entry.origin.by === 'fifty-fifty') {
          rounds.add(entry.origin.round)
        }
        if (entry.status === 'needs-attention' || entry.status === 'in-progress') {
          needsAttention = true
        }
        if (entry.undo === 'can-undo') {
          undoableTotal += 1
          if (entry.status === 'undone') {
            undoneCount += 1
          } else {
            canUndoCount += 1
          }
        }
      }

      row.roundCount = rounds.size
      row.canUndoCount = canUndoCount
      row.allUndone = undoableTotal > 0 && undoneCount === undoableTotal
      row.needsAttention = needsAttention
    } else if (row.kind === 'auto-fix') {
      let canUndoCount = 0
      let undoableTotal = 0
      let undoneCount = 0
      let needsAttention = false
      let hasCacheClear = false

      for (const entry of row.entries) {
        if (entry.action === 'clear-caches') {
          hasCacheClear = true
        }
        if (entry.status === 'needs-attention' || entry.status === 'in-progress') {
          needsAttention = true
        }
        if (entry.undo === 'can-undo') {
          undoableTotal += 1
          if (entry.status === 'undone') {
            undoneCount += 1
          } else if (entry.status === 'in-progress') {
            // undoAutoFixRun skips these. They can still be undone individually in History.
            row.interruptedCount += 1
          } else {
            canUndoCount += 1
          }
        }
      }

      row.canUndoCount = canUndoCount
      row.allUndone = !needsAttention && undoableTotal > 0 && undoneCount === undoableTotal
      row.needsAttention = needsAttention
      row.hasCacheClear = hasCacheClear
    } else if (row.kind === 'play-set') {
      let canUndoCount = 0
      let undoableTotal = 0
      let undoneCount = 0
      let needsAttention = false

      for (const entry of row.entries) {
        if (entry.status === 'needs-attention' || entry.status === 'in-progress') {
          needsAttention = true
        }
        if (entry.undo === 'can-undo') {
          undoableTotal += 1
          if (entry.status === 'undone') {
            undoneCount += 1
          } else {
            canUndoCount += 1
          }
        }
      }

      row.canUndoCount = canUndoCount
      row.allUndone = undoableTotal > 0 && undoneCount === undoableTotal
      row.needsAttention = needsAttention
    }
  }

  return rows
}

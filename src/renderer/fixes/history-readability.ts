import type { AutoFixIssue, JournalEntry } from '../../shared/model.ts'

export const HISTORY_UNAVAILABLE = 'Part of History is unavailable'

const issues: readonly AutoFixIssue[] = [
  'crashing', 'broken-ui', 'mods-not-showing', 'world-select-loop', 'other', 'after-update'
]

function hasText(value: unknown): boolean {
  return typeof value === 'string' && value.trim().length > 0
}

// Stored records can lack origin despite the IPC type. Never guess a source or
// group unrelated changes under a missing run, session or switch ID.
function hasReadableOrigin({ origin }: JournalEntry): boolean {
  switch (origin?.by) {
    case 'fix':
      return true
    case 'auto-fix':
      return hasText(origin.runId) && issues.includes(origin.issue)
    case 'fifty-fifty':
      return hasText(origin.sessionId) && Number.isSafeInteger(origin.round)
    case 'play-set':
      return hasText(origin.switchId) && (origin.setId === null || hasText(origin.setId))
    case 'share':
      return hasText(origin.shareId) && (origin.seq === null || Number.isSafeInteger(origin.seq))
    default:
      return false
  }
}

export function splitHistory(entries: readonly JournalEntry[]) {
  const readable: JournalEntry[] = []
  const unavailable: JournalEntry[] = []
  for (const entry of entries) {
    if (hasReadableOrigin(entry)) readable.push(entry)
    else unavailable.push(entry)
  }
  return { readable, unavailable }
}

import type { ActionKind, AutoFixIssue, DisabledGroup, JournalEntry } from '../../shared/model.ts'

export const HISTORY_UNAVAILABLE = 'Part of History is unavailable'

const issues: readonly AutoFixIssue[] = [
  'crashing', 'broken-ui', 'mods-not-showing', 'world-select-loop', 'other', 'after-update'
]

const actions: readonly ActionKind[] = [
  'turn-mods-on', 'repair-resource-cfg', 'clear-caches', 'move-script-up', 'move-package-up', 'set-aside-files',
  'disable-group', 'turn-mods-off', 'share-receive', 'share-restore', 'install-mod', 'townie-fix'
]

function hasText(value: unknown): boolean {
  return typeof value === 'string' && value.trim().length > 0
}

function hasTimestamp(at: string): boolean {
  return hasText(at) && Number.isFinite(Date.parse(at))
}

// The set-aside list is a separate projection of the same stored records.
export function isReadableDisabledGroup(group: DisabledGroup): boolean {
  return hasText(group?.entryId) && hasText(group.groupId) && hasText(group.label) && hasTimestamp(group.at) &&
    ['fix', 'auto-fix', 'fifty-fifty', 'play-set', 'share'].includes(group.origin)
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

// Only check what the renderer uses to identify, group and describe a change.
// Older entries may omit group metadata, and a step list can be empty.
function isReadable(entry: JournalEntry): boolean {
  if (!hasText(entry.id) || !hasText(entry.folderPath) || !hasText(entry.summary) || !hasTimestamp(entry.at)) return false
  if (!actions.includes(entry.action) || !hasReadableOrigin(entry)) return false
  if (!['in-progress', 'done', 'undone', 'needs-attention'].includes(entry.status)) return false
  if (entry.undo !== 'can-undo' && entry.undo !== 'cannot-undo') return false
  if (entry.groupId != null && !hasText(entry.groupId)) return false
  if (entry.groupLabel != null && !hasText(entry.groupLabel)) return false
  if (entry.hasScript !== undefined && typeof entry.hasScript !== 'boolean') return false
  return Array.isArray(entry.steps) && entry.steps.every((step) =>
    ['move', 'edit', 'remove-cache'].includes(step?.kind) &&
    ['pending', 'applied', 'reverted'].includes(step.state)
  )
}

export function splitHistory(entries: readonly JournalEntry[]) {
  const readable: JournalEntry[] = []
  const unavailable: JournalEntry[] = []
  for (const entry of entries) {
    if (isReadable(entry)) readable.push(entry)
    else unavailable.push(entry)
  }
  return { readable, unavailable }
}

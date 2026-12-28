import { AlertTriangle, CheckCircle2, History } from 'lucide-react'
import { useEffect, useState } from 'react'
import type { JournalEntry, StartupRecovery } from '../../shared/model.ts'
import { Alert, AlertDescription, AlertTitle } from '../components/ui/alert.tsx'
import { Button } from '../components/ui/button.tsx'
import { useNav } from '../nav.tsx'
import { sameFolder } from './HistoryScreen.tsx'
import { HISTORY_UNAVAILABLE, splitHistory } from './history-readability.ts'
import { useOptionalApi } from './optional-api.ts'

const UNTOUCHED = 'Your saves and households were never touched'
const RESTORE_REST = 'If you want the rest back, choose “Undo this fix”.'

/** Only a change that is not already undone and has an undo can be put back from History. A cache clear has none. */
function canUndo(entry: JournalEntry): boolean {
  return entry.undo === 'can-undo' && entry.status !== 'undone'
}

function isFlagged(entry: JournalEntry): boolean {
  return entry.status === 'needs-attention' || entry.status === 'in-progress'
}

// A refused recovery leaves the interrupted step in History but out of recovery.touched.
function remainingSteps(entries: JournalEntry[], interrupted: JournalEntry[]): JournalEntry[] {
  return entries.filter(({ origin, folderPath, status, action, undo }) => {
    if (origin.by !== 'auto-fix' || status !== 'done' || undo !== 'can-undo' || action === 'clear-caches') return false
    return interrupted.some(
      (step) => step.origin.by === 'auto-fix' && step.origin.runId === origin.runId && sameFolder(step.folderPath, folderPath)
    )
  })
}

function restoredTitle(putBack: JournalEntry[]): string {
  if (putBack.length === 0) return 'A change was interrupted.'
  if (putBack.every((entry) => entry.action === 'disable-group')) {
    return `A change was interrupted. We put back ${putBack.length} mod ${putBack.length === 1 ? 'group' : 'groups'}.`
  }
  return putBack.length === 1 ? 'We put back the interrupted change.' : `We put back ${putBack.length} interrupted changes.`
}

function remainingCopy(remaining: JournalEntry[]): string {
  const groups = remaining.filter((entry) => entry.action === 'disable-group').length
  const other = remaining.length - groups
  const parts = []
  if (groups) parts.push(`${groups} mod ${groups === 1 ? 'group was' : 'groups were'} still set aside`)
  if (other) parts.push(`${other} other ${other === 1 ? 'change was' : 'changes were'} still in effect`)
  // This notice describes startup, even if she later undoes the rest in History.
  return `History showed ${parts.join(' and ')} when the app opened.`
}

function undoGuidance(listedFlags: JournalEntry[]): string {
  const undoable = listedFlags.filter(canUndo)
  if (!undoable.length) return ''
  // Run-level Undo skips in-progress entries. Their individual Undo is inside the expanded row.
  if (undoable.some(({ origin }) => origin.by === 'auto-fix' || origin.by === 'play-set' || origin.by === 'fifty-fifty')) {
    return ' Choose “Show details” in History, then “Undo” by “Needs attention”.'
  }
  return ' Open History and press Undo beside “Needs attention”.'
}

export function RecoveryNotice({ recovery: givenRecovery }: { recovery?: StartupRecovery | null } = {}) {
  const api = useOptionalApi()
  const { go } = useNav()
  const [fetchedRecovery, setFetchedRecovery] = useState<StartupRecovery | null>(null)
  const [list, setList] = useState<JournalEntry[] | 'pending' | 'failed'>('pending')
  const [dismissed, setDismissed] = useState(false)

  const hasGivenRecovery = givenRecovery !== undefined
  const recovery = hasGivenRecovery ? givenRecovery : fetchedRecovery

  useEffect(() => {
    if (!api || hasGivenRecovery) return
    let cancelled = false

    api
      .invoke('journal:recovery')
      .then((answer) => {
        if (!cancelled) setFetchedRecovery(answer)
      })
      .catch(() => {
        // A rejected recovery call must never look like everything went smoothly.
        if (!cancelled) setFetchedRecovery({ status: 'failed' })
      })

    return () => {
      cancelled = true
    }
  }, [api, hasGivenRecovery])

  useEffect(() => {
    if (!api) return
    let cancelled = false

    api
      .invoke('journal:list')
      .then((entries) => {
        if (!cancelled) setList(entries)
      })
      .catch(() => {
        if (!cancelled) setList('failed')
      })

    return () => {
      cancelled = true
    }
  }, [api])

  if (dismissed) return null

  const failed = recovery?.status === 'failed'
  const checked = recovery?.status === 'finished' ? recovery.touched : []
  const listed = Array.isArray(list) ? list : []
  const { readable: touched } = splitHistory(checked)
  const { readable: entries } = splitHistory(listed)
  const incomplete = entries.length !== listed.length || touched.length !== checked.length
  const putBack = touched.filter((entry) => entry.status === 'undone')
  // An interruption still matters without an origin. Only readable changes
  // can support instructions, group counts or confirmation of a restore.
  const listIds = new Set(listed.map((entry) => entry.id))
  const flagged = [...listed.filter(isFlagged), ...checked.filter((e) => !listIds.has(e.id) && isFlagged(e))]
  const listedFlags = entries.filter(isFlagged)
  const allCacheClears = flagged.length > 0 && flagged.every((entry) => entry.action === 'clear-caches')
  const remaining = remainingSteps(entries, [...touched, ...listedFlags])
  const uncertain = touched.some((entry) => !listIds.has(entry.id)) || (failed && list === 'failed')
  const showHistory = list !== 'pending' && (listedFlags.some(canUndo) || remaining.length > 0 || uncertain)
  const cutOffTitle =
    flagged.length === 1
      ? 'A change was cut off before it finished'
      : `${flagged.length} changes were cut off before they finished`

  let title: string
  let description: string
  let tone: 'warn' | 'ok' = 'warn'
  const historyWarning = incomplete ? ` ${HISTORY_UNAVAILABLE}. We couldn’t read some changes.` : ''
  if (failed || (flagged.length > 0 && (!allCacheClears || incomplete))) {
    title = failed ? 'We could not check for a cut-off change' : cutOffTitle
    description = failed
      ? 'When the app opened, it could not check whether a change was cut off last time.'
      : 'We could not put everything back on our own.'
    if (remaining.length > 0) description += ` ${remainingCopy(remaining)}`
    description += undoGuidance(listedFlags)
    if (remaining.length > 0) description += ` ${RESTORE_REST}`
    description += `${historyWarning} ${UNTOUCHED}.`
  } else if (remaining.length > 0) {
    title = restoredTitle(putBack)
    description = `${remainingCopy(remaining)} ${RESTORE_REST}${historyWarning} ${UNTOUCHED}.`
  } else if (incomplete) {
    title = HISTORY_UNAVAILABLE
    description = 'We couldn’t read some changes, so we can’t tell which ones are still in effect.'
  } else if (uncertain) {
    title = restoredTitle(putBack)
    if (list === 'pending') description = 'Checking History for other changes.'
    else if (list === 'failed') description = 'We could not check History for other changes.'
    else description = 'History is missing a change we checked when the app opened.'
    description += ` ${UNTOUCHED}.`
  } else if (allCacheClears) {
    title = cutOffTitle
    description = `The game makes temporary cache files again when it starts, so there is nothing more to do for those files. ${UNTOUCHED}.`
  } else if (putBack.some((entry) => entry.origin.by === 'auto-fix')) {
    title = restoredTitle(putBack)
    description = `History shows no other steps to undo for this fix. ${UNTOUCHED}.`
    tone = 'ok'
  } else if (putBack.length > 0) {
    title =
      putBack.length === 1
        ? 'A change was cut off, so we put things back as they were.'
        : `${putBack.length} changes were cut off, so we put things back as they were.`
    description = `${UNTOUCHED}.`
    tone = 'ok'
  } else {
    return null
  }

  const Icon = tone === 'warn' ? AlertTriangle : CheckCircle2

  return (
    <Alert variant={tone}>
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="flex items-start gap-2.5">
          <Icon className="mt-0.5 size-4 shrink-0" aria-hidden="true" />
          <div className="flex flex-col gap-1">
            <AlertTitle>{title}</AlertTitle>
            <AlertDescription>{description}</AlertDescription>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          {showHistory && (
            <Button variant="outline" size="sm" onClick={() => go({ screen: 'history' })}>
              <History className="size-4" aria-hidden="true" />
              Open History
            </Button>
          )}
          <Button variant="ghost" size="sm" onClick={() => setDismissed(true)}>
            Dismiss
          </Button>
        </div>
      </div>
    </Alert>
  )
}

import { AlertTriangle, CheckCircle2, History } from 'lucide-react'
import { useEffect, useState } from 'react'
import type { JournalEntry, StartupRecovery } from '../../shared/model.ts'
import { Alert, AlertDescription, AlertTitle } from '../components/ui/alert.tsx'
import { Button } from '../components/ui/button.tsx'
import { useNav } from '../nav.tsx'
import { sameFolder } from './HistoryScreen.tsx'
import { useOptionalApi } from './optional-api.ts'

const UNTOUCHED = 'Your saves and households were never touched'

/** Only a change that is not already undone and has an undo can be put back from History. A cache clear has none. */
function canUndo(entry: JournalEntry): boolean {
  return entry.undo === 'can-undo' && entry.status !== 'undone'
}

function isFlagged(entry: JournalEntry): boolean {
  return entry.status === 'needs-attention' || entry.status === 'in-progress'
}

// Recovery settles the interrupted step. Earlier steps in the same guided fix may still be in effect.
function remainingSteps(entries: JournalEntry[], touched: JournalEntry[]): JournalEntry[] {
  return entries.filter(({ origin, folderPath, status, action, undo }) => {
    if (origin.by !== 'auto-fix' || status !== 'done' || undo !== 'can-undo' || action === 'clear-caches') return false
    return touched.some(
      (step) => step.origin.by === 'auto-fix' && step.origin.runId === origin.runId && sameFolder(step.folderPath, folderPath)
    )
  })
}

function restoredTitle(putBack: JournalEntry[]): string {
  if (putBack.length === 0) return 'A fix was interrupted.'
  if (putBack.every((entry) => entry.action === 'disable-group')) {
    return `A fix stopped early. We put back ${putBack.length} mod ${putBack.length === 1 ? 'group' : 'groups'}.`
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
  return `${parts.join(' and ')} when the app opened.`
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
  const touched = recovery?.status === 'finished' ? recovery.touched : []
  const putBack = touched.filter((entry) => entry.status === 'undone')
  const entries = Array.isArray(list) ? list : []
  const listIds = new Set(entries.map((entry) => entry.id))
  const flagged = [...entries, ...touched.filter((entry) => !listIds.has(entry.id))].filter(isFlagged)
  const undoable = flagged.some(canUndo)
  const allCacheClears = flagged.length > 0 && flagged.every((entry) => entry.action === 'clear-caches')
  const remaining = remainingSteps(entries, touched)
  const uncertain = !Array.isArray(list) && (failed || touched.length > 0)
  const showHistory = undoable || remaining.length > 0 || uncertain
  const cutOffTitle =
    flagged.length === 1
      ? 'A change was cut off before it finished'
      : `${flagged.length} changes were cut off before they finished`

  let title: string
  let description: string
  let tone: 'warn' | 'ok' = 'warn'
  if (failed) {
    title = 'We could not check for a cut-off change'
    description = undoable
      ? `When the app opened, it could not check whether a change was cut off last time. ${UNTOUCHED}. Open History and press Undo to put it back.`
      : `When the app opened, it could not check whether a change was cut off last time. ${UNTOUCHED}.`
  } else if (flagged.length > 0 && !allCacheClears) {
    title = cutOffTitle
    description = 'We could not put everything back on our own.'
    if (remaining.length > 0) description += ` ${remainingCopy(remaining)} Open History to review the changes.`
    else if (undoable) description += ' Open History and press Undo to put it back.'
    description += ` ${UNTOUCHED}.`
  } else if (uncertain) {
    title = restoredTitle(putBack)
    description =
      list === 'pending'
        ? `Checking History for other changes. ${UNTOUCHED}.`
        : `We could not check History for other changes. ${UNTOUCHED}.`
  } else if (remaining.length > 0) {
    title = restoredTitle(putBack)
    description = `${remainingCopy(remaining)} To put the rest back, choose “Undo this fix” in History. ${UNTOUCHED}.`
  } else if (allCacheClears) {
    title = cutOffTitle
    description = `It was clearing temporary cache files, which is safe: the game makes them again when it starts. ${UNTOUCHED}, and there is nothing more to do.`
  } else if (putBack.length > 0) {
    title =
      putBack.length === 1
        ? 'A change was cut off, so we put things back as they were.'
        : `${putBack.length} changes were cut off, so we put things back as they were.`
    description = `${UNTOUCHED}, and there is nothing more to do.`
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

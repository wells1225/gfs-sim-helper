import { useState } from 'react'
import type { JournalEntry, Scan } from '../../shared/model.ts'
import { useApi } from '../api.tsx'
import { Button } from '../components/ui/button.tsx'
import { sameFolder } from '../fixes/HistoryScreen.tsx'
import { folderKey } from './checkpoint.ts'

export function attemptSummary(scan: Scan, journal: JournalEntry[]) {
  const entries = journal
    .filter((entry) => sameFolder(entry.folderPath, scan.folder.path))
    .sort((a, b) => b.at.localeCompare(a.at))
    .slice(0, 10)
  const changes = scan.changes
  const counts = changes
    ? [changes.added.length + ' added', changes.updated.length + ' updated', changes.removed.length + ' removed'].join(
        ', '
      )
    : 'No comparison available'
  return [
    'Check-up on ' + new Date(scan.at).toLocaleDateString(),
    'Since the previous check-up: ' + counts,
    'Recent actions in this folder: ' + entries.length,
    ...entries.map(
      (entry) =>
        new Date(entry.at).toLocaleDateString() +
        ' · ' +
        entry.action.replaceAll('-', ' ') +
        ' · ' +
        entry.status.replaceAll('-', ' ')
    )
  ].join('\n')
}

const outcomes = ['Helped', 'Still broken', 'Not tested yet']

export function Attempts({ scan }: { scan: Scan }) {
  const api = useApi()
  const [summary, setSummary] = useState('')
  const [outcome, setOutcome] = useState('')
  const [key, setKey] = useState('')
  const [notice, setNotice] = useState('')
  const [loading, setLoading] = useState(false)
  async function load() {
    setLoading(true)
    setNotice('')
    try {
      const journal = await api.invoke('journal:list')
      setSummary(attemptSummary(scan, journal))
      const latest = journal
        .filter((e) => sameFolder(e.folderPath, scan.folder.path))
        .sort((a, b) => b.at.localeCompare(a.at))[0]
      if (latest) {
        const id = 'outcome-' + (await folderKey(scan.folder.path)) + '-' + latest.id + '-' + latest.status
        const saved = localStorage.getItem(id)
        setKey(id)
        setOutcome(saved && outcomes.includes(saved) ? saved : '')
      }
    } catch {
      setNotice('Could not read the troubleshooting history.')
    } finally {
      setLoading(false)
    }
  }
  return (
    <div className="grid gap-2 text-sm">
      <p>
        Want to tell Tyler what you tried? Review a separate note with dates and action types. It stays here until you
        copy and share it yourself.
      </p>
      {!summary && (
        <Button variant="outline" disabled={loading} onClick={() => void load()}>
          Preview troubleshooting note
        </Button>
      )}
      {summary && (
        <>
          {key && (
            <label>
              How did the most recent change work?
              <select
                className="ml-2 rounded border bg-background p-2"
                value={outcome}
                onChange={(e) => {
                  const value = e.target.value
                  setOutcome(value)
                  try {
                    if (value) localStorage.setItem(key, value)
                    else localStorage.removeItem(key)
                    setNotice('Updated on this PC.')
                  } catch {
                    setNotice('Could not remember this result.')
                  }
                }}
              >
                <option value="">Leave out</option>
                {outcomes.map((item) => (
                  <option key={item}>{item}</option>
                ))}
              </select>
            </label>
          )}
          <textarea
            className="w-full rounded border p-2"
            aria-label="Troubleshooting note"
            readOnly
            rows={6}
            onFocus={(e) => e.currentTarget.select()}
            value={summary + (outcome ? '\nLatest result: ' + outcome : '')}
          />
        </>
      )}
      <span role="status">{notice}</span>
    </div>
  )
}

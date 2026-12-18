import { useEffect, useMemo, useState } from 'react'
import type { Scan } from '../../shared/model.ts'
import { Button } from '../components/ui/button.tsx'
import { useNav } from '../nav.tsx'
import { checkpoint, folderKey, investigate, parseCheckpoint, type Checkpoint } from './checkpoint.ts'

export function WorkingCard({ scan }: { scan: Scan }) {
  const { go } = useNav()
  const [storage, setStorage] = useState('')
  const [saved, setSaved] = useState<Checkpoint | null>(null)
  const [confirm, setConfirm] = useState(false)
  const [message, setMessage] = useState('')
  const [limit, setLimit] = useState(8)
  const incomplete = scan.inventory.modsDirState !== 'present' || scan.inventory.skipped.length > 0
  useEffect(() => {
    let active = true
    folderKey(scan.folder.path)
      .then((key) => {
        if (!active) return
        const raw = localStorage.getItem(key)
        setStorage(key)
        if (raw !== null) setSaved(parseCheckpoint(raw))
      })
      .catch(() => {
        if (active) setMessage('Could not read your working setup on this PC.')
      })
    return () => {
      active = false
    }
  }, [scan.folder.path])
  const current = useMemo(() => (saved && !incomplete ? checkpoint(scan) : null), [saved, scan, incomplete])
  const diff = useMemo(() => (saved && current ? investigate(scan, saved, current) : null), [saved, current, scan])
  function remember() {
    try {
      const next = checkpoint(scan)
      localStorage.setItem(storage, JSON.stringify(next))
      setSaved(next)
      setMessage('Remembered this check-up on this PC.')
    } catch {
      setMessage('Could not store this setup. Your previous comparison is unchanged.')
    }
    setConfirm(false)
  }
  return (
    <details className="rounded-xl border bg-card p-4">
      <summary className="cursor-pointer font-medium">
        It worked before. What changed?
        {diff && (
          <span className="ml-2 text-sm text-muted-foreground">
            {diff.changed.length} new or changed · {diff.removed.length} missing
          </span>
        )}
      </summary>
      <div className="mt-3 grid gap-3 text-sm">
        <p>
          After a good session, run a fresh check-up and remember it here. This keeps mod names, file details and mod
          settings on this PC. It cannot restore files or detect every edit.
        </p>
        {incomplete && <p>We need a complete look at your Mods folder to compare or remember this setup.</p>}
        {saved && (
          <p>
            Last working check-up · {new Date(saved.at).toLocaleString()} · Game {saved.version ?? 'version unknown'}
          </p>
        )}
        {diff && current && saved && (
          <>
            {saved.version !== current.version && <p>Current game version · {current.version ?? 'unknown'}</p>}
            {saved.switches !== current.switches && (
              <p>
                Settings · {saved.switches ?? 'unknown'} → {current.switches ?? 'unknown'}
              </p>
            )}
            {diff.changed.length > 0 && (
              <p>
                Review these first. Groups with other clues appear first. A change alone does not prove what went wrong.
              </p>
            )}
            {diff.changed.some((item) => item.change === 'Added') && (
              <Button
                variant="outline"
                onClick={() =>
                  go({
                    screen: 'mods',
                    review: {
                      scanId: scan.id,
                      groupIds: diff.changed.filter((item) => item.change === 'Added').map((item) => item.id)
                    }
                  })
                }
              >
                Review new groups for a test
              </Button>
            )}
            {diff.changed.slice(0, limit).map((item) => (
              <div key={item.id} className="flex items-center justify-between gap-2">
                <span className="break-all">
                  {item.change} · {item.label} {item.reasons.join(' · ')}
                </span>
                <Button variant="outline" size="sm" onClick={() => go({ screen: 'mods', query: item.label })}>
                  Review in Mods
                </Button>
              </div>
            ))}
            {diff.removed.length > 0 && <p>Missing or set aside · {diff.removed.slice(0, limit).join(', ')}</p>}
            {Math.max(diff.changed.length, diff.removed.length) > limit && (
              <Button variant="link" onClick={() => setLimit(limit + 20)}>
                Show more changes
              </Button>
            )}
            <p>
              Before testing, make a save copy. Avoid saving your original game with mods missing. Use History to undo
              changes made here.
            </p>
            <div className="flex flex-wrap gap-2">
              <Button variant="outline" onClick={() => go({ screen: 'save-copies' })}>
                Open save copies
              </Button>
              <Button variant="outline" onClick={() => go({ screen: 'history' })}>
                Review History
              </Button>
              <Button variant="outline" onClick={() => go({ screen: 'fifty-fifty' })}>
                Open guided 50/50
              </Button>
            </div>
          </>
        )}
        <div className="flex flex-wrap gap-2">
          {storage && !incomplete && (
            <Button
              disabled={scan.gameRunning !== 'not-running'}
              onClick={() => (saved && !confirm ? setConfirm(true) : remember())}
            >
              {confirm ? 'Replace my working setup' : 'My game worked with this setup'}
            </Button>
          )}
          {scan.gameRunning !== 'not-running' && <p>Close the game and check again first.</p>}
          {confirm && (
            <Button variant="outline" onClick={() => setConfirm(false)}>
              Cancel
            </Button>
          )}
          {storage && saved && (
            <Button
              variant="ghost"
              onClick={() => {
                try {
                  localStorage.removeItem(storage)
                  setSaved(null)
                  setConfirm(false)
                  setMessage('Forgot this working setup.')
                } catch {
                  setMessage('Could not forget this setup.')
                }
              }}
            >
              Forget setup
            </Button>
          )}
        </div>
        <p role="status">{message}</p>
      </div>
    </details>
  )
}

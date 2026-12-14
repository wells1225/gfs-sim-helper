import { useMemo, useRef, useState } from 'react'
import type { Scan } from '../../shared/model.ts'
import { Button } from '../components/ui/button.tsx'
import { Card } from '../components/ui/card.tsx'
import { formatBytes } from '../fixes/words.ts'
import { compareModList, exportModList, MAX_LIST_BYTES, storageFacts } from './performance.ts'

export function PerformanceCard({ scan }: { scan: Scan }) {
  if (scan.inventory.modsDirState !== 'present') return null
  return <PerformanceView key={scan.id} scan={scan} />
}

function ComparisonRows({ label, paths }: { label: string; paths: string[] }) {
  const [offset, setOffset] = useState(0)
  const end = Math.min(offset + 20, paths.length)
  return (
    <div>
      <strong>
        {label} · {paths.length}
      </strong>
      <ul>
        {paths.slice(offset, end).map((path) => (
          <li key={path} className="break-all">
            {path}
          </li>
        ))}
      </ul>
      {paths.length > 20 && (
        <div className="flex items-center gap-2">
          <Button size="sm" variant="outline" disabled={offset === 0} onClick={() => setOffset(offset - 20)}>
            Previous
          </Button>
          <span>
            {offset + 1}–{end} of {paths.length}
          </span>
          <Button size="sm" variant="outline" disabled={end === paths.length} onClick={() => setOffset(end)}>
            Next
          </Button>
        </div>
      )}
    </div>
  )
}

function PerformanceView({ scan }: { scan: Scan }) {
  const facts = useMemo(() => storageFacts(scan), [scan])
  const [error, setError] = useState('')
  const [result, setResult] = useState<ReturnType<typeof compareModList> | null>(null)
  const [reading, setReading] = useState(false)
  const pending = useRef(false)

  function download() {
    setError('')
    try {
      const url = URL.createObjectURL(new Blob([exportModList(scan)], { type: 'application/json' }))
      try {
        const link = document.createElement('a')
        link.href = url
        link.download = 'Sims-Helper-mod-list.json'
        link.click()
      } finally {
        window.setTimeout(() => URL.revokeObjectURL(url), 30_000)
      }
    } catch {
      setError(
        'Could not export this list. Check for unusual file names or a collection over 50,000 files or 8 MB of list data.'
      )
    }
  }

  async function compare(file: File) {
    if (pending.current) return
    pending.current = true
    setReading(true)
    setError('')
    setResult(null)
    try {
      if (file.size > MAX_LIST_BYTES) throw new Error('Too large')
      setResult(compareModList(scan, await file.text()))
    } catch {
      setError('Could not compare these lists. Choose a Sims Helper mod list of up to 8 MB and 50,000 files.')
    } finally {
      pending.current = false
      setReading(false)
    }
  }

  return (
    <Card className="gap-2 p-5 text-sm">
      <details>
        <summary className="cursor-pointer font-medium">
          Performance and storage · {facts.mods.toLocaleString()} mod files · {formatBytes(facts.bytes)}
        </summary>
        <div className="mt-3 space-y-3">
          {scan.inventory.skipped.length > 0 && <p>Some files were skipped. Totals may be low.</p>}
          <p>
            A separate copy of the scanned packages and scripts needs at least {formatBytes(facts.bytes)}. Allow extra
            space for backups and new downloads.
          </p>
          {scan.modsFreeBytes !== undefined && (
            <p>
              Free on the Mods drive at check-up · {formatBytes(scan.modsFreeBytes)}.
              {scan.modsFreeBytes < facts.bytes
                ? ' A full extra copy would not fit here.'
                : ' After one extra copy, about ' + formatBytes(scan.modsFreeBytes - facts.bytes) + ' would remain.'}
            </p>
          )}
          {facts.mods > 0 && (
            <>
              <h3 className="font-semibold">Largest mod files</h3>
              <ul>
                {facts.largest.map((file) => (
                  <li key={file.relPath} className="break-all">
                    {formatBytes(file.bytes)} · {file.relPath}
                  </li>
                ))}
              </ul>
              <p>
                Size alone cannot tell you what causes lag. For slow loading, compare a smaller play set on a new test
                save. For stuttering on one lot, check its items in CC Inspector.
              </p>
            </>
          )}
          {facts.duplicateBytes > 0 && (
            <p>
              Extra identical copies take up {formatBytes(facts.duplicateBytes)}. Review the duplicates in your
              check-up. Setting them aside keeps a backup, so it may not free disk space.
            </p>
          )}
          {facts.archiveBytes > 0 && (
            <p>
              Archives in Mods take up {formatBytes(facts.archiveBytes)}. Check for a working installed copy before
              moving any downloads.
            </p>
          )}
        </div>
      </details>
      <details>
        <summary className="cursor-pointer font-medium">Moving to another PC?</summary>
        <div className="mt-3 space-y-3">
          <p>
            Export a list on your old PC. On your new PC, run a check-up and choose that list below. It includes names
            and folders inside Mods, sizes and available fingerprints for packages and scripts. Keep it private. It
            contains no mod content or saves.
          </p>
          <Button variant="outline" size="sm" onClick={download}>
            Export mod list
          </Button>
          <label className="block">
            Compare an old list on this PC
            <input
              type="file"
              accept=".json"
              disabled={reading}
              className="mt-1 block w-full text-xs"
              onChange={(event) => {
                const file = event.target.files?.[0]
                event.target.value = ''
                if (file) void compare(file)
              }}
            />
          </label>
          {reading && <p role="status">Comparing files…</p>}
          {error && <p role="alert">{error}</p>}
          {result && (
            <div role="status" className="space-y-2">
              {result.incomplete && <p>One or both check-ups skipped files. This comparison may be incomplete.</p>}
              <p>
                Files match by location and size. Contents are compared only when both fingerprints are available. A
                moved file can appear on both lists.
              </p>
              {(
                [
                  ['Missing here', result.missing],
                  ['Different here', result.changed],
                  ['Only here', result.added]
                ] as const
              ).map(([label, paths]) => (
                <ComparisonRows key={label} label={label} paths={paths} />
              ))}
            </div>
          )}
        </div>
      </details>
    </Card>
  )
}

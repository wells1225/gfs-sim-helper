import { useEffect, useRef, useState } from 'react'
import type { ModFile } from '../../shared/model.ts'
import { Button } from '../components/ui/button.tsx'
import { inspectDownload, installedNames, type DownloadInspection } from './download-inspection.ts'

const HISTORY = 'downloads-inspected-v1'
const MAX_FILES = 12

function recent(): string[] {
  try {
    const data: unknown = JSON.parse(sessionStorage.getItem(HISTORY) ?? '[]')
    return Array.isArray(data)
      ? data.filter((s): s is string => typeof s === 'string' && s.length <= 1024).slice(0, 20)
      : []
  } catch {
    return []
  }
}

export function DownloadsInbox({ files }: { files: ModFile[] | null }) {
  const [history, setHistory] = useState(recent)
  const [results, setResults] = useState<DownloadInspection[]>([])
  const [busy, setBusy] = useState(false)
  const [limited, setLimited] = useState(false)
  const running = useRef(false)
  const mounted = useRef(false)
  useEffect(() => {
    mounted.current = true
    return () => {
      mounted.current = false
    }
  }, [])

  function remember(names: string[]) {
    setHistory(names)
    try {
      if (names.length) sessionStorage.setItem(HISTORY, JSON.stringify(names))
      else sessionStorage.removeItem(HISTORY)
    } catch {
      // Keep the list in memory when session storage is unavailable.
    }
  }

  async function inspect(list: FileList) {
    if (running.current || !list.length) return
    running.current = true
    setBusy(true)
    setLimited(list.length > MAX_FILES)
    setResults([])
    try {
      const selected = Array.from({ length: Math.min(MAX_FILES, list.length) }, (_, i) => list[i]!)
      const installed = files ? installedNames(files) : null
      const next: DownloadInspection[] = []
      for (const file of selected) {
        next.push(await inspectDownload(file, installed))
        if (!mounted.current) return
      }
      setResults(next)
      remember([...new Set([...next.map((item) => item.name), ...history])].slice(0, 20))
    } finally {
      running.current = false
      if (mounted.current) setBusy(false)
    }
  }

  return (
    <details className="rounded-xl border p-4">
      <summary className="cursor-pointer font-medium">Downloads inbox</summary>
      <div className="mt-3 flex flex-col gap-3 text-sm">
        <p>
          Choose files from Downloads or drop them below. This reads package headers and ZIP listings only. Nothing is
          extracted or installed. These checks cannot tell you whether a download is safe.
        </p>
        {!files && <p>Run a check-up first to compare names with your Mods folder.</p>}
        <label
          className="flex flex-col gap-2 rounded-lg border border-dashed p-4"
          onDragOver={(event) => event.preventDefault()}
          onDrop={(event) => {
            event.preventDefault()
            void inspect(event.dataTransfer.files)
          }}
        >
          Drop .package or .zip files here
          <input
            type="file"
            multiple
            accept=".package,.zip"
            disabled={busy}
            onChange={(event) => {
              if (event.currentTarget.files) void inspect(event.currentTarget.files)
              event.currentTarget.value = ''
            }}
          />
        </label>
        {busy && <p role="status">Checking the file list…</p>}
        {limited && <p>Only the first {MAX_FILES} files were selected. Check the rest separately.</p>}
        <ul aria-live="polite" className="grid gap-3 break-all">
          {results.map((item, i) => (
            <li key={i}>
              <strong>
                <bdi>{item.name}</bdi>
              </strong>{' '}
              · {item.summary}
              {item.notes.map((note) => (
                <p key={note}>{note}</p>
              ))}
              {item.names.length > 0 && /\.zip$/i.test(item.name) && (
                <details>
                  <summary className="cursor-pointer">Listed files (up to 30)</summary>
                  {item.names.map((name, n) => (
                    <p key={n}>
                      <bdi>{name}</bdi>
                    </p>
                  ))}
                </details>
              )}
            </li>
          ))}
        </ul>
        {history.length > 0 && (
          <details>
            <summary className="cursor-pointer">Recently selected in this window</summary>
            <ul className="break-all">
              {history.map((name) => (
                <li key={name}>
                  <bdi>{name}</bdi>
                </li>
              ))}
            </ul>
            <Button
              variant="outline"
              disabled={busy}
              onClick={() => {
                remember([])
                setResults([])
                setLimited(false)
              }}
            >
              Clear list
            </Button>
          </details>
        )}
      </div>
    </details>
  )
}

import { useEffect, useRef, useState } from 'react'
import type { CcPackage, CcSnapshotSummary } from '../../shared/ccinspector.ts'
import { Button } from '../components/ui/button.tsx'
import { useOptionalApi } from '../fixes/optional-api.ts'
import { trayFallbackTitle } from './copy.ts'

export function impactMessage(pkg: CcPackage) {
  if (pkg.trayUse === 'used')
    return 'Your Library references this file. Setting it aside may change a saved Sim, room or lot.'
  if (pkg.trayUse === 'unknown') return 'Sims Helper could not tell whether your Library uses this file.'
  return 'No matching items were found in your Library. Your saved games may still use this file.'
}

// Requests stay sequential. Stop after the current lookup if the selection changes or the view closes.
export function FileImpact({ pkg, summary }: { pkg: CcPackage; summary: CcSnapshotSummary }) {
  const api = useOptionalApi()
  const request = useRef(0)
  const [busy, setBusy] = useState(false)
  const [result, setResult] = useState<{ names: string[]; partial: boolean } | null>(null)
  useEffect(
    () => () => {
      request.current++
    },
    []
  )
  async function lookUp() {
    if (!api || busy) return
    const id = ++request.current
    setBusy(true)
    setResult(null)
    const names: string[] = []
    let partial = summary.truncated || summary.notInTray.state === 'off'
    try {
      const list = await api.invoke('ccinspector:tray', { snapshotId: summary.snapshotId })
      if (list.status !== 'ok' || !('trayItems' in list)) {
        partial = true
        return
      }
      for (const tray of list.trayItems) {
        if (request.current !== id) return
        if (tray.read !== 'ok') partial = true
        if (!tray.ccItemCount) continue
        const detail = await api.invoke('ccinspector:tray', { snapshotId: summary.snapshotId, trayId: tray.id })
        if (detail.status !== 'ok' || !('trayItem' in detail)) {
          partial = true
          break
        }
        if (detail.truncated) partial = true
        if (detail.items.some((item) => item.packageId === pkg.id)) {
          names.push(tray.title ?? trayFallbackTitle(tray.kind, tray.modifiedAt))
        }
      }
    } catch {
      partial = true
    } finally {
      if (request.current === id) {
        setBusy(false)
        setResult({ names, partial: partial || (pkg.trayUse === 'used' && !names.length) })
      }
    }
  }
  return (
    <section className="space-y-2 text-sm" aria-label="Library use">
      <p>{impactMessage(pkg)}</p>
      {pkg.trayUse !== 'not-used' && (
        <>
          <p className="text-xs text-muted-foreground">Checks all items in this file. Saved games are not checked.</p>
          {busy ? (
            <Button
              size="sm"
              variant="outline"
              onClick={() => {
                request.current++
                setBusy(false)
              }}
            >
              Stop checking Library
            </Button>
          ) : (
            <Button size="sm" variant="outline" onClick={() => void lookUp()}>
              Find Library matches
            </Button>
          )}
          {result && (
            <div role="status">
              {result.partial && <p>Some Library matches may be missing. Refresh your list and try again.</p>}
              {!result.partial && !result.names.length && <p>No matches found in the items checked.</p>}
              <ul className="max-h-40 list-disc overflow-auto pl-5">
                {result.names.map((name, index) => (
                  <li key={index}>{name}</li>
                ))}
              </ul>
            </div>
          )}
        </>
      )}
    </section>
  )
}

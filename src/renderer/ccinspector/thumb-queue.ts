// Bounded concurrency-2 thumbnail loader for visible page tiles only (docs/plan/v0.8.0-cc-inspector.md §8).
import { useEffect, useState } from 'react'
import type { CcThumbOf } from '../../shared/ccinspector.ts'
import type { SimsHelperApi } from '../../shared/ipc.ts'

export interface ThumbRequest {
  key: string
  target: CcThumbOf
}

/**
 * Loads thumbnails for ONLY the currently visible `requests`, at most 2 IPC calls in flight at once.
 * Drops old page thumbnails whenever `snapshotId` or the request list changes so memory stays bounded.
 */
export function useVisibleThumbnails(
  api: SimsHelperApi | null,
  snapshotId: string | null,
  requests: readonly ThumbRequest[]
): Readonly<Record<string, string | null>> {
  const [loaded, setLoaded] = useState<Record<string, string | null>>({})
  const signature = `${snapshotId ?? ''}|${requests.map((r) => r.key).join(',')}`

  useEffect(() => {
    setLoaded({})
    if (!api || !snapshotId || requests.length === 0) return

    let cancelled = false
    let nextIdx = 0

    async function worker(): Promise<void> {
      while (!cancelled) {
        const idx = nextIdx
        if (idx >= requests.length) return
        nextIdx += 1
        const item = requests[idx]!
        try {
          const res = await api!.invoke('ccinspector:thumbnail', {
            snapshotId: snapshotId!,
            ...item.target
          })
          if (cancelled) return
          const url = res.status === 'ok' ? res.dataUrl : null
          setLoaded((prev) => ({ ...prev, [item.key]: url }))
        } catch {
          if (cancelled) return
          setLoaded((prev) => ({ ...prev, [item.key]: null }))
        }
      }
    }

    const count = Math.min(2, requests.length)
    for (let i = 0; i < count; i += 1) {
      void worker()
    }

    return () => {
      cancelled = true
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [api, signature])

  return loaded
}

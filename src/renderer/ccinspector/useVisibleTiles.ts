// Generic IntersectionObserver hook for visible [data-thumb-key] tiles (string-free for reuse).
import { useEffect, useState, type RefObject } from 'react'

/**
 * Observes `[data-thumb-key]` elements under `containerRef` and returns the keys currently on screen.
 * Callers must pass a `triggers` list whose length never changes between renders.
 */
export function useVisibleTiles(
  containerRef: RefObject<HTMLDivElement | null>,
  triggers: readonly unknown[]
): ReadonlySet<string> {
  const [visibleKeys, setVisibleKeys] = useState<ReadonlySet<string>>(() => new Set())

  useEffect(() => {
    const root = containerRef.current
    if (!root) {
      setVisibleKeys(new Set())
      return
    }
    const nodes = Array.from(root.querySelectorAll<HTMLElement>('[data-thumb-key]'))
    if (nodes.length === 0) {
      setVisibleKeys(new Set())
      return
    }
    if (typeof IntersectionObserver === 'undefined') {
      const all = new Set<string>()
      for (const el of nodes) {
        if (el.dataset.thumbKey) all.add(el.dataset.thumbKey)
      }
      setVisibleKeys(all)
      return
    }
    const visible = new Set<string>()
    const observer = new IntersectionObserver((obsEntries) => {
      let changed = false
      for (const entry of obsEntries) {
        const key = (entry.target as HTMLElement).dataset.thumbKey
        if (!key) continue
        if (entry.isIntersecting) {
          if (!visible.has(key)) {
            visible.add(key)
            changed = true
          }
        } else if (visible.delete(key)) {
          changed = true
        }
      }
      if (changed) setVisibleKeys(new Set(visible))
    })
    for (const el of nodes) observer.observe(el)
    return () => observer.disconnect()
  }, triggers)

  return visibleKeys
}

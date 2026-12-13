import { useSyncExternalStore } from 'react'

/**
 * Session-only in-memory store for source image thumbnails used by before/after furniture comparison.
 * Never persisted to localStorage, sessionStorage, or disk; clears naturally on app restart.
 */
export interface SessionSourcePreview {
  /** Data URL of the original source photo or picture from this session. */
  thumbnail: string
  /** Optional CSS filter matching the chosen PhotoMode tone adjustment. */
  filter?: string
  /** Source kind so UI labels stay plain ("Original photo" vs "Original picture"). */
  kind: 'photo' | 'picture'
}

const MAX_SESSION_PREVIEWS = 16
const previews = new Map<string, SessionSourcePreview>()
const listeners = new Set<() => void>()

function emit(): void {
  for (const listener of listeners) {
    listener()
  }
}

export function setSessionSourcePreview(projectId: string, preview: SessionSourcePreview): void {
  if (!projectId || !preview.thumbnail) return
  previews.delete(projectId)
  previews.set(projectId, preview)
  while (previews.size > MAX_SESSION_PREVIEWS) {
    const oldestKey = previews.keys().next().value
    if (oldestKey === undefined) break
    previews.delete(oldestKey)
  }
  emit()
}

export function getSessionSourcePreview(projectId: string): SessionSourcePreview | null {
  return previews.get(projectId) ?? null
}

export function deleteSessionSourcePreview(projectId: string): void {
  if (previews.delete(projectId)) {
    emit()
  }
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener)
  return () => {
    listeners.delete(listener)
  }
}

export function useSessionSourcePreview(projectId: string): SessionSourcePreview | null {
  return useSyncExternalStore(
    subscribe,
    () => getSessionSourcePreview(projectId),
    () => null
  )
}

/** Tests only: clears all session-only source thumbnails to simulate an app restart. */
export function clearSessionSourcePreviewsForTests(): void {
  previews.clear()
  emit()
}

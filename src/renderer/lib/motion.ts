import { useSyncExternalStore } from 'react'

/** Opaque preference flag only ('1' = reduce animations on, '0' = follow system / off). Never stores personal data. */
export const REDUCE_MOTION_STORAGE_KEY = 'sims-helper.reduce-motion'

export interface MotionSnapshot {
  /** Effective reduced-motion state (true when either OS preference or user setting requests reduced motion). */
  reduced: boolean
  /** True when the user explicitly turned on "Reduce animations" in Sims Helper. */
  userReduced: boolean
  /** True when the OS reports prefers-reduced-motion: reduce. */
  osReduced: boolean
}

const listeners = new Set<() => void>()
let initialized = false
let userFlagHydrated = false
let inMemoryUserReduced = false
let mediaQuery: MediaQueryList | null = null
let cachedSnapshot: MotionSnapshot = { reduced: false, userReduced: false, osReduced: false }

function readStoredFlag(): { ok: true; value: boolean } | { ok: false } {
  try {
    if (typeof window === 'undefined' || !window.localStorage) return { ok: false }
    return { ok: true, value: window.localStorage.getItem(REDUCE_MOTION_STORAGE_KEY) === '1' }
  } catch {
    return { ok: false }
  }
}

function hydrateUserFlagOnce(): void {
  if (userFlagHydrated) return
  userFlagHydrated = true
  const loaded = readStoredFlag()
  if (loaded.ok) {
    inMemoryUserReduced = loaded.value
  }
}

function readOsReduced(): boolean {
  try {
    if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return false
    return window.matchMedia('(prefers-reduced-motion: reduce)').matches
  } catch {
    return false
  }
}

function applyAttribute(reduced: boolean): void {
  if (typeof document === 'undefined' || !document.documentElement) return
  if (reduced) {
    document.documentElement.setAttribute('data-reduce-motion', 'true')
  } else {
    document.documentElement.removeAttribute('data-reduce-motion')
  }
}

function computeSnapshot(): MotionSnapshot {
  hydrateUserFlagOnce()
  const userReduced = inMemoryUserReduced
  const osReduced = readOsReduced()
  const reduced = userReduced || osReduced
  if (
    cachedSnapshot.reduced === reduced &&
    cachedSnapshot.userReduced === userReduced &&
    cachedSnapshot.osReduced === osReduced
  ) {
    return cachedSnapshot
  }
  cachedSnapshot = { reduced, userReduced, osReduced }
  return cachedSnapshot
}

function notify(): void {
  const next = computeSnapshot()
  applyAttribute(next.reduced)
  for (const listener of listeners) {
    listener()
  }
}

function handleMediaChange(): void {
  notify()
}

function handleStorage(event: StorageEvent): void {
  if (event.key !== null && event.key !== REDUCE_MOTION_STORAGE_KEY) return
  const loaded = readStoredFlag()
  if (loaded.ok) {
    inMemoryUserReduced = loaded.value
    userFlagHydrated = true
  }
  notify()
}

/**
 * Applies the persisted and OS reduced-motion preference immediately (safe to call before initial paint).
 * Attaches live listeners for OS preference changes and cross-window storage updates once.
 */
export function initMotionPreference(): MotionSnapshot {
  const snapshot = computeSnapshot()
  applyAttribute(snapshot.reduced)

  if (!initialized && typeof window !== 'undefined') {
    initialized = true
    if (typeof window.matchMedia === 'function') {
      try {
        mediaQuery = window.matchMedia('(prefers-reduced-motion: reduce)')
        if (typeof mediaQuery.addEventListener === 'function') {
          mediaQuery.addEventListener('change', handleMediaChange)
        } else if (typeof mediaQuery.addListener === 'function') {
          mediaQuery.addListener(handleMediaChange)
        }
      } catch {
        mediaQuery = null
      }
    }
    window.addEventListener('storage', handleStorage)
  }

  return snapshot
}

/** Persists the user's "Reduce animations" setting as an opaque flag and updates html[data-reduce-motion]. */
export function setUserReduceMotion(reduce: boolean): void {
  inMemoryUserReduced = reduce
  userFlagHydrated = true
  try {
    if (typeof window !== 'undefined' && window.localStorage) {
      window.localStorage.setItem(REDUCE_MOTION_STORAGE_KEY, reduce ? '1' : '0')
    }
  } catch {
    // Keep in-memory preference for this session when storage writes throw.
  }
  notify()
}

export function getMotionSnapshot(): MotionSnapshot {
  if (!initialized) {
    return initMotionPreference()
  }
  return computeSnapshot()
}

function subscribe(listener: () => void): () => void {
  initMotionPreference()
  listeners.add(listener)
  return () => {
    listeners.delete(listener)
  }
}

export function useMotionPreference(): MotionSnapshot {
  return useSyncExternalStore(subscribe, getMotionSnapshot, () => ({
    reduced: false,
    userReduced: false,
    osReduced: false
  }))
}

/** Tests only: detach listeners and clear cached state between tests. */
export function resetMotionPreferenceForTests(): void {
  if (mediaQuery) {
    if (typeof mediaQuery.removeEventListener === 'function') {
      mediaQuery.removeEventListener('change', handleMediaChange)
    } else if (typeof mediaQuery.removeListener === 'function') {
      mediaQuery.removeListener(handleMediaChange)
    }
    mediaQuery = null
  }
  if (typeof window !== 'undefined') {
    window.removeEventListener('storage', handleStorage)
  }
  initialized = false
  userFlagHydrated = false
  inMemoryUserReduced = false
  cachedSnapshot = { reduced: false, userReduced: false, osReduced: false }
  listeners.clear()
  if (typeof document !== 'undefined' && document.documentElement) {
    document.documentElement.removeAttribute('data-reduce-motion')
  }
}

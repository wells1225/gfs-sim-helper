import { useSyncExternalStore } from 'react'

/** Privacy contract: only opaque creation IDs and single-bit UI flags are persisted here. Never names, prompts, or paths. */
export const FAVORITE_CREATIONS_STORAGE_KEY = 'sims-helper.favorite-creations'
export const FIRST_CREATION_CELEBRATED_KEY = 'sims-helper.first-creation-celebrated'
export const CREATE_LOCAL3D_PROMPT_DISMISSED_KEY = 'sims-helper.create-local3d-prompt-dismissed'

const OPAQUE_ID_RE = /^[a-zA-Z0-9_-]{1,64}$/
const MAX_FAVORITE_IDS = 500

const favoriteListeners = new Set<() => void>()
let favoritesListenerAttached = false
let favoritesHydrated = false
let inMemoryFavoriteIds: string[] = []
let cachedFavoriteSet: ReadonlySet<string> = new Set()

let celebratedHydrated = false
let inMemoryCelebrated = false

let local3dPromptDismissedHydrated = false
let inMemoryLocal3dPromptDismissed = false

function sanitizeIds(raw: unknown): string[] {
  if (!Array.isArray(raw)) return []
  const out: string[] = []
  const seen = new Set<string>()
  for (const item of raw) {
    if (typeof item !== 'string') continue
    if (!OPAQUE_ID_RE.test(item)) continue
    if (seen.has(item)) continue
    seen.add(item)
    out.push(item)
    if (out.length >= MAX_FAVORITE_IDS) break
  }
  return out
}

function readFavoriteIdsFromStorage(): { ok: true; ids: string[] } | { ok: false } {
  try {
    if (typeof window === 'undefined' || !window.localStorage) return { ok: false }
    const text = window.localStorage.getItem(FAVORITE_CREATIONS_STORAGE_KEY)
    if (!text) return { ok: true, ids: [] }
    return { ok: true, ids: sanitizeIds(JSON.parse(text)) }
  } catch {
    return { ok: false }
  }
}

function hydrateFavoritesOnce(): void {
  if (favoritesHydrated) return
  favoritesHydrated = true
  const loaded = readFavoriteIdsFromStorage()
  if (loaded.ok) {
    inMemoryFavoriteIds = loaded.ids
    cachedFavoriteSet = new Set(loaded.ids)
  }
}

function emitFavorites(): void {
  for (const listener of favoriteListeners) {
    listener()
  }
}

function commitFavorites(ids: readonly string[]): void {
  const clean = sanitizeIds(ids)
  inMemoryFavoriteIds = clean
  cachedFavoriteSet = new Set(clean)
  favoritesHydrated = true
  try {
    if (typeof window !== 'undefined' && window.localStorage) {
      window.localStorage.setItem(FAVORITE_CREATIONS_STORAGE_KEY, JSON.stringify(clean))
    }
  } catch {
    // Storage may be blocked or full: keep the updated in-memory favorites without losing earlier entries.
  }
  emitFavorites()
}

function getFavoriteSnapshot(): ReadonlySet<string> {
  hydrateFavoritesOnce()
  return cachedFavoriteSet
}

function handleFavoriteStorage(event: StorageEvent): void {
  if (event.key !== null && event.key !== FAVORITE_CREATIONS_STORAGE_KEY) return
  const loaded = readFavoriteIdsFromStorage()
  if (!loaded.ok) return
  inMemoryFavoriteIds = loaded.ids
  cachedFavoriteSet = new Set(loaded.ids)
  favoritesHydrated = true
  emitFavorites()
}

function subscribeFavorites(listener: () => void): () => void {
  hydrateFavoritesOnce()
  if (!favoritesListenerAttached && typeof window !== 'undefined') {
    favoritesListenerAttached = true
    window.addEventListener('storage', handleFavoriteStorage)
  }
  favoriteListeners.add(listener)
  return () => {
    favoriteListeners.delete(listener)
  }
}

export function toggleFavoriteCreation(id: string): boolean {
  if (!OPAQUE_ID_RE.test(id)) return false
  hydrateFavoritesOnce()
  const exists = inMemoryFavoriteIds.includes(id)
  const next = exists ? inMemoryFavoriteIds.filter((item) => item !== id) : [id, ...inMemoryFavoriteIds]
  commitFavorites(next)
  return !exists
}

export function removeFavoriteCreation(id: string): void {
  hydrateFavoritesOnce()
  if (!inMemoryFavoriteIds.includes(id)) return
  commitFavorites(inMemoryFavoriteIds.filter((item) => item !== id))
}

export function useFavoriteCreations(): {
  favorites: ReadonlySet<string>
  isFavorite: (id: string) => boolean
  toggleFavorite: (id: string) => boolean
  removeFavorite: (id: string) => void
} {
  const favorites = useSyncExternalStore(subscribeFavorites, getFavoriteSnapshot, () => new Set<string>())
  return {
    favorites,
    isFavorite: (id: string) => favorites.has(id),
    toggleFavorite: toggleFavoriteCreation,
    removeFavorite: removeFavoriteCreation
  }
}

function hydrateCelebratedOnce(): void {
  if (celebratedHydrated) return
  celebratedHydrated = true
  try {
    if (typeof window !== 'undefined' && window.localStorage) {
      inMemoryCelebrated = window.localStorage.getItem(FIRST_CREATION_CELEBRATED_KEY) === '1'
    }
  } catch {
    inMemoryCelebrated = false
  }
}

export function hasCelebratedFirstCreation(): boolean {
  hydrateCelebratedOnce()
  return inMemoryCelebrated
}

/**
 * Claims the one-time first-creation celebration flag.
 * Returns true only on the first call (even if localStorage is blocked); persists only the opaque flag '1'.
 */
export function claimFirstCreationCelebration(): boolean {
  hydrateCelebratedOnce()
  if (inMemoryCelebrated) return false
  inMemoryCelebrated = true
  try {
    if (typeof window !== 'undefined' && window.localStorage) {
      window.localStorage.setItem(FIRST_CREATION_CELEBRATED_KEY, '1')
    }
  } catch {
    // Keep in-memory once-only guarantee when storage writes throw.
  }
  return true
}

function hydrateLocal3dPromptDismissedOnce(): void {
  if (local3dPromptDismissedHydrated) return
  local3dPromptDismissedHydrated = true
  try {
    if (typeof window !== 'undefined' && window.localStorage) {
      inMemoryLocal3dPromptDismissed = window.localStorage.getItem(CREATE_LOCAL3D_PROMPT_DISMISSED_KEY) === '1'
    }
  } catch {
    inMemoryLocal3dPromptDismissed = false
  }
}

export function isLocal3dPromptDismissed(): boolean {
  hydrateLocal3dPromptDismissedOnce()
  return inMemoryLocal3dPromptDismissed
}

export function dismissLocal3dPrompt(): void {
  local3dPromptDismissedHydrated = true
  inMemoryLocal3dPromptDismissed = true
  try {
    if (typeof window !== 'undefined' && window.localStorage) {
      window.localStorage.setItem(CREATE_LOCAL3D_PROMPT_DISMISSED_KEY, '1')
    }
  } catch {
    // Keep in-memory dismissal when storage writes throw.
  }
}

/** Tests only: reset listeners and in-memory hydrated caches between tests. */
export function resetPreferencesForTests(): void {
  if (typeof window !== 'undefined') {
    window.removeEventListener('storage', handleFavoriteStorage)
  }
  favoritesListenerAttached = false
  favoritesHydrated = false
  inMemoryFavoriteIds = []
  cachedFavoriteSet = new Set()
  favoriteListeners.clear()
  celebratedHydrated = false
  inMemoryCelebrated = false
  local3dPromptDismissedHydrated = false
  inMemoryLocal3dPromptDismissed = false
}

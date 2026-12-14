import { useSyncExternalStore } from 'react'

/**
 * Privacy contract: only two tiny enum fields (`status` and `step`) are stored here.
 * Never store folder paths, player names, hardware strings, prompts, or credentials.
 */
export const SETUP_WIZARD_STORAGE_KEY = 'sims-helper.setup-wizard.v1'

export const WIZARD_STEPS = ['welcome', 'pc', 'ai', 'first-object'] as const
export type WizardStepId = (typeof WIZARD_STEPS)[number]
export type WizardStatus = 'not-started' | 'in-progress' | 'done' | 'skipped'

export interface WizardPersistedState {
  status: WizardStatus
  step: WizardStepId
}

const DEFAULT_STATE: WizardPersistedState = Object.freeze({
  status: 'not-started',
  step: 'welcome'
})

const VALID_STATUSES = new Set<string>(['not-started', 'in-progress', 'done', 'skipped'])
const VALID_STEPS = new Set<string>(WIZARD_STEPS)

const listeners = new Set<() => void>()
let storageListenerAttached = false
let hydrated = false
let currentState: WizardPersistedState = DEFAULT_STATE

function sanitizeState(raw: unknown): WizardPersistedState {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return DEFAULT_STATE
  const obj = raw as Record<string, unknown>
  const status = typeof obj.status === 'string' && VALID_STATUSES.has(obj.status) ? (obj.status as WizardStatus) : 'not-started'
  const step = typeof obj.step === 'string' && VALID_STEPS.has(obj.step) ? (obj.step as WizardStepId) : 'welcome'
  if (status === 'not-started' && step === 'welcome') return DEFAULT_STATE
  return Object.freeze({ status, step })
}

function readFromStorage(): { ok: true; value: WizardPersistedState } | { ok: false } {
  try {
    if (typeof window === 'undefined' || !window.localStorage) return { ok: false }
    const raw = window.localStorage.getItem(SETUP_WIZARD_STORAGE_KEY)
    if (!raw) return { ok: true, value: DEFAULT_STATE }
    return { ok: true, value: sanitizeState(JSON.parse(raw)) }
  } catch {
    return { ok: false }
  }
}

function hydrateOnce(): void {
  if (hydrated) return
  hydrated = true
  const loaded = readFromStorage()
  if (loaded.ok) currentState = loaded.value
}

function emit(): void {
  for (const listener of listeners) {
    listener()
  }
}

function commit(next: WizardPersistedState): void {
  const clean = sanitizeState(next)
  if (clean.status === currentState.status && clean.step === currentState.step) {
    hydrated = true
    return
  }
  currentState = clean
  hydrated = true
  try {
    if (typeof window !== 'undefined' && window.localStorage) {
      window.localStorage.setItem(SETUP_WIZARD_STORAGE_KEY, JSON.stringify({ status: clean.status, step: clean.step }))
    }
  } catch {
    // Storage may be blocked or full: keep in-memory progress for this session.
  }
  emit()
}

function handleStorage(event: StorageEvent): void {
  if (event.key !== null && event.key !== SETUP_WIZARD_STORAGE_KEY) return
  const loaded = readFromStorage()
  if (!loaded.ok) return
  if (loaded.value.status === currentState.status && loaded.value.step === currentState.step) return
  currentState = loaded.value
  hydrated = true
  emit()
}

function subscribe(listener: () => void): () => void {
  hydrateOnce()
  if (!storageListenerAttached && typeof window !== 'undefined') {
    storageListenerAttached = true
    window.addEventListener('storage', handleStorage)
  }
  listeners.add(listener)
  return () => {
    listeners.delete(listener)
  }
}

export function getWizardState(): WizardPersistedState {
  hydrateOnce()
  return currentState
}

export function useWizardState(): WizardPersistedState {
  return useSyncExternalStore(subscribe, getWizardState, () => DEFAULT_STATE)
}

export function saveWizardProgress(step: WizardStepId): void {
  hydrateOnce()
  commit({ status: 'in-progress', step })
}

export function markWizardDone(): void {
  hydrateOnce()
  commit({ status: 'done', step: 'first-object' })
}

export function markWizardSkipped(step: WizardStepId): void {
  hydrateOnce()
  commit({ status: 'skipped', step })
}

export function stepIndexOf(step: WizardStepId): number {
  return WIZARD_STEPS.indexOf(step)
}

/** Tests only: reset listeners and hydrated cache between test cases. */
export function resetWizardStateForTests(): void {
  if (typeof window !== 'undefined') {
    window.removeEventListener('storage', handleStorage)
  }
  storageListenerAttached = false
  hydrated = false
  currentState = DEFAULT_STATE
  listeners.clear()
}

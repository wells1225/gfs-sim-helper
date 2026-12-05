import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import type { BeforePlayCopy, SaveSafetySettings } from '../../shared/corebundle.ts'

export const SAVESAFETY_FILE = 'savesafety.json'

export const DEFAULT_SAVE_SAFETY_SETTINGS: SaveSafetySettings = {
  beforePlayCopy: 'on',
  last: null
}

const NOT_NEEDED_REASONS = new Set(['nothing-changed', 'made-recently', 'switched-off', 'not-ready'])
const NOT_MADE_REASONS = new Set(['game-running', 'game-state-unknown', 'no-folder', 'disk-full', 'too-big', 'error'])

function parseBeforePlayOutcome(value: unknown): BeforePlayCopy | null {
  if (typeof value !== 'object' || value === null) return null
  const rec = value as Record<string, unknown>
  if (rec.kind === 'made' && typeof rec.copyId === 'string' && rec.copyId.length > 0) {
    return { kind: 'made', copyId: rec.copyId }
  }
  if (rec.kind === 'not-needed' && typeof rec.why === 'string' && NOT_NEEDED_REASONS.has(rec.why)) {
    return { kind: 'not-needed', why: rec.why as Extract<BeforePlayCopy, { kind: 'not-needed' }>['why'] }
  }
  if (rec.kind === 'not-made' && typeof rec.why === 'string' && NOT_MADE_REASONS.has(rec.why)) {
    return { kind: 'not-made', why: rec.why as Extract<BeforePlayCopy, { kind: 'not-made' }>['why'] }
  }
  return null
}

function parseLast(value: unknown): SaveSafetySettings['last'] {
  if (typeof value !== 'object' || value === null) return null
  const rec = value as Record<string, unknown>
  if (typeof rec.at !== 'string') return null
  const ms = Date.parse(rec.at)
  if (Number.isNaN(ms)) return null
  const outcome = parseBeforePlayOutcome(rec.outcome)
  if (outcome === null) return null
  return { at: new Date(ms), outcome }
}

/** Parses persisted savesafety.json content; falls back cleanly to defaults if corrupt or wrong-shaped. */
export function parseSaveSafetySettings(raw: string): SaveSafetySettings {
  let parsed: unknown
  try {
    parsed = JSON.parse(raw)
  } catch {
    return { ...DEFAULT_SAVE_SAFETY_SETTINGS }
  }
  if (typeof parsed !== 'object' || parsed === null) {
    return { ...DEFAULT_SAVE_SAFETY_SETTINGS }
  }
  const rec = parsed as Record<string, unknown>
  const beforePlayCopy: 'on' | 'off' = rec.beforePlayCopy === 'off' ? 'off' : 'on'
  const last = parseLast(rec.last)
  return { beforePlayCopy, last }
}

/** Serializes SaveSafetySettings to JSON for <stateDir>/savesafety.json. */
export function serializeSaveSafetySettings(settings: SaveSafetySettings): string {
  const payload = {
    v: 1,
    beforePlayCopy: settings.beforePlayCopy,
    last:
      settings.last === null
        ? null
        : {
            at: settings.last.at.toISOString(),
            outcome: settings.last.outcome
          }
  }
  return `${JSON.stringify(payload, null, 2)}\n`
}

/** Reads <stateDir>/savesafety.json. Missing or unreadable files return the default (beforePlayCopy: 'on'). */
export async function readSaveSafetySettings(stateDir: string): Promise<SaveSafetySettings> {
  try {
    const raw = await readFile(join(stateDir, SAVESAFETY_FILE), 'utf8')
    return parseSaveSafetySettings(raw)
  } catch {
    return { ...DEFAULT_SAVE_SAFETY_SETTINGS }
  }
}

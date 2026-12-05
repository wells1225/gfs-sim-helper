import { CORE_CAPS, PLAY_SETS_READY, type PlaySetRefusal } from '../../shared/corebundle.ts'
import { sameFolder } from '../autofix/index.ts'
import { isSafeId } from '../safety/where.ts'

/** What each playsets:* channel accepts from the window. */
export interface PlaySetsRequests {
  'playsets:state': undefined | null
  'playsets:preview': { scanId: string; setId: string }
  'playsets:save': { scanId: string; name: string; replaceId?: string }
  'playsets:rename': { setId: string; name: string }
  'playsets:delete': { setId: string }
  'playsets:switch': { scanId: string; setId: string }
  'playsets:restore-all': { scanId: string }
  'playsets:mods-off': { scanId: string }
  'playsets:mods-on': { scanId: string }
}
export type PlaySetsChannel = keyof PlaySetsRequests

/** The channels that move her files. Each one calls refusalBeforeChange before it does anything. */
const MOVING_CHANNELS = ['playsets:switch', 'playsets:restore-all', 'playsets:mods-off', 'playsets:mods-on'] as const
export type PlaySetsMovingChannel = (typeof MOVING_CHANNELS)[number]

/** Control characters and both path separators: never part of a set name. */
const NAME_FORBIDDEN = /[\u0000-\u001f\u007f/\\]/

/** A set name as typed: no control character or path separator anywhere, 1 to maxSetNameChars once trimmed. */
export function isValidPlaySetName(raw: unknown): raw is string {
  if (typeof raw !== 'string' || NAME_FORBIDDEN.test(raw)) return false
  const length = raw.trim().length
  return length >= 1 && length <= CORE_CAPS.maxSetNameChars
}

function safeId(value: unknown): value is string {
  return typeof value === 'string' && isSafeId(value)
}

/**
 * The values of a plain object that has every `required` key, nothing outside `required` and `optional`, and only
 * own enumerable data properties (no getter, no symbol key, no array, no null-prototype or class instance).
 * Null for anything else. Each value is read once, from its descriptor.
 */
function ownData(req: unknown, required: readonly string[], optional: readonly string[] = []): Record<string, unknown> | null {
  if (req === null || typeof req !== 'object') return null
  if (Array.isArray(req) || Object.getPrototypeOf(req) !== Object.prototype) return null
  const out: Record<string, unknown> = Object.create(null)
  for (const key of Reflect.ownKeys(req)) {
    if (typeof key !== 'string' || !(required.includes(key) || optional.includes(key))) return null
    const own = Object.getOwnPropertyDescriptor(req, key)
    if (!own || !('value' in own) || own.enumerable !== true) return null
    out[key] = own.value
  }
  for (const key of required) {
    if (!(key in out)) return null
  }
  return out
}

function checkRequest(channel: unknown, req: unknown): boolean {
  switch (channel) {
    case 'playsets:state':
      return req === undefined || req === null
    case 'playsets:preview':
    case 'playsets:switch': {
      const o = ownData(req, ['scanId', 'setId'])
      return o !== null && safeId(o.scanId) && safeId(o.setId)
    }
    case 'playsets:save': {
      // replaceId is optional, but a key that is there must hold a safe id: undefined, null and '' are refused.
      const o = ownData(req, ['scanId', 'name'], ['replaceId'])
      return o !== null && safeId(o.scanId) && isValidPlaySetName(o.name) && (!('replaceId' in o) || safeId(o.replaceId))
    }
    case 'playsets:rename': {
      const o = ownData(req, ['setId', 'name'])
      return o !== null && safeId(o.setId) && isValidPlaySetName(o.name)
    }
    case 'playsets:delete': {
      const o = ownData(req, ['setId'])
      return o !== null && safeId(o.setId)
    }
    case 'playsets:restore-all':
    case 'playsets:mods-off':
    case 'playsets:mods-on': {
      const o = ownData(req, ['scanId'])
      return o !== null && safeId(o.scanId)
    }
    default:
      return false
  }
}

/** The window's message is not trusted: only the accepted shape for that channel gets through. Never throws. */
export function isPlaySetsRequest<C extends PlaySetsChannel>(channel: C, req: unknown): req is PlaySetsRequests[C] {
  try {
    return checkRequest(channel, req)
  } catch {
    return false // a proxy trap or any other surprise counts as a bad request
  }
}

export interface PlaySetGuardDeps {
  channel: PlaySetsMovingChannel
  /** Defaults to PLAY_SETS_READY; unit tests switch Play Sets on without flipping the shipped flag. */
  ready?: boolean
  isRecovering(): Promise<boolean>
  isFiftyFiftyRunning(): Promise<boolean>
  /** Read once, at the stale check, after both questions above were answered. */
  scan: { id: string; folder: { path: string } } | null
  savedFolderPath: string | null
}

/** True only for a plain `false` answer. A throw, a rejection or any other value is not a no. */
async function saysNo(ask: () => Promise<boolean>): Promise<boolean> {
  try {
    return (await ask()) === false
  } catch {
    return false
  }
}

function isStale(deps: PlaySetGuardDeps, scanId: string): boolean {
  try {
    const scan = deps.scan
    const saved = deps.savedFolderPath
    if (!scan || typeof scan.id !== 'string' || scan.id !== scanId) return true
    const path: unknown = scan.folder.path
    if (typeof path !== 'string' || path.length === 0) return true
    if (typeof saved !== 'string' || saved.length === 0) return true
    return !sameFolder(path, saved)
  } catch {
    return true
  }
}

/**
 * The verdict every moving channel asks for before it touches anything. Null means go ahead; every other answer
 * is a refusal and nothing has changed. The order is fixed, and each step that cannot be answered refuses.
 */
export async function refusalBeforeChange(deps: PlaySetGuardDeps, req: unknown): Promise<PlaySetRefusal | null> {
  if ((deps.ready ?? PLAY_SETS_READY) !== true) return { why: 'not-ready' }
  if (!(await saysNo(() => deps.isRecovering()))) return { why: 'recovering' }
  const channel = deps.channel
  if (!(MOVING_CHANNELS as readonly string[]).includes(channel) || !isPlaySetsRequest(channel, req)) {
    return { why: 'bad-request' }
  }
  if (!(await saysNo(() => deps.isFiftyFiftyRunning()))) return { why: 'fifty-fifty-running' }
  if (isStale(deps, req.scanId)) return { why: 'stale' }
  return null
}

import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { CORE_CAPS, type PlaySet, type PlaySetMember } from '../../shared/corebundle.ts'
import { sameFolder } from '../autofix/index.ts'
import type { GateResult, Gate } from '../ports.ts'
import { isSafeId } from '../safety/where.ts'
import { isValidPlaySetName } from './guard.ts'

/** `<stateDir>/playsets.json` (plan §5.4.1). Dates are ISO strings on disk. */
export interface PlaySetsFile {
  v: 1
  folderPath: string // sets belong to one Sims folder
  sets: PlaySet[]
  activeSetId: string | null // a hint; the journal is the truth
  modsOff: { at: string; entryId: string } | null
  pending: { switchId: string; setId: string | null; startedAt: string } | null
}

/**
 * What is on disk. 'unreadable' covers a file that is there but cannot be read or has the wrong shape: it reads as
 * no sets, and it is never repaired or deleted. The next write moves it aside (kept in stateDir) before writing.
 */
export type PlaySetsRead = { status: 'missing' } | { status: 'unreadable' } | { status: 'ok'; file: PlaySetsFile }

export const PLAY_SETS_FILE = 'playsets.json'

export function playSetsFilePath(stateDir: string): string {
  return join(stateDir, PLAY_SETS_FILE)
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

function isIso(value: unknown): value is string {
  return typeof value === 'string' && value.length > 0 && Number.isFinite(Date.parse(value))
}

function readMember(value: unknown): PlaySetMember | null {
  if (!isPlainObject(value)) return null
  const { groupId, label } = value
  if (typeof groupId !== 'string' || groupId.length === 0 || typeof label !== 'string') return null
  return { groupId, label }
}

function readMembers(value: unknown): PlaySetMember[] | null {
  if (!Array.isArray(value) || value.length > CORE_CAPS.maxSetMembers) return null
  const out: PlaySetMember[] = []
  for (const item of value) {
    const member = readMember(item)
    if (!member) return null
    out.push(member)
  }
  return out
}

function readSet(value: unknown): PlaySet | null {
  if (!isPlainObject(value)) return null
  const { id, name, createdAt, updatedAt } = value
  if (typeof id !== 'string' || !isSafeId(id)) return null
  if (!isValidPlaySetName(name)) return null
  if (!isIso(createdAt) || !isIso(updatedAt)) return null
  const on = readMembers(value.on)
  const off = readMembers(value.off)
  if (!on || !off || on.length + off.length > CORE_CAPS.maxSetMembers) return null
  return { id, name: name.trim(), createdAt: new Date(createdAt), updatedAt: new Date(updatedAt), on, off }
}

/** The file as text, parsed and checked. Anything that does not fit the shape exactly gives null. */
export function parsePlaySetsFile(raw: string): PlaySetsFile | null {
  let parsed: unknown
  try {
    parsed = JSON.parse(raw)
  } catch {
    return null
  }
  if (!isPlainObject(parsed) || parsed.v !== 1) return null
  const { folderPath, activeSetId, modsOff, pending } = parsed
  if (typeof folderPath !== 'string' || folderPath.length === 0) return null
  if (!Array.isArray(parsed.sets) || parsed.sets.length > CORE_CAPS.maxPlaySets) return null
  const sets: PlaySet[] = []
  const ids = new Set<string>()
  for (const item of parsed.sets) {
    const set = readSet(item)
    if (!set || ids.has(set.id)) return null
    ids.add(set.id)
    sets.push(set)
  }
  if (activeSetId !== null && (typeof activeSetId !== 'string' || !isSafeId(activeSetId))) return null

  let off: PlaySetsFile['modsOff'] = null
  if (modsOff !== null) {
    if (!isPlainObject(modsOff) || !isIso(modsOff.at) || typeof modsOff.entryId !== 'string' || !isSafeId(modsOff.entryId)) {
      return null
    }
    off = { at: modsOff.at, entryId: modsOff.entryId }
  }

  let left: PlaySetsFile['pending'] = null
  if (pending !== null) {
    if (!isPlainObject(pending)) return null
    const { switchId, setId, startedAt } = pending
    if (typeof switchId !== 'string' || !isSafeId(switchId) || !isIso(startedAt)) return null
    if (setId !== null && (typeof setId !== 'string' || !isSafeId(setId))) return null
    left = { switchId, setId, startedAt }
  }

  return { v: 1, folderPath, sets, activeSetId, modsOff: off, pending: left }
}

/** Reads `playsets.json` only. A missing file is 'missing'; anything else that fails is 'unreadable'. */
export async function readPlaySetsFile(stateDir: string): Promise<PlaySetsRead> {
  let raw: string
  try {
    raw = await readFile(playSetsFilePath(stateDir), 'utf8')
  } catch (err) {
    return (err as NodeJS.ErrnoException | null)?.code === 'ENOENT' ? { status: 'missing' } : { status: 'unreadable' }
  }
  const file = parsePlaySetsFile(raw)
  return file ? { status: 'ok', file } : { status: 'unreadable' }
}

export function serializePlaySetsFile(file: PlaySetsFile): string {
  const out = {
    v: 1,
    folderPath: file.folderPath,
    sets: file.sets.map((s) => ({
      id: s.id,
      name: s.name,
      createdAt: s.createdAt.toISOString(),
      updatedAt: s.updatedAt.toISOString(),
      on: s.on.map((m) => ({ groupId: m.groupId, label: m.label })),
      off: s.off.map((m) => ({ groupId: m.groupId, label: m.label }))
    })),
    activeSetId: file.activeSetId,
    modsOff: file.modsOff,
    pending: file.pending
  }
  return `${JSON.stringify(out, null, 2)}\n`
}

export interface PlaySetsWriteDeps {
  gate: Gate
  stateDir: string
  newId(): string
}

/**
 * Writes the file through the gate with reason 'state'. A file that is there but is not this folder's readable file
 * (unreadable, wrong shape, or another Sims folder's sets) is first moved aside to `playsets.unreadable-<id>.json`
 * in the same folder, so it is kept: never repaired, replaced or deleted.
 */
export async function writePlaySetsFile(deps: PlaySetsWriteDeps, file: PlaySetsFile, read: PlaySetsRead): Promise<GateResult> {
  const target = playSetsFilePath(deps.stateDir)
  const ops: Parameters<Gate['run']>[0]['ops'] = [{ op: 'mkdir', path: deps.stateDir }]
  const ours = read.status === 'ok' && sameFolder(read.file.folderPath, file.folderPath)
  if (read.status !== 'missing' && !ours) {
    ops.push({ op: 'move', from: target, to: join(deps.stateDir, `playsets.unreadable-${deps.newId()}.json`) })
  }
  ops.push({ op: 'write', path: target, data: serializePlaySetsFile(file), mode: ours ? 'replace' : 'create' })
  try {
    return await deps.gate.run({ reason: 'state', folderPath: null, ops })
  } catch (err) {
    return { status: 'failed', opsDone: -1, detail: (err as Error)?.message ?? 'write failed' }
  }
}

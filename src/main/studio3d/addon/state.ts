// What is installed (installed.json, written last: only a component listed there counts) and what was cut off
// (installing.json, written before the first byte of an install or a remove and taken away after the last). Both
// live in <dataDir>\addons\studio3d\ and are written only through the gate. Nothing here runs at launch: a cut-off
// install is shown to her as "Setup didn't finish" and waits for her click.
import { readFile, readdir } from 'node:fs/promises'
import { join } from 'node:path'
import type { Studio3dComponentId } from '../../../shared/model.ts'
import { studio3dPaths, type Studio3dPaths } from '../../app-paths.ts'
import type { Gate, GateResult, WriteOp } from '../../ports.ts'
import { ADDON_MANIFEST, type AddonManifestComponent } from './manifest.ts'
import type { InstalledComponentRecord, InstalledFileRecord } from './verify.ts'

export type AddonPaths = Studio3dPaths

export function addonPaths(dataDir: string): AddonPaths {
  return studio3dPaths({ dataDir })
}

export interface InstalledState {
  format: 1
  components: Partial<Record<Studio3dComponentId, InstalledComponentRecord>>
}

export interface InstallingMarker {
  format: 1
  action: 'install' | 'remove'
  components: Studio3dComponentId[]
  startedAt: string
  // Each download part's validator (ETag or Last-Modified) from its first answer, so a resume can send If-Range.
  validators: Record<string, string>
}

export const MARKER_NAME = 'installing.json'

const COMPONENT_IDS = new Set<string>(ADDON_MANIFEST.components.map((component) => component.id))
const SHA256 = /^[0-9a-f]{64}$/

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function isFileRecord(value: unknown): value is InstalledFileRecord {
  return (
    isRecord(value) &&
    typeof value.path === 'string' &&
    value.path !== '' &&
    typeof value.bytes === 'number' &&
    Number.isSafeInteger(value.bytes) &&
    value.bytes >= 0 &&
    typeof value.sha256 === 'string' &&
    SHA256.test(value.sha256)
  )
}

/** installed.json as written. A missing, unreadable or malformed file counts as nothing installed. */
export async function readInstalled(paths: AddonPaths): Promise<InstalledState> {
  const empty: InstalledState = { format: 1, components: {} }
  let parsed: unknown
  try {
    parsed = JSON.parse(await readFile(paths.installedFile, 'utf8'))
  } catch {
    return empty
  }
  if (!isRecord(parsed) || parsed.format !== 1 || !isRecord(parsed.components)) return empty
  const components: InstalledState['components'] = {}
  for (const [id, record] of Object.entries(parsed.components)) {
    if (!COMPONENT_IDS.has(id) || !isRecord(record)) continue
    if (typeof record.version !== 'string' || !Array.isArray(record.files) || !record.files.every(isFileRecord)) continue
    components[id as Studio3dComponentId] = {
      version: record.version,
      files: record.files.map((file: InstalledFileRecord) => ({ path: file.path, bytes: file.bytes, sha256: file.sha256 }))
    }
  }
  return { format: 1, components }
}

/**
 * The cut-off marker, or null when nothing was cut off. A marker that is there but cannot be read still counts as
 * cut off (an install of every component), so the card offers Continue / Remove rather than hiding leftovers.
 */
export async function readMarker(paths: AddonPaths): Promise<InstallingMarker | null> {
  let text: string
  try {
    text = await readFile(join(paths.addonDir, MARKER_NAME), 'utf8')
  } catch (err) {
    if (isRecord(err) && err.code === 'ENOENT') return null
    return brokenMarker()
  }
  try {
    const parsed: unknown = JSON.parse(text)
    if (
      isRecord(parsed) &&
      parsed.format === 1 &&
      (parsed.action === 'install' || parsed.action === 'remove') &&
      Array.isArray(parsed.components) &&
      parsed.components.every((id) => typeof id === 'string' && COMPONENT_IDS.has(id)) &&
      typeof parsed.startedAt === 'string' &&
      isRecord(parsed.validators) &&
      Object.values(parsed.validators).every((value) => typeof value === 'string')
    ) {
      return {
        format: 1,
        action: parsed.action,
        components: parsed.components as Studio3dComponentId[],
        startedAt: parsed.startedAt,
        validators: { ...(parsed.validators as Record<string, string>) }
      }
    }
  } catch {
    // falls through
  }
  return brokenMarker()
}

function brokenMarker(): InstallingMarker {
  return {
    format: 1,
    action: 'install',
    components: ADDON_MANIFEST.components.map((component) => component.id),
    startedAt: '',
    validators: {}
  }
}

async function run(gate: Gate, ops: WriteOp[]): Promise<GateResult> {
  return gate.run({ reason: 'addon', folderPath: null, ops })
}

export async function writeMarker(gate: Gate, paths: AddonPaths, marker: InstallingMarker): Promise<GateResult> {
  return run(gate, [
    { op: 'mkdir', path: paths.addonDir },
    { op: 'write', path: join(paths.addonDir, MARKER_NAME), data: `${JSON.stringify(marker, null, 2)}\n`, mode: 'replace' }
  ])
}

export async function clearMarker(gate: Gate, paths: AddonPaths): Promise<GateResult> {
  return run(gate, [{ op: 'remove', path: join(paths.addonDir, MARKER_NAME) }])
}

/** The commit marker. Written only after a component's files are all verified. */
export async function writeInstalled(gate: Gate, paths: AddonPaths, state: InstalledState): Promise<GateResult> {
  return run(gate, [
    { op: 'mkdir', path: paths.addonDir },
    { op: 'write', path: paths.installedFile, data: `${JSON.stringify(state, null, 2)}\n`, mode: 'replace' }
  ])
}

/** Every download part name a component uses (download.ts names parts with partName). */
export function componentPartPrefix(component: AddonManifestComponent): string {
  return `${component.id}--`
}

/** The folders under tools\ that a component's files fill. */
export function componentFolders(component: AddonManifestComponent): string[] {
  return [...new Set(component.files.map((file) => file.unpackTo))]
}

async function namesIn(dir: string): Promise<string[]> {
  try {
    return await readdir(dir)
  } catch {
    return []
  }
}

/**
 * Takes away one component's files: its tools\ folders and its download parts. Its installed.json entry must be
 * gone first (the caller does that), so a remove cut off half-way never leaves a component that counts as installed.
 */
export async function removeComponentFiles(
  gate: Gate,
  paths: AddonPaths,
  component: AddonManifestComponent,
  keepParts = false
): Promise<GateResult> {
  const ops: WriteOp[] = componentFolders(component).map((folder) => ({ op: 'remove', path: join(paths.toolsDir, folder) }))
  if (!keepParts) {
    const prefix = componentPartPrefix(component)
    for (const name of await namesIn(paths.downloadsDir)) {
      if (name.startsWith(prefix)) ops.push({ op: 'remove', path: join(paths.downloadsDir, name) })
    }
  }
  if (ops.length === 0) return { status: 'done' }
  return run(gate, ops)
}

/** Takes away a component's unpack parts (files waiting to be moved into tools\), keeping its download parts. */
export async function removeUnpackParts(gate: Gate, paths: AddonPaths, component: AddonManifestComponent): Promise<GateResult> {
  const prefix = `${componentPartPrefix(component)}unpack-`
  const ops: WriteOp[] = []
  for (const name of await namesIn(paths.downloadsDir)) {
    if (name.startsWith(prefix)) ops.push({ op: 'remove', path: join(paths.downloadsDir, name) })
  }
  return ops.length === 0 ? { status: 'done' } : run(gate, ops)
}

/** Removes one finished download part (a zip once it is unpacked). */
export async function removePart(gate: Gate, partPath: string): Promise<GateResult> {
  return run(gate, [{ op: 'remove', path: partPath }])
}

/**
 * Remove add-on: everything under addons\studio3d\, and never studio3d\projects\ (her creations live there). The
 * commit marker goes first, so a remove cut off half-way never leaves anything that counts as installed; the
 * cut-off marker is written before and taken away last.
 */
export async function removeEverything(gate: Gate, paths: AddonPaths, startedAt: string): Promise<GateResult> {
  const marked = await writeMarker(gate, paths, {
    format: 1,
    action: 'remove',
    components: ADDON_MANIFEST.components.map((component) => component.id),
    startedAt,
    validators: {}
  })
  if (marked.status !== 'done') return marked
  const removed = await run(gate, [
    { op: 'remove', path: paths.installedFile },
    { op: 'remove', path: paths.toolsDir },
    { op: 'remove', path: paths.libraryDir },
    { op: 'remove', path: paths.downloadsDir },
    { op: 'remove', path: paths.outboxDir }
  ])
  if (removed.status !== 'done') return removed
  return clearMarker(gate, paths)
}

/** Bytes the add-on holds on the disk, for "Remove 3D Add-on (free X.X GB)": the sizes installed.json lists. */
export function installedDiskBytes(state: InstalledState): number {
  let total = 0
  for (const record of Object.values(state.components)) {
    for (const file of record?.files ?? []) total += file.bytes
  }
  return total
}

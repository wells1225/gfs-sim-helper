// Her 3D creations, one folder each under <dataDir>\studio3d\projects\<id>\: project.json and texture.png.
// Every write goes through the gate as 'state'. A project file that cannot be trusted is never written over: get
// answers not ok and every change of that project refuses. Removing the 3D add-on never touches this folder.
import { createHash } from 'node:crypto'
import { lstat, readdir, readFile } from 'node:fs/promises'
import { join } from 'node:path'
import type { Studio3dMode, Studio3dProject, Studio3dProjectStatus } from '../../../shared/model.ts'
import { studio3dPaths } from '../../app-paths.ts'
import type { AppPaths, Gate } from '../../ports.ts'
import { oneAtATime } from '../../safety/lock.ts'
import { decodePng, type RgbaImage } from '../package/index.ts'
import { isPictureArchetype, type PictureArchetype } from './templates.ts'

export const STUDIO3D_PROJECT_ID = /^s3-\d{8}-\d{6}-[a-z0-9]{4}$/

const FORMAT = 1
const PROJECT_FILE = 'project.json'
const TEXTURE_FILE = 'texture.png'
const PROJECT_BYTES_AT_MOST = 256 * 1024
const TEXTURE_BYTES_AT_MOST = 8 * 1024 * 1024
const PROJECTS_AT_MOST = 500
const TITLE_CHARS_AT_MOST = 80
const TEXT_CHARS_AT_MOST = 2_000
const SHA256 = /^[0-9a-f]{64}$/
const STATUSES: readonly Studio3dProjectStatus[] = ['draft', 'building', 'ready', 'installed', 'failed']
const MODES: readonly Studio3dMode[] = ['picture', 'describe', 'photo', 'modular']

/** Where this mod sits in Mods, as install put it there: what the list and the next install check against. */
export interface InstalledCopy {
  simsFolder: string // the real path of the Sims folder it went into
  rel: string // '<folder>/<file>', relative to Mods
  bytes: number
  sha256: string
  version: number
}

export interface StoredStudio3dProject {
  project: Studio3dProject
  archetype: PictureArchetype
  aspect: { width: number; height: number } // her picture's shape, which the mesh keeps
  version: number // 1, then one more each time she remakes it
  textureSha256: string
  installed: InstalledCopy | null
}

export interface Studio3dStore {
  list(): Promise<StoredStudio3dProject[]>
  get(projectId: string): Promise<{ ok: true; stored: StoredStudio3dProject | null } | { ok: false }>
  /** Writes the project, and its texture when given, in one gate request. */
  save(stored: StoredStudio3dProject, texturePng?: Uint8Array): Promise<boolean>
  /** Reads, changes and saves one project while no other store task runs. `change` returning null saves nothing. */
  update(projectId: string, change: (current: StoredStudio3dProject) => StoredStudio3dProject | null): Promise<StoredStudio3dProject | null>
  readTexture(stored: StoredStudio3dProject): Promise<RgbaImage | null>
  remove(projectId: string): Promise<boolean>
}

const isPlainObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value)
const isCount = (value: unknown): value is number => typeof value === 'number' && Number.isSafeInteger(value) && value >= 0
const isText = (value: unknown, most = TEXT_CHARS_AT_MOST): value is string => typeof value === 'string' && value.length <= most
const isTextOrNull = (value: unknown): value is string | null => value === null || isText(value)
const isIsoTime = (value: unknown): value is string => isText(value, 40) && Number.isFinite(Date.parse(value as string))

export function sha256Hex(bytes: Uint8Array): string {
  return createHash('sha256').update(bytes).digest('hex')
}

/** Where a creation sits in Mods: exactly one plain folder and one file name, never a way out of Mods. */
export function isModsRel(rel: string): boolean {
  const parts = rel.split('/')
  return parts.length === 2 && parts.every((part) => part !== '' && part !== '.' && part !== '..' && !/[\\:\u0000-\u001f\u007f]/.test(part))
}

/** An install record as saved: null when none, undefined when it cannot be trusted. */
export function readInstalled(value: unknown): InstalledCopy | null | undefined {
  if (value === null) return null
  if (!isPlainObject(value)) return undefined
  const { simsFolder, rel, bytes, sha256, version } = value
  if (!isText(simsFolder) || simsFolder === '' || !isText(rel) || !isModsRel(rel)) return undefined
  if (!isCount(bytes) || typeof sha256 !== 'string' || !SHA256.test(sha256) || !isCount(version) || version < 1) return undefined
  return { simsFolder, rel, bytes, sha256, version }
}

function readProject(value: unknown, id: string): Studio3dProject | null {
  if (!isPlainObject(value)) return null
  const p = value
  if (p.id !== id || !isIsoTime(p.createdAt) || !isIsoTime(p.updatedAt)) return null
  if (!isText(p.title, TITLE_CHARS_AT_MOST) || p.title.trim() === '') return null
  if (!MODES.includes(p.mode as Studio3dMode) || !isPictureArchetype(p.archetype)) return null
  if (!STATUSES.includes(p.status as Studio3dProjectStatus)) return null
  if (!isCount(p.swatchCount) || !Array.isArray(p.swatches) || p.swatches.length > 32) return null
  const swatches = p.swatches.every(
    (s) => isPlainObject(s) && isCount(s.index) && isText(s.name, 64) && typeof s.colorHex === 'string' && /^#[0-9a-f]{6}$/.test(s.colorHex)
  )
  if (!swatches) return null
  if (p.triangles !== null && !isCount(p.triangles)) return null
  if (!isCount(p.spentCents)) return null
  if (!isTextOrNull(p.installedFolder) || !isTextOrNull(p.installedGroupId) || !isTextOrNull(p.lastEntryId) || !isTextOrNull(p.lastError)) return null
  return {
    id,
    createdAt: p.createdAt,
    updatedAt: p.updatedAt,
    title: p.title,
    mode: p.mode as Studio3dMode,
    archetype: p.archetype,
    status: p.status as Studio3dProjectStatus,
    swatchCount: p.swatchCount,
    swatches: (p.swatches as Record<string, unknown>[]).map((s) => ({ index: s.index as number, name: s.name as string, colorHex: s.colorHex as string })),
    triangles: p.triangles as number | null,
    spentCents: p.spentCents,
    installedFolder: p.installedFolder,
    installedGroupId: p.installedGroupId,
    lastEntryId: p.lastEntryId,
    lastError: p.lastError
  }
}

/** One project file as it was written, or null when any part of it cannot be trusted. */
export function parseStoredProject(raw: string, id: string): StoredStudio3dProject | null {
  let parsed: unknown
  try {
    parsed = JSON.parse(raw)
  } catch {
    return null
  }
  if (!isPlainObject(parsed) || parsed.format !== FORMAT) return null
  const project = readProject(parsed.project, id)
  if (project === null || !isPictureArchetype(parsed.archetype) || parsed.archetype !== project.archetype) return null
  const aspect = parsed.aspect
  if (!isPlainObject(aspect) || !isCount(aspect.width) || !isCount(aspect.height) || aspect.width < 1 || aspect.height < 1) return null
  if (!isCount(parsed.version) || parsed.version < 1) return null
  if (typeof parsed.textureSha256 !== 'string' || !SHA256.test(parsed.textureSha256)) return null
  const installed = readInstalled(parsed.installed)
  if (installed === undefined) return null
  return {
    project,
    archetype: parsed.archetype,
    aspect: { width: aspect.width, height: aspect.height },
    version: parsed.version,
    textureSha256: parsed.textureSha256,
    installed
  }
}

export function serializeStoredProject(stored: StoredStudio3dProject): string {
  return `${JSON.stringify({ format: FORMAT, ...stored }, null, 2)}\n`
}

/** Reads one small file that must be a plain file, never a link, and no bigger than `most`. */
async function readSmallFile(path: string, most: number): Promise<Buffer | 'missing' | 'bad'> {
  try {
    const info = await lstat(path)
    if (info.isSymbolicLink() || !info.isFile() || info.size > most) return 'bad'
    const data = await readFile(path)
    return data.length > most ? 'bad' : data
  } catch (err) {
    return (err as NodeJS.ErrnoException | null)?.code === 'ENOENT' ? 'missing' : 'bad'
  }
}

export function createStudio3dStore(deps: { gate: Gate; paths: Pick<AppPaths, 'dataDir'> }): Studio3dStore {
  const projectsDir = studio3dPaths(deps.paths).projectsDir
  const lock = {}
  const dirOf = (id: string): string => join(projectsDir, id)

  async function getUnlocked(projectId: string): Promise<{ ok: true; stored: StoredStudio3dProject | null } | { ok: false }> {
    if (!STUDIO3D_PROJECT_ID.test(projectId)) return { ok: true, stored: null }
    const data = await readSmallFile(join(dirOf(projectId), PROJECT_FILE), PROJECT_BYTES_AT_MOST)
    if (data === 'missing') return { ok: true, stored: null }
    if (data === 'bad') return { ok: false }
    const stored = parseStoredProject(data.toString('utf8'), projectId)
    return stored === null ? { ok: false } : { ok: true, stored }
  }

  async function saveUnlocked(stored: StoredStudio3dProject, texturePng?: Uint8Array): Promise<boolean> {
    const id = stored.project.id
    if (!STUDIO3D_PROJECT_ID.test(id)) return false
    const dir = dirOf(id)
    try {
      const result = await deps.gate.run({
        reason: 'state',
        folderPath: null,
        ops: [
          { op: 'mkdir', path: dir },
          ...(texturePng === undefined ? [] : [{ op: 'write' as const, path: join(dir, TEXTURE_FILE), data: texturePng, mode: 'replace' as const }]),
          { op: 'write', path: join(dir, PROJECT_FILE), data: serializeStoredProject(stored), mode: 'replace' }
        ]
      })
      return result.status === 'done'
    } catch {
      return false
    }
  }

  return {
    async list() {
      let names: string[]
      try {
        names = await readdir(projectsDir)
      } catch {
        return []
      }
      const out: StoredStudio3dProject[] = []
      for (const name of names.filter((n) => STUDIO3D_PROJECT_ID.test(n)).sort().reverse().slice(0, PROJECTS_AT_MOST)) {
        const got = await getUnlocked(name)
        // A project whose file cannot be trusted is left out of the list, and never written over.
        if (got.ok && got.stored !== null) out.push(got.stored)
      }
      return out
    },

    get: (projectId) => oneAtATime(lock, () => getUnlocked(projectId)),

    save: (stored, texturePng) => oneAtATime(lock, () => saveUnlocked(stored, texturePng)),

    update: (projectId, change) =>
      oneAtATime(lock, async () => {
        const got = await getUnlocked(projectId)
        if (!got.ok || got.stored === null) return null
        const next = change(structuredClone(got.stored))
        if (next === null || next.project.id !== projectId) return null
        return (await saveUnlocked(next)) ? next : null
      }),

    async readTexture(stored) {
      const data = await readSmallFile(join(dirOf(stored.project.id), TEXTURE_FILE), TEXTURE_BYTES_AT_MOST)
      if (typeof data === 'string' || sha256Hex(data) !== stored.textureSha256) return null
      try {
        return decodePng(new Uint8Array(data.buffer, data.byteOffset, data.byteLength))
      } catch {
        return null
      }
    },

    remove: (projectId) =>
      oneAtATime(lock, async () => {
        if (!STUDIO3D_PROJECT_ID.test(projectId)) return false
        try {
          const result = await deps.gate.run({ reason: 'state', folderPath: null, ops: [{ op: 'remove', path: dirOf(projectId) }] })
          return result.status === 'done'
        } catch {
          return false
        }
      })
  }
}

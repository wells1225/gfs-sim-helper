// Her Describe it creations (PR 3D-8). They live in the same <dataDir>\studio3d\projects\<id>\ folders as Picture
// mode, under their own file names (describe.json, lod0..2.glb, diffuse.png), so Picture mode's store never reads
// them and this store never reads Picture mode's project.json. Every write goes through the gate as 'state'. A
// file that cannot be trusted is never written over: get answers not ok and every change of that project refuses.
import { lstat, readdir, readFile } from 'node:fs/promises'
import { join } from 'node:path'
import type { Studio3dProject, Studio3dProjectStatus } from '../../../shared/model.ts'
import { studio3dPaths } from '../../app-paths.ts'
import type { AppPaths, Gate } from '../../ports.ts'
import { oneAtATime } from '../../safety/lock.ts'
import { parseGlb, type ParsedGlbMesh } from '../package/glb.ts'
import { decodePng } from '../package/png.ts'
import type { RgbaImage } from '../package/types.ts'
import { readInstalled, sha256Hex, STUDIO3D_PROJECT_ID, type InstalledCopy } from '../projects/store.ts'
import { isDescribeArchetype, type DescribeArchetype } from './templates.ts'

const FORMAT = 1
export const DESCRIBE_FILE = 'describe.json'
const MESH_FILES = ['lod0.glb', 'lod1.glb', 'lod2.glb'] as const
const DIFFUSE_FILE = 'diffuse.png'
const JSON_BYTES_AT_MOST = 512 * 1024
const GLB_BYTES_AT_MOST = 32 * 1024 * 1024
const PNG_BYTES_AT_MOST = 8 * 1024 * 1024
const PROJECTS_AT_MOST = 500
const TEXT_CHARS_AT_MOST = 4_000
const SCRIPT_CHARS_AT_MOST = 120_000
const SHA256 = /^[0-9a-f]{64}$/
const STATUSES: readonly Studio3dProjectStatus[] = ['draft', 'building', 'ready', 'installed', 'failed']

export interface StoredFile {
  bytes: number
  sha256: string
}

export interface StoredDescribeProject {
  project: Studio3dProject // mode 'describe'
  archetype: DescribeArchetype
  request: string // her redacted, bounded words: exactly what was sent
  script: string // Claude's checked script (without our prelude), for the next round or a remake
  version: number
  files: { lod0: StoredFile; lod1: StoredFile; lod2: StoredFile; diffuse: StoredFile }
  qa: { rounds: number; looksRight: boolean | null }
  /** Where its package is in her Mods folder, from the last install (v0.6.1; null before). */
  installed: InstalledCopy | null
  /**
   * True when Blender fitted this build to the donor's own bounds (v0.6.1). Builds from v0.6.0 were fitted to a
   * larger envelope, so they read false and are checked against the donor before she is offered to add them.
   */
  sizedForGame: boolean
}

export interface BuiltFiles {
  lods: readonly [Uint8Array, Uint8Array, Uint8Array]
  diffusePng: Uint8Array
}

export interface DescribeStore {
  list(): Promise<StoredDescribeProject[]>
  get(projectId: string): Promise<{ ok: true; stored: StoredDescribeProject | null } | { ok: false }>
  /** Writes the project, and its built files when given, in one gate request. */
  save(stored: StoredDescribeProject, built?: BuiltFiles): Promise<boolean>
  update(projectId: string, change: (current: StoredDescribeProject) => StoredDescribeProject | null): Promise<StoredDescribeProject | null>
  /** LOD `lod` and its texture, each checked against its recorded hash. */
  readMesh(stored: StoredDescribeProject, lod: 0 | 1 | 2): Promise<{ mesh: ParsedGlbMesh; texture: RgbaImage | null } | null>
  remove(projectId: string): Promise<boolean>
}

const isPlainObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value)
const isCount = (value: unknown): value is number => typeof value === 'number' && Number.isSafeInteger(value) && value >= 0
const isText = (value: unknown, most = TEXT_CHARS_AT_MOST): value is string => typeof value === 'string' && value.length <= most
const isTextOrNull = (value: unknown): value is string | null => value === null || isText(value)
const isIsoTime = (value: unknown): value is string => isText(value, 40) && Number.isFinite(Date.parse(value as string))

export function fileRecord(bytes: Uint8Array): StoredFile {
  return { bytes: bytes.byteLength, sha256: sha256Hex(bytes) }
}

function readFileRecord(value: unknown): StoredFile | null {
  if (!isPlainObject(value) || !isCount(value.bytes) || typeof value.sha256 !== 'string' || !SHA256.test(value.sha256)) return null
  return { bytes: value.bytes, sha256: value.sha256 }
}

function readProject(value: unknown, id: string): Studio3dProject | null {
  if (!isPlainObject(value)) return null
  const p = value
  if (p.id !== id || p.mode !== 'describe' || !isIsoTime(p.createdAt) || !isIsoTime(p.updatedAt)) return null
  if (!isText(p.title, 80) || p.title.trim() === '' || !isDescribeArchetype(p.archetype)) return null
  if (!STATUSES.includes(p.status as Studio3dProjectStatus)) return null
  if (!isCount(p.swatchCount) || !Array.isArray(p.swatches) || p.swatches.length > 32) return null
  const swatchesOk = p.swatches.every(
    (s) => isPlainObject(s) && isCount(s.index) && isText(s.name, 64) && typeof s.colorHex === 'string' && /^#[0-9a-f]{6}$/.test(s.colorHex)
  )
  if (!swatchesOk) return null
  if (p.triangles !== null && !isCount(p.triangles)) return null
  if (!isCount(p.spentCents)) return null
  if (!isTextOrNull(p.installedFolder) || !isTextOrNull(p.installedGroupId) || !isTextOrNull(p.lastEntryId) || !isTextOrNull(p.lastError)) return null
  return {
    id,
    createdAt: p.createdAt,
    updatedAt: p.updatedAt,
    title: p.title,
    mode: 'describe',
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

export function parseStoredDescribe(raw: string, id: string): StoredDescribeProject | null {
  let parsed: unknown
  try {
    parsed = JSON.parse(raw)
  } catch {
    return null
  }
  if (!isPlainObject(parsed) || parsed.format !== FORMAT) return null
  const project = readProject(parsed.project, id)
  if (project === null || parsed.archetype !== project.archetype) return null
  if (!isText(parsed.request) || !isText(parsed.script, SCRIPT_CHARS_AT_MOST)) return null
  if (!isCount(parsed.version) || parsed.version < 1) return null
  const files = parsed.files
  if (!isPlainObject(files)) return null
  const lod0 = readFileRecord(files.lod0)
  const lod1 = readFileRecord(files.lod1)
  const lod2 = readFileRecord(files.lod2)
  const diffuse = readFileRecord(files.diffuse)
  if (lod0 === null || lod1 === null || lod2 === null || diffuse === null) return null
  const qa = parsed.qa
  if (!isPlainObject(qa) || !isCount(qa.rounds) || qa.rounds > 2) return null
  if (qa.looksRight !== null && typeof qa.looksRight !== 'boolean') return null
  // Both are missing from a v0.6.0 file: never installed, and built before sizes followed the donor.
  const installed = parsed.installed === undefined ? null : readInstalled(parsed.installed)
  if (installed === undefined) return null
  if (parsed.sizedForGame !== undefined && typeof parsed.sizedForGame !== 'boolean') return null
  return {
    project,
    archetype: project.archetype as DescribeArchetype,
    request: parsed.request,
    script: parsed.script,
    version: parsed.version,
    files: { lod0, lod1, lod2, diffuse },
    qa: { rounds: qa.rounds, looksRight: qa.looksRight as boolean | null },
    installed,
    sizedForGame: parsed.sizedForGame === true
  }
}

export function serializeStoredDescribe(stored: StoredDescribeProject): string {
  return `${JSON.stringify({ format: FORMAT, ...stored }, null, 2)}\n`
}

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

function view(data: Buffer): Uint8Array {
  return new Uint8Array(data.buffer, data.byteOffset, data.byteLength)
}

export function createDescribeStore(deps: { gate: Gate; paths: Pick<AppPaths, 'dataDir'> }): DescribeStore {
  const projectsDir = studio3dPaths(deps.paths).projectsDir
  const lock = {}
  const dirOf = (id: string): string => join(projectsDir, id)

  async function getUnlocked(projectId: string): Promise<{ ok: true; stored: StoredDescribeProject | null } | { ok: false }> {
    if (!STUDIO3D_PROJECT_ID.test(projectId)) return { ok: true, stored: null }
    const data = await readSmallFile(join(dirOf(projectId), DESCRIBE_FILE), JSON_BYTES_AT_MOST)
    if (data === 'missing') return { ok: true, stored: null }
    if (data === 'bad') return { ok: false }
    const stored = parseStoredDescribe(data.toString('utf8'), projectId)
    return stored === null ? { ok: false } : { ok: true, stored }
  }

  async function saveUnlocked(stored: StoredDescribeProject, built?: BuiltFiles): Promise<boolean> {
    const id = stored.project.id
    if (!STUDIO3D_PROJECT_ID.test(id) || stored.project.mode !== 'describe') return false
    const dir = dirOf(id)
    const files =
      built === undefined
        ? []
        : [
            ...MESH_FILES.map((name, i) => ({ op: 'write' as const, path: join(dir, name), data: built.lods[i]!, mode: 'replace' as const })),
            { op: 'write' as const, path: join(dir, DIFFUSE_FILE), data: built.diffusePng, mode: 'replace' as const }
          ]
    try {
      const result = await deps.gate.run({
        reason: 'state',
        folderPath: null,
        ops: [{ op: 'mkdir', path: dir }, ...files, { op: 'write', path: join(dir, DESCRIBE_FILE), data: serializeStoredDescribe(stored), mode: 'replace' }]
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
      const out: StoredDescribeProject[] = []
      for (const name of names.filter((n) => STUDIO3D_PROJECT_ID.test(n)).sort().reverse().slice(0, PROJECTS_AT_MOST)) {
        const got = await getUnlocked(name)
        if (got.ok && got.stored !== null) out.push(got.stored)
      }
      return out
    },

    get: (projectId) => oneAtATime(lock, () => getUnlocked(projectId)),

    save: (stored, built) => oneAtATime(lock, () => saveUnlocked(stored, built)),

    update: (projectId, change) =>
      oneAtATime(lock, async () => {
        const got = await getUnlocked(projectId)
        if (!got.ok || got.stored === null) return null
        const next = change(structuredClone(got.stored))
        if (next === null || next.project.id !== projectId) return null
        return (await saveUnlocked(next)) ? next : null
      }),

    async readMesh(stored, lod) {
      const dir = dirOf(stored.project.id)
      const record = [stored.files.lod0, stored.files.lod1, stored.files.lod2][lod]!
      const glb = await readSmallFile(join(dir, MESH_FILES[lod]), GLB_BYTES_AT_MOST)
      if (typeof glb === 'string' || sha256Hex(glb) !== record.sha256) return null
      let mesh: ParsedGlbMesh
      try {
        mesh = parseGlb(view(glb))
      } catch {
        return null
      }
      const png = await readSmallFile(join(dir, DIFFUSE_FILE), PNG_BYTES_AT_MOST)
      let texture: RgbaImage | null = null
      if (typeof png !== 'string' && sha256Hex(png) === stored.files.diffuse.sha256) {
        try {
          texture = decodePng(view(png))
        } catch {
          texture = null
        }
      }
      return { mesh, texture: texture ?? mesh.texture }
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

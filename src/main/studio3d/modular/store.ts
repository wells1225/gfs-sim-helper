// Her Photo to 3D and Modular builder creations (PR 3D-13). They live in the same <dataDir>\studio3d\projects\<id>\
// folders as the other modes, under their own file names (made.json, and for a photo creation lod0..2.glb and
// diffuse.png), so no other store reads them. A builder creation keeps only her parts: the kit builds the same mesh
// from them every time. Every write goes through the gate as 'state'. A file that cannot be trusted is never written
// over: get answers not ok and every change of that project refuses.
import { lstat, readdir, readFile } from 'node:fs/promises'
import { join } from 'node:path'
import type { Studio3dModularPart, Studio3dProject, Studio3dProjectStatus } from '../../../shared/model.ts'
import { studio3dPaths } from '../../app-paths.ts'
import type { AppPaths, Gate } from '../../ports.ts'
import { oneAtATime } from '../../safety/lock.ts'
import { fileRecord, type StoredFile } from '../engine/store.ts'
import { parseGlb, type ParsedGlbMesh } from '../package/glb.ts'
import { decodePng } from '../package/png.ts'
import type { RgbaImage } from '../package/types.ts'
import { isModsRel, sha256Hex, STUDIO3D_PROJECT_ID, type InstalledCopy } from '../projects/store.ts'
import { designFromParts, isModularArchetype, partsFromDesign, type ModularArchetype } from '../../../renderer/studio3d/builder/kit.ts'

const FORMAT = 1
export const MADE_FILE = 'made.json'
const MESH_FILES = ['lod0.glb', 'lod1.glb', 'lod2.glb'] as const
const DIFFUSE_FILE = 'diffuse.png'
const JSON_BYTES_AT_MOST = 256 * 1024
const GLB_BYTES_AT_MOST = 32 * 1024 * 1024
const PNG_BYTES_AT_MOST = 8 * 1024 * 1024
const PROJECTS_AT_MOST = 500
const TEXT_CHARS_AT_MOST = 2_000
const SHA256 = /^[0-9a-f]{64}$/
const STATUSES: readonly Studio3dProjectStatus[] = ['draft', 'building', 'ready', 'installed', 'failed']

export type MadeSource =
  | { kind: 'modular'; kitId: string; parts: Studio3dModularPart[] }
  | {
      kind: 'photo'
      files: {
        lod0: StoredFile
        lod1: StoredFile
        lod2: StoredFile
        diffuse: StoredFile
      }
    }

export interface StoredMadeProject {
  project: Studio3dProject // mode 'photo' or 'modular'
  archetype: ModularArchetype
  version: number // 1, then one more each time she remakes it
  source: MadeSource
  installed: InstalledCopy | null
}

export interface PhotoFiles {
  lods: readonly [Uint8Array, Uint8Array, Uint8Array]
  diffusePng: Uint8Array
}

export interface MadeStore {
  list(): Promise<StoredMadeProject[]>
  get(projectId: string): Promise<{ ok: true; stored: StoredMadeProject | null } | { ok: false }>
  /** Writes the project, and a photo creation's files when given, in one gate request. */
  save(stored: StoredMadeProject, files?: PhotoFiles): Promise<boolean>
  update(projectId: string, change: (current: StoredMadeProject) => StoredMadeProject | null): Promise<StoredMadeProject | null>
  /** A photo creation's LOD and texture, each checked against its recorded hash. */
  readPhotoMesh(stored: StoredMadeProject, lod: 0 | 1 | 2): Promise<{ mesh: ParsedGlbMesh; texture: RgbaImage | null } | null>
  remove(projectId: string): Promise<boolean>
}

const isPlainObject = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value)
const isCount = (value: unknown): value is number => typeof value === 'number' && Number.isSafeInteger(value) && value >= 0
const isText = (value: unknown, most = TEXT_CHARS_AT_MOST): value is string => typeof value === 'string' && value.length <= most
const isTextOrNull = (value: unknown): value is string | null => value === null || isText(value)
const isIsoTime = (value: unknown): value is string => isText(value, 40) && Number.isFinite(Date.parse(value as string))

function readFileRecord(value: unknown): StoredFile | null {
  if (!isPlainObject(value) || !isCount(value.bytes) || typeof value.sha256 !== 'string' || !SHA256.test(value.sha256)) return null
  return { bytes: value.bytes, sha256: value.sha256 }
}

function readInstalledCopy(value: unknown): InstalledCopy | null | undefined {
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
  if (p.id !== id || (p.mode !== 'photo' && p.mode !== 'modular') || !isIsoTime(p.createdAt) || !isIsoTime(p.updatedAt)) return null
  if (!isText(p.title, 80) || p.title.trim() === '' || !isModularArchetype(p.archetype)) return null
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
    mode: p.mode,
    archetype: p.archetype,
    status: p.status as Studio3dProjectStatus,
    swatchCount: p.swatchCount,
    swatches: (p.swatches as Record<string, unknown>[]).map((s) => ({
      index: s.index as number,
      name: s.name as string,
      colorHex: s.colorHex as string
    })),
    triangles: p.triangles as number | null,
    spentCents: p.spentCents,
    installedFolder: p.installedFolder,
    installedGroupId: p.installedGroupId,
    lastEntryId: p.lastEntryId,
    lastError: p.lastError
  }
}

function readSource(value: unknown, project: Studio3dProject): MadeSource | null {
  if (!isPlainObject(value)) return null
  if (project.mode === 'modular' && value.kind === 'modular') {
    // Only parts this kit would make are trusted; they are stored as the kit writes them.
    const design = designFromParts(project.archetype, value.kitId, value.parts)
    return design === null
      ? null
      : {
          kind: 'modular',
          kitId: value.kitId as string,
          parts: partsFromDesign(design)
        }
  }
  if (project.mode === 'photo' && value.kind === 'photo' && isPlainObject(value.files)) {
    const lod0 = readFileRecord(value.files.lod0)
    const lod1 = readFileRecord(value.files.lod1)
    const lod2 = readFileRecord(value.files.lod2)
    const diffuse = readFileRecord(value.files.diffuse)
    if (lod0 === null || lod1 === null || lod2 === null || diffuse === null) return null
    return { kind: 'photo', files: { lod0, lod1, lod2, diffuse } }
  }
  return null
}

export function parseStoredMade(raw: string, id: string): StoredMadeProject | null {
  let parsed: unknown
  try {
    parsed = JSON.parse(raw)
  } catch {
    return null
  }
  if (!isPlainObject(parsed) || parsed.format !== FORMAT) return null
  const project = readProject(parsed.project, id)
  if (project === null || parsed.archetype !== project.archetype) return null
  if (!isCount(parsed.version) || parsed.version < 1) return null
  const source = readSource(parsed.source, project)
  const installed = readInstalledCopy(parsed.installed)
  if (source === null || installed === undefined) return null
  return {
    project,
    archetype: project.archetype as ModularArchetype,
    version: parsed.version,
    source,
    installed
  }
}

export function serializeStoredMade(stored: StoredMadeProject): string {
  return `${JSON.stringify({ format: FORMAT, ...stored }, null, 2)}\n`
}

/** The records a photo creation's files get, for its `source`. */
export function photoFileRecords(files: PhotoFiles): Extract<MadeSource, { kind: 'photo' }>['files'] {
  return {
    lod0: fileRecord(files.lods[0]),
    lod1: fileRecord(files.lods[1]),
    lod2: fileRecord(files.lods[2]),
    diffuse: fileRecord(files.diffusePng)
  }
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

const view = (data: Buffer): Uint8Array => new Uint8Array(data.buffer, data.byteOffset, data.byteLength)

export function createMadeStore(deps: { gate: Gate; paths: Pick<AppPaths, 'dataDir'> }): MadeStore {
  const projectsDir = studio3dPaths(deps.paths).projectsDir
  const lock = {}
  const dirOf = (id: string): string => join(projectsDir, id)

  async function getUnlocked(projectId: string): Promise<{ ok: true; stored: StoredMadeProject | null } | { ok: false }> {
    if (!STUDIO3D_PROJECT_ID.test(projectId)) return { ok: true, stored: null }
    const data = await readSmallFile(join(dirOf(projectId), MADE_FILE), JSON_BYTES_AT_MOST)
    if (data === 'missing') return { ok: true, stored: null }
    if (data === 'bad') return { ok: false }
    const stored = parseStoredMade(data.toString('utf8'), projectId)
    return stored === null ? { ok: false } : { ok: true, stored }
  }

  async function saveUnlocked(stored: StoredMadeProject, files?: PhotoFiles): Promise<boolean> {
    const id = stored.project.id
    if (!STUDIO3D_PROJECT_ID.test(id) || (stored.project.mode !== 'photo' && stored.project.mode !== 'modular')) return false
    if (files !== undefined && stored.source.kind !== 'photo') return false
    const dir = dirOf(id)
    const writes =
      files === undefined
        ? []
        : [
            ...MESH_FILES.map((name, i) => ({
              op: 'write' as const,
              path: join(dir, name),
              data: files.lods[i]!,
              mode: 'replace' as const
            })),
            {
              op: 'write' as const,
              path: join(dir, DIFFUSE_FILE),
              data: files.diffusePng,
              mode: 'replace' as const
            }
          ]
    try {
      const result = await deps.gate.run({
        reason: 'state',
        folderPath: null,
        ops: [
          { op: 'mkdir', path: dir },
          ...writes,
          {
            op: 'write',
            path: join(dir, MADE_FILE),
            data: serializeStoredMade(stored),
            mode: 'replace'
          }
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
      const out: StoredMadeProject[] = []
      for (const name of names
        .filter((n) => STUDIO3D_PROJECT_ID.test(n))
        .sort()
        .reverse()
        .slice(0, PROJECTS_AT_MOST)) {
        const got = await getUnlocked(name)
        if (got.ok && got.stored !== null) out.push(got.stored)
      }
      return out
    },

    get: (projectId) => oneAtATime(lock, () => getUnlocked(projectId)),

    save: (stored, files) => oneAtATime(lock, () => saveUnlocked(stored, files)),

    update: (projectId, change) =>
      oneAtATime(lock, async () => {
        const got = await getUnlocked(projectId)
        if (!got.ok || got.stored === null) return null
        const next = change(structuredClone(got.stored))
        if (next === null || next.project.id !== projectId) return null
        return (await saveUnlocked(next)) ? next : null
      }),

    async readPhotoMesh(stored, lod) {
      if (stored.source.kind !== 'photo') return null
      const dir = dirOf(stored.project.id)
      const record = [stored.source.files.lod0, stored.source.files.lod1, stored.source.files.lod2][lod]!
      const glb = await readSmallFile(join(dir, MESH_FILES[lod]), GLB_BYTES_AT_MOST)
      if (typeof glb === 'string' || sha256Hex(glb) !== record.sha256) return null
      let mesh: ParsedGlbMesh
      try {
        mesh = parseGlb(view(glb))
      } catch {
        return null
      }
      const png = await readSmallFile(join(dir, DIFFUSE_FILE), PNG_BYTES_AT_MOST)
      // Her saved colors or nothing: a changed or missing file never falls back to colors inside the shape file.
      if (typeof png === 'string' || sha256Hex(png) !== stored.source.files.diffuse.sha256) return null
      let texture: RgbaImage
      try {
        texture = decodePng(view(png))
      } catch {
        return null
      }
      return { mesh, texture }
    },

    remove: (projectId) =>
      oneAtATime(lock, async () => {
        if (!STUDIO3D_PROJECT_ID.test(projectId)) return false
        try {
          const result = await deps.gate.run({
            reason: 'state',
            folderPath: null,
            ops: [{ op: 'remove', path: dirOf(projectId) }]
          })
          return result.status === 'done'
        } catch {
          return false
        }
      })
  }
}

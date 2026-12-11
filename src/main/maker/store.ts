// The Mod Maker's saved projects and the packed files of each built version, all in app data under stateDir.
// Every write goes through the gate as 'state'. A projects file that cannot be trusted is never written over:
// the store answers 'damaged' and every change refuses, so a bad read can never wipe her mods list.
import { createHash } from 'node:crypto'
import { lstat, realpath } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import type { MakerFileKind, MakerModFileSpec, MakerProject, MakerProjectStatus } from '../../shared/model.ts'
import { openForRead } from '../fs-read.ts'
import type { AppPaths, Gate } from '../ports.ts'
import { truncateCodePoints } from '../requests/names.ts'
import { parseMakerModelResponse, type MakerModPayload } from './prompt.ts'

export const MAKER_PROJECT_ID = /^m-\d{8}-\d{6}-[a-z0-9]{4}$/

const FILE_VERSION = 1
const PROJECTS_FILE = 'maker-projects.json'
const ARTIFACTS_DIR = 'maker-artifacts'
const PROJECTS_BYTES_AT_MOST = 8 * 1024 * 1024
const ARTIFACT_BYTES_AT_MOST = 50 * 1024 * 1024
const ARTIFACT_NAME = /^[A-Za-z0-9][A-Za-z0-9_-]{0,100}\.(?:ts4script|package)$/
const SHA256 = /^[0-9a-f]{64}$/
const STATUSES: readonly MakerProjectStatus[] = ['draft', 'ready', 'installed', 'needs-fix', 'failed']
const KINDS = ['script', 'tuning', 'mixed'] as const
const TEXT_CHARS_AT_MOST = 10_000
const INSTALLED_FILES_AT_MOST = 20
const VERSIONS_AT_MOST = 64
const VERSION_KEY = /^[1-9][0-9]{0,5}$/
const DRAFT_KEY_CHARS = 10_000

/** One request in any spacing or letter case is one key, so a retry of it finds the draft it left. */
export function draftPromptKeyOf(prompt: string): string {
  const key = truncateCodePoints(prompt.trim().replace(/\s+/g, ' ').toLowerCase(), DRAFT_KEY_CHARS)
  // The store counts UTF-16 units: half as many code points always fits.
  return key.length <= DRAFT_KEY_CHARS ? key : truncateCodePoints(key, DRAFT_KEY_CHARS / 2)
}

export interface StoredMakerProject {
  project: MakerProject
  slug: string
  /** The normalized redacted prompt of a draft, so a retry of the same idea finds the same project and its cap. */
  draftPromptKey: string | null
  payload: MakerModPayload | null // the newest built version
  /** Every built version's payload and packed files, by version ('1', '2', ...), so Fix patches the one in Mods. */
  versionPayloads: Record<string, MakerModPayload>
  versionFiles: Record<string, MakerModFileSpec[]>
  artifactVersion: number | null // the version whose packed files are under maker-artifacts/<id>/v<version>/
  installedVersion: number | null
  installedSimsFolder: string | null // the real path of the Sims folder it went into
  installedFiles: string[] // relative to Mods/, forward slashes: '<folder>/<file>'
  installedFileSpecs: MakerModFileSpec[] // the exact size and SHA-256 of each installed file, in the same order
  /** Non-empty when companion SimData generation skipped a tuning or dropped tunables on the current version. */
  simDataWarnings?: string[]
}

export type StoreRead = { ok: true; projects: StoredMakerProject[] } | { ok: false; damaged: true }

export type StoreChange =
  | { ok: true; stored: StoredMakerProject }
  | { ok: false; why: 'damaged' | 'write-failed' | 'invalid' | 'rejected' }

export interface MakerArtifact {
  name: string
  bytes: Uint8Array
}

export type ArtifactsRead =
  | { ok: true; files: { name: string; kind: MakerFileKind; bytes: number; sha256: string; data: Uint8Array }[] }
  | { ok: false; detail: string }

export interface MakerStoreDeps {
  gate: Gate
  paths: AppPaths
}

export interface MakerStore {
  list(): Promise<StoreRead>
  get(projectId: string): Promise<{ ok: true; stored: StoredMakerProject | null } | { ok: false }>
  /** Reads, changes and writes one project while no other store task runs. `change` returning null writes nothing and answers 'rejected'. */
  update(projectId: string, change: (current: StoredMakerProject | null) => StoredMakerProject | null): Promise<StoreChange>
  writeArtifacts(projectId: string, version: number, artifacts: readonly MakerArtifact[]): Promise<{ ok: true } | { ok: false; detail: string }>
  readArtifacts(projectId: string, version: number, expected: readonly MakerModFileSpec[]): Promise<ArtifactsRead>
}

// -- Checking what the file holds

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function isCount(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0
}

function isVersion(value: unknown): value is number {
  return isCount(value) && value >= 1
}

function isText(value: unknown): value is string {
  return typeof value === 'string' && value.length <= TEXT_CHARS_AT_MOST
}

function isTextOrNull(value: unknown): value is string | null {
  return value === null || isText(value)
}

function isIsoTime(value: unknown): value is string {
  return typeof value === 'string' && value.length <= 40 && Number.isFinite(Date.parse(value))
}

export function isArtifactName(name: unknown): name is string {
  return typeof name === 'string' && ARTIFACT_NAME.test(name)
}

function readFileSpec(value: unknown): MakerModFileSpec | null {
  if (!isPlainObject(value)) return null
  const { name, kind, bytes, sha256 } = value
  if (!isArtifactName(name) || (kind !== 'ts4script' && kind !== 'package')) return null
  if (!name.endsWith(`.${kind}`) || !isCount(bytes) || typeof sha256 !== 'string' || !SHA256.test(sha256)) return null
  return { name, kind, bytes, sha256 }
}

function readProject(value: unknown): MakerProject | null {
  if (!isPlainObject(value)) return null
  const v = value
  if (typeof v['id'] !== 'string' || !MAKER_PROJECT_ID.test(v['id'])) return null
  if (!isIsoTime(v['createdAt']) || !isIsoTime(v['updatedAt'])) return null
  if (!isText(v['title']) || !isText(v['prompt']) || !isText(v['summary'])) return null
  if (!(KINDS as readonly unknown[]).includes(v['kind'])) return null
  if (!isCount(v['version']) || !(STATUSES as readonly unknown[]).includes(v['status'])) return null
  if (typeof v['hasScript'] !== 'boolean' || typeof v['perModCapReached'] !== 'boolean') return null
  if (!isCount(v['spentCents'])) return null
  if (!isTextOrNull(v['installedFolder']) || !isTextOrNull(v['installedGroupId']) || !isTextOrNull(v['lastEntryId'])) return null
  if (!isTextOrNull(v['lastError']) || !Array.isArray(v['files']) || v['files'].length > 2) return null
  const files: MakerModFileSpec[] = []
  for (const item of v['files'] as unknown[]) {
    const spec = readFileSpec(item)
    if (spec === null) return null
    files.push(spec)
  }
  return {
    id: v['id'],
    createdAt: v['createdAt'],
    updatedAt: v['updatedAt'],
    title: v['title'],
    prompt: v['prompt'],
    summary: v['summary'],
    kind: v['kind'] as MakerProject['kind'],
    version: v['version'],
    status: v['status'] as MakerProjectStatus,
    hasScript: v['hasScript'],
    spentCents: v['spentCents'],
    perModCapReached: v['perModCapReached'],
    installedFolder: v['installedFolder'],
    installedGroupId: v['installedGroupId'],
    lastEntryId: v['lastEntryId'],
    files,
    lastError: v['lastError']
  }
}

/** A relative Mods path the store wrote: '<folder>/<file>', one folder deep, no '..'. */
function isInstalledRel(value: unknown): value is string {
  if (typeof value !== 'string' || value.length > 400) return false
  const parts = value.split('/')
  return parts.length === 2 && parts.every((part) => part !== '' && part !== '.' && part !== '..' && !/[\\:]/.test(part))
}

/** The payload goes back through the same strict reader Claude's reply went through, so the file can add nothing to it. */
function readPayload(value: unknown): MakerModPayload | null | undefined {
  if (value === null) return null
  const parsed = parseMakerModelResponse(JSON.stringify(value))
  return parsed.ok ? parsed.payload : undefined
}

function readSpecs(value: unknown, atMost: number): MakerModFileSpec[] | null {
  if (!Array.isArray(value) || value.length > atMost) return null
  const specs: MakerModFileSpec[] = []
  for (const item of value as unknown[]) {
    const spec = readFileSpec(item)
    if (spec === null) return null
    specs.push(spec)
  }
  return specs
}

function uniqueFolded(names: readonly string[]): boolean {
  return new Set(names.map((name) => name.toLowerCase())).size === names.length
}

const same = (a: unknown, b: unknown): boolean => JSON.stringify(a) === JSON.stringify(b)

/** The same files, by name in any letter case, kind, size and SHA-256, in any order. */
function sameFiles(a: readonly MakerModFileSpec[], b: readonly MakerModFileSpec[]): boolean {
  const sorted = (files: readonly MakerModFileSpec[]): string[] =>
    files.map((f) => JSON.stringify([f.name.toLowerCase(), f.kind, f.bytes, f.sha256])).sort()
  return a.length === b.length && same(sorted(a), sorted(b))
}

/** Exactly the keys '1' to String(version), one each. */
function isWholeHistory(record: Record<string, unknown>, version: number): boolean {
  const keys = Object.keys(record)
  return keys.length === version && keys.every((key) => Number(key) >= 1 && Number(key) <= version)
}

/** Every built version's record, keyed '1' to the project's version. */
function readByVersion<T>(value: unknown, version: number, read: (item: unknown) => T | null): Record<string, T> | null {
  if (!isPlainObject(value)) return null
  const keys = Object.keys(value)
  if (keys.length > VERSIONS_AT_MOST) return null
  const out: Record<string, T> = {}
  for (const key of keys) {
    if (!VERSION_KEY.test(key) || Number(key) > version) return null
    const item = read(value[key])
    if (item === null) return null
    out[key] = item
  }
  return out
}

/** The fields one by one, then every rule that ties them together: a project that breaks one is damaged. */
function readStored(value: unknown): StoredMakerProject | null {
  if (!isPlainObject(value)) return null
  const project = readProject(value['project'])
  if (project === null) return null
  const slug = value['slug']
  if (typeof slug !== 'string' || slug.length > 64) return null
  const draftPromptKey = value['draftPromptKey']
  if (!isTextOrNull(draftPromptKey)) return null
  const payload = readPayload(value['payload'])
  if (payload === undefined) return null
  const versionPayloads = readByVersion(value['versionPayloads'], project.version, (item) => readPayload(item) ?? null)
  const versionFiles = readByVersion(value['versionFiles'], project.version, (item) => {
    const specs = readSpecs(item, 2)
    return specs !== null && specs.length > 0 && uniqueFolded(specs.map((f) => f.name)) ? specs : null
  })
  if (versionPayloads === null || versionFiles === null) return null
  if (!same(Object.keys(versionPayloads).sort(), Object.keys(versionFiles).sort())) return null
  const artifactVersion = value['artifactVersion']
  const installedVersion = value['installedVersion']
  if (artifactVersion !== null && !isVersion(artifactVersion)) return null
  if (installedVersion !== null && !isVersion(installedVersion)) return null
  const installedSimsFolder = value['installedSimsFolder']
  if (installedSimsFolder !== null && (!isText(installedSimsFolder) || installedSimsFolder === '')) return null
  const installedFiles = value['installedFiles']
  if (!Array.isArray(installedFiles) || installedFiles.length > INSTALLED_FILES_AT_MOST) return null
  if (!installedFiles.every(isInstalledRel)) return null
  const installedFileSpecs = readSpecs(value['installedFileSpecs'], INSTALLED_FILES_AT_MOST)
  if (installedFileSpecs === null) return null
  let simDataWarnings: string[] | undefined
  if (value['simDataWarnings'] !== undefined) {
    if (!Array.isArray(value['simDataWarnings']) || value['simDataWarnings'].length > 128) return null
    const parsedWarnings: string[] = []
    for (const item of value['simDataWarnings'] as unknown[]) {
      if (typeof item !== 'string' || item.length === 0 || item.length > 1_000) return null
      parsedWarnings.push(item)
    }
    if (parsedWarnings.length > 0) simDataWarnings = parsedWarnings
  }

  // Each list names a file once, in any letter case.
  if (!uniqueFolded(project.files.map((f) => f.name))) return null
  if (!uniqueFolded(installedFiles) || !uniqueFolded(installedFileSpecs.map((f) => f.name))) return null
  if (project.hasScript !== project.files.some((f) => f.kind === 'ts4script')) return null

  if (payload === null) {
    // A draft: nothing built, nothing installed, and the key a retry of the same request finds it by.
    if (typeof draftPromptKey !== 'string' || draftPromptKey.trim() === '') return null
    if (draftPromptKey !== draftPromptKeyOf(project.prompt)) return null
    if (project.version !== 0 || artifactVersion !== null || project.files.length !== 0) return null
    if (Object.keys(versionPayloads).length !== 0 || installedVersion !== null) return null
    if (project.lastEntryId !== null || project.installedGroupId !== null) return null
    if (project.status !== 'draft' && project.status !== 'failed') return null
  } else {
    const current = String(project.version)
    if (project.version < 1 || artifactVersion !== project.version || project.files.length < 1) return null
    if (slug !== payload.slug || project.kind !== payload.kind) return null
    if (!isWholeHistory(versionPayloads, project.version) || !isWholeHistory(versionFiles, project.version)) return null
    if (!same(versionPayloads[current], payload) || !same(versionFiles[current], project.files)) return null
  }

  if (installedVersion !== null) {
    if (installedVersion > project.version || versionPayloads[String(installedVersion)] === undefined) return null
    if (installedSimsFolder === null || project.installedFolder === null) return null
    if (project.installedGroupId !== `maker:${project.id}` || project.lastEntryId === null) return null
    if (installedFiles.length < 1 || installedFileSpecs.length !== installedFiles.length) return null
    if (!sameFiles(installedFileSpecs, versionFiles[String(installedVersion)]!)) return null
    const folder = project.installedFolder
    if (!installedFiles.every((rel, i) => rel === `${folder}/${installedFileSpecs[i]!.name}`)) return null
  } else if (
    installedFiles.length !== 0 ||
    installedFileSpecs.length !== 0 ||
    installedSimsFolder !== null ||
    project.installedFolder !== null
  ) {
    return null
  }

  return {
    project,
    slug,
    draftPromptKey,
    payload,
    versionPayloads,
    versionFiles,
    artifactVersion,
    installedVersion,
    installedSimsFolder,
    installedFiles: [...installedFiles],
    installedFileSpecs,
    ...(simDataWarnings === undefined ? {} : { simDataWarnings })
  }
}

function parseProjects(text: string): StoredMakerProject[] | null {
  let parsed: unknown
  try {
    parsed = JSON.parse(text)
  } catch {
    return null
  }
  if (!isPlainObject(parsed) || parsed['version'] !== FILE_VERSION || !Array.isArray(parsed['projects'])) return null
  const out: StoredMakerProject[] = []
  const ids = new Set<string>()
  for (const item of parsed['projects'] as unknown[]) {
    const stored = readStored(item)
    if (stored === null || ids.has(stored.project.id)) return null
    ids.add(stored.project.id)
    out.push(stored)
  }
  return out
}

// -- Reading one file through one handle, anchored in app data

/**
 * The bytes of the plain file at `rel` below the real stateDir, read through one read-only handle, or null.
 * Every folder on the way and the file itself is checked with lstat: a link anywhere (a junction on Windows),
 * a second name for the file (a hard link), another kind of entry, a file over the limit, a file system with no
 * file numbers, or a handle that is not the file lstat saw are all null, before a byte is read. A missing
 * stateDir or file throws ENOENT, so the caller can tell "nothing saved yet" from "cannot be trusted".
 */
async function readExactAnchored(stateDir: string, rel: readonly string[], limit: number): Promise<Uint8Array | null> {
  if (rel.length === 0 || rel.some((part) => part === '' || part === '.' || part === '..' || /[\\/]/.test(part))) return null
  const realStateDir = await realpath(stateDir)
  for (let i = 0; i < rel.length - 1; i += 1) {
    const dir = await lstat(join(realStateDir, ...rel.slice(0, i + 1)))
    if (dir.isSymbolicLink() || !dir.isDirectory()) return null
  }
  const leaf = join(realStateDir, ...rel)
  const seen = await lstat(leaf, { bigint: true })
  if (seen.isSymbolicLink() || !seen.isFile() || seen.nlink !== 1n || seen.ino === 0n || seen.size > BigInt(limit)) return null
  if ((await realpath(leaf)) !== leaf) return null
  const handle = await openForRead(leaf)
  try {
    const { size, identity } = handle
    if (!Number.isSafeInteger(size) || size < 0 || size > limit) return null
    if (identity === undefined || identity.isFile !== true || identity.ino === 0n) return null
    if (identity.dev !== seen.dev || identity.ino !== seen.ino) return null
    const bytes = new Uint8Array(size + 1)
    const count = await handle.read(bytes, 0, size + 1)
    return count === size ? bytes.subarray(0, size) : null
  } finally {
    await handle.close()
  }
}

function sha256Hex(bytes: Uint8Array): string {
  return createHash('sha256').update(bytes).digest('hex')
}

// -- One task at a time for each store

const queues = new Map<string, Promise<void>>()

function lineKey(dir: string): string {
  return resolve(dir).replace(/[\\/]+$/, '').toLowerCase()
}

function oneAtATime<T>(key: string, task: () => Promise<T>): Promise<T> {
  const before = queues.get(key) ?? Promise.resolve()
  const result = before.then(task)
  const after = result.then(
    () => undefined,
    () => undefined
  )
  queues.set(key, after)
  void after.then(() => {
    if (queues.get(key) === after) queues.delete(key)
  })
  return result
}

/**
 * Runs build, fix and install of one project one after another, so a fix never races the install of the version
 * before it and two builds of one draft never both pay. Separate from the store's own line, which it calls into.
 */
export function withProjectLock<T>(stateDir: string, projectId: string, task: () => Promise<T>): Promise<T> {
  return oneAtATime(`${lineKey(stateDir)}\0project\0${projectId}`, task)
}

function artifactDir(stateDir: string, projectId: string, version: number): string {
  return join(stateDir, ARTIFACTS_DIR, projectId, `v${version}`)
}

/** Writes one version's packed files into app data, replacing a half-written earlier try of the same version. */
export async function writeProjectArtifacts(
  gate: Gate,
  stateDir: string,
  projectId: string,
  version: number,
  artifacts: readonly MakerArtifact[]
): Promise<{ ok: true } | { ok: false; detail: string }> {
  if (!MAKER_PROJECT_ID.test(projectId) || !isVersion(version)) return { ok: false, detail: 'bad project or version' }
  if (artifacts.length === 0 || artifacts.length > 2) return { ok: false, detail: 'no files to save' }
  const names = new Set<string>()
  for (const artifact of artifacts) {
    if (!isArtifactName(artifact.name) || !(artifact.bytes instanceof Uint8Array)) return { ok: false, detail: 'bad file name' }
    if (names.has(artifact.name.toLowerCase())) return { ok: false, detail: 'two files share a name' }
    names.add(artifact.name.toLowerCase())
  }
  const dir = artifactDir(stateDir, projectId, version)
  try {
    const result = await gate.run({
      reason: 'state',
      folderPath: null,
      ops: [
        { op: 'mkdir', path: dir },
        ...artifacts.map((artifact) => ({
          op: 'write' as const,
          path: join(dir, artifact.name),
          data: artifact.bytes,
          mode: 'replace' as const
        }))
      ]
    })
    return result.status === 'done' ? { ok: true } : { ok: false, detail: 'the built files could not be saved' }
  } catch {
    return { ok: false, detail: 'the built files could not be saved' }
  }
}

/** Reads one version's packed files back, each exactly the size and SHA-256 the project recorded. */
export async function readProjectArtifacts(
  stateDir: string,
  projectId: string,
  version: number,
  expected: readonly MakerModFileSpec[]
): Promise<ArtifactsRead> {
  if (!MAKER_PROJECT_ID.test(projectId) || !isVersion(version)) return { ok: false, detail: 'bad project or version' }
  if (expected.length === 0) return { ok: false, detail: 'the project has no built files' }
  const files: { name: string; kind: MakerFileKind; bytes: number; sha256: string; data: Uint8Array }[] = []
  for (const spec of expected) {
    if (readFileSpec(spec) === null) return { ok: false, detail: 'bad file record' }
    let data: Uint8Array | null
    try {
      data = await readExactAnchored(stateDir, [ARTIFACTS_DIR, projectId, `v${version}`, spec.name], ARTIFACT_BYTES_AT_MOST)
    } catch {
      data = null
    }
    if (data === null) return { ok: false, detail: `${spec.name} could not be read` }
    if (data.byteLength !== spec.bytes || sha256Hex(data) !== spec.sha256) {
      return { ok: false, detail: `${spec.name} is not the file that was built` }
    }
    files.push({ name: spec.name, kind: spec.kind, bytes: spec.bytes, sha256: spec.sha256, data })
  }
  return { ok: true, files }
}

export function createMakerStore(deps: MakerStoreDeps): MakerStore {
  const stateDir = deps.paths.stateDir
  const projectsFile = join(stateDir, PROJECTS_FILE)
  const line = lineKey(stateDir)

  async function load(): Promise<StoreRead> {
    try {
      let bytes: Uint8Array | null
      try {
        bytes = await readExactAnchored(stateDir, [PROJECTS_FILE], PROJECTS_BYTES_AT_MOST)
      } catch (err) {
        if ((err as NodeJS.ErrnoException | null)?.code === 'ENOENT') return { ok: true, projects: [] }
        return { ok: false, damaged: true }
      }
      if (bytes === null) return { ok: false, damaged: true }
      const projects = parseProjects(new TextDecoder('utf-8', { fatal: true }).decode(bytes))
      return projects === null ? { ok: false, damaged: true } : { ok: true, projects }
    } catch {
      return { ok: false, damaged: true }
    }
  }

  async function save(projects: readonly StoredMakerProject[]): Promise<boolean> {
    try {
      const data = `${JSON.stringify({ version: FILE_VERSION, projects }, null, 2)}\n`
      if (Buffer.byteLength(data, 'utf8') > PROJECTS_BYTES_AT_MOST) return false
      const result = await deps.gate.run({
        reason: 'state',
        folderPath: null,
        ops: [
          { op: 'mkdir', path: stateDir },
          { op: 'write', path: projectsFile, data, mode: 'replace' }
        ]
      })
      return result.status === 'done'
    } catch {
      return false
    }
  }

  return {
    list: () => oneAtATime(line, load),

    get: (projectId) =>
      oneAtATime(line, async () => {
        const read = await load()
        if (!read.ok) return { ok: false as const }
        return { ok: true as const, stored: read.projects.find((one) => one.project.id === projectId) ?? null }
      }),

    update: (projectId, change) =>
      oneAtATime(line, async (): Promise<StoreChange> => {
        if (!MAKER_PROJECT_ID.test(projectId)) return { ok: false, why: 'invalid' }
        const read = await load()
        if (!read.ok) return { ok: false, why: 'damaged' }
        const at = read.projects.findIndex((one) => one.project.id === projectId)
        const current = at === -1 ? null : read.projects[at]!
        const next = change(current === null ? null : structuredClone(current))
        if (next === null) return { ok: false, why: 'rejected' }
        // What goes in is read back the way the file is, so the store can never write a file it would call damaged.
        const checked = readStored(JSON.parse(JSON.stringify(next)))
        if (checked === null || checked.project.id !== projectId) return { ok: false, why: 'invalid' }
        const projects = [...read.projects]
        if (at === -1) projects.push(checked)
        else projects[at] = checked
        if (!(await save(projects))) return { ok: false, why: 'write-failed' }
        return { ok: true, stored: checked }
      }),

    writeArtifacts: (projectId, version, artifacts) =>
      oneAtATime(line, () => writeProjectArtifacts(deps.gate, stateDir, projectId, version, artifacts)),

    readArtifacts: (projectId, version, expected) =>
      oneAtATime(line, () => readProjectArtifacts(stateDir, projectId, version, expected))
  }
}

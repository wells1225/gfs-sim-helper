// Theme Packs she has built, and the packed files of each built version, in app data under stateDir (plan §3, TP-5):
// `themepacks.json` holds every pack's manifest and install record, `themepack-artifacts/<packId>/v<version>/` holds
// the one .package and at most one .ts4script of each version, and `themepack-artifacts/<packId>/draft/plan.json` holds
// the paid plan of a pack whose objects are not made yet. Every write goes through the gate as 'state'. A packs file
// that cannot be trusted is never written over: the store answers damaged and every change refuses.
import { createHash } from 'node:crypto'
import { lstat, realpath } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import type { MakerFileKind, MakerModFileSpec } from '../../shared/model.ts'
import {
  THEMEPACK_CAPS,
  THEMEPACK_CLASS_PATTERN,
  THEMEPACK_ID_PATTERN,
  THEMEPACK_STRINGS_OWNER,
  type ThemePackTuningType
} from '../../shared/themepack.ts'
import { openForRead } from '../fs-read.ts'
import type { AppPaths, Gate } from '../ports.ts'
import { oneAtATime } from '../safety/lock.ts'
import { isSafeId } from '../safety/where.ts'
import { isPrintableAsciiText, objectStringKeyNames } from './objects/seeds.ts'
import { THEMEPACK_TUNING_XML_CAP } from './tuning/compile.ts'
import { isThemePackTuningName, isThemePackTuningType } from './tuning/ids.ts'
import { THEMEPACK_TEMPLATE_INFO, type ThemePackObjectSpec } from './planner/types.ts'

// ── The pack manifest (plan §3)

export interface ThemePackManifest {
  format: 1
  packId: string
  title: string
  objects: { id: string; template: string; category: 'decor' | 'seating'; isLamp: boolean; swatches: number; tuningId?: string }[]
  tunings: { id: string; tuningType: ThemePackTuningType; tuningClass: string; name: string }[]
  strings: { key: string; text: string }[]
  script?: { file: string }
}

export type ThemePackFileSpec = MakerModFileSpec

export interface ThemePackManifestIssue {
  /** 'manifest', 'objects[i]', 'tunings[i]', 'strings[i]' or 'script'. */
  at: string
  detail: string
}

const TITLE_CHARS_AT_MOST = 100
const STRINGS_AT_MOST = 512
const STRING_KEY_CHARS_AT_MOST = 128
const STRING_TEXT_CHARS_AT_MOST = 4000
const TEMPLATE_PATTERN = /^[a-z0-9][a-z0-9-]{0,63}$/
const SCRIPT_FILE_PATTERN = /^[A-Za-z0-9][A-Za-z0-9_-]{0,100}\.ts4script$/
const CONTROL = /[\u0000-\u001f\u007f-\u009f\u2028\u2029]/

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

const hasOnly = (value: Record<string, unknown>, keys: readonly string[]): boolean => Object.keys(value).every((key) => keys.includes(key))

const isPartId = (value: unknown): value is string =>
  typeof value === 'string' && THEMEPACK_ID_PATTERN.test(value) && value !== THEMEPACK_STRINGS_OWNER

/**
 * Every rule a manifest keeps (plan §3), for the build and the store alike, so the store never calls damaged a
 * manifest the build accepted. Returns every problem it finds, or a fresh copy holding only the known fields.
 */
export function checkThemePackManifest(value: unknown): { ok: true; manifest: ThemePackManifest } | { ok: false; issues: ThemePackManifestIssue[] } {
  const issues: ThemePackManifestIssue[] = []
  const fail = (at: string, detail: string): void => {
    issues.push({ at, detail })
  }
  if (!isPlainObject(value)) return { ok: false, issues: [{ at: 'manifest', detail: 'is not a manifest' }] }
  if (!hasOnly(value, ['format', 'packId', 'title', 'objects', 'tunings', 'strings', 'script'])) fail('manifest', 'has a field the manifest does not know')
  if (value['format'] !== 1) fail('manifest', 'format is not 1')
  const packId = value['packId']
  if (typeof packId !== 'string' || !THEMEPACK_ID_PATTERN.test(packId)) fail('manifest', 'packId is not a lowercase slug')
  const title = value['title']
  if (typeof title !== 'string' || title.trim() === '' || title.length > TITLE_CHARS_AT_MOST || CONTROL.test(title)) {
    fail('manifest', `title must be 1..${TITLE_CHARS_AT_MOST} characters with no control characters`)
  }
  const rawObjects = value['objects']
  const rawTunings = value['tunings']
  const rawStrings = value['strings']
  if (!Array.isArray(rawObjects) || !Array.isArray(rawTunings) || !Array.isArray(rawStrings)) {
    fail('manifest', 'objects, tunings and strings must be lists')
    return { ok: false, issues }
  }
  if (rawObjects.length === 0 && rawTunings.length === 0) fail('manifest', 'a pack needs at least one object or tuning')
  if (rawObjects.length > THEMEPACK_CAPS.maxObjects) {
    fail('manifest', `a pack holds at most ${THEMEPACK_CAPS.maxObjects} objects`)
    return { ok: false, issues }
  }
  if (rawTunings.length > THEMEPACK_TUNING_XML_CAP) {
    fail('manifest', `a pack holds at most ${THEMEPACK_TUNING_XML_CAP} tunings`)
    return { ok: false, issues }
  }
  if (rawStrings.length > STRINGS_AT_MOST) {
    fail('manifest', `a pack holds at most ${STRINGS_AT_MOST} strings`)
    return { ok: false, issues }
  }

  const ids = new Set<string>()
  const claim = (at: string, id: unknown): void => {
    if (!isPartId(id)) return fail(at, `id is not a lowercase slug, or is the reserved "${THEMEPACK_STRINGS_OWNER}"`)
    if (ids.has(id)) return fail(at, `id "${id}" is used by another object or tuning`)
    ids.add(id)
  }

  const tunings: ThemePackManifest['tunings'] = []
  const objectTunings = new Set<string>()
  rawTunings.forEach((raw: unknown, i) => {
    const at = `tunings[${i}]`
    if (!isPlainObject(raw) || !hasOnly(raw, ['id', 'tuningType', 'tuningClass', 'name'])) return fail(at, 'is not a tuning entry')
    const { id, tuningType, tuningClass, name } = raw
    const before = issues.length
    claim(at, id)
    if (!isThemePackTuningType(tuningType)) fail(at, 'tuningType is not an admitted Theme Pack tuning type')
    if (typeof tuningClass !== 'string' || !THEMEPACK_CLASS_PATTERN.test(tuningClass)) fail(at, 'tuningClass is not a class name')
    if (!isThemePackTuningName(name)) fail(at, 'name is not a printable ASCII tuning name')
    if (issues.length > before) return
    tunings.push({ id: id as string, tuningType: tuningType as ThemePackTuningType, tuningClass: tuningClass as string, name: name as string })
    if (tuningType === 'object') objectTunings.add(id as string)
  })

  const objects: ThemePackManifest['objects'] = []
  rawObjects.forEach((raw: unknown, i) => {
    const at = `objects[${i}]`
    if (!isPlainObject(raw) || !hasOnly(raw, ['id', 'template', 'category', 'isLamp', 'swatches', 'tuningId'])) return fail(at, 'is not an object entry')
    const { id, template, category, isLamp, swatches, tuningId } = raw
    const before = issues.length
    claim(at, id)
    if (typeof template !== 'string' || !TEMPLATE_PATTERN.test(template)) fail(at, 'template is not a template name')
    if (category !== 'decor' && category !== 'seating') fail(at, 'category must be decor or seating')
    if (typeof isLamp !== 'boolean') fail(at, 'isLamp must be true or false')
    if (typeof swatches !== 'number' || !Number.isSafeInteger(swatches) || swatches < 1 || swatches > THEMEPACK_CAPS.maxSwatchesPerObject) {
      fail(at, `swatches must be 1..${THEMEPACK_CAPS.maxSwatchesPerObject}`)
    }
    if (tuningId !== undefined && (typeof tuningId !== 'string' || !objectTunings.has(tuningId))) {
      fail(at, 'tuningId does not name an object tuning of this pack')
    }
    if (issues.length > before) return
    objects.push({
      id: id as string,
      template: template as string,
      category: category as 'decor' | 'seating',
      isLamp: isLamp as boolean,
      swatches: swatches as number,
      ...(tuningId !== undefined ? { tuningId: tuningId as string } : {})
    })
  })

  // String keys hash lowercased (fnv32), so keys are unique in any letter case, and none is an object's catalog key.
  const keys = new Set<string>()
  for (const object of objects) {
    const names = objectStringKeyNames(object.id)
    keys.add(names.title.toLowerCase())
    keys.add(names.description.toLowerCase())
  }
  const strings: ThemePackManifest['strings'] = []
  rawStrings.forEach((raw: unknown, i) => {
    const at = `strings[${i}]`
    if (!isPlainObject(raw) || !hasOnly(raw, ['key', 'text'])) return fail(at, 'is not a string entry')
    const { key, text } = raw
    if (!isPrintableAsciiText(key) || key.length > STRING_KEY_CHARS_AT_MOST) return fail(at, `key must be 1..${STRING_KEY_CHARS_AT_MOST} printable ASCII characters`)
    if (typeof text !== 'string' || text.length > STRING_TEXT_CHARS_AT_MOST) return fail(at, `text must be at most ${STRING_TEXT_CHARS_AT_MOST} characters`)
    if (keys.has(key.toLowerCase())) return fail(at, `key "${key}" is used by another string or an object's catalog text`)
    keys.add(key.toLowerCase())
    strings.push({ key, text })
  })

  let script: ThemePackManifest['script']
  if (value['script'] !== undefined) {
    const raw = value['script']
    if (!isPlainObject(raw) || !hasOnly(raw, ['file']) || typeof raw['file'] !== 'string' || !SCRIPT_FILE_PATTERN.test(raw['file'])) {
      fail('script', 'script.file must be one .ts4script file name')
    } else {
      script = { file: raw['file'] }
    }
  }

  if (issues.length > 0) return { ok: false, issues }
  return {
    ok: true,
    manifest: { format: 1, packId: packId as string, title: title as string, objects, tunings, strings, ...(script !== undefined ? { script } : {}) }
  }
}

// ── The stored record

/** Where one built version of a pack went in Mods, as the store last recorded it. The disk always has the last word. */
export interface ThemePackInstalled {
  /** The real path of the Sims folder it went into. */
  simsFolder: string
  /** The one folder inside Mods. */
  folder: string
  version: number
  files: ThemePackFileSpec[]
  entryId: string
}

/** The saved draft plan's file, as the store recorded it when it wrote it. */
export interface ThemePackDraftRecord {
  bytes: number
  sha256: string
}

export interface StoredThemePack {
  manifest: ThemePackManifest
  createdAt: string
  updatedAt: string
  /** The newest built version; 0 before the first build. */
  version: number
  /** Every built version's files, keyed '1' to String(version). */
  versionFiles: Record<string, ThemePackFileSpec[]>
  installed: ThemePackInstalled | null
  /** The paid plan kept for a pack whose objects are not made yet; null when there is none. Missing in older files. */
  draft: ThemePackDraftRecord | null
}

/**
 * Everything a paid plan produced that the manifest does not hold: the tuning XML, what Studio 3D needs to make each
 * object, and the optional script. Kept so a pack with objects is built later without paying Claude again.
 */
export interface ThemePackDraftPayload {
  format: 1
  packId: string
  tunings: { id: string; xml: string }[]
  objectSpecs: ThemePackObjectSpec[]
  script?: { path: string; file: string; source: string }
  spentCents: number
}

export type ThemePackDraftRead =
  | { ok: true; manifest: ThemePackManifest; draft: ThemePackDraftPayload }
  | { ok: false; why: 'missing' | 'tampered' | 'damaged' }

export type ThemePackStoreRead = { ok: true; packs: StoredThemePack[] } | { ok: false; damaged: true }

export type ThemePackStoreChange =
  | { ok: true; stored: StoredThemePack }
  | { ok: false; why: 'damaged' | 'write-failed' | 'invalid' | 'rejected' }

export interface ThemePackArtifact {
  name: string
  bytes: Uint8Array
}

export type ThemePackArtifactsRead =
  | { ok: true; files: { name: string; kind: MakerFileKind; bytes: number; sha256: string; data: Uint8Array }[] }
  | { ok: false; detail: string }

export interface ThemePackStoreDeps {
  gate: Gate
  paths: Pick<AppPaths, 'stateDir'>
  clock?: { now(): Date }
}

export interface ThemePackStore {
  list(): Promise<ThemePackStoreRead>
  get(packId: string): Promise<{ ok: true; stored: StoredThemePack | null } | { ok: false; damaged: true }>
  /** Reads, changes and writes one pack while no other store task runs. `change` returning null writes nothing. */
  update(packId: string, change: (current: StoredThemePack | null) => StoredThemePack | null): Promise<ThemePackStoreChange>
  /** Writes one version's files: exactly one .package and at most one .ts4script. Answers their exact specs. */
  writeArtifacts(
    packId: string,
    version: number,
    artifacts: readonly ThemePackArtifact[]
  ): Promise<{ ok: true; files: ThemePackFileSpec[] } | { ok: false; detail: string }>
  /** Reads one version's files back, each exactly the size and SHA-256 recorded. */
  readArtifacts(packId: string, version: number, expected: readonly ThemePackFileSpec[]): Promise<ThemePackArtifactsRead>
  /**
   * Saves a new build: its files as the next version, then the manifest and the files in the record, as one task.
   * The manifest's packId must be the pack's; a pack that is not there yet is created.
   */
  saveBuild(manifest: ThemePackManifest, artifacts: readonly ThemePackArtifact[]): Promise<ThemePackStoreChange>
  /**
   * Saves the paid plan of a pack that was never built: the draft file first, read back, then the manifest and the
   * file's size and SHA-256 in the record, as one task. A pack that is already built refuses.
   */
  saveDraft(manifest: ThemePackManifest, draft: ThemePackDraftPayload): Promise<ThemePackStoreChange>
  /** The saved draft plan with its manifest, only when the file is exactly the one recorded and still fits it. */
  readDraft(packId: string): Promise<ThemePackDraftRead>
  /** Removes the record and every built file. Callers check first that nothing of it is in her game. */
  remove(packId: string): Promise<boolean>
}

const FILE_VERSION = 1
const PACKS_FILE = 'themepacks.json'
const ARTIFACTS_DIR = 'themepack-artifacts'
const PACKS_BYTES_AT_MOST = 8 * 1024 * 1024
const PACKS_AT_MOST = 500
const VERSIONS_AT_MOST = 64
const VERSION_KEY = /^[1-9][0-9]{0,5}$/
const ARTIFACT_NAME = /^[A-Za-z0-9][A-Za-z0-9_-]{0,100}\.(?:ts4script|package)$/
const SHA256 = /^[0-9a-f]{64}$/
const DRAFT_DIR = 'draft'
const DRAFT_FILE = 'plan.json'
const DRAFT_BYTES_AT_MOST = 8 * 1024 * 1024
const DRAFT_XML_CHARS_AT_MOST = 1024 * 1024
const DRAFT_SCRIPT_CHARS_AT_MOST = 256 * 1024
const DRAFT_SCRIPT_PATH_CHARS_AT_MOST = 128
const DRAFT_SPEC_TEXT_CHARS_AT_MOST = 4000
const DRAFT_CENTS_AT_MOST = 1_000_000

const isCount = (value: unknown): value is number => typeof value === 'number' && Number.isSafeInteger(value) && value >= 0
const isVersion = (value: unknown): value is number => isCount(value) && value >= 1 && value <= 999_999
const isIsoTime = (value: unknown): value is string => typeof value === 'string' && value.length <= 40 && Number.isFinite(Date.parse(value))
const kindOf = (name: string): MakerFileKind => (name.endsWith('.ts4script') ? 'ts4script' : 'package')
const fold = (text: string): string => text.toLowerCase()

export function isThemePackArtifactName(name: unknown): name is string {
  return typeof name === 'string' && ARTIFACT_NAME.test(name)
}

function readFileSpec(value: unknown): ThemePackFileSpec | null {
  if (!isPlainObject(value) || !hasOnly(value, ['name', 'kind', 'bytes', 'sha256'])) return null
  const { name, kind, bytes, sha256 } = value
  if (!isThemePackArtifactName(name) || kind !== kindOf(name)) return null
  if (!isCount(bytes) || bytes < 1 || bytes > THEMEPACK_CAPS.maxPackageBytes) return null
  if (typeof sha256 !== 'string' || !SHA256.test(sha256)) return null
  return { name, kind: kindOf(name), bytes, sha256 }
}

/** One version's files: exactly one .package and at most one .ts4script, by distinct names. */
function readVersionFiles(value: unknown): ThemePackFileSpec[] | null {
  if (!Array.isArray(value) || value.length < 1 || value.length > 2) return null
  const specs: ThemePackFileSpec[] = []
  for (const item of value as unknown[]) {
    const spec = readFileSpec(item)
    if (spec === null) return null
    specs.push(spec)
  }
  if (specs.filter((f) => f.kind === 'package').length !== 1) return null
  if (new Set(specs.map((f) => fold(f.name))).size !== specs.length) return null
  return specs
}

const sameFiles = (a: readonly ThemePackFileSpec[], b: readonly ThemePackFileSpec[]): boolean => {
  const keys = (files: readonly ThemePackFileSpec[]): string => JSON.stringify(files.map((f) => [fold(f.name), f.kind, f.bytes, f.sha256]).sort())
  return a.length === b.length && keys(a) === keys(b)
}

function readInstalled(value: unknown, versionFiles: Record<string, ThemePackFileSpec[]>): ThemePackInstalled | null | undefined {
  if (value === null) return null
  if (!isPlainObject(value) || !hasOnly(value, ['simsFolder', 'folder', 'version', 'files', 'entryId'])) return undefined
  const { simsFolder, folder, version, files, entryId } = value
  if (typeof simsFolder !== 'string' || simsFolder === '' || simsFolder.length > 1000 || simsFolder.includes('\0')) return undefined
  if (typeof folder !== 'string' || folder === '' || folder.length > 200 || /[\\/:\0]/.test(folder) || folder === '.' || folder === '..') return undefined
  if (!isVersion(version) || typeof entryId !== 'string' || !isSafeId(entryId)) return undefined
  const specs = readVersionFiles(files)
  const built = versionFiles[String(version)]
  if (specs === null || built === undefined || !sameFiles(specs, built)) return undefined
  return { simsFolder, folder, version, files: specs, entryId }
}

function readDraftRecord(value: unknown): ThemePackDraftRecord | null | undefined {
  // Packs saved before drafts were kept have no draft field at all.
  if (value === undefined || value === null) return null
  if (!isPlainObject(value) || !hasOnly(value, ['bytes', 'sha256'])) return undefined
  const { bytes, sha256 } = value
  if (!isCount(bytes) || bytes < 1 || bytes > DRAFT_BYTES_AT_MOST) return undefined
  if (typeof sha256 !== 'string' || !SHA256.test(sha256)) return undefined
  return { bytes, sha256 }
}

/** The fields one by one, then every rule that ties them together: a record that breaks one is damaged. */
function readStored(value: unknown): StoredThemePack | null {
  if (!isPlainObject(value) || !hasOnly(value, ['manifest', 'createdAt', 'updatedAt', 'version', 'versionFiles', 'installed', 'draft'])) return null
  const checked = checkThemePackManifest(value['manifest'])
  if (!checked.ok) return null
  const { createdAt, updatedAt, version } = value
  if (!isIsoTime(createdAt) || !isIsoTime(updatedAt) || !isCount(version) || version > 999_999) return null
  const rawFiles = value['versionFiles']
  if (!isPlainObject(rawFiles)) return null
  const keys = Object.keys(rawFiles)
  if (keys.length !== Math.min(version, VERSIONS_AT_MOST) || keys.length > VERSIONS_AT_MOST) return null
  const versionFiles: Record<string, ThemePackFileSpec[]> = {}
  for (const key of keys) {
    if (!VERSION_KEY.test(key) || Number(key) > version || Number(key) <= version - VERSIONS_AT_MOST) return null
    const specs = readVersionFiles(rawFiles[key])
    if (specs === null) return null
    // The script file is the manifest's, so a pack with no script in its newest manifest can still list older ones.
    versionFiles[key] = specs
  }
  if (version > 0) {
    const newest = versionFiles[String(version)]!
    const script = newest.find((f) => f.kind === 'ts4script')
    if ((script === undefined) !== (checked.manifest.script === undefined)) return null
    if (script !== undefined && script.name !== checked.manifest.script!.file) return null
  }
  const installed = readInstalled(value['installed'], versionFiles)
  if (installed === undefined) return null
  const draft = readDraftRecord(value['draft'])
  if (draft === undefined) return null
  return { manifest: checked.manifest, createdAt, updatedAt, version, versionFiles, installed, draft }
}

const isBoundedText = (value: unknown, most: number): value is string => typeof value === 'string' && value.length <= most

function readObjectSpec(value: unknown, object: ThemePackManifest['objects'][number]): ThemePackObjectSpec | null {
  const keys = ['id', 'template', 'category', 'isLamp', 'swatches', 'tuningId', 'title', 'description', 'price', 'prompt']
  if (!isPlainObject(value) || !hasOnly(value, keys)) return null
  const { id, template, category, isLamp, swatches, tuningId, title, description, price, prompt } = value
  if (id !== object.id || template !== object.template || category !== object.category || isLamp !== object.isLamp) return null
  if (swatches !== object.swatches || tuningId !== object.tuningId) return null
  // The template is one the planner offers, and its category and lamp flag are the ones that template has.
  const info = Object.hasOwn(THEMEPACK_TEMPLATE_INFO, template) ? THEMEPACK_TEMPLATE_INFO[template as keyof typeof THEMEPACK_TEMPLATE_INFO] : undefined
  if (info === undefined || info.category !== category || info.isLamp !== isLamp) return null
  if (!isBoundedText(title, DRAFT_SPEC_TEXT_CHARS_AT_MOST) || !isBoundedText(description, DRAFT_SPEC_TEXT_CHARS_AT_MOST)) return null
  if (!isBoundedText(prompt, DRAFT_SPEC_TEXT_CHARS_AT_MOST)) return null
  if (!isCount(price)) return null
  return {
    id: object.id,
    template: template as ThemePackObjectSpec['template'],
    category: object.category,
    isLamp: object.isLamp,
    swatches: object.swatches,
    ...(object.tuningId !== undefined ? { tuningId: object.tuningId } : {}),
    title,
    description,
    price,
    prompt
  }
}

/**
 * One check for a draft plan, when it is saved and when it is read back: its own fields, then that it fits the
 * manifest it was saved with (one XML per tuning, one spec per object, in order, and the script the manifest names).
 */
function checkDraft(value: unknown, manifest: ThemePackManifest): ThemePackDraftPayload | null {
  if (!isPlainObject(value) || !hasOnly(value, ['format', 'packId', 'tunings', 'objectSpecs', 'script', 'spentCents'])) return null
  if (value['format'] !== 1 || value['packId'] !== manifest.packId) return null
  const spentCents = value['spentCents']
  if (!isCount(spentCents) || spentCents > DRAFT_CENTS_AT_MOST) return null
  const rawTunings = value['tunings']
  const rawSpecs = value['objectSpecs']
  if (!Array.isArray(rawTunings) || rawTunings.length !== manifest.tunings.length) return null
  if (!Array.isArray(rawSpecs) || rawSpecs.length !== manifest.objects.length) return null
  const tunings: ThemePackDraftPayload['tunings'] = []
  for (const [i, raw] of (rawTunings as unknown[]).entries()) {
    if (!isPlainObject(raw) || !hasOnly(raw, ['id', 'xml'])) return null
    const { id, xml } = raw
    if (id !== manifest.tunings[i]!.id || !isBoundedText(xml, DRAFT_XML_CHARS_AT_MOST) || xml === '') return null
    tunings.push({ id, xml })
  }
  const objectSpecs: ThemePackObjectSpec[] = []
  for (const [i, raw] of (rawSpecs as unknown[]).entries()) {
    const spec = readObjectSpec(raw, manifest.objects[i]!)
    if (spec === null) return null
    objectSpecs.push(spec)
  }
  const rawScript = value['script']
  if ((rawScript === undefined) !== (manifest.script === undefined)) return null
  let script: ThemePackDraftPayload['script']
  if (rawScript !== undefined) {
    if (!isPlainObject(rawScript) || !hasOnly(rawScript, ['path', 'file', 'source'])) return null
    const { path, file, source } = rawScript
    if (file !== manifest.script!.file) return null
    if (!isBoundedText(path, DRAFT_SCRIPT_PATH_CHARS_AT_MOST) || path === '' || CONTROL.test(path)) return null
    if (!isBoundedText(source, DRAFT_SCRIPT_CHARS_AT_MOST)) return null
    script = { path, file, source }
  }
  return { format: 1, packId: manifest.packId, tunings, objectSpecs, ...(script !== undefined ? { script } : {}), spentCents }
}

function parsePacks(text: string): StoredThemePack[] | null {
  let parsed: unknown
  try {
    parsed = JSON.parse(text)
  } catch {
    return null
  }
  if (!isPlainObject(parsed) || parsed['version'] !== FILE_VERSION || !Array.isArray(parsed['packs'])) return null
  if (parsed['packs'].length > PACKS_AT_MOST) return null
  const out: StoredThemePack[] = []
  const ids = new Set<string>()
  for (const item of parsed['packs'] as unknown[]) {
    const stored = readStored(item)
    if (stored === null || ids.has(stored.manifest.packId)) return null
    ids.add(stored.manifest.packId)
    out.push(stored)
  }
  return out
}

/** The JSON form of a record, with bigint-free plain values only, read back the way the file is. */
const roundTrip = (stored: StoredThemePack): StoredThemePack | null => readStored(JSON.parse(JSON.stringify(stored)))

// ── Reading one file through one handle, anchored in app data (the same checks as maker/store.ts, whose helper is
// its own)

/**
 * The bytes of the plain file at `rel` below the real stateDir, read through one read-only handle, or null. A link
 * anywhere on the way, a second name for the file, another kind of entry, a file over the limit, or a handle that is
 * not the file lstat saw are all null. A missing stateDir or file throws ENOENT, so "nothing saved yet" differs from
 * "cannot be trusted".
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

export function sha256Hex(bytes: Uint8Array): string {
  return createHash('sha256').update(bytes).digest('hex')
}

// ── Locks: one for the packs file, one per pack

const fileLocks = new Map<string, object>()
const packLocks = new Map<string, object>()

const lineKey = (dir: string): string => resolve(dir).replace(/[\\/]+$/, '').toLowerCase()

function lockFor(locks: Map<string, object>, key: string): object {
  let lock = locks.get(key)
  if (lock === undefined) {
    lock = {}
    locks.set(key, lock)
  }
  return lock
}

/**
 * One lock per pack, for build saves, install and delete of that pack. Taken before ctx's safety lock and never
 * inside a store method, which takes only the packs file's own lock: the two never nest the other way.
 */
export function themePackLock(stateDir: string, packId: string): object {
  return lockFor(packLocks, `${lineKey(stateDir)}\0${packId}`)
}

function draftDir(stateDir: string, packId: string): string {
  return join(stateDir, ARTIFACTS_DIR, packId, DRAFT_DIR)
}

function artifactDir(stateDir: string, packId: string, version: number): string {
  return join(stateDir, ARTIFACTS_DIR, packId, `v${version}`)
}

/** The checks writeArtifacts makes before a byte is written. */
function checkArtifacts(artifacts: readonly ThemePackArtifact[]): string | null {
  if (!Array.isArray(artifacts) || artifacts.length < 1 || artifacts.length > 2) return 'a pack version is one .package and at most one .ts4script'
  const names = new Set<string>()
  let packages = 0
  for (const artifact of artifacts) {
    if (!isPlainObject(artifact) || !isThemePackArtifactName(artifact.name) || !(artifact.bytes instanceof Uint8Array)) return 'bad file name'
    if (artifact.bytes.byteLength < 1 || artifact.bytes.byteLength > THEMEPACK_CAPS.maxPackageBytes) return `${artifact.name} is empty or too big`
    if (names.has(fold(artifact.name))) return 'two files share a name'
    names.add(fold(artifact.name))
    if (kindOf(artifact.name) === 'package') packages += 1
  }
  return packages === 1 ? null : 'a pack version is one .package and at most one .ts4script'
}

export function createThemePackStore(deps: ThemePackStoreDeps): ThemePackStore {
  const stateDir = deps.paths.stateDir
  const packsFile = join(stateDir, PACKS_FILE)
  const fileLock = lockFor(fileLocks, lineKey(stateDir))
  const line = <T>(task: () => Promise<T>): Promise<T> => oneAtATime(fileLock, task)

  async function load(): Promise<ThemePackStoreRead> {
    try {
      let bytes: Uint8Array | null
      try {
        bytes = await readExactAnchored(stateDir, [PACKS_FILE], PACKS_BYTES_AT_MOST)
      } catch (err) {
        if ((err as NodeJS.ErrnoException | null)?.code === 'ENOENT') return { ok: true, packs: [] }
        return { ok: false, damaged: true }
      }
      if (bytes === null) return { ok: false, damaged: true }
      const packs = parsePacks(new TextDecoder('utf-8', { fatal: true }).decode(bytes))
      return packs === null ? { ok: false, damaged: true } : { ok: true, packs }
    } catch {
      return { ok: false, damaged: true }
    }
  }

  async function save(packs: readonly StoredThemePack[]): Promise<boolean> {
    try {
      const data = `${JSON.stringify({ version: FILE_VERSION, packs }, null, 2)}\n`
      if (Buffer.byteLength(data, 'utf8') > PACKS_BYTES_AT_MOST) return false
      const result = await deps.gate.run({
        reason: 'state',
        folderPath: null,
        ops: [
          { op: 'mkdir', path: stateDir },
          { op: 'write', path: packsFile, data, mode: 'replace' }
        ]
      })
      return result.status === 'done'
    } catch {
      return false
    }
  }

  /** Load, change one pack, check it the way the file is read, and save; all inside the packs file's lock. */
  async function changeLocked(packId: string, change: (current: StoredThemePack | null) => StoredThemePack | null): Promise<ThemePackStoreChange> {
    if (typeof packId !== 'string' || !THEMEPACK_ID_PATTERN.test(packId)) return { ok: false, why: 'invalid' }
    const read = await load()
    if (!read.ok) return { ok: false, why: 'damaged' }
    const at = read.packs.findIndex((one) => one.manifest.packId === packId)
    const current = at === -1 ? null : read.packs[at]!
    let next: StoredThemePack | null
    try {
      next = change(current === null ? null : structuredClone(current))
    } catch {
      return { ok: false, why: 'rejected' }
    }
    if (next === null) return { ok: false, why: 'rejected' }
    const checked = roundTrip(next)
    if (checked === null || checked.manifest.packId !== packId) return { ok: false, why: 'invalid' }
    if (at === -1 && read.packs.length >= PACKS_AT_MOST) return { ok: false, why: 'invalid' }
    const packs = [...read.packs]
    if (at === -1) packs.push(checked)
    else packs[at] = checked
    if (!(await save(packs))) return { ok: false, why: 'write-failed' }
    return { ok: true, stored: checked }
  }

  async function writeArtifacts(
    packId: string,
    version: number,
    artifacts: readonly ThemePackArtifact[]
  ): Promise<{ ok: true; files: ThemePackFileSpec[] } | { ok: false; detail: string }> {
    if (typeof packId !== 'string' || !THEMEPACK_ID_PATTERN.test(packId) || !isVersion(version)) return { ok: false, detail: 'bad pack or version' }
    const problem = checkArtifacts(artifacts)
    if (problem !== null) return { ok: false, detail: problem }
    // A packs file that cannot be trusted stops every write, built files too.
    const read = await load()
    if (!read.ok) return { ok: false, detail: 'the saved Theme Packs cannot be read' }
    const files = artifacts.map((a): ThemePackFileSpec => ({ name: a.name, kind: kindOf(a.name), bytes: a.bytes.byteLength, sha256: sha256Hex(a.bytes) }))
    const dir = artifactDir(stateDir, packId, version)
    try {
      const result = await deps.gate.run({
        reason: 'state',
        folderPath: null,
        ops: [{ op: 'mkdir', path: dir }, ...artifacts.map((a) => ({ op: 'write' as const, path: join(dir, a.name), data: a.bytes, mode: 'replace' as const }))]
      })
      if (result.status !== 'done') return { ok: false, detail: 'the built files could not be saved' }
    } catch {
      return { ok: false, detail: 'the built files could not be saved' }
    }
    // What was written is read back before anyone records it.
    const back = await readArtifacts(packId, version, files)
    return back.ok ? { ok: true, files } : { ok: false, detail: back.detail }
  }

  async function readArtifacts(packId: string, version: number, expected: readonly ThemePackFileSpec[]): Promise<ThemePackArtifactsRead> {
    if (typeof packId !== 'string' || !THEMEPACK_ID_PATTERN.test(packId) || !isVersion(version)) return { ok: false, detail: 'bad pack or version' }
    const specs = readVersionFiles(expected)
    if (specs === null) return { ok: false, detail: 'bad file record' }
    const files: { name: string; kind: MakerFileKind; bytes: number; sha256: string; data: Uint8Array }[] = []
    for (const spec of specs) {
      let data: Uint8Array | null
      try {
        data = await readExactAnchored(stateDir, [ARTIFACTS_DIR, packId, `v${version}`, spec.name], THEMEPACK_CAPS.maxPackageBytes)
      } catch {
        data = null
      }
      if (data === null) return { ok: false, detail: `${spec.name} could not be read` }
      if (data.byteLength !== spec.bytes || sha256Hex(data) !== spec.sha256) return { ok: false, detail: `${spec.name} is not the file that was built` }
      files.push({ ...spec, data })
    }
    return { ok: true, files }
  }

  /** The draft file of one pack, exactly the size and SHA-256 recorded, and still a plan that fits its manifest. */
  async function readDraftFile(packId: string, record: ThemePackDraftRecord, manifest: ThemePackManifest): Promise<ThemePackDraftRead> {
    let bytes: Uint8Array | null
    try {
      bytes = await readExactAnchored(stateDir, [ARTIFACTS_DIR, packId, DRAFT_DIR, DRAFT_FILE], DRAFT_BYTES_AT_MOST)
    } catch (err) {
      return { ok: false, why: (err as NodeJS.ErrnoException | null)?.code === 'ENOENT' ? 'missing' : 'damaged' }
    }
    // A link, a second name, another kind of entry or an oversized file is not the file that was saved.
    if (bytes === null || bytes.byteLength !== record.bytes || sha256Hex(bytes) !== record.sha256) return { ok: false, why: 'tampered' }
    let parsed: unknown
    try {
      parsed = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes))
    } catch {
      return { ok: false, why: 'damaged' }
    }
    const draft = checkDraft(parsed, manifest)
    return draft === null ? { ok: false, why: 'damaged' } : { ok: true, manifest: structuredClone(manifest), draft }
  }

  return {
    list: () => line(load),

    get: (packId) =>
      line(async () => {
        const read = await load()
        if (!read.ok) return read
        return { ok: true as const, stored: read.packs.find((one) => one.manifest.packId === packId) ?? null }
      }),

    update: (packId, change) => line(() => changeLocked(packId, change)),

    writeArtifacts: (packId, version, artifacts) => line(() => writeArtifacts(packId, version, artifacts)),

    readArtifacts: (packId, version, expected) => readArtifacts(packId, version, expected),

    saveBuild: (manifest, artifacts) =>
      line(async (): Promise<ThemePackStoreChange> => {
        const checked = checkThemePackManifest(manifest)
        if (!checked.ok) return { ok: false, why: 'invalid' }
        const { packId, script } = checked.manifest
        if (!Array.isArray(artifacts)) return { ok: false, why: 'invalid' }
        const scriptFiles = artifacts.filter((a) => typeof a?.name === 'string' && a.name.endsWith('.ts4script')).map((a) => a.name)
        if (scriptFiles.length !== (script === undefined ? 0 : 1) || (script !== undefined && scriptFiles[0] !== script.file)) {
          return { ok: false, why: 'invalid' }
        }
        const read = await load()
        if (!read.ok) return { ok: false, why: 'damaged' }
        const current = read.packs.find((one) => one.manifest.packId === packId) ?? null
        const version = (current?.version ?? 0) + 1
        if (!isVersion(version)) return { ok: false, why: 'invalid' }
        const written = await writeArtifacts(packId, version, artifacts)
        if (!written.ok) return { ok: false, why: 'write-failed' }
        const now = (deps.clock?.now() ?? new Date()).toISOString()
        return await changeLocked(packId, (stored) => {
          if ((stored?.version ?? 0) + 1 !== version) return null
          const versionFiles = { ...(stored?.versionFiles ?? {}), [String(version)]: written.files }
          // Only the newest VERSIONS_AT_MOST versions are kept in the record; an installed older one stays.
          for (const key of Object.keys(versionFiles)) if (Number(key) <= version - VERSIONS_AT_MOST) delete versionFiles[key]
          const installed = stored?.installed ?? null
          return {
            manifest: checked.manifest,
            createdAt: stored?.createdAt ?? now,
            updatedAt: now,
            version,
            versionFiles,
            installed: installed !== null && versionFiles[String(installed.version)] !== undefined ? installed : null,
            // A built pack is never planned or built from its draft again; the draft file goes when the pack does.
            draft: null
          }
        })
      }),

    saveDraft: (manifest, draft) =>
      line(async (): Promise<ThemePackStoreChange> => {
        const checked = checkThemePackManifest(manifest)
        if (!checked.ok || checked.manifest.objects.length === 0) return { ok: false, why: 'invalid' }
        const payload = checkDraft(draft, checked.manifest)
        if (payload === null) return { ok: false, why: 'invalid' }
        const { packId } = checked.manifest
        const bytes = new TextEncoder().encode(`${JSON.stringify(payload)}\n`)
        if (bytes.byteLength > DRAFT_BYTES_AT_MOST) return { ok: false, why: 'invalid' }
        const record: ThemePackDraftRecord = { bytes: bytes.byteLength, sha256: sha256Hex(bytes) }
        const read = await load()
        if (!read.ok) return { ok: false, why: 'damaged' }
        const current = read.packs.find((one) => one.manifest.packId === packId) ?? null
        // A made pack is never planned over, so its draft is never replaced.
        if (current !== null && current.version > 0) return { ok: false, why: 'rejected' }
        const dir = draftDir(stateDir, packId)
        try {
          const result = await deps.gate.run({
            reason: 'state',
            folderPath: null,
            ops: [
              { op: 'mkdir', path: dir },
              { op: 'write', path: join(dir, DRAFT_FILE), data: bytes, mode: 'replace' }
            ]
          })
          if (result.status !== 'done') return { ok: false, why: 'write-failed' }
        } catch {
          return { ok: false, why: 'write-failed' }
        }
        // What was written is read back before anyone records it.
        const back = await readDraftFile(packId, record, checked.manifest)
        if (!back.ok) return { ok: false, why: 'write-failed' }
        const now = (deps.clock?.now() ?? new Date()).toISOString()
        return await changeLocked(packId, (stored) =>
          stored !== null && stored.version > 0
            ? null
            : { manifest: checked.manifest, createdAt: stored?.createdAt ?? now, updatedAt: now, version: 0, versionFiles: {}, installed: null, draft: record }
        )
      }),

    readDraft: (packId) =>
      line(async (): Promise<ThemePackDraftRead> => {
        if (typeof packId !== 'string' || !THEMEPACK_ID_PATTERN.test(packId)) return { ok: false, why: 'missing' }
        const read = await load()
        if (!read.ok) return { ok: false, why: 'damaged' }
        const stored = read.packs.find((one) => one.manifest.packId === packId)
        if (stored === undefined || stored.draft === null) return { ok: false, why: 'missing' }
        return await readDraftFile(packId, stored.draft, stored.manifest)
      }),

    remove: (packId) =>
      line(async () => {
        if (typeof packId !== 'string' || !THEMEPACK_ID_PATTERN.test(packId)) return false
        const read = await load()
        if (!read.ok) return false
        const gone = read.packs.find((one) => one.manifest.packId === packId)
        if (gone === undefined) return true
        // The record goes first: built files and a draft left behind by a failed remove are never read again.
        if (!(await save(read.packs.filter((one) => one !== gone)))) return false
        if (gone.version > 0 || gone.draft !== null) {
          try {
            await deps.gate.run({ reason: 'state', folderPath: null, ops: [{ op: 'remove', path: join(stateDir, ARTIFACTS_DIR, packId) }] })
          } catch {
            // best effort; the record is already gone
          }
        }
        return true
      })
  }
}

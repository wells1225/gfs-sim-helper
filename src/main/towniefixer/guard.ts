import { CC_CAPS, CC_SNAPSHOT_ID_PATTERN } from '../../shared/ccinspector.ts'
import { TOWNIE_CAPS, TOWNIE_FIXER_READY, type TownieRefusal, type TownieSkip } from '../../shared/ccv2.ts'
import type { JournalEntry, RelPath } from '../../shared/model.ts'
import { sameFolder } from '../autofix/index.ts'
import { isSafeId } from '../safety/where.ts'
import type { StagedReport, TownieCaspFact, TownieFileFacts, TownieFlagRule, TownieFlagTable } from './engine-api.ts'

// Every verdict of the townie fixer is given here, over facts that ordinary code gathered. This file reads no file,
// asks no port by itself and never throws. Anything it cannot be sure of is a refusal, a skip or a no.

/** What each towniefix:* channel that takes a request accepts from the window. */
export interface TownieRequests {
  'towniefix:preview': { snapshotId: string; packageIds?: string[] }
  'towniefix:apply': { snapshotId: string; previewId: string }
}
export type TownieChannel = keyof TownieRequests

/** The most files one preview request may name: a CC Inspector snapshot never lists more than this. */
export const TOWNIE_MAX_SELECTED: number = CC_CAPS.maxPackages

/** One file of a CC Inspector snapshot, spelled as the snapshot spells it ('p0', 'p12'): one file, one id. */
const PACKAGE_ID = /^p(?:0|[1-9][0-9]{0,6})$/

/** A snapshot id or a preview id. Both come from ctx.newId(), so both have the snapshot id's shape. */
function isRunId(value: unknown): value is string {
  return typeof value === 'string' && CC_SNAPSHOT_ID_PATTERN.test(value)
}

/** A whole number from 0 up that a JavaScript number holds exactly. */
function isCount(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0
}

function isByte(value: unknown): value is number {
  return isCount(value) && value <= 0xff
}

/**
 * The values of a plain object that has every `required` key, nothing outside `required` and `optional`, and only
 * own enumerable data properties (no getter, no symbol key, no array, no null-prototype or class instance).
 * Null for anything else. Each value is read once, from its descriptor. The same check as playsets/guard.ts.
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

/** Her selection: a plain array of 1 to TOWNIE_MAX_SELECTED file ids, with no hole, no extra key and no id twice. */
function isPackageIdList(value: unknown): boolean {
  if (!Array.isArray(value) || Object.getPrototypeOf(value) !== Array.prototype) return false
  const count = value.length
  if (!Number.isInteger(count) || count < 1 || count > TOWNIE_MAX_SELECTED) return false
  // Own keys are the indexes plus 'length': a hole leaves too few, an extra property too many.
  if (Reflect.ownKeys(value).length !== count + 1) return false
  const seen = new Set<string>()
  for (let i = 0; i < count; i += 1) {
    const own = Object.getOwnPropertyDescriptor(value, i)
    if (!own || !('value' in own)) return false
    const id: unknown = own.value
    if (typeof id !== 'string' || !PACKAGE_ID.test(id) || seen.has(id)) return false
    seen.add(id)
  }
  return true
}

function checkRequest(channel: unknown, req: unknown): boolean {
  switch (channel) {
    case 'towniefix:preview': {
      // packageIds is optional (left out: every file the snapshot lists), but a key that is there must hold a
      // selection: undefined, null and an empty list are refused.
      const o = ownData(req, ['snapshotId'], ['packageIds'])
      return o !== null && isRunId(o.snapshotId) && (!('packageIds' in o) || isPackageIdList(o.packageIds))
    }
    case 'towniefix:apply': {
      const o = ownData(req, ['snapshotId', 'previewId'])
      return o !== null && isRunId(o.snapshotId) && isRunId(o.previewId)
    }
    default:
      return false
  }
}

/** The window's message is not trusted: only the accepted shape for that channel gets through. Never throws. */
export function isTownieRequest<C extends TownieChannel>(channel: C, req: unknown): req is TownieRequests[C] {
  try {
    return checkRequest(channel, req)
  } catch {
    return false // a proxy trap or any other surprise counts as a bad request
  }
}

/**
 * The table as a lookup by CAS part version, or null when it cannot be used as a table: not a list, a rule that is
 * not three whole numbers, a mask outside 1 to 0xff, or one version listed twice. An empty table is a table with
 * no version in it.
 */
function rulesByVersion(table: unknown): Map<number, TownieFlagRule> | null {
  if (!Array.isArray(table)) return null
  const rules = new Map<number, TownieFlagRule>()
  for (const raw of table as unknown[]) {
    if (raw === null || typeof raw !== 'object') return null
    const { version, flagOffsetAfterName, clearMask } = raw as Partial<TownieFlagRule>
    if (!isCount(version) || !isCount(flagOffsetAfterName) || !isByte(clearMask) || clearMask === 0) return null
    if (rules.has(version)) return null
    rules.set(version, { version, flagOffsetAfterName, clearMask })
  }
  return rules
}

/** The one preview main holds, as main wrote it down when it answered towniefix:preview. */
export interface TownieHeldPreview {
  previewId: string
  snapshotId: string
  scanId: string
  madeAtMs: number
}

export interface TownieGuardDeps {
  /** Defaults to TOWNIE_FIXER_READY; unit tests switch the fixer on without flipping the shipped flag. */
  ready?: boolean
  /** The shipped flag table. Empty, or not usable as a table: the fixer is not ready. */
  table: TownieFlagTable
  /** The towniefix:apply message exactly as the window sent it. Not trusted. */
  request: unknown
  isRecovering(): Promise<boolean>
  isFiftyFiftyRunning(): Promise<boolean>
  // Everything below is read once, at the stale check, after both questions above were answered.
  scan: { id: string; folder: { path: string } } | null
  savedFolderPath: string | null
  /** The CC Inspector snapshot that is current for that scan, or null when there is none. */
  snapshotId: string | null
  preview: TownieHeldPreview | null
  now(): number
}

/** True only for a plain `false` answer. A throw, a rejection or any other value is not a no. */
async function saysNo(ask: () => Promise<boolean>): Promise<boolean> {
  try {
    return (await ask()) === false
  } catch {
    return false
  }
}

function isReady(deps: TownieGuardDeps): boolean {
  try {
    if ((deps.ready ?? TOWNIE_FIXER_READY) !== true) return false
    const rules = rulesByVersion(deps.table)
    return rules !== null && rules.size > 0
  } catch {
    return false
  }
}

/** The two ids of an accepted towniefix:apply message, each read once, or null for anything else. */
function applyIds(deps: TownieGuardDeps): { snapshotId: string; previewId: string } | null {
  try {
    const o = ownData(deps.request, ['snapshotId', 'previewId'])
    if (o === null || !isRunId(o.snapshotId) || !isRunId(o.previewId)) return null
    return { snapshotId: o.snapshotId, previewId: o.previewId }
  } catch {
    return null
  }
}

function isStale(deps: TownieGuardDeps, ids: { snapshotId: string; previewId: string }): boolean {
  try {
    const scan = deps.scan
    const saved = deps.savedFolderPath
    const current = deps.snapshotId
    const preview = deps.preview
    if (!scan || typeof scan.id !== 'string' || scan.id.length === 0) return true
    const path: unknown = scan.folder.path
    if (typeof path !== 'string' || path.length === 0) return true
    if (typeof saved !== 'string' || saved.length === 0 || !sameFolder(path, saved)) return true
    if (typeof current !== 'string' || current !== ids.snapshotId) return true
    if (!preview || preview.previewId !== ids.previewId || preview.snapshotId !== ids.snapshotId) return true
    if (preview.scanId !== scan.id) return true
    const madeAt: unknown = preview.madeAtMs
    const now: unknown = deps.now()
    if (typeof madeAt !== 'number' || typeof now !== 'number') return true
    const age = now - madeAt
    // A clock that went backwards, or a time that is not a number, is not "still fresh".
    return !(age >= 0 && age <= TOWNIE_CAPS.previewTtlMillis)
  } catch {
    return true
  }
}

/**
 * The verdict towniefix:apply asks for before it touches anything. Null means go ahead; every other answer is a
 * refusal and nothing has changed. The order is fixed, and each step that cannot be answered refuses. While the
 * fixer is not ready, no question is asked of anything.
 */
export async function refusalBeforeChange(deps: TownieGuardDeps): Promise<TownieRefusal | null> {
  if (!isReady(deps)) return { why: 'not-ready' }
  if (!(await saysNo(() => deps.isRecovering()))) return { why: 'recovering' }
  const ids = applyIds(deps)
  if (ids === null) return { why: 'bad-request' }
  if (!(await saysNo(() => deps.isFiftyFiftyRunning()))) return { why: 'fifty-fifty-running' }
  if (isStale(deps, ids)) return { why: 'stale' }
  return null
}

/**
 * The names the app gives the folders it installs into, lowercased: MAKER_FOLDER_PREFIX (maker/install.ts, the
 * same text as HELPER_FOLDER_PREFIX in culprit/index.ts; Theme Packs use it too), STUDIO3D_FOLDER_PREFIX
 * (studio3d/install/install.ts) and MOD_FOLDER_PREFIX (requests/names.ts). A file under one of these was put there
 * by an install entry that holds its hash, so changing it would stop that install from being undone.
 */
const HELPER_PREFIXES: readonly string[] = ['sims helper - ', 'sims helper 3d - ', 'from tyler - ']

/** What ordinary code found out about one file. mayPatch decides; nothing else may. */
export interface TowniePatchFacts {
  /** Where the file is, relative to Mods, forward slashes. */
  relPath: RelPath
  /**
   * False only when lstat showed a plain file and every folder from Mods down to it leads to its own name: no
   * link, no junction. True, or a walk that could not finish, skips the file.
   */
  link: boolean
  /** The file's size on disk in bytes, from that same lstat. */
  bytes: number
  /** What engine.facts answered for the whole file, or null when the file could not be read whole. */
  file: TownieFileFacts | null
  /** The flag table that engine was given. */
  table: TownieFlagTable
}

interface CheckedPart {
  flagByte: number
  clearMask: number
  compression: unknown
  inEaIndex: unknown
}

function patchVerdict(facts: TowniePatchFacts): TownieSkip | null {
  const relPath: unknown = facts.relPath
  if (typeof relPath !== 'string' || relPath.length === 0) return 'unreadable'
  const parts = relPath.split(/[\\/]/).map((part) => part.toLowerCase())
  // A path that is not a plain list of names below Mods names no file the fixer may look at.
  if (parts.some((part) => part === '' || part === '.' || part === '..')) return 'unreadable'
  if (parts.some((part) => HELPER_PREFIXES.some((prefix) => part.startsWith(prefix)))) return 'helper-folder'
  if (facts.link !== false) return 'link'
  const bytes: unknown = facts.bytes
  if (isCount(bytes) && bytes > TOWNIE_CAPS.maxPackageBytes) return 'too-big'
  const read: unknown = facts.file
  if (!isCount(bytes) || read === null || typeof read !== 'object') return 'unreadable'
  const file = read as Partial<TownieFileFacts>
  if (file.header !== 'ok') return 'damaged'
  if (file.deletedEntries !== 0 || file.overlaps !== false) return 'packed-differently'
  if (!isCount(file.indexEntries) || file.indexEntries > TOWNIE_CAPS.maxIndexEntries) return 'packed-differently'
  const casp: unknown = file.casp
  if (!Array.isArray(casp)) return 'unknown-layout'
  if (casp.length === 0) return 'not-cas'

  // Any doubt about any CAS part skips the whole file. Each reason is asked of every part before the next reason
  // is asked of any, so the answer does not depend on the order the parts are listed in.
  const rules = rulesByVersion(facts.table)
  if (rules === null) return 'unknown-layout'
  if (casp.length > TOWNIE_CAPS.maxCaspPerPackage || casp.length > file.indexEntries) return 'unknown-layout'
  const checked: CheckedPart[] = []
  for (const raw of casp as unknown[]) {
    if (raw === null || typeof raw !== 'object') return 'unknown-layout'
    const part = raw as Partial<TownieCaspFact>
    const rule = isCount(part.version) ? rules.get(part.version) : undefined
    if (rule === undefined || part.read !== 'full' || !isByte(part.flagByte)) return 'unknown-layout'
    if (!isCount(part.storedBytes) || part.storedBytes > TOWNIE_CAPS.maxCaspBytes) return 'unknown-layout'
    if (!isCount(part.memBytes) || part.memBytes > TOWNIE_CAPS.maxCaspBytes) return 'unknown-layout'
    checked.push({
      flagByte: part.flagByte,
      clearMask: rule.clearMask,
      compression: part.compression,
      inEaIndex: part.inEaIndex
    })
  }
  // Stored as it is (0x0000) or with zlib (0x5a42). Anything else is never patched.
  if (checked.some((part) => part.compression !== 0x0000 && part.compression !== 0x5a42)) return 'packed-differently'
  if (file.eaIndex !== 'complete') return 'game-files-unknown'
  if (checked.some((part) => typeof part.inEaIndex !== 'boolean')) return 'game-files-unknown'
  if (checked.some((part) => part.inEaIndex !== false)) return 'replaces-game-item'
  if (checked.every((part) => (part.flagByte & part.clearMask) === 0)) return 'already-off'
  return null
}

/**
 * The verdict for one file: null when the fixer may change it, or the one reason it is left alone. First hit wins:
 * helper-folder, link, too-big, unreadable, damaged, packed-differently (deleted entries, overlapping ranges, too
 * many entries), not-cas, unknown-layout, packed-differently (a CAS part stored another way), game-files-unknown,
 * replaces-game-item, already-off. A fact that is missing or has the wrong shape counts against the file.
 */
export function mayPatch(facts: TowniePatchFacts): TownieSkip | null {
  try {
    return patchVerdict(facts)
  } catch {
    return 'unreadable'
  }
}

type StagedCheck = { [K in keyof StagedReport]-?: StagedReport[K] extends boolean ? K : never }[keyof StagedReport]

/** Every yes-or-no answer of the report. A check added to StagedReport and not named here does not compile. */
const STAGED_CHECKS: Record<StagedCheck, true> = {
  headerSame: true,
  sameEntries: true,
  untouchedIdentical: true,
  indexSame: true,
  patchedOnlyTheBit: true,
  sizeAddsUp: true
}

/**
 * Whether a staged copy may take her file's place. True only when every check of the report is exactly `true`,
 * at least one CAS part was to change, no more than a file may hold, and as many were changed as were to change.
 */
export function acceptStaged(report: StagedReport): boolean {
  try {
    if (report === null || typeof report !== 'object') return false
    const answers = report as unknown as Record<string, unknown>
    for (const check of Object.keys(STAGED_CHECKS)) {
      if (answers[check] !== true) return false
    }
    const expected: unknown = answers.expected
    if (!isCount(expected) || expected < 1 || expected > TOWNIE_CAPS.maxCaspPerPackage) return false
    return answers.patched === expected
  } catch {
    return false
  }
}

/** What ordinary code found out about one entry id's staging. mayClearStaged decides; nothing else may. */
export interface TownieStagedFacts {
  /** The id whose holding/<entryId>/patched folder is asked about. */
  entryId: string
  /**
   * True only when the journal answered for this id without error: findEntry gave the entry, or said 'missing'.
   * 'unreadable' is false. listEntries alone is not enough: it leaves out an entry it cannot read.
   */
  journalListed: boolean
  /** That entry, or null when findEntry said 'missing'. */
  entry: Pick<JournalEntry, 'id' | 'action' | 'status'> | null
  /** False only when lstat said holding/<entryId>/original is not there. A question that failed is true. */
  originalExists: boolean
}

/**
 * Whether holding/<entryId>/patched (that folder, never its parent) may be removed. True only when the journal
 * answered for this id and either no entry has it and holding/<entryId>/original does not exist (staging that
 * never became a change), or the entry is a townie-fix that was undone (every original is back in Mods). A folder
 * that may hold an original of hers is never cleared by this answer.
 */
export function mayClearStaged(facts: TownieStagedFacts): boolean {
  try {
    const id: unknown = facts.entryId
    if (typeof id !== 'string' || !isSafeId(id)) return false
    if (facts.journalListed !== true) return false
    const entry: unknown = facts.entry
    if (entry === null) return facts.originalExists === false
    if (typeof entry !== 'object') return false
    const found = entry as Partial<JournalEntry>
    return found.id === id && found.action === 'townie-fix' && found.status === 'undone'
  } catch {
    return false
  }
}

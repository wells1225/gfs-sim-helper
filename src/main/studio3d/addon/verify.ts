// The add-on installer's verdicts (docs/plan/v0.6.0-3d-creator.md, section 2.1): may this URL be asked, may this
// redirect be followed, is this download the pinned file, may this zip be unpacked, is this the pinned tree, and may
// this installed tool be started. Everything here only answers; it reads nothing by itself (the pre-start check
// reads through the two functions it is handed) and it writes nothing.
//
// Every check fails closed. A value that is missing, of the wrong type, out of range or simply not understood is a
// refusal, never a pass. No check throws for bad input. A refusal's `detail` is a short English note for the log: it
// never holds file contents, an archive entry's name, or any part of a URL except its host (redirect targets carry
// signed queries).
import { createHash } from 'node:crypto'
import { isAbsolute, join } from 'node:path'
import type { Sha256 } from '../../../shared/model.ts'
import { ADDON_HOSTS, isFilePinned } from './manifest.ts'
import type { AddonManifestComponent, AddonManifestFile } from './manifest.ts'

export type VerifyRefusal = 'unpinned' | 'url' | 'redirect' | 'size' | 'sha256' | 'archive' | 'tree' | 'changed'
export type Verdict = { ok: true } | { ok: false; why: VerifyRefusal; detail: string }

function refuse<W extends VerifyRefusal>(why: W, detail: string): { ok: false; why: W; detail: string } {
  return { ok: false, why, detail }
}

const HEX64 = /^[0-9a-f]{64}$/

function isHash(value: unknown): value is Sha256 {
  return typeof value === 'string' && HEX64.test(value)
}

/** A whole number from 0 up to `max`, inside the range where JavaScript numbers are exact. */
function isCount(value: unknown, max: number = Number.MAX_SAFE_INTEGER): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 && value <= max
}

// ---------------------------------------------------------------------------------------------------------------
// 1. Pin state
// ---------------------------------------------------------------------------------------------------------------

/** Allows only a file whose every value the later checks compare against is set and well formed. */
export function checkPinned(file: AddonManifestFile): Verdict {
  if (typeof file !== 'object' || file === null) return refuse('unpinned', 'no file record')
  if (!isCount(file.bytes)) return refuse('unpinned', 'the size is not pinned')
  if (!isHash(file.sha256)) return refuse('unpinned', 'the SHA-256 is not pinned')
  if (file.archive !== 'none') {
    if (file.archive !== 'zip') return refuse('unpinned', 'the archive kind is not known')
    if (!isCount(file.entries)) return refuse('unpinned', 'the zip entry count is not pinned')
    if (!isCount(file.unpackedBytes)) return refuse('unpinned', 'the zip unpacked size is not pinned')
    if (!isHash(file.treeSha256)) return refuse('unpinned', 'the zip tree hash is not pinned')
  }
  // The manifest's own answer must agree: the two may never differ in the allowing direction.
  if (!isFilePinned(file)) return refuse('unpinned', 'the manifest says the file is not pinned')
  return { ok: true }
}

// ---------------------------------------------------------------------------------------------------------------
// 2. URLs
// ---------------------------------------------------------------------------------------------------------------

// A space, a control character or a backslash. The URL parser would drop or rewrite these, so the text that was
// checked and the text that is sent could differ.
const URL_BAD_CHARS = /[\u0000- \u007f\\]/

function hostForLog(host: string): string {
  return host.length > 80 ? `${host.slice(0, 80)}...` : host
}

/** Why a parsed URL may not be asked, or null. Exact host match only: no sub-domain, suffix or wildcard counts. */
function parsedUrlProblem(url: URL): string | null {
  if (url.protocol !== 'https:') return 'not https'
  if (url.username !== '' || url.password !== '') return 'carries a user name or password'
  if (url.port !== '' && url.port !== '443') return 'not on the https port'
  const host = url.hostname.toLowerCase()
  if (host === '') return 'no host'
  if (!ADDON_HOSTS.includes(host)) return `host not allowed: ${hostForLog(host)}`
  return null
}

/** Why this text may not be asked as a URL, or null. */
function urlProblem(url: unknown): string | null {
  if (typeof url !== 'string' || url === '') return 'no URL'
  if (URL_BAD_CHARS.test(url)) return 'has a space, a control character or a backslash'
  if (!url.startsWith('https://')) return 'not https'
  const authority = url.slice('https://'.length).split(/[/?#]/)[0] ?? ''
  if (authority === '') return 'no host'
  if (authority.includes('@')) return 'carries a user name or password'
  let parsed: URL
  try {
    parsed = new URL(url)
  } catch {
    return 'does not parse'
  }
  return parsedUrlProblem(parsed)
}

export function checkDownloadUrl(url: string): Verdict {
  const problem = urlProblem(url)
  return problem === null ? { ok: true } : refuse('url', problem)
}

/** The first request for a file goes to the manifest's own URL (or its mirror) and to nothing else. */
export function checkFirstUrl(file: AddonManifestFile, url: string): Verdict {
  const pinned = checkPinned(file)
  if (!pinned.ok) return pinned
  if (typeof url !== 'string' || url === '') return refuse('url', 'no URL')
  const isOwn = typeof file.url === 'string' && url === file.url
  const isMirror = typeof file.mirrorUrl === 'string' && url === file.mirrorUrl
  if (!isOwn && !isMirror) return refuse('url', "not the file's own URL")
  return checkDownloadUrl(url)
}

/** A redirect is followed only to an allowed URL. Gives back the absolute URL to ask next. */
export function checkRedirect(
  from: string,
  location: string | null
): { ok: true; url: string } | { ok: false; why: 'redirect'; detail: string } {
  const fromProblem = urlProblem(from)
  if (fromProblem !== null) return refuse('redirect', `came from a URL that is not allowed (${fromProblem})`)
  if (typeof location !== 'string' || location === '') return refuse('redirect', 'no location')
  let resolved: URL
  try {
    resolved = new URL(location, from)
  } catch {
    return refuse('redirect', 'the location does not parse')
  }
  const problem = parsedUrlProblem(resolved)
  if (problem !== null) return refuse('redirect', problem)
  // What is handed back is checked once more, as the text the downloader will ask.
  const url = resolved.href
  const again = urlProblem(url)
  if (again !== null) return refuse('redirect', again)
  return { ok: true, url }
}

// ---------------------------------------------------------------------------------------------------------------
// 3. Sizes and hash of a downloaded file
// ---------------------------------------------------------------------------------------------------------------

/** While streaming and on resume: a part may never be larger than the pinned file. */
export function checkPartSize(file: AddonManifestFile, size: number): Verdict {
  const pinned = checkPinned(file)
  if (!pinned.ok) return pinned
  if (!isCount(size)) return refuse('size', 'the part size is not a whole number')
  if (!isCount(file.bytes) || size > file.bytes) return refuse('size', 'the part is larger than the pinned size')
  return { ok: true }
}

export function checkDownloadedFile(file: AddonManifestFile, got: { bytes: number; sha256: Sha256 }): Verdict {
  const pinned = checkPinned(file)
  if (!pinned.ok) return pinned
  if (typeof got !== 'object' || got === null) return refuse('size', 'no download result')
  if (!isCount(file.bytes) || !isCount(got.bytes) || got.bytes !== file.bytes) return refuse('size', 'the size differs from the pinned size')
  if (!isHash(file.sha256) || !isHash(got.sha256) || got.sha256 !== file.sha256) {
    return refuse('sha256', 'the SHA-256 differs from the pinned SHA-256')
  }
  return { ok: true }
}

// ---------------------------------------------------------------------------------------------------------------
// Names: one set of rules for zip entry names, tree paths and installed-file records
// ---------------------------------------------------------------------------------------------------------------

/** The longest path, in UTF-16 units, below the folder a file unpacks to. The tools folder's own length comes on top. */
const MAX_PATH_CHARS = 200
// Control characters and the characters Windows does not take in a name. '/' separates; '\' and ':' are refused
// by their own rules below.
const NAME_BAD_CHARS = /[\u0000-\u001f\u007f<>"|?*]/
// Half of a surrogate pair by itself. It has no UTF-8 form, so two different names could hash as one tree line.
const LONE_SURROGATE = /[\ud800-\udbff](?![\udc00-\udfff])|(?<![\ud800-\udbff])[\udc00-\udfff]/
// Windows device names. A segment is one when the text before its first dot, less trailing spaces, is on this
// list: 'NUL.tar.gz' and 'con .txt' both open the device. The superscript digits count as digits here.
const DEVICE_NAME = /^(?:CON|PRN|AUX|NUL|CONIN\$|CONOUT\$|(?:COM|LPT)[0-9¹²³])$/

interface CheckedName {
  path: string // '/'-separated, relative, no trailing '/'
  dir: boolean
}

/** The normalized path, or a short reason (a string) why the name is refused. The reason never holds the name. */
function checkName(name: unknown, mayBeDir: boolean, maxChars: number): CheckedName | string {
  if (typeof name !== 'string') return 'the name is not text'
  if (name === '') return 'an empty name'
  if (LONE_SURROGATE.test(name)) return 'the name is not valid Unicode'
  if (name.startsWith('/') || name.startsWith('\\')) return 'an absolute path'
  if (name.includes('\\')) return 'a backslash'
  if (name.includes(':')) return 'a colon (a drive or a stream)'
  if (NAME_BAD_CHARS.test(name)) return 'a control character or one of <>"|?*'
  const dir = name.endsWith('/')
  if (dir && !mayBeDir) return 'a folder where a file belongs'
  const path = dir ? name.slice(0, -1) : name
  if (path.length > maxChars) return 'a path that is too long'
  for (const segment of path.split('/')) {
    if (segment === '') return 'an empty path segment'
    if (segment === '.' || segment === '..') return 'a dot segment'
    if (segment.endsWith('.') || segment.endsWith(' ')) return 'a segment ending in a dot or a space'
    const base = (segment.split('.')[0] ?? '').trimEnd().toUpperCase()
    if (DEVICE_NAME.test(base)) return 'a Windows device name'
  }
  return { path, dir }
}

/**
 * One key for spellings NTFS could treat as the same name. NTFS compares names through its upper-case table, one
 * UTF-16 unit at a time. JavaScript's toUpperCase is meant here as a coarser fold than that table (it also turns
 * sharp s into SS), so that the key errs toward refusing; that it covers every pair the table of her Windows
 * version folds has not been checked against a real table. NTFS does not normalize Unicode, but two names that
 * differ only in how an accent is stored are refused as well, which is why NFC is applied on both sides of the
 * upper-casing.
 */
function foldKey(path: string): string {
  return path.normalize('NFC').toUpperCase().normalize('NFC')
}

// ---------------------------------------------------------------------------------------------------------------
// 4. Zip listing
// ---------------------------------------------------------------------------------------------------------------

export interface ZipListingEntry {
  name: string // decoded raw name as stored
  versionMadeBy: number // the 2-byte field; host system = versionMadeBy >>> 8 (0 = DOS/FAT, 3 = Unix, 10 = NTFS, 19 = OS X)
  externalAttributes: number // 4-byte field (unsigned)
  flags: number // general purpose bit flags
  method: number // compression method
  compressedSize: number
  uncompressedSize: number
}

export interface ZipPlan {
  files: { index: number; path: string; bytes: number }[] // index into the listing; path: normalized, '/'-separated, relative
  dirs: string[] // normalized directory paths (from explicit dir entries and implied parents), parents before children
}

const FLAG_ENCRYPTED = 0x0001
const FLAG_STRONG_ENCRYPTION = 0x0040
const FLAG_MASKED_LISTING = 0x2000
const METHOD_STORED = 0
const METHOD_DEFLATE = 8
const DOS_DIRECTORY = 0x10
const DOS_REPARSE_POINT = 0x400
const UNIX_TYPE_MASK = 0o170000
const UNIX_REGULAR = 0o100000
const UNIX_DIRECTORY = 0o040000

/** Why one entry's numbers and attributes are refused, or null. `dir` says whether its name ends in '/'. */
function entryProblem(entry: ZipListingEntry, dir: boolean): string | null {
  if (!isCount(entry.versionMadeBy, 0xffff)) return 'a made-by value out of range'
  if (!isCount(entry.externalAttributes, 0xffffffff)) return 'attributes out of range'
  if (!isCount(entry.flags, 0xffff)) return 'flags out of range'
  if (!isCount(entry.method, 0xffff)) return 'a method out of range'
  if (!isCount(entry.compressedSize)) return 'a packed size that is not a whole number'
  if (!isCount(entry.uncompressedSize)) return 'a size that is not a whole number'

  if ((entry.flags & FLAG_ENCRYPTED) !== 0) return 'an encrypted entry'
  if ((entry.flags & (FLAG_STRONG_ENCRYPTION | FLAG_MASKED_LISTING)) !== 0) return 'an encrypted listing'
  if (entry.method !== METHOD_STORED && entry.method !== METHOD_DEFLATE) return 'a compression method other than stored or deflate'
  if (entry.method === METHOD_STORED && entry.compressedSize !== entry.uncompressedSize) return 'a stored entry whose two sizes differ'

  // The file type in the upper 16 bits is read for every host, not only Unix ones: a writer that calls itself DOS
  // can still leave a link's mode there, and some unpackers honor it. Plain DOS and NTFS listings hold 0 there.
  const unixType = Math.floor(entry.externalAttributes / 0x10000) & UNIX_TYPE_MASK
  if (unixType !== 0 && unixType !== UNIX_REGULAR && unixType !== UNIX_DIRECTORY) return 'a link or special file'
  const dosAttributes = entry.externalAttributes % 0x10000
  if ((dosAttributes & DOS_REPARSE_POINT) !== 0) return 'a reparse point'
  if (dir) {
    if (entry.uncompressedSize !== 0) return 'a folder entry with bytes in it'
  } else if (unixType === UNIX_DIRECTORY || (dosAttributes & DOS_DIRECTORY) !== 0) {
    return 'a folder attribute on a file name'
  }
  return null
}

/**
 * The verdict on a whole zip listing, before any byte of it is unpacked. One bad entry refuses the archive: the
 * answer is either a full plan or a refusal, never part of a plan.
 */
export function checkArchiveListing(
  file: AddonManifestFile,
  entries: readonly ZipListingEntry[]
): ({ ok: true } & ZipPlan) | { ok: false; why: 'unpinned' | 'archive'; detail: string } {
  const pinned = checkPinned(file)
  if (!pinned.ok) return refuse('unpinned', pinned.detail)
  if (file.archive !== 'zip' || !isCount(file.entries) || !isCount(file.unpackedBytes) || !isHash(file.treeSha256)) {
    return refuse('unpinned', 'not a pinned zip')
  }
  if (!Array.isArray(entries)) return refuse('archive', 'no listing')
  if (entries.length !== file.entries) return refuse('archive', 'the entry count differs from the pinned count')

  const files: ZipPlan['files'] = []
  const dirs: string[] = []
  // Every path the archive makes, by its folded key: the kind, the spelling first seen, and for a folder whether
  // an entry of its own named it (a folder may also be only implied, as the parent of another entry).
  const seen = new Map<string, { kind: 'file' | 'dir'; path: string; named: boolean }>()
  let total = 0

  for (let index = 0; index < entries.length; index += 1) {
    const entry: unknown = entries[index]
    const where = `entry ${index}`
    if (typeof entry !== 'object' || entry === null) return refuse('archive', `${where}: not an entry`)
    const one = entry as ZipListingEntry
    const name = checkName(one.name, true, MAX_PATH_CHARS)
    if (typeof name === 'string') return refuse('archive', `${where}: ${name}`)
    const problem = entryProblem(one, name.dir)
    if (problem !== null) return refuse('archive', `${where}: ${problem}`)
    total += one.uncompressedSize
    if (!isCount(total)) return refuse('archive', 'the unpacked total is out of range')

    // The parents first, outermost first, so `dirs` always holds a parent before its children.
    const segments = name.path.split('/')
    for (let depth = 1; depth < segments.length; depth += 1) {
      const parent = segments.slice(0, depth).join('/')
      const key = foldKey(parent)
      const known = seen.get(key)
      if (known === undefined) {
        seen.set(key, { kind: 'dir', path: parent, named: false })
        dirs.push(parent)
      } else if (known.kind === 'file') {
        return refuse('archive', `${where}: a file is also used as a folder`)
      } else if (known.path !== parent) {
        return refuse('archive', `${where}: two folders differ only in case or accent form`)
      }
    }

    const key = foldKey(name.path)
    const known = seen.get(key)
    if (name.dir) {
      if (known === undefined) {
        seen.set(key, { kind: 'dir', path: name.path, named: true })
        dirs.push(name.path)
      } else if (known.kind === 'file') {
        return refuse('archive', `${where}: a folder has the name of a file`)
      } else if (known.named) {
        return refuse('archive', `${where}: a folder is listed twice`)
      } else if (known.path !== name.path) {
        return refuse('archive', `${where}: two folders differ only in case or accent form`)
      } else {
        known.named = true
      }
    } else {
      if (known !== undefined) {
        return refuse('archive', `${where}: ${known.kind === 'file' ? 'a file is listed twice' : 'a file has the name of a folder'}`)
      }
      seen.set(key, { kind: 'file', path: name.path, named: true })
      files.push({ index, path: name.path, bytes: one.uncompressedSize })
    }
  }

  if (total !== file.unpackedBytes) return refuse('archive', 'the unpacked total differs from the pinned total')
  return { ok: true, files, dirs }
}

// ---------------------------------------------------------------------------------------------------------------
// 5. Tree hash
// ---------------------------------------------------------------------------------------------------------------

export interface TreeEntry {
  path: string
  bytes: number
  sha256: Sha256
}

/**
 * SHA-256 (hex) of the lines `${path}\t${bytes}\t${sha256}\n`, as UTF-8, sorted by path in plain UTF-16 code-unit
 * order (`<` on JavaScript strings, no language rules). Files only, no folders. The list given is left as it was.
 */
export function treeSha256(entries: readonly TreeEntry[]): Sha256 {
  const sorted = [...entries].sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0))
  const hash = createHash('sha256')
  for (const one of sorted) hash.update(`${one.path}\t${one.bytes}\t${one.sha256}\n`, 'utf8')
  return hash.digest('hex')
}

function isFileRecord(value: unknown): value is { path: string; bytes: number; sha256: Sha256 } {
  if (typeof value !== 'object' || value === null) return false
  const record = value as { path?: unknown; bytes?: unknown; sha256?: unknown }
  return typeof record.path === 'string' && isCount(record.bytes) && isHash(record.sha256)
}

/** The unpacked files are exactly the pinned tree. The count is not compared: a zip's entry count includes folders. */
export function checkTree(file: AddonManifestFile, entries: readonly TreeEntry[]): Verdict {
  const pinned = checkPinned(file)
  if (!pinned.ok) return pinned
  if (file.archive !== 'zip' || !isHash(file.treeSha256)) return refuse('unpinned', 'not a pinned zip')
  if (!Array.isArray(entries)) return refuse('tree', 'no tree')
  const seen = new Set<string>()
  const clean: TreeEntry[] = []
  for (let index = 0; index < entries.length; index += 1) {
    const entry: unknown = entries[index]
    if (!isFileRecord(entry)) return refuse('tree', `file ${index}: not a path, a size and a SHA-256`)
    const name = checkName(entry.path, false, MAX_PATH_CHARS)
    if (typeof name === 'string') return refuse('tree', `file ${index}: ${name}`)
    const key = foldKey(name.path)
    if (seen.has(key)) return refuse('tree', `file ${index}: a path is given twice`)
    seen.add(key)
    clean.push({ path: entry.path, bytes: entry.bytes, sha256: entry.sha256 })
  }
  if (treeSha256(clean) !== file.treeSha256) return refuse('tree', 'the tree hash differs from the pinned tree hash')
  return { ok: true }
}

// ---------------------------------------------------------------------------------------------------------------
// 6. Pre-start check
// ---------------------------------------------------------------------------------------------------------------

export interface InstalledFileRecord {
  path: string
  bytes: number
  sha256: Sha256
}

export interface InstalledComponentRecord {
  version: string
  files: InstalledFileRecord[]
}

export interface StartReads {
  sha256(absPath: string): Promise<Sha256>
  size(absPath: string): Promise<number | null> // null: missing or not a plain file
}

/** How many sizes are asked for at once. */
const SIZE_READS_AT_ONCE = 16

/** A record path starts with the folder its file unpacks to, so the length rule applies to what comes after it. */
function recordPathCap(path: string): number {
  const cut = path.indexOf('/')
  return cut < 0 ? MAX_PATH_CHARS : MAX_PATH_CHARS + cut + 1
}

/** True for one plain folder or file name out of the manifest: one segment that passes the name rules. */
function isOneSegment(name: unknown): name is string {
  const checked = checkName(name, false, MAX_PATH_CHARS)
  return typeof checked !== 'string' && !checked.path.includes('/')
}

async function beforeStart(
  component: AddonManifestComponent,
  installed: InstalledComponentRecord,
  toolsDir: string,
  reads: StartReads,
  extra: readonly InstalledFileRecord[] | undefined
): Promise<Verdict> {
  if (typeof component !== 'object' || component === null) return refuse('changed', 'no component')
  if (typeof component.launcher !== 'string') return refuse('unpinned', 'the component has nothing to start')
  if (!Array.isArray(component.files)) return refuse('unpinned', 'the component has no file list')
  const manifestFiles: readonly AddonManifestFile[] = component.files
  for (const file of manifestFiles) {
    const pinned = checkPinned(file)
    if (!pinned.ok) return refuse('unpinned', pinned.detail)
    if (!isOneSegment(file.unpackTo)) return refuse('changed', 'a manifest folder name is not a plain name')
    if (file.archive === 'none' && !isOneSegment(file.name)) return refuse('changed', 'a manifest file name is not a plain name')
  }
  if (typeof toolsDir !== 'string' || toolsDir === '' || !isAbsolute(toolsDir)) {
    return refuse('changed', 'the tools folder is not an absolute path')
  }

  // The installed record is read from the disk, so its shape is checked like any other outside input.
  if (typeof installed !== 'object' || installed === null) return refuse('changed', 'no installed record')
  if (typeof installed.version !== 'string' || !Array.isArray(installed.files)) return refuse('changed', 'the installed record is malformed')
  if (typeof component.version !== 'string' || component.version === '' || installed.version !== component.version) {
    return refuse('changed', 'the installed version is not the manifest version')
  }

  const byPath = new Map<string, InstalledFileRecord>()
  const taken = new Set<string>() // folded keys of every record and extra path
  const recordList: readonly unknown[] = installed.files
  for (let index = 0; index < recordList.length; index += 1) {
    const record = recordList[index]
    if (!isFileRecord(record)) return refuse('changed', `record ${index}: not a path, a size and a SHA-256`)
    const name = checkName(record.path, false, recordPathCap(record.path))
    if (typeof name === 'string') return refuse('changed', `record ${index}: ${name}`)
    const key = foldKey(name.path)
    if (taken.has(key)) return refuse('changed', `record ${index}: a path is recorded twice`)
    taken.add(key)
    byPath.set(name.path, { path: name.path, bytes: record.bytes, sha256: record.sha256 })
  }

  // The records must prove the manifest, and nothing more. Plain files claim their exact path first, then each
  // zip claims everything below its own folder ('blender/' never matches 'blender-skills/'), then nothing may be
  // left. All matching is exact, case included: a record under another spelling is not the manifest's folder.
  const unclaimed = new Map(byPath)
  for (const file of manifestFiles) {
    if (file.archive !== 'none') continue
    const expected = `${file.unpackTo}/${file.name}`
    const record = unclaimed.get(expected)
    if (record === undefined) return refuse('changed', 'a manifest file has no record')
    if (record.bytes !== file.bytes || record.sha256 !== file.sha256) return refuse('changed', "a record differs from the manifest's file")
    unclaimed.delete(expected)
  }
  for (const file of manifestFiles) {
    if (file.archive !== 'zip') continue
    const prefix = `${file.unpackTo}/`
    const tree: TreeEntry[] = []
    for (const [path, record] of unclaimed) {
      if (!path.startsWith(prefix)) continue
      tree.push({ path: path.slice(prefix.length), bytes: record.bytes, sha256: record.sha256 })
      unclaimed.delete(path)
    }
    if (!isHash(file.treeSha256) || treeSha256(tree) !== file.treeSha256) {
      return refuse('changed', "the records do not give a zip's pinned tree hash")
    }
  }
  if (unclaimed.size !== 0) return refuse('changed', 'a record belongs to no manifest file')

  const launcher = byPath.get(component.launcher)
  if (launcher === undefined) return refuse('changed', 'the launcher is not one of the recorded files')

  const extras: InstalledFileRecord[] = []
  if (extra !== undefined) {
    if (!Array.isArray(extra)) return refuse('changed', 'the extra files are not a list')
    const extraList: readonly unknown[] = extra
    for (let index = 0; index < extraList.length; index += 1) {
      const record = extraList[index]
      if (!isFileRecord(record)) return refuse('changed', `extra ${index}: not a path, a size and a SHA-256`)
      const name = checkName(record.path, false, recordPathCap(record.path))
      if (typeof name === 'string') return refuse('changed', `extra ${index}: ${name}`)
      const key = foldKey(name.path)
      if (taken.has(key)) return refuse('changed', `extra ${index}: the path is already recorded`)
      taken.add(key)
      extras.push({ path: name.path, bytes: record.bytes, sha256: record.sha256 })
    }
  }

  // Only now is the disk read. Every path passed the name rules, so no segment can climb out of the tools folder.
  const absolute = (path: string): string => join(toolsDir, ...path.split('/'))
  if ((await reads.sha256(absolute(launcher.path))) !== launcher.sha256) {
    return refuse('changed', 'the launcher is not the file that was installed')
  }
  for (const record of extras) {
    if ((await reads.sha256(absolute(record.path))) !== record.sha256) return refuse('changed', 'an extra file is not the pinned file')
  }
  const others = [...byPath.values()].filter((record) => record !== launcher)
  for (let start = 0; start < others.length; start += SIZE_READS_AT_ONCE) {
    const group = others.slice(start, start + SIZE_READS_AT_ONCE)
    const sizes = await Promise.all(group.map(async (record) => await reads.size(absolute(record.path))))
    for (let index = 0; index < group.length; index += 1) {
      if (!isCount(sizes[index]) || sizes[index] !== group[index]?.bytes) {
        return refuse('changed', 'an installed file is missing or its size changed')
      }
    }
  }
  return { ok: true }
}

/**
 * Right before a component's launcher is started (plan 2.1): the records must prove the manifest, the launcher is
 * hashed again, every extra file is hashed again, and every other file is checked by size. Never throws: a read
 * that fails is a refusal.
 */
export async function checkBeforeStart(
  component: AddonManifestComponent,
  installed: InstalledComponentRecord,
  toolsDir: string,
  reads: StartReads,
  extra?: readonly InstalledFileRecord[]
): Promise<Verdict> {
  try {
    return await beforeStart(component, installed, toolsDir, reads, extra)
  } catch {
    return refuse('changed', 'a check could not be completed')
  }
}

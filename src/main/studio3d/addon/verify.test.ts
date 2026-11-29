// @vitest-environment node
// The add-on installer's verdicts (docs/plan/v0.6.0-3d-creator.md, section 2.1). Every case here is made up in
// memory: nothing is downloaded and nothing on the disk is read.
import { createHash } from 'node:crypto'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import type { Sha256 } from '../../../shared/model.ts'
import type { AddonManifestComponent, AddonManifestFile } from './manifest.ts'
import { ADDON_HOSTS, ADDON_MANIFEST } from './manifest.ts'
import type { InstalledComponentRecord, InstalledFileRecord, StartReads, TreeEntry, ZipListingEntry } from './verify.ts'
import {
  checkArchiveListing,
  checkBeforeStart,
  checkDownloadUrl,
  checkDownloadedFile,
  checkFirstUrl,
  checkPartSize,
  checkPinned,
  checkRedirect,
  checkTree,
  treeSha256
} from './verify.ts'

const HEX_A = 'a'.repeat(64)
const HEX_B = 'b'.repeat(64)
const HEX_C = 'c'.repeat(64)
const HEX_D = 'd'.repeat(64)
const URL_OK = 'https://github.com/owner/tool/releases/download/1.0/tool.zip'

function plainFile(over: Partial<AddonManifestFile> = {}): AddonManifestFile {
  return {
    name: 'weights.gguf',
    url: 'https://huggingface.co/owner/model/resolve/abc/weights.gguf',
    mirrorUrl: null,
    bytes: 1000,
    sha256: HEX_A,
    archive: 'none',
    unpackTo: 'weights',
    entries: null,
    unpackedBytes: null,
    treeSha256: null,
    pinNote: null,
    ...over
  }
}

function zipFile(over: Partial<AddonManifestFile> = {}): AddonManifestFile {
  return {
    name: 'tool.zip',
    url: URL_OK,
    mirrorUrl: null,
    bytes: 500,
    sha256: HEX_B,
    archive: 'zip',
    unpackTo: 'tool',
    entries: 2,
    unpackedBytes: 20,
    treeSha256: HEX_C,
    pinNote: null,
    ...over
  }
}

const UNIX = (3 << 8) | 20
const DOS = 20
const NTFS = (10 << 8) | 20
const OSX = (19 << 8) | 20
const mode = (bits: number): number => (bits * 0x10000) % 0x100000000

function entry(name: string, over: Partial<ZipListingEntry> = {}): ZipListingEntry {
  return {
    name,
    versionMadeBy: UNIX,
    externalAttributes: mode(0o100644),
    flags: 0x800,
    method: 8,
    compressedSize: 4,
    uncompressedSize: 10,
    ...over
  }
}

function dirEntry(name: string, over: Partial<ZipListingEntry> = {}): ZipListingEntry {
  return entry(name, { externalAttributes: mode(0o040755) + 0x10, method: 0, compressedSize: 0, uncompressedSize: 0, ...over })
}

/** A pinned zip whose entry count and unpacked bytes match the listing, so only the entries themselves decide. */
function pinFor(entries: readonly ZipListingEntry[]): AddonManifestFile {
  const sized = (size: unknown): number => (typeof size === 'number' && Number.isSafeInteger(size) && size >= 0 ? size : 0)
  const sum = entries.reduce((total, one) => total + sized(one.uncompressedSize), 0)
  return zipFile({ entries: entries.length, unpackedBytes: sum })
}

const list = (entries: readonly ZipListingEntry[]) => checkArchiveListing(pinFor(entries), entries)

describe('checkPinned', () => {
  it('allows a file whose every needed value is pinned', () => {
    expect(checkPinned(plainFile())).toEqual({ ok: true })
    expect(checkPinned(zipFile())).toEqual({ ok: true })
    expect(checkPinned(plainFile({ bytes: 0 }))).toEqual({ ok: true })
  })

  it.each<[string, AddonManifestFile]>([
    ['bytes null', plainFile({ bytes: null })],
    ['sha256 null', plainFile({ sha256: null })],
    ['sha256 upper case', plainFile({ sha256: 'A'.repeat(64) })],
    ['sha256 too short', plainFile({ sha256: 'a'.repeat(63) })],
    ['sha256 too long', plainFile({ sha256: 'a'.repeat(65) })],
    ['sha256 not hex', plainFile({ sha256: 'g'.repeat(64) })],
    ['sha256 with a newline', plainFile({ sha256: `${'a'.repeat(64)}\n` })],
    ['sha256 not a string', plainFile({ sha256: 5 as unknown as Sha256 })],
    ['bytes negative', plainFile({ bytes: -1 })],
    ['bytes a fraction', plainFile({ bytes: 1.5 })],
    ['bytes NaN', plainFile({ bytes: Number.NaN })],
    ['bytes Infinity', plainFile({ bytes: Number.POSITIVE_INFINITY })],
    ['bytes past the safe range', plainFile({ bytes: 2 ** 53 })],
    ['bytes a string', plainFile({ bytes: '10' as unknown as number })],
    ['zip without entries', zipFile({ entries: null })],
    ['zip without unpackedBytes', zipFile({ unpackedBytes: null })],
    ['zip without treeSha256', zipFile({ treeSha256: null })],
    ['zip with a bad treeSha256', zipFile({ treeSha256: 'xyz' })],
    ['zip with negative entries', zipFile({ entries: -1 })],
    ['zip with NaN unpackedBytes', zipFile({ unpackedBytes: Number.NaN })],
    ['an archive kind it does not know', plainFile({ archive: 'tar' as unknown as 'zip' })]
  ])('refuses %s', (_what, file) => {
    const verdict = checkPinned(file)
    expect(verdict.ok).toBe(false)
    if (!verdict.ok) expect(verdict.why).toBe('unpinned')
  })

  it('refuses something that is not a file record at all', () => {
    expect(checkPinned(null as unknown as AddonManifestFile).ok).toBe(false)
    expect(checkPinned(undefined as unknown as AddonManifestFile).ok).toBe(false)
  })
})

describe('checkDownloadUrl', () => {
  it('allows https on each listed host', () => {
    for (const host of ADDON_HOSTS) expect(checkDownloadUrl(`https://${host}/a/b.zip?x=1`)).toEqual({ ok: true })
    expect(checkDownloadUrl('https://github.com:443/a')).toEqual({ ok: true })
    expect(checkDownloadUrl('https://GitHub.com/a')).toEqual({ ok: true })
  })

  it.each([
    ['plain http', 'http://github.com/a'],
    ['another scheme', 'ftp://github.com/a'],
    ['a file URL', 'file:///C:/a'],
    ['a data URL', 'data:text/plain,hello'],
    ['a user name', 'https://user@github.com/a'],
    ['a user name and password', 'https://user:pw@github.com/a'],
    ['an empty user name with a password', 'https://:pw@github.com/a'],
    ['the host hidden behind a user name', 'https://github.com@evil.example/a'],
    ['another port', 'https://github.com:8443/a'],
    ['port 80', 'https://github.com:80/a'],
    ['a host that only ends the same', 'https://evilgithub.com/a'],
    ['a sub-domain of a listed host', 'https://api.github.com/a'],
    ['a host that is not listed', 'https://downloads.example.org/a'],
    ['a listed host as a prefix', 'https://github.com.evil.io/a'],
    ['a trailing dot on the host', 'https://github.com./a'],
    ['an IP address', 'https://140.82.112.3/a'],
    ['a look-alike letter in the host', 'https://g\u0456thub.com/a'],
    ['no host', 'https:///a'],
    ['a relative URL', '/a/b.zip'],
    ['an empty string', ''],
    ['text that is not a URL', 'not a url'],
    ['a backslash', 'https://github.com\\@evil.example/a'],
    ['a leading space', ' https://github.com/a'],
    ['a tab inside', 'https://git\thub.com/a'],
    ['a newline inside', 'https://github.com/a\nb'],
    ['a NUL inside', 'https://github.com/a\u0000b']
  ])('refuses %s', (_what, url) => {
    const verdict = checkDownloadUrl(url)
    expect(verdict.ok).toBe(false)
    if (!verdict.ok) expect(verdict.why).toBe('url')
  })

  it('refuses a value that is not a string', () => {
    expect(checkDownloadUrl(null as unknown as string).ok).toBe(false)
    expect(checkDownloadUrl(new URL(URL_OK) as unknown as string).ok).toBe(false)
  })

  it('keeps the path, query and user part of a refused URL out of the detail', () => {
    const verdict = checkDownloadUrl('https://secretuser:secretpw@evil.example/private/path?token=SECRETTOKEN#frag')
    expect(verdict.ok).toBe(false)
    if (!verdict.ok) {
      expect(verdict.detail).not.toMatch(/secret|SECRETTOKEN|private|frag/)
    }
  })
})

describe('checkFirstUrl', () => {
  it("allows the URL of every file the real manifest pins", () => {
    for (const component of ADDON_MANIFEST.components) {
      for (const file of component.files) {
        if (file.sha256 === null) continue
        expect(checkDownloadUrl(file.url), file.name).toEqual({ ok: true })
        if (file.mirrorUrl !== null) expect(checkDownloadUrl(file.mirrorUrl), file.name).toEqual({ ok: true })
      }
    }
  })

  it("allows exactly the file's own URL, or its mirror", () => {
    expect(checkFirstUrl(zipFile(), URL_OK)).toEqual({ ok: true })
    const mirrored = zipFile({ mirrorUrl: 'https://huggingface.co/mirror/tool.zip' })
    expect(checkFirstUrl(mirrored, 'https://huggingface.co/mirror/tool.zip')).toEqual({ ok: true })
    expect(checkFirstUrl(mirrored, URL_OK)).toEqual({ ok: true })
  })

  it('refuses any other URL, even on a listed host', () => {
    for (const url of [`${URL_OK}?x=1`, `${URL_OK}#x`, URL_OK.replace('github.com', 'GitHub.com'), 'https://github.com/other.zip', '']) {
      const verdict = checkFirstUrl(zipFile(), url)
      expect(verdict.ok, url).toBe(false)
      if (!verdict.ok) expect(verdict.why).toBe('url')
    }
    expect(checkFirstUrl(zipFile({ mirrorUrl: null }), null as unknown as string).ok).toBe(false)
  })

  it("refuses the file's own URL when that URL is not allowed", () => {
    for (const url of ['http://github.com/tool.zip', 'https://downloads.example.org/owner/tool/zip/abc', 'https://evil.example/tool.zip']) {
      const verdict = checkFirstUrl(zipFile({ url }), url)
      expect(verdict.ok, url).toBe(false)
      if (!verdict.ok) expect(verdict.why).toBe('url')
      const viaMirror = checkFirstUrl(zipFile({ mirrorUrl: url }), url)
      expect(viaMirror.ok, url).toBe(false)
    }
  })

  it('refuses a file that is not pinned: an unpinned file is never downloaded', () => {
    const verdict = checkFirstUrl(zipFile({ sha256: null }), URL_OK)
    expect(verdict).toMatchObject({ ok: false, why: 'unpinned' })
    expect(checkFirstUrl(zipFile({ treeSha256: null }), URL_OK)).toMatchObject({ ok: false, why: 'unpinned' })
  })
})

describe('checkRedirect', () => {
  it('allows a redirect to a listed host and gives the full URL back', () => {
    expect(checkRedirect(URL_OK, 'https://release-assets.githubusercontent.com/asset/1?sig=abc')).toEqual({
      ok: true,
      url: 'https://release-assets.githubusercontent.com/asset/1?sig=abc'
    })
  })

  it('resolves a relative location against where it came from', () => {
    expect(checkRedirect('https://huggingface.co/a/b/c.gguf', '/api/resolve-cache/x.gguf')).toEqual({
      ok: true,
      url: 'https://huggingface.co/api/resolve-cache/x.gguf'
    })
    expect(checkRedirect('https://huggingface.co/a/b/c.gguf', 'd.gguf')).toEqual({ ok: true, url: 'https://huggingface.co/a/b/d.gguf' })
    expect(checkRedirect('https://huggingface.co/a/b/c.gguf', '//us.aws.cdn.hf.co/x')).toEqual({
      ok: true,
      url: 'https://us.aws.cdn.hf.co/x'
    })
  })

  it.each<[string, string | null]>([
    ['no location', null],
    ['an empty location', ''],
    ['another host', 'https://evil.example/x'],
    ['another host, scheme left out', '//evil.example/x'],
    ['plain http on a listed host', 'http://github.com/x'],
    ['a user name', 'https://user:pw@github.com/x'],
    ['another port', 'https://github.com:8443/x'],
    ['a trailing-dot host', 'https://github.com./x'],
    ['a look-alike host', 'https://github.com.evil.io/x'],
    ['a sub-domain', 'https://objects.github.com/x'],
    ['a script URL', 'javascript:alert(1)'],
    ['a file URL', 'file:///C:/Windows/x'],
    ['a backslash host trick', 'https:\\\\evil.example\\x'],
    ['text that does not parse', 'https://[bad']
  ])('refuses %s', (_what, location) => {
    const verdict = checkRedirect(URL_OK, location)
    expect(verdict.ok).toBe(false)
    if (!verdict.ok) expect(verdict.why).toBe('redirect')
  })

  it('refuses when the place it came from is not allowed either', () => {
    expect(checkRedirect('https://evil.example/a', '/b').ok).toBe(false)
    expect(checkRedirect('http://github.com/a', '/b').ok).toBe(false)
    expect(checkRedirect('not a url', 'https://github.com/b').ok).toBe(false)
    expect(checkRedirect(null as unknown as string, 'https://github.com/b').ok).toBe(false)
    expect(checkRedirect(URL_OK, 5 as unknown as string).ok).toBe(false)
  })

  it('keeps a signed query out of the detail', () => {
    const verdict = checkRedirect(URL_OK, 'https://evil.example/x?X-Amz-Signature=SECRETSIG')
    expect(verdict.ok).toBe(false)
    if (!verdict.ok) expect(verdict.detail).not.toContain('SECRETSIG')
  })
})

describe('checkPartSize', () => {
  it('allows a part no larger than the pinned size', () => {
    expect(checkPartSize(plainFile({ bytes: 1000 }), 0)).toEqual({ ok: true })
    expect(checkPartSize(plainFile({ bytes: 1000 }), 999)).toEqual({ ok: true })
    expect(checkPartSize(plainFile({ bytes: 1000 }), 1000)).toEqual({ ok: true })
  })

  it('refuses a part larger than the pinned size', () => {
    expect(checkPartSize(plainFile({ bytes: 1000 }), 1001)).toMatchObject({ ok: false, why: 'size' })
  })

  it.each([Number.NaN, -1, 1.5, Number.POSITIVE_INFINITY, 2 ** 53, '10' as unknown as number, null as unknown as number])(
    'refuses the size %s',
    (size) => {
      expect(checkPartSize(plainFile({ bytes: 1000 }), size)).toMatchObject({ ok: false, why: 'size' })
    }
  )

  it('refuses a file that is not pinned', () => {
    expect(checkPartSize(plainFile({ bytes: null }), 0)).toMatchObject({ ok: false, why: 'unpinned' })
    expect(checkPartSize(plainFile({ sha256: null }), 0)).toMatchObject({ ok: false, why: 'unpinned' })
    expect(checkPartSize(zipFile({ treeSha256: null }), 0)).toMatchObject({ ok: false, why: 'unpinned' })
  })
})

describe('checkDownloadedFile', () => {
  it('allows the exact size and hash', () => {
    expect(checkDownloadedFile(plainFile(), { bytes: 1000, sha256: HEX_A })).toEqual({ ok: true })
  })

  it('refuses another size, then another hash', () => {
    expect(checkDownloadedFile(plainFile(), { bytes: 999, sha256: HEX_A })).toMatchObject({ ok: false, why: 'size' })
    expect(checkDownloadedFile(plainFile(), { bytes: 1001, sha256: HEX_A })).toMatchObject({ ok: false, why: 'size' })
    expect(checkDownloadedFile(plainFile(), { bytes: 1000, sha256: HEX_B })).toMatchObject({ ok: false, why: 'sha256' })
    expect(checkDownloadedFile(plainFile(), { bytes: 999, sha256: HEX_B })).toMatchObject({ ok: false, why: 'size' })
    expect(checkDownloadedFile(plainFile(), { bytes: 1000, sha256: HEX_A.toUpperCase() })).toMatchObject({ ok: false, why: 'sha256' })
    expect(checkDownloadedFile(plainFile(), { bytes: 1000, sha256: `${HEX_A} ` })).toMatchObject({ ok: false, why: 'sha256' })
  })

  it('refuses a result with a missing or wrong-typed value', () => {
    expect(checkDownloadedFile(plainFile(), { bytes: Number.NaN, sha256: HEX_A }).ok).toBe(false)
    expect(checkDownloadedFile(plainFile(), { bytes: '1000' as unknown as number, sha256: HEX_A }).ok).toBe(false)
    expect(checkDownloadedFile(plainFile(), { bytes: 1000, sha256: undefined as unknown as Sha256 }).ok).toBe(false)
    expect(checkDownloadedFile(plainFile(), null as unknown as { bytes: number; sha256: Sha256 }).ok).toBe(false)
  })

  it('refuses a file that is not pinned, whatever was downloaded', () => {
    expect(checkDownloadedFile(plainFile({ sha256: null }), { bytes: 1000, sha256: null as unknown as Sha256 })).toMatchObject({
      ok: false,
      why: 'unpinned'
    })
    expect(checkDownloadedFile(plainFile({ bytes: null }), { bytes: null as unknown as number, sha256: HEX_A })).toMatchObject({
      ok: false,
      why: 'unpinned'
    })
    expect(checkDownloadedFile(zipFile({ treeSha256: null }), { bytes: 500, sha256: HEX_B })).toMatchObject({ ok: false, why: 'unpinned' })
  })
})

describe('checkArchiveListing', () => {
  it('plans a plain listing: files by index, folders with parents first', () => {
    const entries = [
      dirEntry('top/'),
      entry('top/readme.txt'),
      entry('top/bin/tool.exe', { method: 0, compressedSize: 10 }),
      entry('top/bin/lib/deep/x.dll'),
      dirEntry('top/empty/')
    ]
    expect(list(entries)).toEqual({
      ok: true,
      files: [
        { index: 1, path: 'top/readme.txt', bytes: 10 },
        { index: 2, path: 'top/bin/tool.exe', bytes: 10 },
        { index: 3, path: 'top/bin/lib/deep/x.dll', bytes: 10 }
      ],
      dirs: ['top', 'top/bin', 'top/bin/lib', 'top/bin/lib/deep', 'top/empty']
    })
  })

  it('takes a folder entry that comes after its own files, and lists each folder once', () => {
    const result = list([entry('a/b/x.txt'), dirEntry('a/b/'), dirEntry('a/'), entry('a/y.txt')])
    expect(result).toMatchObject({ ok: true, dirs: ['a', 'a/b'] })
  })

  it('takes listings written on DOS, NTFS and OS X hosts, and an empty file', () => {
    expect(list([entry('a.txt', { versionMadeBy: DOS, externalAttributes: 0x20 })]).ok).toBe(true)
    expect(list([entry('a.txt', { versionMadeBy: NTFS, externalAttributes: 0x20 })]).ok).toBe(true)
    expect(list([entry('a.txt', { versionMadeBy: OSX })]).ok).toBe(true)
    expect(list([entry('a.txt', { externalAttributes: 0 })]).ok).toBe(true)
    expect(list([dirEntry('d/', { versionMadeBy: DOS, externalAttributes: 0x10 })]).ok).toBe(true)
    expect(list([entry('empty.txt', { method: 0, compressedSize: 0, uncompressedSize: 0 })]).ok).toBe(true)
    expect(list([entry('caf\u00e9/na\u00efve file (1).txt')]).ok).toBe(true)
    // Names that only look like device names are plain names.
    expect(list([entry('config/console.txt'), entry('COM10.txt'), entry('nul1'), entry('aux_file'), entry('lpt.txt')]).ok).toBe(true)
    expect(list([entry(`${'d/'.repeat(90)}${'x'.repeat(20)}`)]).ok).toBe(true) // exactly 200
  })

  it('refuses a file that is not a pinned zip', () => {
    const entries = [entry('a.txt'), entry('b.txt')]
    expect(checkArchiveListing(zipFile({ treeSha256: null }), entries)).toMatchObject({ ok: false, why: 'unpinned' })
    expect(checkArchiveListing(zipFile({ sha256: null }), entries)).toMatchObject({ ok: false, why: 'unpinned' })
    expect(checkArchiveListing(zipFile({ entries: null }), entries)).toMatchObject({ ok: false, why: 'unpinned' })
    expect(checkArchiveListing(plainFile(), entries)).toMatchObject({ ok: false, why: 'unpinned' })
  })

  it('refuses another entry count or another unpacked total', () => {
    const entries = [entry('a.txt'), entry('b.txt')]
    expect(checkArchiveListing(zipFile({ entries: 2, unpackedBytes: 20 }), entries).ok).toBe(true)
    expect(checkArchiveListing(zipFile({ entries: 3, unpackedBytes: 20 }), entries)).toMatchObject({ ok: false, why: 'archive' })
    expect(checkArchiveListing(zipFile({ entries: 1, unpackedBytes: 20 }), entries)).toMatchObject({ ok: false, why: 'archive' })
    expect(checkArchiveListing(zipFile({ entries: 2, unpackedBytes: 21 }), entries)).toMatchObject({ ok: false, why: 'archive' })
    expect(checkArchiveListing(zipFile({ entries: 2, unpackedBytes: 19 }), entries)).toMatchObject({ ok: false, why: 'archive' })
    expect(checkArchiveListing(zipFile({ entries: 0, unpackedBytes: 0 }), 'ab' as unknown as ZipListingEntry[]).ok).toBe(false)
    expect(checkArchiveListing(zipFile({ entries: 1, unpackedBytes: 0 }), [undefined as unknown as ZipListingEntry]).ok).toBe(false)
  })

  it.each<[string, Partial<ZipListingEntry>]>([
    ['a negative size', { uncompressedSize: -1 }],
    ['a NaN size', { uncompressedSize: Number.NaN }],
    ['a fractional size', { uncompressedSize: 1.5 }],
    ['an unsafe size', { uncompressedSize: 2 ** 53 }],
    ['a size that is a string', { uncompressedSize: '10' as unknown as number }],
    ['a negative packed size', { compressedSize: -1 }],
    ['a NaN packed size', { compressedSize: Number.NaN }],
    ['flags that are not a number', { flags: undefined as unknown as number }],
    ['flags out of range', { flags: 0x10000 }],
    ['a method that is not a whole number', { method: 8.5 }],
    ['attributes out of range', { externalAttributes: 2 ** 32 }],
    ['negative attributes', { externalAttributes: -1 }],
    ['a made-by value out of range', { versionMadeBy: 0x10000 }],
    ['a made-by value that is NaN', { versionMadeBy: Number.NaN }]
  ])('refuses an entry with %s', (_what, over) => {
    const entries = [entry('a.txt', over)]
    expect(list(entries)).toMatchObject({ ok: false, why: 'archive' })
  })

  it('refuses a total that leaves the safe range', () => {
    const entries = [entry('a.txt', { uncompressedSize: 2 ** 52 }), entry('b.txt', { uncompressedSize: 2 ** 52 })]
    expect(checkArchiveListing(zipFile({ entries: 2, unpackedBytes: 2 ** 53 }), entries).ok).toBe(false)
  })

  it.each<[string, string]>([
    ['an empty name', ''],
    ['an absolute path', '/etc/passwd'],
    ['an absolute folder', '/'],
    ['a leading backslash', '\\Windows\\x.dll'],
    ['a backslash inside', 'a\\b.txt'],
    ['a backslash climb', '..\\..\\x.txt'],
    ['a drive prefix', 'C:/Windows/x.dll'],
    ['a drive prefix without a slash', 'C:x.dll'],
    ['a drive prefix deeper in', 'a/C:/x.dll'],
    ['a stream colon', 'a.txt:hidden'],
    ['a stream colon with a type', 'a.txt::$DATA'],
    ['a climb at the start', '../x.txt'],
    ['a climb in the middle', 'a/../../x.txt'],
    ['a climb at the end', 'a/..'],
    ['a climbing folder', 'a/../'],
    ['a dot segment', './x.txt'],
    ['a dot segment inside', 'a/./x.txt'],
    ['only a dot', '.'],
    ['only two dots', '..'],
    ['an empty segment', 'a//x.txt'],
    ['two trailing slashes', 'a//'],
    ['a NUL', 'a\u0000.txt'],
    ['a newline', 'a\nb.txt'],
    ['a tab', 'a\tb.txt'],
    ['a carriage return', 'a\rb.txt'],
    ['an escape character', 'a\u001bb.txt'],
    ['a DEL', 'a\u007fb.txt'],
    ['a less-than sign', 'a<b.txt'],
    ['a greater-than sign', 'a>b.txt'],
    ['a double quote', 'a"b.txt'],
    ['a pipe', 'a|b.txt'],
    ['a question mark', 'a?.txt'],
    ['a star', 'a*.txt'],
    ['a segment ending in a dot', 'a./x.txt'],
    ['a file ending in a dot', 'a/x.txt.'],
    ['a segment ending in a space', 'a /x.txt'],
    ['a file ending in a space', 'a/x.txt '],
    ['a folder ending in a space', 'a/b /'],
    ['three dots', 'a/.../x.txt'],
    ['the device CON', 'CON'],
    ['the device con in lower case', 'a/con'],
    ['the device NUL with an extension', 'a/NUL.txt'],
    ['the device NUL with two extensions', 'nul.tar.gz'],
    ['the device PRN as a folder', 'prn/x.txt'],
    ['the device AUX as a folder entry', 'a/Aux/'],
    ['the device COM1', 'COM1'],
    ['the device COM0', 'com0.log'],
    ['the device COM9', 'a/Com9.txt'],
    ['the device LPT1', 'lpt1'],
    ['the device LPT0', 'LPT0.txt'],
    ['the device LPT9', 'x/LPT9'],
    ['the device COM with a superscript one', 'COM\u00b9'],
    ['the device COM with a superscript two', 'com\u00b2.txt'],
    ['the device LPT with a superscript three', 'LPT\u00b3.txt'],
    ['a device name with a space before the extension', 'con .txt'],
    ['the console input device', 'CONIN$'],
    ['the console output device', 'a/conout$.txt'],
    ['half of a character pair', 'a\ud800b.txt'],
    ['the other half of a character pair', 'a\udc00b.txt'],
    ['a path over 200 characters', `${'d/'.repeat(90)}${'x'.repeat(21)}`],
    ['a folder path over 200 characters', `${'d/'.repeat(100)}x/`]
  ])('refuses %s in a name', (_what, name) => {
    const one = name.endsWith('/') ? dirEntry(name) : entry(name)
    const entries = [entry('ok.txt'), one]
    expect(list(entries), JSON.stringify(name)).toMatchObject({ ok: false, why: 'archive' })
  })

  it('refuses a name that is not a string', () => {
    expect(list([entry(5 as unknown as string)]).ok).toBe(false)
    expect(list([entry(undefined as unknown as string)]).ok).toBe(false)
  })

  it.each<[string, ZipListingEntry]>([
    ['a Unix symbolic link', entry('link', { externalAttributes: mode(0o120777) })],
    ['a symbolic link from an OS X host', entry('link', { versionMadeBy: OSX, externalAttributes: mode(0o120777) })],
    ['a symbolic link from a host that says DOS', entry('link', { versionMadeBy: DOS, externalAttributes: mode(0o120777) })],
    ['a named pipe', entry('pipe', { externalAttributes: mode(0o010644) })],
    ['a character device', entry('dev', { externalAttributes: mode(0o020644) })],
    ['a block device', entry('dev', { externalAttributes: mode(0o060644) })],
    ['a socket', entry('sock', { externalAttributes: mode(0o140644) })],
    ['a Windows reparse point', entry('junction', { versionMadeBy: NTFS, externalAttributes: 0x400 })],
    ['a reparse point on a Unix host', entry('junction', { externalAttributes: mode(0o100644) + 0x400 })],
    ['a reparse point that is a folder', dirEntry('junction/', { versionMadeBy: NTFS, externalAttributes: 0x410 })],
    ['a folder with bytes in it', dirEntry('d/', { uncompressedSize: 1 })],
    ['a Unix folder without the slash', entry('d', { externalAttributes: mode(0o040755), uncompressedSize: 0 })],
    ['a DOS folder without the slash', entry('d', { versionMadeBy: DOS, externalAttributes: 0x10, uncompressedSize: 0 })],
    ['an encrypted entry', entry('a.txt', { flags: 0x801 })],
    ['a strongly encrypted entry', entry('a.txt', { flags: 0x840 })],
    ['an entry with a hidden listing', entry('a.txt', { flags: 0x2800 })],
    ['a deflate64 entry', entry('a.txt', { method: 9 })],
    ['a bzip2 entry', entry('a.txt', { method: 12 })],
    ['an lzma entry', entry('a.txt', { method: 14 })],
    ['a zstd entry', entry('a.txt', { method: 93 })],
    ['an AES entry', entry('a.txt', { method: 99 })],
    ['a stored entry whose two sizes differ', entry('a.txt', { method: 0, compressedSize: 9, uncompressedSize: 10 })],
    ['a stored entry that claims to grow', entry('a.txt', { method: 0, compressedSize: 10, uncompressedSize: 1000 })]
  ])('refuses %s', (_what, bad) => {
    expect(list([entry('ok.txt'), bad])).toMatchObject({ ok: false, why: 'archive' })
  })

  it.each<[string, ZipListingEntry[]]>([
    ['the same file twice', [entry('a/x.txt'), entry('a/x.txt')]],
    ['two files that differ only in case', [entry('a/x.txt'), entry('a/X.TXT')]],
    ['two files whose folders differ only in case', [entry('a/x.txt'), entry('A/x.txt')]],
    ['two folders spelled in different case', [entry('Lib/x.txt'), entry('lib/y.txt')]],
    ['a folder entry and a parent spelled in different case', [dirEntry('Lib/'), entry('lib/y.txt')]],
    ['the same folder twice', [dirEntry('a/'), dirEntry('a/')]],
    ['two folder entries that differ only in case', [dirEntry('a/'), dirEntry('A/')]],
    ['a file and a folder of one name', [entry('a'), dirEntry('a/')]],
    ['a folder and a file of one name', [dirEntry('a/'), entry('a')]],
    ['a file and a folder that differ only in case', [entry('readme'), dirEntry('README/')]],
    ['a file that is also a parent', [entry('a'), entry('a/x.txt')]],
    ['a parent that is also a file', [entry('a/x.txt'), entry('a')]],
    ['a file that is a parent in another case', [entry('a/b/x.txt'), entry('A/B')]],
    ['two names that differ only by how an accent is stored', [entry('caf\u00e9.txt'), entry('cafe\u0301.txt')]],
    ['two names that differ by a non-ASCII letter case', [entry('\u00e9t\u00e9.txt'), entry('\u00c9T\u00c9.txt')]],
    ['two names that differ by the Kelvin sign', [entry('k.txt'), entry('\u212a.txt')]],
    ['two names that differ by sharp s', [entry('stra\u00dfe.txt'), entry('STRASSE.txt')]]
  ])('refuses %s', (_what, entries) => {
    expect(list(entries)).toMatchObject({ ok: false, why: 'archive' })
  })

  it('refuses the whole listing for one bad entry, wherever it sits', () => {
    const good = Array.from({ length: 50 }, (_unused, i) => entry(`dir/file-${i}.bin`))
    expect(list(good).ok).toBe(true)
    for (const at of [0, 25, 49]) {
      const entries = [...good]
      entries[at] = entry('../escape.dll')
      const result = list(entries)
      expect(result.ok).toBe(false)
      expect(result).not.toHaveProperty('files')
      expect(result).not.toHaveProperty('dirs')
    }
  })

  it('keeps entry names out of the detail', () => {
    const result = list([entry('SECRETNAME/../x.txt')])
    expect(result.ok).toBe(false)
    if (!result.ok) expect(result.detail).not.toContain('SECRETNAME')
  })
})

describe('treeSha256', () => {
  it('hashes the sorted "path, tab, size, tab, sha256, newline" lines', () => {
    const expected = createHash('sha256')
      .update(`a/x.dll\t10\t${'b'.repeat(64)}\nb.txt\t3\t${'a'.repeat(64)}\n`, 'utf8')
      .digest('hex')
    expect(
      treeSha256([
        { path: 'b.txt', bytes: 3, sha256: 'a'.repeat(64) },
        { path: 'a/x.dll', bytes: 10, sha256: 'b'.repeat(64) }
      ])
    ).toBe(expected)
  })

  it('does not depend on the order given, and leaves the list as it was', () => {
    const entries: TreeEntry[] = [
      { path: 'b.txt', bytes: 3, sha256: HEX_A },
      { path: 'a/x.dll', bytes: 10, sha256: HEX_B },
      { path: 'B.txt', bytes: 1, sha256: HEX_C }
    ]
    const before = JSON.stringify(entries)
    const forward = treeSha256(entries)
    expect(JSON.stringify(entries)).toBe(before)
    expect(treeSha256([...entries].reverse())).toBe(forward)
  })

  it('sorts by plain code units, not by a language order', () => {
    // 'B' (0x42) sorts before 'a' (0x61), and U+FF5E sorts before a pair (0xD83D...) in code units.
    const paths = ['a', 'B', '\u00e9', 'z', '\uff5e', '\ud83d\ude00', 'a/b', 'a.b']
    const sorted = ['B', 'a', 'a.b', 'a/b', 'z', '\u00e9', '\ud83d\ude00', '\uff5e']
    const expected = createHash('sha256')
      .update(sorted.map((path) => `${path}\t1\t${HEX_A}\n`).join(''), 'utf8')
      .digest('hex')
    expect(treeSha256(paths.map((path) => ({ path, bytes: 1, sha256: HEX_A })))).toBe(expected)
  })

  it('gives the hash of nothing for an empty tree, and another hash when anything differs', () => {
    expect(treeSha256([])).toBe(createHash('sha256').digest('hex'))
    const base = treeSha256([{ path: 'a', bytes: 1, sha256: HEX_A }])
    expect(treeSha256([{ path: 'b', bytes: 1, sha256: HEX_A }])).not.toBe(base)
    expect(treeSha256([{ path: 'a', bytes: 2, sha256: HEX_A }])).not.toBe(base)
    expect(treeSha256([{ path: 'a', bytes: 1, sha256: HEX_B }])).not.toBe(base)
  })
})

describe('checkTree', () => {
  const tree: TreeEntry[] = [
    { path: 'top/tool.exe', bytes: 10, sha256: HEX_A },
    { path: 'top/lib/x.dll', bytes: 10, sha256: HEX_B }
  ]
  const pinned = zipFile({ treeSha256: treeSha256(tree) })

  it('allows the pinned tree, in any order', () => {
    expect(checkTree(pinned, tree)).toEqual({ ok: true })
    expect(checkTree(pinned, [...tree].reverse())).toEqual({ ok: true })
  })

  it('does not compare the file count with the zip entry count, which also counts folders', () => {
    expect(checkTree(zipFile({ entries: 7, treeSha256: treeSha256(tree) }), tree)).toEqual({ ok: true })
  })

  it.each<[string, TreeEntry[]]>([
    ['a changed hash', [tree[0]!, { ...tree[1]!, sha256: HEX_C }]],
    ['a changed size', [tree[0]!, { ...tree[1]!, bytes: 11 }]],
    ['a renamed file', [tree[0]!, { ...tree[1]!, path: 'top/lib/y.dll' }]],
    ['a file in another case', [tree[0]!, { ...tree[1]!, path: 'top/lib/X.dll' }]],
    ['a missing file', [tree[0]!]],
    ['an extra file', [...tree, { path: 'top/extra.dll', bytes: 1, sha256: HEX_C }]],
    ['an empty tree', []]
  ])('refuses %s', (_what, entries) => {
    expect(checkTree(pinned, entries)).toMatchObject({ ok: false, why: 'tree' })
  })

  it('refuses a path given twice, even when one copy would match', () => {
    expect(checkTree(pinned, [...tree, tree[1]!])).toMatchObject({ ok: false, why: 'tree' })
    const twice = [tree[0]!, tree[0]!]
    expect(checkTree(zipFile({ treeSha256: treeSha256(twice) }), twice)).toMatchObject({ ok: false, why: 'tree' })
    const cased = [tree[0]!, { ...tree[0]!, path: 'TOP/TOOL.EXE' }]
    expect(checkTree(zipFile({ treeSha256: treeSha256(cased) }), cased)).toMatchObject({ ok: false, why: 'tree' })
  })

  it('refuses entries that are not well formed, even when their hash would match', () => {
    const bad: TreeEntry[][] = [
      [{ path: '../x', bytes: 1, sha256: HEX_A }],
      [{ path: 'a\tb', bytes: 1, sha256: HEX_A }],
      [{ path: 'a/', bytes: 0, sha256: HEX_A }],
      [{ path: 'a', bytes: -1, sha256: HEX_A }],
      [{ path: 'a', bytes: Number.NaN, sha256: HEX_A }],
      [{ path: 'a', bytes: 1, sha256: 'A'.repeat(64) }],
      [{ path: 'a', bytes: 1, sha256: 'abc' }],
      [{ path: 5 as unknown as string, bytes: 1, sha256: HEX_A }],
      [null as unknown as TreeEntry]
    ]
    for (const entries of bad) {
      let hash = HEX_D
      try {
        hash = treeSha256(entries)
      } catch {
        // a list the hash cannot even be taken of is refused all the same
      }
      expect(checkTree(zipFile({ treeSha256: hash }), entries), JSON.stringify(entries)).toMatchObject({ ok: false, why: 'tree' })
    }
    expect(checkTree(pinned, 'x' as unknown as TreeEntry[]).ok).toBe(false)
  })

  it('refuses a file that is not a pinned zip', () => {
    expect(checkTree(zipFile({ treeSha256: null }), tree)).toMatchObject({ ok: false, why: 'unpinned' })
    expect(checkTree(zipFile({ sha256: null, treeSha256: treeSha256(tree) }), tree)).toMatchObject({ ok: false, why: 'unpinned' })
    expect(checkTree(plainFile(), [])).toMatchObject({ ok: false, why: 'unpinned' })
    expect(checkTree(plainFile({ treeSha256: treeSha256(tree) }), tree)).toMatchObject({ ok: false, why: 'unpinned' })
  })
})

describe('checkBeforeStart', () => {
  const TOOLS = join(process.cwd(), 'no-such-folder', 'addons', 'studio3d', 'tools')
  const abs = (path: string): string => join(TOOLS, ...path.split('/'))

  const unpacked: TreeEntry[] = [
    { path: 'top/tool.exe', bytes: 100, sha256: HEX_A },
    { path: 'top/lib/x.dll', bytes: 200, sha256: HEX_B },
    { path: 'top/readme.txt', bytes: 5, sha256: HEX_C }
  ]
  const zip = zipFile({ unpackTo: 'tool', treeSha256: treeSha256(unpacked) })
  const weights = plainFile({ name: 'weights.gguf', unpackTo: 'tool-data', bytes: 1000, sha256: HEX_D })
  const config = plainFile({ name: 'config.json', unpackTo: 'tool-data', bytes: 7, sha256: HEX_C })

  function component(over: Partial<AddonManifestComponent> = {}): AddonManifestComponent {
    return {
      id: 'autoremesher',
      name: 'Tool',
      version: '1.2.0',
      license: 'MIT',
      files: [zip, weights, config],
      launcher: 'tool/top/tool.exe',
      minNvidiaDriverMajor: null,
      deferredUntil: null,
      ...over
    }
  }

  function records(): InstalledFileRecord[] {
    return [
      ...unpacked.map((one) => ({ ...one, path: `tool/${one.path}` })),
      { path: 'tool-data/weights.gguf', bytes: 1000, sha256: HEX_D },
      { path: 'tool-data/config.json', bytes: 7, sha256: HEX_C }
    ]
  }

  const installed = (files: InstalledFileRecord[] = records(), version = '1.2.0'): InstalledComponentRecord => ({ version, files })

  interface FakeDisk {
    reads: StartReads
    hashed: string[]
    sized: string[]
    files: Map<string, { bytes: number; sha256: Sha256 }>
  }

  /** A made-up disk that holds exactly what the records say, plus any extra files. */
  function disk(files: readonly InstalledFileRecord[] = records()): FakeDisk {
    const map = new Map(files.map((one) => [abs(one.path), { bytes: one.bytes, sha256: one.sha256 }]))
    const hashed: string[] = []
    const sized: string[] = []
    return {
      files: map,
      hashed,
      sized,
      reads: {
        async sha256(path) {
          hashed.push(path)
          const found = map.get(path)
          if (found === undefined) throw new Error('ENOENT')
          return found.sha256
        },
        async size(path) {
          sized.push(path)
          return map.get(path)?.bytes ?? null
        }
      }
    }
  }

  it('allows an untouched install: the launcher is hashed again, every other file is sized', async () => {
    const fake = disk()
    expect(await checkBeforeStart(component(), installed(), TOOLS, fake.reads)).toEqual({ ok: true })
    expect(fake.hashed).toEqual([abs('tool/top/tool.exe')])
    expect([...fake.sized].sort()).toEqual(
      ['tool/top/lib/x.dll', 'tool/top/readme.txt', 'tool-data/weights.gguf', 'tool-data/config.json'].map(abs).sort()
    )
  })

  it('does not depend on the order of the records', async () => {
    expect(await checkBeforeStart(component(), installed(records().reverse()), TOOLS, disk().reads)).toEqual({ ok: true })
  })

  it('refuses a component with nothing to start, or with a file that is not pinned', async () => {
    const fake = disk()
    expect(await checkBeforeStart(component({ launcher: null }), installed(), TOOLS, fake.reads)).toMatchObject({ ok: false, why: 'unpinned' })
    for (const file of [{ ...zip, treeSha256: null }, { ...zip, sha256: null }, { ...zip, entries: null }]) {
      expect(await checkBeforeStart(component({ files: [file, weights, config] }), installed(), TOOLS, fake.reads)).toMatchObject({
        ok: false,
        why: 'unpinned'
      })
    }
    expect(
      await checkBeforeStart(component({ files: [zip, { ...weights, sha256: null }, config] }), installed(), TOOLS, fake.reads)
    ).toMatchObject({ ok: false, why: 'unpinned' })
    expect(fake.hashed).toEqual([])
    expect(fake.sized).toEqual([])
  })

  it('refuses another installed version', async () => {
    expect(await checkBeforeStart(component(), installed(records(), '1.1.0'), TOOLS, disk().reads)).toMatchObject({ ok: false, why: 'changed' })
    expect(await checkBeforeStart(component(), installed(records(), ''), TOOLS, disk().reads)).toMatchObject({ ok: false, why: 'changed' })
  })

  it('refuses a launcher whose bytes changed, even at the same size', async () => {
    const fake = disk()
    fake.files.set(abs('tool/top/tool.exe'), { bytes: 100, sha256: HEX_D })
    expect(await checkBeforeStart(component(), installed(), TOOLS, fake.reads)).toMatchObject({ ok: false, why: 'changed' })
  })

  it('refuses a launcher that is gone or cannot be read', async () => {
    const fake = disk()
    fake.files.delete(abs('tool/top/tool.exe'))
    expect(await checkBeforeStart(component(), installed(), TOOLS, fake.reads)).toMatchObject({ ok: false, why: 'changed' })
  })

  it('refuses when another file changed size, is gone, or is not a plain file', async () => {
    for (const path of ['tool/top/lib/x.dll', 'tool/top/readme.txt', 'tool-data/weights.gguf', 'tool-data/config.json']) {
      const grown = disk()
      grown.files.set(abs(path), { bytes: 999_999, sha256: HEX_A })
      expect(await checkBeforeStart(component(), installed(), TOOLS, grown.reads), path).toMatchObject({ ok: false, why: 'changed' })
      const gone = disk()
      gone.files.delete(abs(path))
      expect(await checkBeforeStart(component(), installed(), TOOLS, gone.reads), path).toMatchObject({ ok: false, why: 'changed' })
    }
  })

  it('never throws: a read that fails, or answers nonsense, is a refusal', async () => {
    const throwing: StartReads = {
      sha256: async () => HEX_A,
      size: async () => {
        throw new Error('EPERM')
      }
    }
    expect(await checkBeforeStart(component(), installed(), TOOLS, throwing)).toMatchObject({ ok: false, why: 'changed' })
    const syncThrow: StartReads = {
      sha256: () => {
        throw new Error('boom')
      },
      size: async () => 1
    }
    expect(await checkBeforeStart(component(), installed(), TOOLS, syncThrow)).toMatchObject({ ok: false, why: 'changed' })
    const nonsense: StartReads = { sha256: async () => undefined as unknown as Sha256, size: async () => Number.NaN }
    expect(await checkBeforeStart(component(), installed(), TOOLS, nonsense)).toMatchObject({ ok: false, why: 'changed' })
    expect(await checkBeforeStart(component(), installed(), TOOLS, null as unknown as StartReads)).toMatchObject({ ok: false, why: 'changed' })
    expect(await checkBeforeStart(null as unknown as AddonManifestComponent, installed(), TOOLS, disk().reads)).toMatchObject({ ok: false })
  })

  it('refuses records that do not prove the manifest', async () => {
    const swap = (path: string, over: Partial<InstalledFileRecord>): InstalledFileRecord[] =>
      records().map((one) => (one.path === path ? { ...one, ...over } : one))
    const cases: [string, InstalledFileRecord[]][] = [
      ['an unpacked file with another hash', swap('tool/top/lib/x.dll', { sha256: HEX_D })],
      ['the launcher with another hash', swap('tool/top/tool.exe', { sha256: HEX_D })],
      ['an unpacked file with another size', swap('tool/top/readme.txt', { bytes: 6 })],
      ['an unpacked file missing', records().filter((one) => one.path !== 'tool/top/readme.txt')],
      ['an extra unpacked file', [...records(), { path: 'tool/top/extra.dll', bytes: 1, sha256: HEX_A }]],
      ['a plain file with another hash', swap('tool-data/weights.gguf', { sha256: HEX_A })],
      ['a plain file with another size', swap('tool-data/weights.gguf', { bytes: 1001 })],
      ['a plain file missing', records().filter((one) => one.path !== 'tool-data/config.json')],
      ['an extra file beside the plain files', [...records(), { path: 'tool-data/extra.bin', bytes: 1, sha256: HEX_A }]],
      ['a file in a folder the manifest does not name', [...records(), { path: 'other/x.dll', bytes: 1, sha256: HEX_A }]],
      ['a file in a folder that only starts the same', [...records(), { path: 'tool-extra/x.dll', bytes: 1, sha256: HEX_A }]],
      ['a file at the top', [...records(), { path: 'loose.dll', bytes: 1, sha256: HEX_A }]],
      ['a record given twice', [...records(), records()[1]!]],
      ['a record given again in another case', [...records(), { ...records()[1]!, path: 'TOOL/TOP/LIB/X.DLL' }]],
      ['no records at all', []]
    ]
    for (const [what, files] of cases) {
      // The made-up disk agrees with the records, so only the manifest can refuse them.
      const verdict = await checkBeforeStart(component(), installed(files), TOOLS, disk(files).reads)
      expect(verdict, what).toMatchObject({ ok: false, why: 'changed' })
    }
  })

  it('refuses a folder name in another case, since it would not be the folder the manifest names', async () => {
    const files = records().map((one) => ({ ...one, path: one.path.replace(/^tool\//, 'Tool/') }))
    expect(await checkBeforeStart(component(), installed(files), TOOLS, disk(files).reads)).toMatchObject({ ok: false, why: 'changed' })
  })

  it('refuses a launcher that is not one of the recorded files', async () => {
    for (const launcher of ['tool/top/other.exe', 'tool/top/TOOL.EXE', 'elsewhere/tool.exe', '../tool.exe', 'tool/top', '']) {
      expect(await checkBeforeStart(component({ launcher }), installed(), TOOLS, disk().reads), launcher).toMatchObject({
        ok: false,
        why: 'changed'
      })
    }
  })

  it('refuses a record whose path breaks the name rules, before anything is read', async () => {
    const badPaths = [
      '../outside.exe',
      'tool/../../outside.exe',
      '/abs/tool.exe',
      'C:/Windows/System32/cmd.exe',
      'tool\\top\\tool.exe',
      'tool/top/tool.exe:stream',
      'tool/top/nul.txt',
      'tool/top/x.dll.',
      'tool/top/',
      'tool//x.dll',
      'tool/./x.dll',
      'tool/a\u0000b',
      ''
    ]
    for (const path of badPaths) {
      const fake = disk()
      const files = [...records(), { path, bytes: 1, sha256: HEX_A }]
      expect(await checkBeforeStart(component(), installed(files), TOOLS, fake.reads), JSON.stringify(path)).toMatchObject({
        ok: false,
        why: 'changed'
      })
      expect(fake.hashed).toEqual([])
      expect(fake.sized).toEqual([])
    }
  })

  it('refuses an installed record that is not shaped like one', async () => {
    const fake = disk()
    const shapes: unknown[] = [
      null,
      undefined,
      'text',
      [],
      {},
      { version: '1.2.0' },
      { version: '1.2.0', files: 'x' },
      { version: '1.2.0', files: {} },
      { version: 5, files: records() },
      { version: '1.2.0', files: [...records(), null] },
      { version: '1.2.0', files: [...records(), 'tool/x'] },
      { version: '1.2.0', files: [...records(), { path: 'tool/top/y.dll' }] },
      { version: '1.2.0', files: records().map((one) => ({ ...one, bytes: String(one.bytes) })) },
      { version: '1.2.0', files: records().map((one) => ({ ...one, sha256: one.sha256.toUpperCase() })) },
      { version: '1.2.0', files: records().map((one) => ({ ...one, bytes: -1 })) },
      { version: '1.2.0', files: records().map((one) => ({ ...one, path: 7 })) }
    ]
    for (const shape of shapes) {
      const verdict = await checkBeforeStart(component(), shape as InstalledComponentRecord, TOOLS, fake.reads)
      expect(verdict, JSON.stringify(shape)).toMatchObject({ ok: false, why: 'changed' })
    }
    expect(fake.hashed).toEqual([])
  })

  it('refuses a tools folder that is not an absolute path', async () => {
    for (const toolsDir of ['', 'tools', './tools', null as unknown as string]) {
      const fake = disk()
      expect(await checkBeforeStart(component(), installed(), toolsDir, fake.reads)).toMatchObject({ ok: false, why: 'changed' })
      expect(fake.hashed).toEqual([])
    }
  })

  it('keeps a zip in a folder whose name starts like another folder apart', async () => {
    // 'tool' and 'tool-data' share a start: the zip must claim only what is under 'tool/'.
    const other: TreeEntry[] = [{ path: 'notes.md', bytes: 3, sha256: HEX_A }]
    const second = zipFile({ name: 'skills.zip', unpackTo: 'tool-skills', treeSha256: treeSha256(other) })
    const files = [...records(), { path: 'tool-skills/notes.md', bytes: 3, sha256: HEX_A }]
    const both = component({ files: [zip, second, weights, config] })
    expect(await checkBeforeStart(both, installed(files), TOOLS, disk(files).reads)).toEqual({ ok: true })
    expect(await checkBeforeStart(both, installed(), TOOLS, disk().reads)).toMatchObject({ ok: false, why: 'changed' })
  })

  it('takes a zip path of the full 200 characters under its folder', async () => {
    const long = `${'d/'.repeat(90)}${'x'.repeat(16)}.exe` // 200 characters
    expect(long.length).toBe(200)
    const tree: TreeEntry[] = [{ path: long, bytes: 9, sha256: HEX_A }]
    const one = component({ files: [zipFile({ unpackTo: 'tool', treeSha256: treeSha256(tree) })], launcher: `tool/${long}` })
    const files = [{ path: `tool/${long}`, bytes: 9, sha256: HEX_A }]
    expect(await checkBeforeStart(one, installed(files), TOOLS, disk(files).reads)).toEqual({ ok: true })
    const longer = [{ path: `tool/d/${long}`, bytes: 9, sha256: HEX_A }]
    const two = component({
      files: [zipFile({ unpackTo: 'tool', treeSha256: treeSha256([{ path: `d/${long}`, bytes: 9, sha256: HEX_A }]) })],
      launcher: `tool/d/${long}`
    })
    expect(await checkBeforeStart(two, installed(longer), TOOLS, disk(longer).reads)).toMatchObject({ ok: false, why: 'changed' })
  })

  describe('extra files (the harness)', () => {
    const harness: InstalledFileRecord = { path: 'harness/run.py', bytes: 50, sha256: HEX_B }

    it('hashes each extra file again', async () => {
      const fake = disk([...records(), harness])
      expect(await checkBeforeStart(component(), installed(), TOOLS, fake.reads, [harness])).toEqual({ ok: true })
      expect([...fake.hashed].sort()).toEqual([abs('harness/run.py'), abs('tool/top/tool.exe')].sort())
    })

    it('refuses an extra file whose bytes changed or that is gone', async () => {
      const changed = disk([...records(), { ...harness, sha256: HEX_D }])
      expect(await checkBeforeStart(component(), installed(), TOOLS, changed.reads, [harness])).toMatchObject({ ok: false, why: 'changed' })
      expect(await checkBeforeStart(component(), installed(), TOOLS, disk().reads, [harness])).toMatchObject({ ok: false, why: 'changed' })
    })

    it('refuses an extra path that is absolute or breaks the name rules, before anything is read', async () => {
      const paths = [abs('harness/run.py'), '/harness/run.py', 'C:/harness/run.py', '../harness/run.py', 'harness\\run.py', 'harness/', '']
      for (const path of paths) {
        const fake = disk([...records(), harness])
        fake.files.set(path, { bytes: 50, sha256: HEX_B })
        const verdict = await checkBeforeStart(component(), installed(), TOOLS, fake.reads, [{ ...harness, path }])
        expect(verdict, JSON.stringify(path)).toMatchObject({ ok: false, why: 'changed' })
        expect(fake.hashed).toEqual([])
      }
    })

    it('refuses an extra record that is not shaped like one, or is given twice, or names a recorded file', async () => {
      const fake = disk([...records(), harness])
      const bad: unknown[] = [
        [null],
        [{ path: 'harness/run.py' }],
        [{ ...harness, sha256: 'xyz' }],
        [{ ...harness, bytes: Number.NaN }],
        [harness, harness],
        [harness, { ...harness, path: 'HARNESS/RUN.PY' }],
        [{ ...harness, path: 'tool/top/lib/x.dll' }],
        'harness/run.py'
      ]
      for (const extra of bad) {
        const verdict = await checkBeforeStart(component(), installed(), TOOLS, fake.reads, extra as InstalledFileRecord[])
        expect(verdict, JSON.stringify(extra)).toMatchObject({ ok: false, why: 'changed' })
      }
    })
  })
})

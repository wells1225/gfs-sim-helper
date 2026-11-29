// @vitest-environment node
import { mkdtemp, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import {
  checkVcppRuntime,
  defaultMsvcp140Candidates,
  formatVcppVersion,
  isVcppVersionAtLeast,
  MIN_VCPP_VERSION,
  parsePeFileVersionFromBytes
} from './vcpp.ts'

/**
 * Builds a minimal valid Windows PE32 or PE32+ binary containing an RT_VERSION (16) resource
 * with a VS_FIXEDFILEINFO block encoding the requested major.minor.build.revision FileVersion.
 */
function buildSyntheticPeDll(
  version: { major: number; minor: number; build: number; revision: number },
  kind: 'pe32' | 'pe32plus' = 'pe32plus'
): Uint8Array {
  const is64 = kind === 'pe32plus'
  const peOffset = 0x80
  const optSize = is64 ? 0xf0 : 0xe0
  const secTableOffset = peOffset + 24 + optSize
  const rsrcRawOffset = 0x400
  const rsrcRva = 0x2000

  // Layout inside .rsrc (relative to rsrcRawOffset):
  // 0x000: Level 1 dir (16B) + 1 entry (8B) -> sub at 0x020
  // 0x020: Level 2 dir (16B) + 1 entry (8B) -> sub at 0x040
  // 0x040: Level 3 dir (16B) + 1 entry (8B) -> data entry at 0x060
  // 0x060: IMAGE_RESOURCE_DATA_ENTRY (16B) -> payload at RVA rsrcRva + 0x080
  // 0x080: VS_VERSIONINFO (40B header + 52B VS_FIXEDFILEINFO = 92B)
  const payloadRel = 0x080
  const payloadSize = 92
  const rsrcRawSize = 0x200
  const totalSize = rsrcRawOffset + rsrcRawSize

  const buf = new Uint8Array(totalSize)
  const view = new DataView(buf.buffer)

  // DOS header
  view.setUint16(0, 0x5a4d, true) // MZ
  view.setUint32(0x3c, peOffset, true)

  // PE signature + COFF header
  view.setUint32(peOffset, 0x00004550, true) // PE\0\0
  view.setUint16(peOffset + 4, is64 ? 0x8664 : 0x014c, true)
  view.setUint16(peOffset + 6, 1, true) // 1 section
  view.setUint16(peOffset + 20, optSize, true)

  // Optional header
  const optOff = peOffset + 24
  view.setUint16(optOff, is64 ? 0x020b : 0x010b, true)
  const numRvaOff = optOff + (is64 ? 108 : 92)
  const dataDirOff = optOff + (is64 ? 112 : 96)
  view.setUint32(numRvaOff, 16, true)
  // DataDirectory[2] = Resource Table
  view.setUint32(dataDirOff + 16, rsrcRva, true)
  view.setUint32(dataDirOff + 20, rsrcRawSize, true)

  // Section header 0: .rsrc
  buf.set(new TextEncoder().encode('.rsrc\0\0\0'), secTableOffset)
  view.setUint32(secTableOffset + 8, rsrcRawSize, true) // VirtualSize
  view.setUint32(secTableOffset + 12, rsrcRva, true) // VirtualAddress
  view.setUint32(secTableOffset + 16, rsrcRawSize, true) // SizeOfRawData
  view.setUint32(secTableOffset + 20, rsrcRawOffset, true) // PointerToRawData

  // Level 1: Type = RT_VERSION (16)
  view.setUint16(rsrcRawOffset + 14, 1, true) // 1 ID entry
  view.setUint32(rsrcRawOffset + 16, 16, true)
  view.setUint32(rsrcRawOffset + 20, 0x80000000 | 0x020, true)

  // Level 2: Name/ID = 1
  view.setUint16(rsrcRawOffset + 0x020 + 14, 1, true)
  view.setUint32(rsrcRawOffset + 0x020 + 16, 1, true)
  view.setUint32(rsrcRawOffset + 0x020 + 20, 0x80000000 | 0x040, true)

  // Level 3: Language = 0x0409 -> leaf data entry at 0x060
  view.setUint16(rsrcRawOffset + 0x040 + 14, 1, true)
  view.setUint32(rsrcRawOffset + 0x040 + 16, 0x0409, true)
  view.setUint32(rsrcRawOffset + 0x040 + 20, 0x060, true)

  // IMAGE_RESOURCE_DATA_ENTRY
  view.setUint32(rsrcRawOffset + 0x060, rsrcRva + payloadRel, true)
  view.setUint32(rsrcRawOffset + 0x064, payloadSize, true)

  // VS_VERSIONINFO + VS_FIXEDFILEINFO at +40
  const verOff = rsrcRawOffset + payloadRel
  view.setUint16(verOff, payloadSize, true)
  view.setUint16(verOff + 2, 52, true)
  view.setUint16(verOff + 4, 0, true)
  const key = 'VS_VERSION_INFO\0'
  for (let i = 0; i < key.length; i += 1) {
    view.setUint16(verOff + 6 + i * 2, key.charCodeAt(i), true)
  }
  const fixedOff = verOff + 40
  view.setUint32(fixedOff, 0xfeef04bd, true) // dwSignature
  view.setUint32(fixedOff + 4, 0x00010000, true) // dwStrucVersion
  view.setUint32(fixedOff + 8, ((version.major & 0xffff) << 16) | (version.minor & 0xffff), true)
  view.setUint32(fixedOff + 12, ((version.build & 0xffff) << 16) | (version.revision & 0xffff), true)

  return buf
}

describe('VC++ runtime preflight (msvcp140.dll >= 14.40)', () => {
  const dirs: string[] = []

  afterEach(async () => {
    for (const dir of dirs.splice(0)) {
      await rm(dir, { recursive: true, force: true })
    }
  })

  it('parses VS_FIXEDFILEINFO from both PE32+ (x64) and PE32 (x86) binaries', async () => {
    const pe64 = buildSyntheticPeDll({ major: 14, minor: 40, build: 33810, revision: 0 }, 'pe32plus')
    const pe32 = buildSyntheticPeDll({ major: 14, minor: 34, build: 31938, revision: 0 }, 'pe32')

    expect(await parsePeFileVersionFromBytes(pe64)).toEqual({ major: 14, minor: 40, build: 33810, revision: 0 })
    expect(await parsePeFileVersionFromBytes(pe32)).toEqual({ major: 14, minor: 34, build: 31938, revision: 0 })
  })

  it('returns null for non-PE, truncated, or versionless buffers', async () => {
    expect(await parsePeFileVersionFromBytes(new Uint8Array(0))).toBeNull()
    expect(await parsePeFileVersionFromBytes(new TextEncoder().encode('not a dll'))).toBeNull()
    const damaged = buildSyntheticPeDll({ major: 14, minor: 40, build: 0, revision: 0 })
    damaged[0] = 0x00
    expect(await parsePeFileVersionFromBytes(damaged)).toBeNull()
  })

  it('compares versions accurately against the 14.40 K4 floor', () => {
    expect(MIN_VCPP_VERSION).toEqual({ major: 14, minor: 40 })
    expect(isVcppVersionAtLeast({ major: 14, minor: 40, build: 0, revision: 0 })).toBe(true)
    expect(isVcppVersionAtLeast({ major: 14, minor: 42, build: 34433, revision: 0 })).toBe(true)
    expect(isVcppVersionAtLeast({ major: 15, minor: 0, build: 0, revision: 0 })).toBe(true)
    expect(isVcppVersionAtLeast({ major: 14, minor: 39, build: 9999, revision: 0 })).toBe(false)
    expect(isVcppVersionAtLeast({ major: 14, minor: 34, build: 31938, revision: 0 })).toBe(false)
    expect(formatVcppVersion({ major: 14, minor: 40, build: 33810, revision: 0 })).toBe('14.40.33810.0')
  })

  it('accepts msvcp140.dll 14.40+ and rejects 14.34 with a plain-English message', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'sims-vcpp-'))
    dirs.push(dir)

    const goodPath = join(dir, 'msvcp140-good.dll')
    const oldPath = join(dir, 'msvcp140-old.dll')
    await writeFile(goodPath, buildSyntheticPeDll({ major: 14, minor: 40, build: 33810, revision: 0 }))
    await writeFile(oldPath, buildSyntheticPeDll({ major: 14, minor: 34, build: 31938, revision: 0 }))

    const ok = await checkVcppRuntime([goodPath])
    expect(ok).toEqual({
      status: 'ok',
      version: { major: 14, minor: 40, build: 33810, revision: 0 },
      path: goodPath
    })

    const old = await checkVcppRuntime([oldPath])
    expect(old.status).toBe('too-old')
    if (old.status === 'too-old') {
      expect(old.version).toEqual({ major: 14, minor: 34, build: 31938, revision: 0 })
      expect(old.message).toContain('14.40')
    }
  })

  it('reports missing when no candidate exists and refuses a symlinked DLL instead of falling through', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'sims-vcpp-sym-'))
    dirs.push(dir)

    const realDll = join(dir, 'real.dll')
    const linkDll = join(dir, 'link.dll')
    await writeFile(realDll, buildSyntheticPeDll({ major: 14, minor: 42, build: 0, revision: 0 }))
    await symlink(realDll, linkDll)

    const missing = await checkVcppRuntime([join(dir, 'nope.dll')])
    expect(missing.status).toBe('missing')

    // Windows DLL loader would load the linked tool-local DLL rather than System32: must refuse, never skip.
    const symBeforeGood = await checkVcppRuntime([linkDll, realDll])
    expect(symBeforeGood.status).toBe('unreadable')
    if (symBeforeGood.status === 'unreadable') {
      expect(symBeforeGood.path).toBe(linkDll)
    }
  })

  it('reports unreadable when candidate exists but is not a valid PE DLL', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'sims-vcpp-bad-'))
    dirs.push(dir)

    const badPath = join(dir, 'msvcp140.dll')
    await writeFile(badPath, 'corrupt dll bytes')
    const res = await checkVcppRuntime([badPath])
    expect(res.status).toBe('unreadable')
  })

  it('builds deduplicated default candidate list with tool-local paths first', () => {
    const list = defaultMsvcp140Candidates(['C:\\Tools\\msvcp140.dll', 'c:\\tools\\msvcp140.dll'], {
      SystemRoot: 'C:\\Windows'
    })
    expect(list).toEqual(['C:\\Tools\\msvcp140.dll', join('C:\\Windows', 'System32', 'msvcp140.dll')])
  })
})

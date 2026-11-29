// Windows VC++ 2015-2022 runtime preflight (Spike K4 finding #4):
// torch-2.11.0+cu128 and trellis.cpp do not bundle msvcp140.dll, and older system copies (e.g. 14.34) crash
// with 0xC0000005. This module reads the PE VS_FIXEDFILEINFO version directly via read-only file access
// (zero child_process, zero PowerShell, works cross-platform in unit tests).
import { lstat } from 'node:fs/promises'
import { join } from 'node:path'
import { openForRead, type ReadOnlyFile } from '../../fs-read.ts'
import { LOCAL_AI_MESSAGES, type VcppCheckResult, type VcppVersion } from './types.ts'

export const MIN_VCPP_VERSION = { major: 14, minor: 40 } as const

const DOS_MAGIC = 0x5a4d // "MZ"
const PE_MAGIC = 0x00004550 // "PE\0\0"
const PE32_MAGIC = 0x010b
const PE32_PLUS_MAGIC = 0x020b
const RT_VERSION = 16
const VS_FIXEDFILEINFO_SIGNATURE = 0xfeef04bd
const VS_FIXEDFILEINFO_STRUC_VERSION = 0x00010000
const MAX_SECTIONS = 128
const MAX_DIR_ENTRIES = 512
const MAX_VERSION_RESOURCE_BYTES = 65_536

interface PeSection {
  virtualAddress: number
  virtualSize: number
  rawDataSize: number
  rawDataOffset: number
}

export function formatVcppVersion(v: VcppVersion): string {
  return `${v.major}.${v.minor}.${v.build}.${v.revision}`
}

export function isVcppVersionAtLeast(
  version: VcppVersion,
  min: { major: number; minor: number } = MIN_VCPP_VERSION
): boolean {
  if (version.major !== min.major) return version.major > min.major
  return version.minor >= min.minor
}

async function readSlice(reader: ReadOnlyFile, offset: number, length: number): Promise<Uint8Array | null> {
  if (!Number.isSafeInteger(offset) || !Number.isSafeInteger(length) || offset < 0 || length <= 0) return null
  if (offset + length > reader.size) return null
  const buf = new Uint8Array(length)
  const got = await reader.read(buf, offset, length)
  return got === length ? buf : null
}

function rvaToFileOffset(rva: number, sections: readonly PeSection[], minBytes = 1): number | null {
  for (const sec of sections) {
    const span = Math.max(sec.virtualSize, sec.rawDataSize)
    if (rva >= sec.virtualAddress && rva < sec.virtualAddress + span) {
      const delta = rva - sec.virtualAddress
      if (delta + minBytes > sec.rawDataSize) return null
      return sec.rawDataOffset + delta
    }
  }
  return null
}

interface ResourceEntry {
  nameOrId: number
  offsetToData: number
}

async function readResourceDirEntries(reader: ReadOnlyFile, dirOffset: number): Promise<{ namedCount: number; entries: ResourceEntry[] } | null> {
  const hdr = await readSlice(reader, dirOffset, 16)
  if (hdr === null) return null
  const view = new DataView(hdr.buffer, hdr.byteOffset, hdr.byteLength)
  const namedCount = view.getUint16(12, true)
  const idCount = view.getUint16(14, true)
  const total = namedCount + idCount
  if (total === 0 || total > MAX_DIR_ENTRIES) return null

  const table = await readSlice(reader, dirOffset + 16, total * 8)
  if (table === null) return null
  const tv = new DataView(table.buffer, table.byteOffset, table.byteLength)
  const entries: ResourceEntry[] = []
  for (let i = 0; i < total; i += 1) {
    entries.push({
      nameOrId: tv.getUint32(i * 8, true),
      offsetToData: tv.getUint32(i * 8 + 4, true)
    })
  }
  return { namedCount, entries }
}

function parseFixedFileInfoFromResource(bytes: Uint8Array): VcppVersion | null {
  if (bytes.length < 52) return null
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  // Standard VS_VERSIONINFO places VS_FIXEDFILEINFO at offset 40 (6-byte header + 32-byte UTF-16LE key + 2-byte pad).
  // Scan 4-byte aligned offsets up to 4096 bytes so minor padding variations still parse cleanly.
  const scanLimit = Math.min(bytes.length - 52, 4096)
  for (let off = 0; off <= scanLimit; off += 4) {
    if (
      view.getUint32(off, true) === VS_FIXEDFILEINFO_SIGNATURE &&
      view.getUint32(off + 4, true) === VS_FIXEDFILEINFO_STRUC_VERSION
    ) {
      const ms = view.getUint32(off + 8, true)
      const ls = view.getUint32(off + 12, true)
      return {
        major: ms >>> 16,
        minor: ms & 0xffff,
        build: ls >>> 16,
        revision: ls & 0xffff
      }
    }
  }
  return null
}

/**
 * Extracts VS_FIXEDFILEINFO FileVersion from a Windows PE32 / PE32+ executable or DLL.
 * Reads only the PE headers and RT_VERSION resource; returns null for non-PE or versionless binaries.
 */
export async function parsePeFileVersion(reader: ReadOnlyFile): Promise<VcppVersion | null> {
  const dos = await readSlice(reader, 0, 64)
  if (dos === null) return null
  const dosView = new DataView(dos.buffer, dos.byteOffset, dos.byteLength)
  if (dosView.getUint16(0, true) !== DOS_MAGIC) return null
  const peOffset = dosView.getUint32(0x3c, true)

  const coff = await readSlice(reader, peOffset, 24)
  if (coff === null) return null
  const coffView = new DataView(coff.buffer, coff.byteOffset, coff.byteLength)
  if (coffView.getUint32(0, true) !== PE_MAGIC) return null
  const sectionCount = coffView.getUint16(6, true)
  const optSize = coffView.getUint16(20, true)
  if (sectionCount === 0 || sectionCount > MAX_SECTIONS || optSize < 96 || optSize > 4096) return null

  const opt = await readSlice(reader, peOffset + 24, optSize)
  if (opt === null) return null
  const optView = new DataView(opt.buffer, opt.byteOffset, opt.byteLength)
  const magic = optView.getUint16(0, true)
  let rvaCountOff: number
  let dataDirOff: number
  if (magic === PE32_MAGIC) {
    rvaCountOff = 92
    dataDirOff = 96
  } else if (magic === PE32_PLUS_MAGIC) {
    rvaCountOff = 108
    dataDirOff = 112
  } else {
    return null
  }
  if (optSize < dataDirOff + 24) return null
  const numRvas = optView.getUint32(rvaCountOff, true)
  if (numRvas < 3) return null
  const rsrcRva = optView.getUint32(dataDirOff + 16, true)
  const rsrcSize = optView.getUint32(dataDirOff + 20, true)
  if (rsrcRva === 0 || rsrcSize === 0) return null

  const secBytes = await readSlice(reader, peOffset + 24 + optSize, sectionCount * 40)
  if (secBytes === null) return null
  const secView = new DataView(secBytes.buffer, secBytes.byteOffset, secBytes.byteLength)
  const sections: PeSection[] = []
  for (let i = 0; i < sectionCount; i += 1) {
    const base = i * 40
    sections.push({
      virtualSize: secView.getUint32(base + 8, true),
      virtualAddress: secView.getUint32(base + 12, true),
      rawDataSize: secView.getUint32(base + 16, true),
      rawDataOffset: secView.getUint32(base + 20, true)
    })
  }

  const rsrcBase = rvaToFileOffset(rsrcRva, sections)
  if (rsrcBase === null) return null

  // Level 1: Resource Type -> RT_VERSION (16)
  const level1 = await readResourceDirEntries(reader, rsrcBase)
  if (level1 === null) return null
  const typeEntry = level1.entries.slice(level1.namedCount).find((e) => e.nameOrId === RT_VERSION)
  if (typeEntry === undefined || (typeEntry.offsetToData & 0x80000000) === 0) return null

  // Level 2: Resource Name/ID -> prefer ID 1, else first entry
  const level2 = await readResourceDirEntries(reader, rsrcBase + (typeEntry.offsetToData & 0x7fffffff))
  if (level2 === null || level2.entries.length === 0) return null
  const idEntry =
    level2.entries.slice(level2.namedCount).find((e) => e.nameOrId === 1) ?? level2.entries[0]!
  if ((idEntry.offsetToData & 0x80000000) === 0) return null

  // Level 3: Language -> leaf IMAGE_RESOURCE_DATA_ENTRY
  const level3 = await readResourceDirEntries(reader, rsrcBase + (idEntry.offsetToData & 0x7fffffff))
  if (level3 === null || level3.entries.length === 0) return null
  const langEntry = level3.entries[0]!
  if ((langEntry.offsetToData & 0x80000000) !== 0) return null

  const dataEntry = await readSlice(reader, rsrcBase + langEntry.offsetToData, 16)
  if (dataEntry === null) return null
  const dataEntryView = new DataView(dataEntry.buffer, dataEntry.byteOffset, dataEntry.byteLength)
  const payloadRva = dataEntryView.getUint32(0, true)
  const payloadSize = dataEntryView.getUint32(4, true)
  if (payloadSize < 52 || payloadSize > MAX_VERSION_RESOURCE_BYTES || payloadSize > rsrcSize) return null

  const payloadOffset = rvaToFileOffset(payloadRva, sections, payloadSize)
  if (payloadOffset === null) return null
  const payload = await readSlice(reader, payloadOffset, payloadSize)
  if (payload === null) return null

  return parseFixedFileInfoFromResource(payload)
}

/** Convenience wrapper over an in-memory PE buffer (handy for unit tests). */
export async function parsePeFileVersionFromBytes(bytes: Uint8Array): Promise<VcppVersion | null> {
  const reader: ReadOnlyFile = {
    size: bytes.byteLength,
    async read(buffer: Uint8Array, position: number, length: number = buffer.byteLength): Promise<number> {
      const want = Math.min(length, buffer.byteLength, Math.max(0, bytes.byteLength - position))
      if (want <= 0) return 0
      buffer.set(bytes.subarray(position, position + want), 0)
      return want
    },
    async close(): Promise<void> {}
  }
  return parsePeFileVersion(reader)
}

/** Default Windows search locations for msvcp140.dll (tool-local folders first, then System32). */
export function defaultMsvcp140Candidates(
  extraCandidates: readonly string[] = [],
  env: Readonly<Record<string, string | undefined>> = process.env
): string[] {
  const systemRoot = (env.SystemRoot ?? env.windir ?? 'C:\\Windows').trim() || 'C:\\Windows'
  const out: string[] = []
  const seen = new Set<string>()
  for (const candidate of [...extraCandidates, join(systemRoot, 'System32', 'msvcp140.dll')]) {
    const key = candidate.toLowerCase()
    if (candidate === '' || seen.has(key)) continue
    seen.add(key)
    out.push(candidate)
  }
  return out
}

/**
 * Preflight check for Microsoft Visual C++ 2015-2022 (x64) runtime (`msvcp140.dll >= 14.40`).
 * Inspects candidates in order: the first existing plain DLL decides the outcome (matching Windows DLL load order
 * when tool-local paths are passed first).
 */
export async function checkVcppRuntime(
  candidates: readonly string[] = defaultMsvcp140Candidates(),
  minVersion: { major: number; minor: number } = MIN_VCPP_VERSION
): Promise<VcppCheckResult> {
  let foundPath: string | null = null
  for (const candidate of candidates) {
    try {
      const info = await lstat(candidate)
      // Fail closed on symlinks/junctions/non-files: Windows DLL search order would load a linked tool-local DLL
      // rather than skipping to System32, so refuse immediately instead of falling through.
      if (!info.isFile()) {
        return {
          status: 'unreadable',
          path: candidate,
          message: LOCAL_AI_MESSAGES['vcpp-missing'],
          detail: `msvcp140.dll candidate is a symlink or not a plain file: ${candidate}`
        }
      }
      foundPath = candidate
      break
    } catch (err) {
      const code = (err as { code?: unknown } | null)?.code
      if (code === 'ENOENT' || code === 'ENOTDIR') continue
      return {
        status: 'unreadable',
        path: candidate,
        message: LOCAL_AI_MESSAGES['vcpp-missing'],
        detail: `could not stat msvcp140.dll candidate: ${candidate}`
      }
    }
  }

  if (foundPath === null) {
    return {
      status: 'missing',
      message: LOCAL_AI_MESSAGES['vcpp-missing'],
      detail: `msvcp140.dll was not found in any searched path (${candidates.length} checked)`
    }
  }

  let reader: ReadOnlyFile | null = null
  try {
    reader = await openForRead(foundPath)
    const version = await parsePeFileVersion(reader)
    if (version === null) {
      return {
        status: 'unreadable',
        path: foundPath,
        message: LOCAL_AI_MESSAGES['vcpp-missing'],
        detail: `could not read PE version info from ${foundPath}`
      }
    }
    if (!isVcppVersionAtLeast(version, minVersion)) {
      return {
        status: 'too-old',
        version,
        required: minVersion,
        path: foundPath,
        message: LOCAL_AI_MESSAGES['vcpp-too-old'],
        detail: `msvcp140.dll is ${formatVcppVersion(version)}, need >= ${minVersion.major}.${minVersion.minor}`
      }
    }
    return { status: 'ok', version, path: foundPath }
  } catch (err) {
    return {
      status: 'unreadable',
      path: foundPath,
      message: LOCAL_AI_MESSAGES['vcpp-missing'],
      detail: err instanceof Error ? err.message : 'could not open msvcp140.dll'
    }
  } finally {
    await reader?.close().catch(() => undefined)
  }
}

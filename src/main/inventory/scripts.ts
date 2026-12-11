import { crc32, inflateRawSync } from 'node:zlib'
import { unzipSync } from 'fflate'
import { openForRead } from '../fs-read.ts'
import type { ReadOnlyFile } from '../fs-read.ts'
import type { ScriptRead } from '../../shared/model.ts'

// A read cap for the scan, not a rule of the game: a bigger script is left unchecked, never called broken.
const MAX_SCRIPT_BYTES = 64 * 1024 * 1024
const CENTRAL_ENTRY_MIN_BYTES = 46
// The most one archive may inflate to while its CRCs are checked. An entry past it is left unchecked.
const MAX_CHECKED_BYTES = 64 * 1024 * 1024

export interface ScriptCheckBudget {
  remainingOutputBytes: number
  remainingInputBytes: number
}

export interface ListScriptEntriesOptions {
  crcBudget?: ScriptCheckBudget
}

function formatError(err: unknown): string {
  return err instanceof Error ? err.message : String(err)
}

export async function listScriptEntries(file: string, options?: ListScriptEntriesOptions): Promise<ScriptRead> {
  let fh: ReadOnlyFile
  try {
    fh = await openForRead(file)
  } catch (err) {
    return { status: 'unreadable', detail: formatError(err) }
  }

  let data: Uint8Array
  try {
    if (fh.size > MAX_SCRIPT_BYTES) {
      return { status: 'unreadable', detail: `Script archive is ${fh.size} bytes, too large to check (limit is 64 MB)` }
    }
    if (fh.size === 0) {
      return { status: 'broken', detail: 'Script archive is empty' }
    }

    data = new Uint8Array(fh.size)
    let bytesRead: number
    try {
      bytesRead = await fh.read(data, 0, fh.size)
    } catch (err) {
      return { status: 'unreadable', detail: formatError(err) }
    }

    if (bytesRead < fh.size) {
      return { status: 'broken', detail: `Read only ${bytesRead} of ${fh.size} bytes` }
    }
  } finally {
    await fh.close()
  }

  // fflate loops over the entry count the zip claims (up to 2^32 with zip64) without checking it against the
  // file. Each central directory entry takes at least 46 bytes, and a real one always has a name.
  const maxEntries = Math.floor(data.length / CENTRAL_ENTRY_MIN_BYTES)
  const entries: string[] = []
  try {
    unzipSync(data, {
      filter(entry) {
        if (entries.length >= maxEntries) {
          throw new Error('Script archive lists more entries than the file can hold')
        }
        if (entry.name === '') {
          throw new Error('Script archive has an entry with no name')
        }
        entries.push(entry.name.replaceAll('\\', '/'))
        return false
      }
    })
  } catch (err) {
    return { status: 'broken', detail: formatError(err) }
  }

  const damaged = findCrcMismatch(data, options?.crcBudget)
  if (damaged !== null) return { status: 'broken', detail: damaged }

  return { status: 'ok', entries }
}

const STORED = 0
const DEFLATED = 8
const ZIP32_MAX = 0xffffffff
const EOCD_SIGNATURE = 0x06054b50
const EOCD_BYTES = 22
const MAX_COMMENT_BYTES = 0xffff

/** The end record whose comment length runs exactly to the end of the file, so a comment can't fake one. */
function findEndRecord(buf: Buffer): number {
  const lowest = Math.max(0, buf.length - EOCD_BYTES - MAX_COMMENT_BYTES)
  for (let at = buf.length - EOCD_BYTES; at >= lowest; at -= 1) {
    if (buf.readUInt32LE(at) === EOCD_SIGNATURE && at + EOCD_BYTES + buf.readUInt16LE(at + 20) === buf.length) return at
  }
  return -1
}

/**
 * Inflates each stored or deflated entry and checks it against the CRC and size in the central directory, the
 * copy that stays right when a data descriptor zeroes the local header's. Runs after fflate has read the
 * directory, so the structure is already sound. An entry it cannot check (zip64, encrypted, another method, or
 * over the size cap) is skipped: that is not proof of damage. Returns why the archive is damaged, or null.
 */
function findCrcMismatch(data: Uint8Array, sharedBudget?: ScriptCheckBudget): string | null {
  const buf = Buffer.from(data.buffer, data.byteOffset, data.byteLength)
  const eocd = findEndRecord(buf)
  if (eocd < 0) return null
  const count = buf.readUInt16LE(eocd + 10)
  let at = buf.readUInt32LE(eocd + 16)
  if (count === 0xffff || at === ZIP32_MAX) return null // zip64: left to fflate

  // Both budgets count each local entry once: a directory may point many entries at the same bytes.
  let budget = MAX_CHECKED_BYTES
  let inputBudget = MAX_CHECKED_BYTES
  const checked = new Set<number>()
  for (let i = 0; i < count; i += 1) {
    if (at + 46 > buf.length || buf.readUInt32LE(at) !== 0x02014b50) {
      return 'Script archive has a damaged central directory'
    }
    const flags = buf.readUInt16LE(at + 8)
    const method = buf.readUInt16LE(at + 10)
    const expectedCrc = buf.readUInt32LE(at + 16)
    const storedSize = buf.readUInt32LE(at + 20)
    const size = buf.readUInt32LE(at + 24)
    const nameLength = buf.readUInt16LE(at + 28)
    const localAt = buf.readUInt32LE(at + 42)
    const name = buf.toString('utf8', at + 46, at + 46 + nameLength)
    at += 46 + nameLength + buf.readUInt16LE(at + 30) + buf.readUInt16LE(at + 32)

    const zip64 = storedSize === ZIP32_MAX || size === ZIP32_MAX || localAt === ZIP32_MAX
    const encrypted = (flags & 0x01) !== 0
    if (zip64 || encrypted || (method !== STORED && method !== DEFLATED)) continue
    if (checked.has(localAt) || size > budget || storedSize > inputBudget) continue
    if (
      sharedBudget !== undefined &&
      (size > sharedBudget.remainingOutputBytes || storedSize > sharedBudget.remainingInputBytes)
    ) {
      continue
    }
    checked.add(localAt)
    budget -= size
    inputBudget -= storedSize
    if (sharedBudget !== undefined) {
      sharedBudget.remainingOutputBytes -= size
      sharedBudget.remainingInputBytes -= storedSize
    }

    if (localAt + 30 > buf.length || buf.readUInt32LE(localAt) !== 0x04034b50) {
      return `Script archive entry ${name} has no local header`
    }
    const dataAt = localAt + 30 + buf.readUInt16LE(localAt + 26) + buf.readUInt16LE(localAt + 28)
    if (dataAt + storedSize > buf.length) return `Script archive entry ${name} runs past the end of the file`
    const stored = buf.subarray(dataAt, dataAt + storedSize)

    let bytes: Buffer
    if (method === STORED) {
      if (storedSize !== size) return `Script archive entry ${name} has mismatched sizes`
      bytes = stored
    } else {
      try {
        // One byte over the declared size is enough to prove the declared size wrong.
        bytes = inflateRawSync(stored, { maxOutputLength: size + 1 })
      } catch {
        return `Script archive entry ${name} could not be unpacked`
      }
    }
    if (bytes.length !== size) return `Script archive entry ${name} is ${bytes.length} bytes, not the ${size} it lists`
    if (crc32(bytes) >>> 0 !== expectedCrc) return `Script archive entry ${name} fails its CRC check`
  }
  return null
}

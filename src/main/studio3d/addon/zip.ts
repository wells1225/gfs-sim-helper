// Reads a zip that is already on the disk and already matched to its pinned SHA-256: the central directory first
// (so verify.ts judges every entry before a byte is unpacked), then one entry at a time, streamed through fflate.
// Nothing here writes; unpack.ts hands the bytes to the gate.
import { createHash } from 'node:crypto'
import { Inflate } from 'fflate'
import type { Sha256 } from '../../../shared/model.ts'
import type { ReadOnlyFile } from '../../fs-read.ts'
import type { ZipListingEntry } from './verify.ts'

export interface ZipEntry extends ZipListingEntry {
  crc32: number
  localHeaderOffset: number
  nameBytes: Uint8Array
}

/** A zip this reader will not read. The message is plain and never holds file contents. */
export class ZipProblem extends Error {}

const EOCD = 0x06054b50
const ZIP64_LOCATOR = 0x07064b50
const ZIP64_EOCD = 0x06064b50
const CENTRAL = 0x02014b50
const LOCAL = 0x04034b50
const MAX_EOCD_SEARCH = 22 + 0xffff
const MAX_CENTRAL_BYTES = 64 * 1024 * 1024
const CHUNK = 256 * 1024
const utf8 = new TextDecoder('utf-8', { fatal: true })

async function readAt(reader: ReadOnlyFile, position: number, length: number): Promise<Uint8Array> {
  if (position < 0 || length < 0 || position + length > reader.size) throw new ZipProblem('the zip is shorter than it says')
  const buffer = new Uint8Array(length)
  const got = await reader.read(buffer, position, length)
  if (got !== length) throw new ZipProblem('the zip is shorter than it says')
  return buffer
}

function view(bytes: Uint8Array): DataView {
  return new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
}

function u64(data: DataView, at: number): number {
  const value = data.getBigUint64(at, true)
  if (value > BigInt(Number.MAX_SAFE_INTEGER)) throw new ZipProblem('the zip holds a size too big to read')
  return Number(value)
}

function decodeName(bytes: Uint8Array, flags: number): string {
  if ((flags & 0x0800) !== 0) {
    try {
      return utf8.decode(bytes)
    } catch {
      throw new ZipProblem('an entry name is not valid UTF-8')
    }
  }
  for (const byte of bytes) if (byte >= 0x80) throw new ZipProblem('an entry name is not plain ASCII')
  return String.fromCharCode(...bytes)
}

/** Every entry in the central directory, in order. */
export async function readZipListing(reader: ReadOnlyFile): Promise<ZipEntry[]> {
  const tailLength = Math.min(reader.size, MAX_EOCD_SEARCH)
  const tail = await readAt(reader, reader.size - tailLength, tailLength)
  const tailView = view(tail)
  let eocd = -1
  for (let at = tail.length - 22; at >= 0; at -= 1) {
    if (tailView.getUint32(at, true) === EOCD && at + 22 + tailView.getUint16(at + 20, true) === tail.length) {
      eocd = at
      break
    }
  }
  if (eocd < 0) throw new ZipProblem('the zip has no end record')
  if (tailView.getUint16(eocd + 4, true) !== 0 || tailView.getUint16(eocd + 6, true) !== 0) {
    throw new ZipProblem('the zip is split over several disks')
  }
  let count = tailView.getUint16(eocd + 10, true)
  let centralSize = tailView.getUint32(eocd + 12, true)
  let centralOffset = tailView.getUint32(eocd + 16, true)
  if (count === 0xffff || centralSize === 0xffffffff || centralOffset === 0xffffffff) {
    const locatorAt = reader.size - tailLength + eocd - 20
    const locator = view(await readAt(reader, locatorAt, 20))
    if (locator.getUint32(0, true) !== ZIP64_LOCATOR) throw new ZipProblem('the zip64 end record is missing')
    const record = view(await readAt(reader, u64(locator, 8), 56))
    if (record.getUint32(0, true) !== ZIP64_EOCD) throw new ZipProblem('the zip64 end record is missing')
    count = u64(record, 32)
    centralSize = u64(record, 40)
    centralOffset = u64(record, 48)
  }
  if (centralSize > MAX_CENTRAL_BYTES) throw new ZipProblem('the zip directory is too big')
  const central = await readAt(reader, centralOffset, centralSize)
  const data = view(central)
  const entries: ZipEntry[] = []
  let at = 0
  for (let index = 0; index < count; index += 1) {
    if (at + 46 > central.length || data.getUint32(at, true) !== CENTRAL) throw new ZipProblem('the zip directory is damaged')
    const nameLength = data.getUint16(at + 28, true)
    const extraLength = data.getUint16(at + 30, true)
    const commentLength = data.getUint16(at + 32, true)
    const end = at + 46 + nameLength + extraLength + commentLength
    if (end > central.length) throw new ZipProblem('the zip directory is damaged')
    const flags = data.getUint16(at + 8, true)
    let compressedSize = data.getUint32(at + 20, true)
    let uncompressedSize = data.getUint32(at + 24, true)
    let localHeaderOffset = data.getUint32(at + 42, true)
    if (data.getUint16(at + 34, true) !== 0) throw new ZipProblem('the zip is split over several disks')
    const nameBytes = central.slice(at + 46, at + 46 + nameLength)
    if (uncompressedSize === 0xffffffff || compressedSize === 0xffffffff || localHeaderOffset === 0xffffffff) {
      // The zip64 extra field holds, in this order, only the values whose 32-bit field is all ones.
      let extraAt = at + 46 + nameLength
      const extraEnd = extraAt + extraLength
      let found = false
      while (extraAt + 4 <= extraEnd) {
        const id = data.getUint16(extraAt, true)
        const size = data.getUint16(extraAt + 2, true)
        if (extraAt + 4 + size > extraEnd) throw new ZipProblem('the zip directory is damaged')
        if (id === 0x0001) {
          let field = extraAt + 4
          const take = (): number => {
            if (field + 8 > extraAt + 4 + size) throw new ZipProblem('the zip directory is damaged')
            const value = u64(data, field)
            field += 8
            return value
          }
          if (uncompressedSize === 0xffffffff) uncompressedSize = take()
          if (compressedSize === 0xffffffff) compressedSize = take()
          if (localHeaderOffset === 0xffffffff) localHeaderOffset = take()
          found = true
          break
        }
        extraAt += 4 + size
      }
      if (!found) throw new ZipProblem('the zip directory is damaged')
    }
    entries.push({
      name: decodeName(nameBytes, flags),
      nameBytes,
      versionMadeBy: data.getUint16(at + 4, true),
      flags,
      method: data.getUint16(at + 10, true),
      crc32: data.getUint32(at + 16, true),
      compressedSize,
      uncompressedSize,
      externalAttributes: data.getUint32(at + 38, true),
      localHeaderOffset
    })
    at = end
  }
  return entries
}

const CRC_TABLE = (() => {
  const table = new Uint32Array(256)
  for (let n = 0; n < 256; n += 1) {
    let c = n
    for (let k = 0; k < 8; k += 1) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1
    table[n] = c >>> 0
  }
  return table
})()

function crc32Update(crc: number, bytes: Uint8Array): number {
  let c = crc ^ 0xffffffff
  for (const byte of bytes) c = CRC_TABLE[(c ^ byte) & 0xff]! ^ (c >>> 8)
  return (c ^ 0xffffffff) >>> 0
}

function sameBytes(a: Uint8Array, b: Uint8Array): boolean {
  return a.length === b.length && a.every((byte, i) => byte === b[i])
}

/**
 * Streams one entry's unpacked bytes to `onChunk`, in order, and answers its size and SHA-256. The local header must
 * agree with the central record (name, method, flags), the output may never pass the declared size, and the CRC-32
 * must match, or it throws a ZipProblem before the last chunk is handed on.
 */
export async function unpackEntry(
  reader: ReadOnlyFile,
  entry: ZipEntry,
  onChunk: (chunk: Uint8Array) => Promise<void>,
  stopped: () => boolean = () => false
): Promise<{ bytes: number; sha256: Sha256 }> {
  const local = await readAt(reader, entry.localHeaderOffset, 30)
  const header = view(local)
  if (header.getUint32(0, true) !== LOCAL) throw new ZipProblem('an entry header is damaged')
  if (header.getUint16(8, true) !== entry.method) throw new ZipProblem('an entry header does not match the directory')
  if ((header.getUint16(6, true) & 0x0801) !== (entry.flags & 0x0801)) {
    throw new ZipProblem('an entry header does not match the directory')
  }
  const nameLength = header.getUint16(26, true)
  const extraLength = header.getUint16(28, true)
  const name = await readAt(reader, entry.localHeaderOffset + 30, nameLength)
  if (!sameBytes(name, entry.nameBytes)) throw new ZipProblem('an entry header does not match the directory')
  const dataStart = entry.localHeaderOffset + 30 + nameLength + extraLength
  if (dataStart + entry.compressedSize > reader.size) throw new ZipProblem('the zip is shorter than it says')

  const hash = createHash('sha256')
  let crc = 0
  let produced = 0
  let pending: Uint8Array[] = []
  const take = (chunk: Uint8Array): void => {
    produced += chunk.length
    if (produced > entry.uncompressedSize) throw new ZipProblem('an entry unpacks to more than it says')
    hash.update(chunk)
    crc = crc32Update(crc, chunk)
    pending.push(chunk)
  }
  const flush = async (): Promise<void> => {
    const ready = pending
    pending = []
    for (const chunk of ready) await onChunk(chunk)
  }

  let inflate: Inflate | null = null
  if (entry.method === 8) {
    inflate = new Inflate()
    inflate.ondata = (chunk) => take(chunk)
  } else if (entry.method !== 0) {
    throw new ZipProblem('an entry uses a packing method this app does not unpack')
  }
  for (let read = 0; read < entry.compressedSize; ) {
    if (stopped()) throw new ZipProblem('stopped')
    const length = Math.min(CHUNK, entry.compressedSize - read)
    const chunk = await readAt(reader, dataStart + read, length)
    read += length
    if (inflate === null) take(chunk)
    else inflate.push(chunk, read === entry.compressedSize)
    // The last chunk's bytes wait until the size and checksum are proven.
    if (read < entry.compressedSize) await flush()
  }
  if (entry.compressedSize === 0 && inflate !== null) inflate.push(new Uint8Array(0), true)
  if (produced !== entry.uncompressedSize) throw new ZipProblem('an entry unpacks to a different size than it says')
  if (crc !== entry.crc32) throw new ZipProblem('an entry does not match its checksum')
  await flush()
  return { bytes: produced, sha256: hash.digest('hex') }
}

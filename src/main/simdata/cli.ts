// node src/main/simdata/cli.ts [--explain] <file.package> [...more]
// Read-only smoke check: decodes every SimData (0x545AC67A) resource in a DBPF 2.1 package, re-encodes it, and prints
// counts and error categories only. It never prints resource bytes, names or values.
import { readFile } from 'node:fs/promises'
import { inflateSync } from 'node:zlib'
import { decodeSimData } from './decode.ts'
import { encodeSimData } from './encode.ts'
import { SIMDATA_RESOURCE_TYPE } from './types.ts'

const COMPRESSION_NONE = 0x0000
const COMPRESSION_ZLIB = 0x5a42
const COMPRESSION_DELETED = 0xffe0

interface Tally {
  entries: number
  deleted: number
  unsupportedCompression: Record<string, number>
  versions: Record<string, number>
  decoded: number
  reencodedIdentical: number
  failures: Record<string, number>
  explain: Record<string, number>
}

function bump(map: Record<string, number>, key: string): void {
  map[key] = (map[key] ?? 0) + 1
}

/** Drops names and numbers from a decoder message so only its category is printed. */
function category(message: string): string {
  return message.replace(/"[^"]*"/g, '<name>').replace(/0x[0-9a-f]+/gi, '<hex>').replace(/\d+/g, '<n>')
}

/**
 * Layout facts about a live resource, as categories only (never names or values): where the CHAR8 table sits, how its
 * row count relates to its string bytes, whether it repeats strings, and the order of kinds in the metadata strings.
 */
function explain(original: Uint8Array, out: Record<string, number>): void {
  const v = new DataView(original.buffer, original.byteOffset, original.byteLength)
  const tablePos = 8 + v.getInt32(8, true)
  const numTables = v.getInt32(12, true)
  const schemaPos = 16 + v.getInt32(16, true)
  const numSchemas = v.getInt32(20, true)
  const kindAt = new Map<number, string>()
  const mark = (field: number, kind: string): void => {
    const rel = v.getInt32(field, true)
    if (rel === -0x80000000) return
    const at = field + rel
    kindAt.set(at, kindAt.has(at) && kindAt.get(at) !== kind ? `${kindAt.get(at)}${kind}` : kind)
  }
  for (let t = 0; t < numTables; t += 1) {
    const info = tablePos + t * 28
    mark(info, 'T')
    if (v.getUint32(info + 12, true) !== 1) continue
    bump(out, `char8 position: ${t === 0 ? 'first' : t === numTables - 1 ? 'last' : 'middle'}${numTables === 1 ? ' (only)' : ''}`)
    const start = info + 20 + v.getInt32(info + 20, true)
    const count = v.getUint32(info + 24, true)
    const strings: string[] = []
    let end = start
    let cursor = start
    while (cursor < start + count) {
      let stop = cursor
      while (stop < original.length && original[stop] !== 0) stop += 1
      if (stop >= start + count) break
      strings.push(Buffer.from(original.subarray(cursor, stop)).toString('latin1'))
      cursor = stop + 1
      end = cursor
    }
    const used = end - start
    bump(out, `char8 rowCount ${count === used ? '== string bytes' : count === used + ((-used) & 15) ? '== string bytes padded to 16' : `!= string bytes (+${count - used})`}`)
    bump(out, `char8 strings ${new Set(strings).size === strings.length ? 'all distinct' : 'repeat'}`)
  }
  const sorted: number[][] = []
  for (let s = 0; s < numSchemas; s += 1) {
    const at = schemaPos + s * 24
    mark(at, 'S')
    const columnPos = at + 16 + v.getInt32(at + 16, true)
    const n = v.getUint32(at + 20, true)
    const offsets: number[] = []
    for (let c = 0; c < n; c += 1) {
      mark(columnPos + c * 20, 'C')
      offsets.push(columnPos + c * 20 + v.getInt32(columnPos + c * 20, true))
    }
    sorted.push(offsets)
  }
  // Column-name string order relative to serialized (hash) order and to row-offset (layout) order.
  for (let s = 0; s < numSchemas; s += 1) {
    const at = schemaPos + s * 24
    const columnPos = at + 16 + v.getInt32(at + 16, true)
    const n = v.getUint32(at + 20, true)
    const cols = Array.from({ length: n }, (_, c) => ({
      str: sorted[s]![c]!,
      layout: v.getUint32(columnPos + c * 20 + 12, true)
    }))
    const inc = (xs: number[]): boolean => xs.every((x, i) => i === 0 || x > xs[i - 1]!)
    const byHash = inc(cols.map((c) => c.str))
    const byLayout = inc([...cols].sort((a, b) => a.layout - b.layout).map((c) => c.str))
    bump(out, `column strings follow ${byHash && byLayout ? 'hash and layout order' : byHash ? 'hash order' : byLayout ? 'layout order' : 'neither order'}`)
  }
  const pattern = [...kindAt.entries()].sort((a, b) => a[0] - b[0]).map(([, k]) => k)
  const collapsed = pattern.filter((k, i) => i === 0 || k !== pattern[i - 1]).join(' ')
  bump(out, `metadata kind order: ${collapsed.length > 60 ? `${collapsed.slice(0, 60)}…` : collapsed}`)
  const schemaBeforeItsColumns = sorted.every((offsets, s) => {
    const name = schemaPos + s * 24 + v.getInt32(schemaPos + s * 24, true)
    return offsets.every((o) => o > name)
  })
  bump(out, `schema name ${schemaBeforeItsColumns ? 'before' : 'not before'} all its column names`)
}

/** Names the section of the original resource that holds the first byte the re-encode changed. */
function firstDifferenceRegion(original: Uint8Array, again: Uint8Array): string {
  let at = 0
  while (at < original.length && at < again.length && original[at] === again[at]) at += 1
  const v = new DataView(original.buffer, original.byteOffset, original.byteLength)
  if (at < 32) return at < 8 ? 'header (magic/version)' : 'header'
  const tablePos = 8 + v.getInt32(8, true)
  const numTables = v.getInt32(12, true)
  const schemaPos = 16 + v.getInt32(16, true)
  const numSchemas = v.getInt32(20, true)
  if (at < tablePos + numTables * 28) {
    const field = ['name offset', 'name hash', 'schema offset', 'data type', 'row size', 'row offset', 'row count'][((at - tablePos) % 28) >> 2]
    return `table info (${field})`
  }
  for (let t = 0; t < numTables; t += 1) {
    const info = tablePos + t * 28
    const type = v.getUint32(info + 12, true)
    const start = info + 20 + v.getInt32(info + 20, true)
    const end = start + v.getUint32(info + 16, true) * v.getUint32(info + 24, true)
    if (at >= start && at < end) return type === 1 ? 'CHAR8 string values' : type === 13 ? 'object rows' : 'raw rows'
  }
  if (numSchemas <= 0 || at < schemaPos) return 'padding between tables'
  if (at < schemaPos + numSchemas * 24) return 'schema entries'
  const columnPos = schemaPos + 16 + v.getInt32(schemaPos + 16, true)
  let columns = 0
  for (let s = 0; s < numSchemas; s += 1) columns += v.getUint32(schemaPos + s * 24 + 20, true)
  if (at < columnPos + columns * 20) return 'schema columns'
  return 'metadata strings'
}

async function scan(file: string): Promise<Tally> {
  const bytes = await readFile(file)
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  if (bytes.toString('latin1', 0, 4) !== 'DBPF' || view.getUint32(4, true) !== 2 || view.getUint32(8, true) !== 1) {
    throw new Error(`${file} is not a DBPF 2.1 package`)
  }
  const entryCount = view.getUint32(36, true)
  const indexPos = Number(view.getBigUint64(64, true))
  const flags = view.getUint32(indexPos, true)
  let cursor = indexPos + 4
  const constant = (bit: number): number | null => {
    if ((flags & bit) === 0) return null
    const value = view.getUint32(cursor, true)
    cursor += 4
    return value
  }
  const constType = constant(1)
  const constGroup = constant(2)
  const constInstHigh = constant(4)
  const tally: Tally = { entries: 0, deleted: 0, unsupportedCompression: {}, versions: {}, decoded: 0, reencodedIdentical: 0, failures: {}, explain: {} }
  for (let i = 0; i < entryCount; i += 1) {
    const read = (): number => {
      const value = view.getUint32(cursor, true)
      cursor += 4
      return value
    }
    const type = constType ?? read()
    if (constGroup === null) read()
    if (constInstHigh === null) read()
    read() // instance low
    const offset = read()
    const fileSize = read() & 0x7fffffff
    const memSize = read()
    const compression = view.getUint16(cursor, true)
    cursor += 4 // compression (2) + committed (2)
    if (type !== SIMDATA_RESOURCE_TYPE) continue
    tally.entries += 1
    if (compression === COMPRESSION_DELETED) {
      tally.deleted += 1
      continue
    }
    let data: Uint8Array
    try {
      const stored = bytes.subarray(offset, offset + fileSize)
      if (compression === COMPRESSION_NONE) data = stored
      else if (compression === COMPRESSION_ZLIB) data = inflateSync(stored)
      else {
        bump(tally.unsupportedCompression, `0x${compression.toString(16)}`)
        continue
      }
      if (data.length !== memSize) throw new Error('size mismatch after inflate')
    } catch (err) {
      bump(tally.failures, `read: ${category(err instanceof Error ? err.message : String(err))}`)
      continue
    }
    if (data.length >= 8) bump(tally.versions, `0x${new DataView(data.buffer, data.byteOffset, 8).getUint32(4, true).toString(16)}`)
    if (explainMode && data.length >= 32) {
      try {
        explain(data, tally.explain)
      } catch {
        bump(tally.explain, 'explain failed')
      }
    }
    try {
      const doc = decodeSimData(data)
      tally.decoded += 1
      const again = encodeSimData(doc)
      if (again.length === data.length && Buffer.from(again).equals(Buffer.from(data))) tally.reencodedIdentical += 1
      else {
        const length = again.length === data.length ? 'same length' : 'different length'
        bump(tally.failures, `re-encode (${length}): first difference in ${firstDifferenceRegion(data, again)}`)
      }
    } catch (err) {
      bump(tally.failures, `decode: ${category(err instanceof Error ? err.message : String(err))}`)
    }
  }
  return tally
}

const explainMode = process.argv.includes('--explain')
const files = process.argv.slice(2).filter((arg) => arg !== '--explain')
if (files.length === 0) {
  console.error('usage: node src/main/simdata/cli.ts <file.package> [...more]')
  process.exit(2)
}
for (const file of files) {
  const tally = await scan(file)
  const top = Object.entries(tally.failures).sort((a, b) => b[1] - a[1]).slice(0, 25)
  const explained = Object.entries(tally.explain).sort((a, b) => b[1] - a[1]).slice(0, 40)
  console.log(JSON.stringify({ file, ...tally, failures: Object.fromEntries(top), explain: Object.fromEntries(explained) }, null, 2))
}

import { validateSimDataDocument } from './encode.ts'
import { fnv32Utf8 } from './hash.ts'
import { layoutSchema, type SchemaLayout } from './layout.ts'
import {
  DATA_TYPE_LAYOUT,
  DataType,
  EMPTY_NAME_HASH,
  HEADER_SIZE,
  RELOFFSET_NULL,
  SCHEMA_COLUMN_SIZE,
  SCHEMA_SIZE,
  SIMDATA_VERSION_100,
  SIMDATA_VERSION_101,
  SimDataError,
  TABLE_INFO_SIZE,
  dataTypeName,
  isDataTypeCode,
  type DataTypeCode,
  type RowRef,
  type SimDataDocument,
  type SimDataTable,
  type SimDataValue
} from './types.ts'

const utf8 = new TextDecoder('utf-8', { fatal: true })

interface RawTable {
  name: string | null
  schema: number | null
  dataType: DataTypeCode
  rowSize: number
  rowPos: number
  rowCount: number
}

/**
 * Decodes a `DATA` v0x100 / v0x101 SimData resource into a document. Independent of the encoder: every offset, count,
 * hash and layout is checked against the buffer, and anything the encoder would not reproduce is refused.
 */
export function decodeSimData(input: Uint8Array): SimDataDocument {
  const bytes = input
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  const len = bytes.byteLength
  const fail = (message: string): never => {
    throw new SimDataError(`SimData decode: ${message}`)
  }
  const need = (at: number, size: number, what: string): void => {
    if (!Number.isSafeInteger(at) || at < 0 || size < 0 || at + size > len) fail(`${what} is out of bounds`)
  }
  const target = (field: number, what: string): number | null => {
    const rel = view.getInt32(field, true)
    return rel === RELOFFSET_NULL ? null : field + rel
  }
  // One decoded string per address, so many cells pointing at one long string cannot multiply memory, and a cap on
  // newly decoded string bytes, so many pointers into the suffixes of one long string cannot either.
  const strings = new Map<number, { text: string; stop: number }>()
  let decodedStringBytes = 0
  const cString = (at: number, end: number, what: string): string => {
    const known = strings.get(at)
    if (known !== undefined) {
      if (known.stop >= end) fail(`${what} is not NUL-terminated`)
      return known.text
    }
    need(at, 1, what)
    let stop = at
    while (stop < end && bytes[stop] !== 0) stop += 1
    if (stop >= end) fail(`${what} is not NUL-terminated`)
    decodedStringBytes += stop - at
    if (decodedStringBytes > len) fail('decoded string bytes exceed the resource size (overlapping strings)')
    let text: string
    try {
      text = utf8.decode(bytes.subarray(at, stop))
    } catch {
      return fail(`${what} is not valid UTF-8`)
    }
    strings.set(at, { text, stop })
    return text
  }

  need(0, 24, 'header')
  if (String.fromCharCode(bytes[0]!, bytes[1]!, bytes[2]!, bytes[3]!) !== 'DATA') fail('missing "DATA" magic')
  const version = view.getUint32(4, true)
  if (version !== SIMDATA_VERSION_100 && version !== SIMDATA_VERSION_101) fail(`unsupported version 0x${version.toString(16)}`)
  const headerSize = version === SIMDATA_VERSION_101 ? HEADER_SIZE : 24
  if (version === SIMDATA_VERSION_101) {
    need(24, 8, 'header pack and reserved fields')
    if (view.getUint32(28, true) !== 0) fail('header reserved bytes must be 0')
  }
  const pack = version === SIMDATA_VERSION_101 ? view.getUint32(24, true) : 0
  const numTables = view.getInt32(12, true)
  const numSchemas = view.getInt32(20, true)
  if (numTables < 0 || numSchemas < 0) fail('negative table or schema count')
  const tablePos = target(8, 'table header offset')
  if (numTables > 0) {
    if (tablePos === null) fail('table header offset is null')
    need(tablePos!, numTables * TABLE_INFO_SIZE, 'table info array')
  }
  const schemaPos = target(16, 'schema offset')
  if (numSchemas > 0) {
    if (schemaPos === null) fail('schema offset is null')
    need(schemaPos!, numSchemas * SCHEMA_SIZE, 'schema array')
  }

  // Schemas. First check every column array is in bounds and none overlap, before decoding any column.
  const columnRanges: [number, number][] = []
  for (let s = 0; s < numSchemas; s += 1) {
    const at = schemaPos! + s * SCHEMA_SIZE
    const columnPos = target(at + 16, 'schema columns')
    const numColumns = view.getUint32(at + 20, true)
    if (numColumns === 0 || columnPos === null) fail(`schema ${s} has no columns`)
    need(columnPos!, numColumns * SCHEMA_COLUMN_SIZE, `schema ${s} column array`)
    columnRanges.push([columnPos!, columnPos! + numColumns * SCHEMA_COLUMN_SIZE])
  }
  assertDisjoint(columnRanges, 'schema column arrays', fail)

  const schemaIndexByPos = new Map<number, number>()
  const layouts: SchemaLayout[] = []
  for (let s = 0; s < numSchemas; s += 1) {
    const at = schemaPos! + s * SCHEMA_SIZE
    schemaIndexByPos.set(at, s)
    const namePos = target(at, 'schema name')
    if (namePos === null) fail(`schema ${s} has no name`)
    const name = cString(namePos!, len, `schema ${s} name`)
    if (view.getUint32(at + 4, true) !== fnv32Utf8(name)) fail(`schema "${name}" name hash mismatch`)
    const storedHash = view.getUint32(at + 8, true)
    const size = view.getUint32(at + 12, true)
    const columnPos = target(at + 16, 'schema columns')
    const numColumns = view.getUint32(at + 20, true)
    const columns: { name: string; type: DataTypeCode; flags: number; offset: number }[] = []
    let lastHash = -1
    for (let c = 0; c < numColumns; c += 1) {
      const col = columnPos! + c * SCHEMA_COLUMN_SIZE
      const colNamePos = target(col, 'column name')
      if (colNamePos === null) fail(`schema "${name}" column ${c} has no name`)
      const colName = cString(colNamePos!, len, `schema "${name}" column ${c} name`)
      const colHash = view.getUint32(col + 4, true)
      if (colHash !== fnv32Utf8(colName)) fail(`column "${colName}" name hash mismatch`)
      if (colHash <= lastHash) fail(`schema "${name}" columns are not in ascending hash order`)
      lastHash = colHash
      const type = view.getUint16(col + 8, true)
      if (!isDataTypeCode(type)) fail(`column "${colName}" has invalid data type ${type}`)
      if (type === DataType.VARIANT && version < SIMDATA_VERSION_101) fail('VARIANT requires version 0x101')
      if (view.getInt32(col + 16, true) !== RELOFFSET_NULL) fail(`column "${colName}" schema offset must be null`)
      columns.push({ name: colName, type: type as DataTypeCode, flags: view.getUint16(col + 10, true), offset: view.getUint32(col + 12, true) })
    }
    // Layout order is row-offset order; it must reproduce the stored offsets, size and schema hash exactly.
    const layoutOrder = [...columns].sort((a, b) => a.offset - b.offset)
    const layout = layoutSchema(name, layoutOrder)
    layout.columns.forEach((column, i) => {
      if (column.offset !== layoutOrder[i]!.offset) fail(`schema "${name}" column "${column.name}" has a non-canonical offset`)
    })
    if (layout.size !== size) fail(`schema "${name}" size ${size} does not match its columns (${layout.size})`)
    if (layout.hash !== storedHash) fail(`schema "${name}" schema hash mismatch`)
    layouts.push(layout)
  }

  // Table infos.
  const raw: RawTable[] = []
  let charTable: RawTable | null = null
  for (let t = 0; t < numTables; t += 1) {
    const at = tablePos! + t * TABLE_INFO_SIZE
    const namePos = target(at, 'table name')
    const name = namePos === null ? null : cString(namePos, len, `table ${t} name`)
    const nameHash = view.getUint32(at + 4, true)
    if (nameHash !== (name === null ? EMPTY_NAME_HASH : fnv32Utf8(name))) fail(`table ${t} name hash mismatch`)
    const schemaAt = target(at + 8, 'table schema')
    const dataType = view.getUint32(at + 12, true)
    const rowSize = view.getUint32(at + 16, true)
    const rowPos = target(at + 20, 'table rows')
    const rowCount = view.getUint32(at + 24, true)
    if (!isDataTypeCode(dataType)) fail(`table ${t} has invalid data type ${dataType}`)
    if (dataType === DataType.VARIANT && version < SIMDATA_VERSION_101) fail('VARIANT requires version 0x101')
    let schema: number | null = null
    if (dataType === DataType.OBJECT) {
      if (schemaAt === null || !schemaIndexByPos.has(schemaAt)) fail(`table ${t} does not point at a schema`)
      schema = schemaIndexByPos.get(schemaAt!)!
      if (rowSize !== layouts[schema]!.size) fail(`table ${t} row size does not match its schema`)
    } else {
      if (schemaAt !== null) fail(`table ${t} of type ${dataTypeName(dataType)} has a schema`)
      if (rowSize !== DATA_TYPE_LAYOUT[dataType]!.size) fail(`table ${t} row size does not match ${dataTypeName(dataType)}`)
    }
    if (rowCount > 0) {
      if (rowPos === null) fail(`table ${t} has rows but a null row offset`)
      need(rowPos!, rowSize * rowCount, `table ${t} rows`)
    }
    const entry: RawTable = { name, schema, dataType: dataType as DataTypeCode, rowSize, rowPos: rowPos ?? 0, rowCount }
    // The CHAR8 string pool may sit at any index: live Mood resources put it before a trailing raw INT32 table. It is
    // kept out of `raw`, so document table indices skip it.
    if (dataType === DataType.CHAR8) {
      if (charTable !== null) fail('more than one CHAR8 table')
      if (name !== null) fail('the CHAR8 table must be unnamed')
      charTable = entry
    } else {
      raw.push(entry)
    }
  }

  const sectionRanges: [number, number][] = [[0, headerSize]]
  if (numTables > 0) sectionRanges.push([tablePos!, tablePos! + numTables * TABLE_INFO_SIZE])
  if (numSchemas > 0) sectionRanges.push([schemaPos!, schemaPos! + numSchemas * SCHEMA_SIZE])
  sectionRanges.push(...columnRanges)
  const rowRanges = [...raw, ...(charTable === null ? [] : [charTable])]
    .filter((table) => table.rowCount > 0)
    .map((table): [number, number] => [table.rowPos, table.rowPos + table.rowSize * table.rowCount])
  assertDisjoint(rowRanges, 'table rows', fail)
  assertDisjoint([...sectionRanges, ...rowRanges], 'resource sections', fail)

  const resolveRow = (address: number, span: number, what: string): RowRef => {
    for (let t = 0; t < raw.length; t += 1) {
      const table = raw[t]!
      const offset = address - table.rowPos
      if (table.rowCount === 0 || offset < 0 || offset >= table.rowSize * table.rowCount) continue
      if (offset % table.rowSize !== 0) fail(`${what} points into the middle of a row`)
      const row = offset / table.rowSize
      if (row + span > table.rowCount) fail(`${what} runs past the end of its table`)
      return { table: t, row }
    }
    return fail(`${what} does not point at any table row`)
  }
  const readString = (at: number, what: string): string | null => {
    const address = target(at, what)
    if (address === null) return null
    if (charTable === null) return fail(`${what} has a string but there is no CHAR8 table`)
    const end = charTable.rowPos + charTable.rowCount
    if (address < charTable.rowPos || address >= end) fail(`${what} points outside the CHAR8 table`)
    return cString(address, end, what)
  }

  const readValue = (at: number, type: DataTypeCode, what: string): SimDataValue => {
    switch (type) {
      case DataType.BOOL: {
        const b = view.getUint8(at)
        if (b > 1) fail(`${what} is not 0 or 1`)
        return b === 1
      }
      case DataType.INT8:
        return view.getInt8(at)
      case DataType.UINT8:
        return view.getUint8(at)
      case DataType.INT16:
        return view.getInt16(at, true)
      case DataType.UINT16:
        return view.getUint16(at, true)
      case DataType.INT32:
        return view.getInt32(at, true)
      case DataType.UINT32:
      case DataType.LOCKEY:
        return view.getUint32(at, true)
      case DataType.INT64:
        return view.getBigInt64(at, true)
      case DataType.UINT64:
      case DataType.TABLESETREFERENCE:
        return view.getBigUint64(at, true)
      case DataType.FLOAT:
        return view.getFloat32(at, true)
      case DataType.STRING8:
        return readString(at, what)
      case DataType.HASHEDSTRING8:
        return { text: readString(at, what), hash: view.getUint32(at + 4, true) }
      case DataType.OBJECT: {
        const address = target(at, what)
        if (address === null) return null
        const ref = resolveRow(address, 1, what)
        if (raw[ref.table]!.dataType !== DataType.OBJECT) fail(`${what} points at a non-object table`)
        return ref
      }
      case DataType.VECTOR: {
        const address = target(at, what)
        const count = view.getUint32(at + 4, true)
        if (count === 0) {
          if (address !== null) fail(`${what} has 0 elements but a non-null offset`)
          return { ref: null, count }
        }
        if (address === null) fail(`${what} has ${count} elements but a null offset`)
        return { ref: resolveRow(address!, count, what), count }
      }
      case DataType.FLOAT2:
      case DataType.FLOAT3:
      case DataType.FLOAT4: {
        const n = type - DataType.FLOAT2 + 2
        return Array.from({ length: n }, (_, i) => view.getFloat32(at + i * 4, true))
      }
      case DataType.RESOURCEKEY:
        return { instance: view.getBigUint64(at, true), type: view.getUint32(at + 8, true), group: view.getUint32(at + 12, true) }
      case DataType.VARIANT: {
        const address = target(at, what)
        return { ref: address === null ? null : resolveRow(address, 1, what), typeHash: view.getUint32(at + 4, true) }
      }
      default:
        return fail(`${what} has unreadable data type ${dataTypeName(type)}`)
    }
  }

  const tables: SimDataTable[] = raw.map((table, t) => {
    if (table.dataType === DataType.OBJECT) {
      const layout = layouts[table.schema!]!
      const rows = Array.from({ length: table.rowCount }, (_, r) => {
        const row: Record<string, SimDataValue> = {}
        const base = table.rowPos + r * table.rowSize
        for (const column of layout.columns) {
          // defineProperty, so a column named "__proto__" stays an own property.
          Object.defineProperty(row, column.name, {
            value: readValue(base + column.offset, column.type, `table ${t} row ${r} "${column.name}"`),
            enumerable: true,
            writable: true,
            configurable: true
          })
        }
        return row
      })
      return { kind: 'object', name: table.name, schema: table.schema!, rows }
    }
    const rows = Array.from({ length: table.rowCount }, (_, r) =>
      readValue(table.rowPos + r * table.rowSize, table.dataType, `table ${t} row ${r}`)
    )
    return { kind: 'raw', name: table.name, type: table.dataType, rows }
  })

  const doc: SimDataDocument = {
    pack,
    schemas: layouts.map((layout) => ({
      name: layout.name,
      columns: layout.columns.map((c) => (c.flags === 0 ? { name: c.name, type: c.type } : { name: c.name, type: c.type, flags: c.flags }))
    })),
    tables
  }
  try {
    validateSimDataDocument(doc)
  } catch (err) {
    fail(err instanceof Error ? err.message : String(err))
  }
  return doc
}

function assertDisjoint(ranges: [number, number][], what: string, fail: (message: string) => never): void {
  const sorted = [...ranges].sort((a, b) => a[0] - b[0])
  for (let i = 1; i < sorted.length; i += 1) {
    if (sorted[i]![0] < sorted[i - 1]![1]) fail(`${what} overlap`)
  }
}


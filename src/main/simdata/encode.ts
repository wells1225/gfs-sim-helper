import { assertSimDataName, fnv32Utf8 } from './hash.ts'
import { alignTo, layoutSchema, type SchemaLayout } from './layout.ts'
import {
  DATA_TYPE_LAYOUT,
  DataType,
  EMPTY_NAME_HASH,
  HEADER_SIZE,
  isDataTypeCode,
  RELOFFSET_NULL,
  SCHEMA_COLUMN_SIZE,
  SCHEMA_SIZE,
  SIMDATA_MAGIC,
  SIMDATA_VERSION_101,
  SimDataError,
  TABLE_INFO_SIZE,
  dataTypeName,
  type DataTypeCode,
  type RowRef,
  type SimDataDocument,
  type SimDataTable,
  type SimDataValue
} from './types.ts'

const utf8 = new TextEncoder()

function hasLoneSurrogate(text: string): boolean {
  for (let i = 0; i < text.length; i += 1) {
    const code = text.charCodeAt(i)
    if (code >= 0xd800 && code <= 0xdbff) {
      if (i + 1 >= text.length) return true
      const next = text.charCodeAt(i + 1)
      if (next < 0xdc00 || next > 0xdfff) return true
      i += 1
    } else if (code >= 0xdc00 && code <= 0xdfff) {
      return true
    }
  }
  return false
}

interface PlacedTable {
  name: string | null
  schema: number | null
  dataType: DataTypeCode
  rowSize: number
  rowCount: number
  rowPos: number
}

/** Encodes a SimData document as a `DATA` v0x101 resource, byte-for-byte in the Maxis section order (§2.3.3). */
export function encodeSimData(doc: SimDataDocument): Uint8Array {
  if (!Number.isInteger(doc.pack) || doc.pack < 0 || doc.pack > 0xffffffff) {
    throw new SimDataError('pack must be a uint32')
  }
  const schemas = validateSimDataDocument(doc)

  // Value strings for the trailing CHAR8 table: one copy per non-null cell (Maxis does not deduplicate them), in
  // table, row, layout-column order. The write pass below visits cells in the same order.
  const charOffsets: number[] = []
  const charChunks: Uint8Array[] = []
  let charBytes = 0
  const addValueString = (text: string): void => {
    if (hasLoneSurrogate(text)) throw new SimDataError('string values must not contain lone surrogates')
    const bytes = utf8.encode(text)
    if (bytes.includes(0)) throw new SimDataError('string values must not contain NUL')
    charOffsets.push(charBytes)
    charChunks.push(bytes, new Uint8Array(1))
    charBytes += bytes.length + 1
  }
  forEachCell(doc, schemas, (type, value) => {
    if (type === DataType.STRING8 && typeof value === 'string') addValueString(value)
    if (type === DataType.HASHEDSTRING8) {
      const text = (value as { text: string | null }).text
      if (text !== null) addValueString(text)
    }
  })

  const placed: PlacedTable[] = doc.tables.map((table) =>
    table.kind === 'object'
      ? { name: table.name, schema: table.schema, dataType: DataType.OBJECT, rowSize: schemas[table.schema]!.size, rowCount: table.rows.length, rowPos: 0 }
      : { name: table.name, schema: null, dataType: table.type, rowSize: DATA_TYPE_LAYOUT[table.type]!.size, rowCount: table.rows.length, rowPos: 0 }
  )
  if (charBytes > 0) {
    placed.push({ name: null, schema: null, dataType: DataType.CHAR8, rowSize: 1, rowCount: charBytes, rowPos: 0 })
  }

  let pos = HEADER_SIZE + placed.length * TABLE_INFO_SIZE
  for (const table of placed) {
    pos = alignTo(pos, 15)
    pos = alignTo(pos, table.rowSize - 1)
    table.rowPos = pos
    pos += table.rowSize * table.rowCount
  }
  pos = alignTo(pos, 15)
  const schemaPos = pos
  const columnPos = schemaPos + schemas.length * SCHEMA_SIZE
  const columnCount = schemas.reduce((n, s) => n + s.columns.length, 0)
  const stringPos = columnPos + columnCount * SCHEMA_COLUMN_SIZE

  // Metadata strings, deduplicated: per schema its column names in layout order then the schema name; then table names.
  const metaOffsets = new Map<string, number>()
  const metaChunks: Uint8Array[] = []
  let metaEnd = stringPos
  const metaString = (text: string): number => {
    const existing = metaOffsets.get(text)
    if (existing !== undefined) return existing
    const bytes = utf8.encode(text)
    const at = metaEnd
    metaOffsets.set(text, at)
    metaChunks.push(bytes, new Uint8Array(1))
    metaEnd += bytes.length + 1
    return at
  }
  for (const schema of schemas) {
    for (const column of schema.columns) metaString(column.name)
    metaString(schema.name)
  }
  for (const table of placed) if (table.name !== null) metaString(table.name)

  if (metaEnd > 0x7fffffff) throw new SimDataError('SimData resource is too large')
  const out = new Uint8Array(metaEnd)
  const view = new DataView(out.buffer)
  const rel = (field: number, target: number): void => view.setInt32(field, target - field, true)

  // Header.
  out.set(utf8.encode(SIMDATA_MAGIC), 0)
  view.setUint32(4, SIMDATA_VERSION_101, true)
  rel(8, HEADER_SIZE)
  view.setInt32(12, placed.length, true)
  if (schemas.length > 0) rel(16, schemaPos)
  else view.setInt32(16, RELOFFSET_NULL, true)
  view.setInt32(20, schemas.length, true)
  view.setUint32(24, doc.pack, true)

  // TableInfo array.
  placed.forEach((table, i) => {
    const at = HEADER_SIZE + i * TABLE_INFO_SIZE
    if (table.name === null) {
      view.setInt32(at, RELOFFSET_NULL, true)
      view.setUint32(at + 4, EMPTY_NAME_HASH, true)
    } else {
      rel(at, metaOffsets.get(table.name)!)
      view.setUint32(at + 4, fnv32Utf8(table.name), true)
    }
    if (table.schema === null) view.setInt32(at + 8, RELOFFSET_NULL, true)
    else rel(at + 8, schemaPos + table.schema * SCHEMA_SIZE)
    view.setUint32(at + 12, table.dataType, true)
    view.setUint32(at + 16, table.rowSize, true)
    rel(at + 20, table.rowPos)
    view.setUint32(at + 24, table.rowCount, true)
  })

  // Row data.
  const rowAddress = (ref: RowRef): number => placed[ref.table]!.rowPos + ref.row * placed[ref.table]!.rowSize
  const charTablePos = charBytes > 0 ? placed[placed.length - 1]!.rowPos : 0
  let nextString = 0
  const stringAddress = (): number => charTablePos + charOffsets[nextString++]!
  const write = (at: number, type: DataTypeCode, value: SimDataValue): void =>
    writeValue(view, at, type, value, rowAddress, stringAddress)
  doc.tables.forEach((table, t) => {
    const base = placed[t]!.rowPos
    if (table.kind === 'object') {
      const schema = schemas[table.schema]!
      table.rows.forEach((row, r) => {
        for (const column of schema.columns) write(base + r * schema.size + column.offset, column.type, row[column.name]!)
      })
    } else {
      const size = placed[t]!.rowSize
      table.rows.forEach((value, r) => write(base + r * size, table.type, value))
    }
  })
  let cursor = charTablePos
  if (charBytes > 0) for (const chunk of charChunks) {
    out.set(chunk, cursor)
    cursor += chunk.length
  }

  // Schemas and columns.
  let columnAt = columnPos
  schemas.forEach((schema, i) => {
    const at = schemaPos + i * SCHEMA_SIZE
    rel(at, metaOffsets.get(schema.name)!)
    view.setUint32(at + 4, schema.nameHash, true)
    view.setUint32(at + 8, schema.hash, true)
    view.setUint32(at + 12, schema.size, true)
    rel(at + 16, columnAt)
    view.setUint32(at + 20, schema.columns.length, true)
    for (const column of schema.sorted) {
      rel(columnAt, metaOffsets.get(column.name)!)
      view.setUint32(columnAt + 4, column.nameHash, true)
      view.setUint16(columnAt + 8, column.type, true)
      view.setUint16(columnAt + 10, column.flags, true)
      view.setUint32(columnAt + 12, column.offset, true)
      view.setInt32(columnAt + 16, RELOFFSET_NULL, true)
      columnAt += SCHEMA_COLUMN_SIZE
    }
  })

  cursor = stringPos
  for (const chunk of metaChunks) {
    out.set(chunk, cursor)
    cursor += chunk.length
  }
  return out
}

/** Checks a document the way the encoder needs it and returns its schema layouts; throws SimDataError otherwise. */
export function validateSimDataDocument(doc: SimDataDocument): SchemaLayout[] {
  const schemas = layoutSchemas(doc)
  validateTables(doc, schemas)
  return schemas
}

function layoutSchemas(doc: SimDataDocument): SchemaLayout[] {
  const seen = new Set<string>()
  return doc.schemas.map((schema, i) => {
    assertSimDataName(schema.name, `schema ${i} name`)
    if (seen.has(schema.name.toLowerCase())) throw new SimDataError(`duplicate schema name "${schema.name}"`)
    seen.add(schema.name.toLowerCase())
    if (schema.columns.length === 0) throw new SimDataError(`schema "${schema.name}" has no columns`)
    const columnNames = new Set<string>()
    for (const column of schema.columns) {
      assertSimDataName(column.name, `schema "${schema.name}" column name`)
      if (columnNames.has(column.name.toLowerCase())) {
        throw new SimDataError(`schema "${schema.name}" has duplicate column "${column.name}"`)
      }
      columnNames.add(column.name.toLowerCase())
      if (!isDataTypeCode(column.type) || column.type === DataType.CHAR8) {
        throw new SimDataError(`column "${column.name}" has an invalid data type (CHAR8 is only the string table)`)
      }
      const flags = column.flags ?? 0
      if (!Number.isInteger(flags) || flags < 0 || flags > 0xffff) {
        throw new SimDataError(`column "${column.name}" flags must be a uint16`)
      }
    }
    const layout = layoutSchema(schema.name, schema.columns)
    const hashes = new Set(layout.columns.map((c) => c.nameHash))
    if (hashes.size !== layout.columns.length) throw new SimDataError(`schema "${schema.name}" has colliding column hashes`)
    return layout
  })
}

function validateTables(doc: SimDataDocument, schemas: readonly SchemaLayout[]): void {
  const names = new Set<string>()
  doc.tables.forEach((table, t) => {
    if (table.name !== null) {
      assertSimDataName(table.name, `table ${t} name`)
      if (names.has(table.name.toLowerCase())) throw new SimDataError(`duplicate table name "${table.name}"`)
      names.add(table.name.toLowerCase())
    }
    if (table.kind === 'object') {
      if (!Number.isInteger(table.schema) || schemas[table.schema] === undefined) {
        throw new SimDataError(`table ${t} references a missing schema`)
      }
    } else if (table.kind === 'raw') {
      if (!isDataTypeCode(table.type) || table.type === DataType.OBJECT || table.type === DataType.CHAR8) {
        throw new SimDataError(`raw table ${t} cannot use data type ${dataTypeName(table.type)}`)
      }
    } else {
      throw new SimDataError(`table ${t} has an unknown kind`)
    }
  })
  forEachCell(doc, schemas, (type, value, where) => checkValue(doc, type, value, where))
}

function forEachCell(
  doc: SimDataDocument,
  schemas: readonly SchemaLayout[],
  visit: (type: DataTypeCode, value: SimDataValue, where: string) => void
): void {
  doc.tables.forEach((table: SimDataTable, t) => {
    if (table.kind === 'object') {
      const schema = schemas[table.schema]!
      table.rows.forEach((row, r) => {
        if (typeof row !== 'object' || row === null) throw new SimDataError(`table ${t} row ${r} must be an object`)
        for (const key of Object.keys(row)) {
          if (!schema.columns.some((c) => c.name === key)) {
            throw new SimDataError(`table ${t} row ${r} has unknown column "${key}"`)
          }
        }
        for (const column of schema.columns) {
          if (!Object.hasOwn(row, column.name)) throw new SimDataError(`table ${t} row ${r} is missing "${column.name}"`)
          visit(column.type, row[column.name]!, `table ${t} row ${r} column "${column.name}"`)
        }
      })
    } else {
      table.rows.forEach((value, r) => visit(table.type, value, `table ${t} row ${r}`))
    }
  })
}

const INT_RANGES: Partial<Record<DataTypeCode, readonly [number, number]>> = {
  [DataType.INT8]: [-0x80, 0x7f],
  [DataType.UINT8]: [0, 0xff],
  [DataType.INT16]: [-0x8000, 0x7fff],
  [DataType.UINT16]: [0, 0xffff],
  [DataType.INT32]: [-0x80000000, 0x7fffffff],
  [DataType.UINT32]: [0, 0xffffffff],
  [DataType.LOCKEY]: [0, 0xffffffff]
}

function isUint32(n: unknown): n is number {
  return typeof n === 'number' && Number.isInteger(n) && n >= 0 && n <= 0xffffffff
}

function checkRef(doc: SimDataDocument, ref: unknown, span: number, where: string): void {
  const r = ref as RowRef
  if (typeof r !== 'object' || r === null || !Number.isInteger(r.table) || !Number.isInteger(r.row)) {
    throw new SimDataError(`${where}: reference must be { table, row }`)
  }
  const target = doc.tables[r.table]
  if (target === undefined || r.row < 0 || r.row + span > target.rows.length) {
    throw new SimDataError(`${where}: reference points outside the document`)
  }
}

function checkValue(doc: SimDataDocument, type: DataTypeCode, value: SimDataValue, where: string): void {
  const bad = (expected: string): never => {
    throw new SimDataError(`${where}: expected ${expected} for ${dataTypeName(type)}`)
  }
  const range = INT_RANGES[type]
  if (range !== undefined) {
    if (typeof value !== 'number' || !Number.isInteger(value) || value < range[0] || value > range[1]) bad('an integer in range')
    return
  }
  switch (type) {
    case DataType.BOOL:
      if (typeof value !== 'boolean') bad('a boolean')
      return
    case DataType.CHAR8:
      return bad('no CHAR8 cells (strings use STRING8)')
    case DataType.INT64:
      if (typeof value !== 'bigint' || value < -(1n << 63n) || value >= 1n << 63n) bad('an int64 bigint')
      return
    case DataType.UINT64:
    case DataType.TABLESETREFERENCE:
      if (typeof value !== 'bigint' || value < 0n || value > 0xffffffffffffffffn) bad('a uint64 bigint')
      return
    case DataType.FLOAT:
      if (typeof value !== 'number') bad('a number')
      return
    case DataType.STRING8:
      if (value !== null && typeof value !== 'string') bad('a string or null')
      return
    case DataType.HASHEDSTRING8: {
      const v = value as { text: unknown; hash: unknown }
      if (typeof v !== 'object' || v === null || (v.text !== null && typeof v.text !== 'string') || !isUint32(v.hash)) {
        bad('{ text, hash }')
      }
      return
    }
    case DataType.OBJECT:
      if (value !== null) checkRef(doc, value, 1, where)
      if (value !== null && doc.tables[(value as RowRef).table]!.kind !== 'object') bad('a reference to an object table')
      return
    case DataType.VECTOR: {
      const v = value as { ref: RowRef | null; count: unknown }
      if (typeof v !== 'object' || v === null || !isUint32(v.count)) return bad('{ ref, count }')
      if (v.count === 0 && v.ref !== null) bad('a null ref for an empty vector')
      if (v.count > 0) checkRef(doc, v.ref, v.count, where)
      return
    }
    case DataType.FLOAT2:
    case DataType.FLOAT3:
    case DataType.FLOAT4: {
      const n = type - DataType.FLOAT2 + 2
      if (!Array.isArray(value) || value.length !== n) return bad(`${n} numbers`)
      for (let i = 0; i < n; i += 1) if (typeof value[i] !== 'number') bad(`${n} numbers`)
      return
    }
    case DataType.RESOURCEKEY: {
      const v = value as { type: unknown; group: unknown; instance: unknown }
      if (
        typeof v !== 'object' || v === null || !isUint32(v.type) || !isUint32(v.group) ||
        typeof v.instance !== 'bigint' || v.instance < 0n || v.instance > 0xffffffffffffffffn
      ) {
        bad('{ type, group, instance }')
      }
      return
    }
    case DataType.VARIANT: {
      const v = value as { ref: RowRef | null; typeHash: unknown }
      if (typeof v !== 'object' || v === null || !isUint32(v.typeHash)) return bad('{ ref, typeHash }')
      if (v.ref !== null) checkRef(doc, v.ref, 1, where)
      return
    }
    default:
      bad('a known data type')
  }
}

function writeValue(
  view: DataView,
  at: number,
  type: DataTypeCode,
  value: SimDataValue,
  rowAddress: (ref: RowRef) => number,
  stringAddress: () => number
): void {
  const pointer = (target: number | null): void =>
    view.setInt32(at, target === null ? RELOFFSET_NULL : target - at, true)
  switch (type) {
    case DataType.BOOL:
      return view.setUint8(at, value ? 1 : 0)
    case DataType.INT8:
      return view.setInt8(at, value as number)
    case DataType.UINT8:
      return view.setUint8(at, value as number)
    case DataType.INT16:
      return view.setInt16(at, value as number, true)
    case DataType.UINT16:
      return view.setUint16(at, value as number, true)
    case DataType.INT32:
      return view.setInt32(at, value as number, true)
    case DataType.UINT32:
    case DataType.LOCKEY:
      return view.setUint32(at, value as number, true)
    case DataType.INT64:
      return view.setBigInt64(at, value as bigint, true)
    case DataType.UINT64:
    case DataType.TABLESETREFERENCE:
      return view.setBigUint64(at, value as bigint, true)
    case DataType.FLOAT:
      return view.setFloat32(at, value as number, true)
    case DataType.STRING8:
      return pointer(value === null ? null : stringAddress())
    case DataType.HASHEDSTRING8: {
      const v = value as { text: string | null; hash: number }
      pointer(v.text === null ? null : stringAddress())
      return view.setUint32(at + 4, v.hash, true)
    }
    case DataType.OBJECT:
      return pointer(value === null ? null : rowAddress(value as RowRef))
    case DataType.VECTOR: {
      const v = value as { ref: RowRef | null; count: number }
      pointer(v.ref === null ? null : rowAddress(v.ref))
      return view.setUint32(at + 4, v.count, true)
    }
    case DataType.FLOAT2:
    case DataType.FLOAT3:
    case DataType.FLOAT4:
      ;(value as number[]).forEach((x, i) => view.setFloat32(at + i * 4, x, true))
      return
    case DataType.RESOURCEKEY: {
      const v = value as { type: number; group: number; instance: bigint }
      view.setBigUint64(at, v.instance, true)
      view.setUint32(at + 8, v.type, true)
      return view.setUint32(at + 12, v.group, true)
    }
    case DataType.VARIANT: {
      const v = value as { ref: RowRef | null; typeHash: number }
      pointer(v.ref === null ? null : rowAddress(v.ref))
      return view.setUint32(at + 4, v.typeHash, true)
    }
    default:
      throw new SimDataError(`cannot write data type ${dataTypeName(type)}`)
  }
}

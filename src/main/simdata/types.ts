/**
 * SimData (`0x545AC67A`, `DATA` v0x101) types and constants.
 * Clean-room from docs/research/v070-spikes.md §2.3. All multi-byte fields are little-endian.
 */

export const SIMDATA_RESOURCE_TYPE = 0x545ac67a
export const SIMDATA_MAGIC = 'DATA'
export const SIMDATA_VERSION_100 = 0x100
export const SIMDATA_VERSION_101 = 0x101
/** Null relative offset (`-0x80000000`). */
export const RELOFFSET_NULL = -0x80000000
export const FNV32_OFFSET = 0x811c9dc5
export const FNV32_PRIME = 0x01000193
/** `fnv32("")`: the name hash written for unnamed tables. */
export const EMPTY_NAME_HASH = FNV32_OFFSET

export const HEADER_SIZE = 32
export const TABLE_INFO_SIZE = 28
export const SCHEMA_SIZE = 24
export const SCHEMA_COLUMN_SIZE = 20

/** Wire `DataType` codes (§2.3.7). A const object, not an enum (`erasableSyntaxOnly`). */
export const DataType = {
  BOOL: 0,
  CHAR8: 1,
  INT8: 2,
  UINT8: 3,
  INT16: 4,
  UINT16: 5,
  INT32: 6,
  UINT32: 7,
  INT64: 8,
  UINT64: 9,
  FLOAT: 10,
  STRING8: 11,
  HASHEDSTRING8: 12,
  OBJECT: 13,
  VECTOR: 14,
  FLOAT2: 15,
  FLOAT3: 16,
  FLOAT4: 17,
  TABLESETREFERENCE: 18,
  RESOURCEKEY: 19,
  LOCKEY: 20,
  VARIANT: 21
} as const

export type DataTypeName = keyof typeof DataType
export type DataTypeCode = (typeof DataType)[DataTypeName]

/** Size and alignment in bytes per data type code, indexed by code (§2.3.7). */
export const DATA_TYPE_LAYOUT: readonly { readonly size: number; readonly align: number }[] = [
  { size: 1, align: 1 }, // BOOL
  { size: 1, align: 1 }, // CHAR8
  { size: 1, align: 1 }, // INT8
  { size: 1, align: 1 }, // UINT8
  { size: 2, align: 2 }, // INT16
  { size: 2, align: 2 }, // UINT16
  { size: 4, align: 4 }, // INT32
  { size: 4, align: 4 }, // UINT32
  { size: 8, align: 8 }, // INT64
  { size: 8, align: 8 }, // UINT64
  { size: 4, align: 4 }, // FLOAT
  { size: 4, align: 4 }, // STRING8
  { size: 8, align: 4 }, // HASHEDSTRING8
  { size: 4, align: 4 }, // OBJECT
  { size: 8, align: 4 }, // VECTOR
  { size: 8, align: 4 }, // FLOAT2
  { size: 12, align: 4 }, // FLOAT3
  { size: 16, align: 4 }, // FLOAT4
  { size: 8, align: 8 }, // TABLESETREFERENCE
  { size: 16, align: 8 }, // RESOURCEKEY
  { size: 4, align: 4 }, // LOCKEY
  { size: 8, align: 4 } // VARIANT
]

export function isDataTypeCode(code: number): code is DataTypeCode {
  return Number.isInteger(code) && code >= 0 && code < DATA_TYPE_LAYOUT.length
}

export function dataTypeName(code: number): string {
  const entry = Object.entries(DataType).find(([, value]) => value === code)
  return entry ? entry[0] : `UNKNOWN(${code})`
}

/** Points at one row of a table in the document (both indexes are zero-based). */
export interface RowRef {
  table: number
  row: number
}

export interface ResourceKeyValue {
  type: number
  group: number
  instance: bigint
}

/**
 * A decoded or to-be-encoded cell value. The shape depends on the column's (or raw table's) data type:
 * - BOOL: boolean
 * - INT8..UINT32, FLOAT, LOCKEY: number
 * - INT64, UINT64, TABLESETREFERENCE: bigint
 * - STRING8: string | null
 * - HASHEDSTRING8: { text: string | null; hash: number }
 * - OBJECT: RowRef | null
 * - VECTOR: { ref: RowRef | null; count: number } (ref is the first element; null only when count is 0)
 * - FLOAT2 / FLOAT3 / FLOAT4: number[] of length 2 / 3 / 4
 * - RESOURCEKEY: ResourceKeyValue
 * - VARIANT: { ref: RowRef | null; typeHash: number }
 */
export type SimDataValue =
  | boolean
  | number
  | bigint
  | string
  | null
  | RowRef
  | ResourceKeyValue
  | number[]
  | { text: string | null; hash: number }
  | { ref: RowRef | null; count: number }
  | { ref: RowRef | null; typeHash: number }

export interface SimDataColumn {
  name: string
  type: DataTypeCode
  /** Column flags; 0 for normal fields. */
  flags?: number
}

export interface SimDataSchema {
  name: string
  /** Columns in layout order (the order their row offsets are assigned in). */
  columns: SimDataColumn[]
}

/** A table of rows that use a schema (`DataType.OBJECT`). */
export interface SimDataObjectTable {
  kind: 'object'
  /** Instance name for top-level tables, or null for anonymous child tables. */
  name: string | null
  /** Index into `SimDataDocument.schemas`. */
  schema: number
  rows: Record<string, SimDataValue>[]
}

/** A table of primitive or reference values (any data type except OBJECT and CHAR8). */
export interface SimDataRawTable {
  kind: 'raw'
  name: string | null
  type: DataTypeCode
  rows: SimDataValue[]
}

export type SimDataTable = SimDataObjectTable | SimDataRawTable

/**
 * One SimData resource. The `CHAR8` string-value table is implicit: the encoder appends it after
 * `tables` when any STRING8 / HASHEDSTRING8 value is non-null, and the decoder folds it back into
 * string values. Table indexes in RowRef values refer to `tables`.
 */
export interface SimDataDocument {
  /** `Pack` field from the v0x101 header; 0 is the base game. */
  pack: number
  schemas: SimDataSchema[]
  tables: SimDataTable[]
}

export class SimDataError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'SimDataError'
  }
}

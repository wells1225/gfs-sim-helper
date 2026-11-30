import { fnv32Utf8 } from './hash.ts'
import { DATA_TYPE_LAYOUT, type DataTypeCode } from './types.ts'

/** Maxis alignment: `p + (-p & mask)`. With a non-power-of-two mask this is the serializer's quirk, kept on purpose. */
export function alignTo(pos: number, mask: number): number {
  return pos + ((-pos & mask) >>> 0)
}

export interface ColumnLayout {
  name: string
  type: DataTypeCode
  flags: number
  /** Byte offset inside a row. */
  offset: number
  nameHash: number
}

export interface SchemaLayout {
  name: string
  nameHash: number
  /** Columns in layout order. */
  columns: ColumnLayout[]
  /** Columns in serialized order (ascending unsigned name hash). */
  sorted: ColumnLayout[]
  size: number
  hash: number
}

/** Places each column at `align(cursor, colAlign - 1)` in layout order, then rounds the size up to the largest alignment. */
export function layoutSchema(
  name: string,
  columns: readonly { name: string; type: DataTypeCode; flags?: number }[]
): SchemaLayout {
  let cursor = 0
  let maxAlign = 1
  const placed: ColumnLayout[] = columns.map((column) => {
    const { size, align } = DATA_TYPE_LAYOUT[column.type]!
    cursor = alignTo(cursor, align - 1)
    const offset = cursor
    cursor += size
    if (align > maxAlign) maxAlign = align
    return { name: column.name, type: column.type, flags: column.flags ?? 0, offset, nameHash: fnv32Utf8(column.name) }
  })
  const size = alignTo(cursor, maxAlign - 1)
  const nameHash = fnv32Utf8(name)
  const sorted = [...placed].sort((a, b) => a.nameHash - b.nameHash)
  return { name, nameHash, columns: placed, sorted, size, hash: schemaHash(nameHash, size, placed) }
}

/**
 * `u32(fnv32(name) + (size << 16) + numColumns + Σ(fnv32(col) ^ (type << 16) ^ (offset << 8)))`; flags are excluded
 * (docs/research/v070-spikes.md §2.3.6).
 */
export function schemaHash(nameHash: number, size: number, columns: readonly ColumnLayout[]): number {
  let h = (nameHash + ((size << 16) >>> 0) + columns.length) >>> 0
  for (const column of columns) {
    h = (h + ((column.nameHash ^ (column.type << 16) ^ (column.offset << 8)) >>> 0)) >>> 0
  }
  return h
}

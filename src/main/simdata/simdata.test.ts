// @vitest-environment node
import { createHash } from 'node:crypto'
import { describe, expect, it } from 'vitest'
import { fnv32 } from '../maker/pack.ts'
import {
  DataType,
  RELOFFSET_NULL,
  SIMDATA_RESOURCE_TYPE,
  SIMDATA_TUNING_TYPES,
  SimDataError,
  decodeSimData,
  encodeSimData,
  fnv24,
  fnv32Utf8,
  layoutSchema,
  simDataGroup,
  simDataResourceKey,
  type SimDataDocument
} from './index.ts'

/** The hand-built golden fixture from docs/research/v070-spikes.md §2.3.8. */
function demoDocument(): SimDataDocument {
  return {
    pack: 0,
    schemas: [
      {
        name: 'DemoSchema',
        columns: [
          { name: 'display_name', type: DataType.LOCKEY },
          { name: 'icon', type: DataType.RESOURCEKEY }
        ]
      }
    ],
    tables: [
      {
        kind: 'object',
        name: 'Demo',
        schema: 0,
        rows: [{ display_name: 0x12345678, icon: { instance: 0x0102030405060708n, type: 0x00b2d882, group: 0 } }]
      }
    ]
  }
}

const sha256 = (bytes: Uint8Array): string => createHash('sha256').update(bytes).digest('hex')
const view = (bytes: Uint8Array): DataView => new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)

/** A document that uses every data type, child object tables, vectors, variants and strings. */
function everyTypeDocument(): SimDataDocument {
  return {
    pack: 0,
    schemas: [
      {
        name: 'EveryType',
        columns: [
          { name: 'b', type: DataType.BOOL },
          { name: 'i8', type: DataType.INT8 },
          { name: 'u8', type: DataType.UINT8 },
          { name: 'i16', type: DataType.INT16 },
          { name: 'u16', type: DataType.UINT16 },
          { name: 'i32', type: DataType.INT32 },
          { name: 'u32', type: DataType.UINT32 },
          { name: 'i64', type: DataType.INT64 },
          { name: 'u64', type: DataType.UINT64 },
          { name: 'f', type: DataType.FLOAT },
          { name: 's', type: DataType.STRING8 },
          { name: 'hs', type: DataType.HASHEDSTRING8 },
          { name: 'child', type: DataType.OBJECT },
          { name: 'list', type: DataType.VECTOR },
          { name: 'f2', type: DataType.FLOAT2 },
          { name: 'f3', type: DataType.FLOAT3 },
          { name: 'f4', type: DataType.FLOAT4 },
          { name: 'tuning', type: DataType.TABLESETREFERENCE },
          { name: 'key', type: DataType.RESOURCEKEY },
          { name: 'loc', type: DataType.LOCKEY },
          { name: 'v', type: DataType.VARIANT },
          { name: 'empty', type: DataType.VECTOR },
          { name: 'nothing', type: DataType.OBJECT },
          { name: 'no_text', type: DataType.STRING8 }
        ],
      },
      { name: 'Child', columns: [{ name: 'weight', type: DataType.FLOAT }, { name: 'label', type: DataType.STRING8 }] }
    ],
    tables: [
      {
        kind: 'object',
        name: 'sims_helper_every_type',
        schema: 0,
        rows: [
          {
            b: true,
            i8: -128,
            u8: 255,
            i16: -32768,
            u16: 65535,
            i32: -2147483648,
            u32: 0xffffffff,
            i64: -(1n << 63n),
            u64: 0xffffffffffffffffn,
            f: 1.5,
            s: 'héllo wörld',
            hs: { text: 'Hashed', hash: fnv32Utf8('Hashed') },
            child: { table: 1, row: 1 },
            list: { ref: { table: 2, row: 0 }, count: 3 },
            f2: [0.25, -0.5],
            f3: [1, 2, 3],
            f4: [4, 5, 6, 7],
            tuning: 0x80000000deadbeefn,
            key: { type: 0x00b2d882, group: 0x80000000, instance: 0x8000000000000001n },
            loc: 0xcafebabe,
            v: { ref: { table: 1, row: 0 }, typeHash: 0x01020304 },
            empty: { ref: null, count: 0 },
            nothing: null,
            no_text: null
          }
        ]
      },
      {
        kind: 'object',
        name: null,
        schema: 1,
        rows: [
          { weight: 0.75, label: 'first' },
          { weight: 2, label: 'héllo wörld' }
        ]
      },
      { kind: 'raw', name: null, type: DataType.TABLESETREFERENCE, rows: [1n, 2n, 3n] }
    ]
  }
}

describe('SimData hashing and resource keys', () => {
  it('hashes lowercased UTF-8 with FNV-1 and agrees with maker fnv32 on ASCII', () => {
    expect(fnv32Utf8('')).toBe(0x811c9dc5)
    expect(fnv32Utf8('Demo')).toBe(0x6dd5a65c)
    expect(fnv32Utf8('DemoSchema')).toBe(0x31c77515)
    expect(fnv32Utf8('display_name')).toBe(0x1e056969)
    expect(fnv32Utf8('icon')).toBe(0x6eaa937a)
    for (const name of ['trait', 'Buff', 'sims_helper_Thing_01', 'zone_modifier']) expect(fnv32Utf8(name)).toBe(fnv32(name))
  })

  it('hashes UTF-8 bytes, not UTF-16 code units, for non-ASCII text', () => {
    expect(fnv32Utf8('é')).not.toBe(fnv32('é'))
    // 'é' lowercased is U+00E9 → UTF-8 C3 A9.
    let h = 0x811c9dc5
    for (const byte of [0xc3, 0xa9]) h = (Math.imul(h, 0x01000193) >>> 0) ^ byte
    expect(fnv32Utf8('É')).toBe(h >>> 0)
  })

  it('derives every SimData group in the research table from fnv24(type)', () => {
    const measured: Record<string, number> = {
      trait: 0x005fdd0c,
      buff: 0x0017e8f6,
      career: 0x00996b98,
      career_level: 0x0070add4,
      career_track: 0x00c75cab,
      zone_modifier: 0x001d87a5,
      object: 0x001de602,
      statistic: 0x009bc58e,
      reward: 0x00a49847,
      aspiration: 0x00b6465d,
      aspiration_track: 0x0020fc6d,
      pie_menu_category: 0x00e9d967,
      mood: 0x007b6002,
      relbit: 0x004dfb84,
      objective: 0x0069453e,
      recipe: 0x0097f8c8,
      snippet: 0x00f216e1,
      holiday_tradition: 0x00cd24b9,
      situation_job: 0x000785c3,
      venue: 0x00bbd738,
      club_seed: 0x0059b418,
      developmental_milestone: 0x00224f51,
      action: 0x00772e2b
    }
    expect([...SIMDATA_TUNING_TYPES].sort()).toEqual(Object.keys(measured).sort())
    for (const type of SIMDATA_TUNING_TYPES) {
      expect(simDataGroup(type), type).toBe(measured[type])
      expect(fnv24(type.toUpperCase())).toBe(measured[type])
    }
    // Types outside the list still hash the same way.
    expect(fnv24('interaction')).toBe(0x0082d2c7)
  })

  it('gives the Theme Pack types added for v0.7.0 the groups src/shared/themepack.ts names', () => {
    expect(simDataGroup('developmental_milestone')).toBe(0x00224f51)
    expect(simDataGroup('action')).toBe(0x00772e2b)
  })

  it('keeps the tuning instance and refuses unknown types or bad instances', () => {
    expect(simDataResourceKey('trait', 0x8a1b2c3dn)).toEqual({ type: SIMDATA_RESOURCE_TYPE, group: 0x005fdd0c, instance: 0x8a1b2c3dn })
    expect(simDataResourceKey('object', 0x8000000000000abcn).instance).toBe(0x8000000000000abcn)
    expect(() => simDataGroup('interaction' as never)).toThrow(SimDataError)
    expect(() => simDataResourceKey('trait', 0n)).toThrow(SimDataError)
    expect(() => simDataResourceKey('trait', 1n << 64n)).toThrow(SimDataError)
  })
})

describe('SimData schema layout', () => {
  it('computes the golden schema size and hash', () => {
    const layout = layoutSchema('DemoSchema', demoDocument().schemas[0]!.columns)
    expect(layout.size).toBe(24)
    expect(layout.columns.map((c) => c.offset)).toEqual([0, 8])
    expect(layout.hash).toBe(0xbeaa79fa)
  })

  it('aligns each column in layout order and rounds the size up to the widest alignment', () => {
    const layout = layoutSchema('Mixed', [
      { name: 'z_flag', type: DataType.BOOL },
      { name: 'a_vec', type: DataType.FLOAT3 },
      { name: 'm_small', type: DataType.UINT16 },
      { name: 'b_id', type: DataType.UINT64 },
      { name: 'c_last', type: DataType.UINT8 }
    ])
    expect(layout.columns.map((c) => c.offset)).toEqual([0, 4, 16, 24, 32])
    expect(layout.size).toBe(40)
    // Serialized order is by unsigned name hash, independent of layout order.
    const hashes = layout.sorted.map((c) => c.nameHash)
    expect(hashes).toEqual([...hashes].sort((a, b) => a - b))
  })
})

describe('encodeSimData', () => {
  it('reproduces the 194-byte golden fixture byte for byte', () => {
    const bytes = encodeSimData(demoDocument())
    expect(bytes.length).toBe(194)
    expect(sha256(bytes)).toBe('16348061fbf8a00d84098dca7098836385eda9745830a8ffc0c095f7651efec5')
    const v = view(bytes)
    expect(new TextDecoder().decode(bytes.subarray(0, 4))).toBe('DATA')
    expect(v.getUint32(4, true)).toBe(0x101)
    expect(v.getInt32(8, true)).toBe(24)
    expect(v.getInt32(16, true)).toBe(80)
    expect(v.getUint32(24, true)).toBe(0)
    expect(v.getInt32(0x20, true)).toBe(157)
    expect(v.getInt32(0x34, true)).toBe(12)
    expect(v.getInt32(0x78 + 16, true)).toBe(RELOFFSET_NULL)
    expect(new TextDecoder().decode(bytes.subarray(0xa0))).toBe('display_name\0icon\0DemoSchema\0Demo\0')
  })

  it('writes the Pack field and is deterministic', () => {
    const doc = { ...demoDocument(), pack: 7 }
    const a = encodeSimData(doc)
    expect(view(a).getUint32(24, true)).toBe(7)
    expect(encodeSimData(doc)).toEqual(a)
  })

  it('lays out a mixed document on 16-byte and row-size boundaries with an unnamed trailing CHAR8 table', () => {
    const bytes = encodeSimData(everyTypeDocument())
    const v = view(bytes)
    const numTables = v.getInt32(12, true)
    expect(numTables).toBe(4)
    const rowPositions: number[] = []
    for (let t = 0; t < numTables; t += 1) {
      const at = 32 + t * 28
      const rowPos = at + 20 + v.getInt32(at + 20, true)
      const rowSize = v.getUint32(at + 16, true)
      expect(rowPos % 16, `table ${t}`).toBe(0)
      if (t > 0) expect(rowPos).toBeGreaterThanOrEqual(rowPositions[t - 1]!)
      rowPositions.push(rowPos)
      if (t === numTables - 1) {
        expect(v.getUint32(at + 12, true)).toBe(DataType.CHAR8)
        expect(rowSize).toBe(1)
        expect(v.getInt32(at, true)).toBe(RELOFFSET_NULL)
        expect(v.getUint32(at + 4, true)).toBe(0x811c9dc5)
      }
    }
    const schemaPos = 16 + v.getInt32(16, true)
    expect(schemaPos % 16).toBe(0)
  })

  it('writes every value string occurrence (no dedup) in table, row, layout-column order, like Maxis', () => {
    const bytes = encodeSimData(everyTypeDocument())
    const v = view(bytes)
    const char8 = 32 + 3 * 28
    const start = char8 + 20 + v.getInt32(char8 + 20, true)
    const count = v.getUint32(char8 + 24, true)
    const text = new TextDecoder().decode(bytes.subarray(start, start + count))
    expect(text).toBe('héllo wörld\0Hashed\0first\0héllo wörld\0')
  })

  it('orders metadata strings per schema (layout-order columns, then schema name), then table names, deduplicated', () => {
    const doc: SimDataDocument = {
      pack: 0,
      schemas: [
        { name: 'Alpha', columns: [{ name: 'zeta', type: DataType.UINT32 }, { name: 'beta', type: DataType.UINT32 }] },
        { name: 'Omega', columns: [{ name: 'beta', type: DataType.UINT8 }, { name: 'gamma', type: DataType.UINT8 }] }
      ],
      tables: [
        { kind: 'object', name: 'Omega', schema: 1, rows: [{ beta: 1, gamma: 2 }] },
        { kind: 'object', name: 'thing', schema: 0, rows: [{ zeta: 1, beta: 2 }] }
      ]
    }
    const bytes = encodeSimData(doc)
    const v = view(bytes)
    const schemaPos = 16 + v.getInt32(16, true)
    const columnsEnd = schemaPos + 2 * 24 + 4 * 20
    expect(new TextDecoder().decode(bytes.subarray(columnsEnd))).toBe('zeta\0beta\0Alpha\0gamma\0Omega\0thing\0')
    expect(decodeSimData(bytes)).toEqual(doc)
  })

  it('refuses invalid documents with a SimDataError', () => {
    const cases: [string, (doc: SimDataDocument) => void][] = [
      ['non-ASCII schema name', (d) => (d.schemas[0]!.name = 'Démo')],
      ['empty column name', (d) => (d.schemas[0]!.columns[0]!.name = '')],
      ['non-ASCII table name', (d) => (d.tables[0]!.name = 'Démo')],
      ['duplicate column', (d) => (d.schemas[0]!.columns[1]!.name = 'DISPLAY_NAME')],
      ['duplicate schema', (d) => d.schemas.push({ name: 'demoschema', columns: [{ name: 'x', type: DataType.BOOL }] })],
      ['no columns', (d) => (d.schemas[0]!.columns = [])],
      ['bad data type', (d) => (d.schemas[0]!.columns[0]!.type = 22 as never)],
      ['bad flags', (d) => (d.schemas[0]!.columns[0]!.flags = 0x10000)],
      ['missing schema', (d) => ((d.tables[0] as { schema: number }).schema = 3)],
      ['missing value', (d) => delete (d.tables[0]!.rows[0] as Record<string, unknown>)['icon']],
      ['unknown column', (d) => ((d.tables[0]!.rows[0] as Record<string, unknown>)['extra'] = 1)],
      ['LOCKEY out of range', (d) => ((d.tables[0]!.rows[0] as Record<string, unknown>)['display_name'] = -1)],
      ['LOCKEY not an integer', (d) => ((d.tables[0]!.rows[0] as Record<string, unknown>)['display_name'] = 1.5)],
      ['bad resource key', (d) => ((d.tables[0]!.rows[0] as Record<string, unknown>)['icon'] = { type: 1, group: 0, instance: 1 })],
      ['bad pack', (d) => (d.pack = -1)],
      ['duplicate table name', (d) => d.tables.push({ ...(d.tables[0] as object), name: 'DEMO' } as never)],
      ['raw OBJECT table', (d) => d.tables.push({ kind: 'raw', name: null, type: DataType.OBJECT, rows: [] })],
      ['raw CHAR8 table', (d) => d.tables.push({ kind: 'raw', name: null, type: DataType.CHAR8, rows: [] })],
      ['CHAR8 column in an unused schema', (d) => d.schemas.push({ name: 'Unused', columns: [{ name: 'c', type: DataType.CHAR8 }] })]
    ]
    for (const [label, mutate] of cases) {
      const doc = demoDocument()
      mutate(doc)
      expect(() => encodeSimData(doc), label).toThrow(SimDataError)
    }
  })

  it('refuses dangling references, bad vectors and NUL in strings', () => {
    const mutateEvery = (mutate: (row: Record<string, unknown>) => void): SimDataDocument => {
      const doc = everyTypeDocument()
      mutate(doc.tables[0]!.rows[0] as Record<string, unknown>)
      return doc
    }
    expect(() => encodeSimData(mutateEvery((r) => (r['child'] = { table: 1, row: 2 })))).toThrow(SimDataError)
    expect(() => encodeSimData(mutateEvery((r) => (r['child'] = { table: 2, row: 0 })))).toThrow(/object table/)
    expect(() => encodeSimData(mutateEvery((r) => (r['list'] = { ref: { table: 2, row: 1 }, count: 3 })))).toThrow(SimDataError)
    expect(() => encodeSimData(mutateEvery((r) => (r['empty'] = { ref: { table: 2, row: 0 }, count: 0 })))).toThrow(SimDataError)
    expect(() => encodeSimData(mutateEvery((r) => (r['list'] = { ref: null, count: 1 })))).toThrow(SimDataError)
    expect(() => encodeSimData(mutateEvery((r) => (r['s'] = 'a\0b')))).toThrow(/NUL/)
    expect(() => encodeSimData(mutateEvery((r) => (r['f3'] = [1, 2])))).toThrow(SimDataError)
    expect(() => encodeSimData(mutateEvery((r) => (r['u64'] = -1n)))).toThrow(SimDataError)
    expect(() => encodeSimData(mutateEvery((r) => (r['i64'] = 1n << 63n)))).toThrow(SimDataError)
    expect(() => encodeSimData(mutateEvery((r) => (r['b'] = 1)))).toThrow(SimDataError)
    expect(() => encodeSimData(mutateEvery((r) => (r['f3'] = new Array(3))))).toThrow(SimDataError)
  })
})

describe('decodeSimData', () => {
  it('decodes the golden fixture back to the same document', () => {
    expect(decodeSimData(encodeSimData(demoDocument()))).toEqual(demoDocument())
  })

  it('round-trips every data type, child tables, vectors, variants and strings', () => {
    const doc = everyTypeDocument()
    const bytes = encodeSimData(doc)
    const decoded = decodeSimData(bytes)
    expect(decoded).toEqual(doc)
    expect(encodeSimData(decoded)).toEqual(bytes)
  })

  it('decodes from a subarray with a non-zero byte offset', () => {
    const bytes = encodeSimData(demoDocument())
    const padded = new Uint8Array(bytes.length + 5)
    padded.set(bytes, 5)
    expect(decodeSimData(padded.subarray(5))).toEqual(demoDocument())
  })

  it('round-trips an empty document and a raw-only document', () => {
    const empty: SimDataDocument = { pack: 0, schemas: [], tables: [] }
    expect(decodeSimData(encodeSimData(empty))).toEqual(empty)
    const rawOnly: SimDataDocument = { pack: 0, schemas: [], tables: [{ kind: 'raw', name: 'ids', type: DataType.UINT32, rows: [1, 2, 3] }] }
    expect(decodeSimData(encodeSimData(rawOnly))).toEqual(rawOnly)
  })

  it('round-trips backward pointers, raw reference and string tables, empty tables and column flags', () => {
    const doc: SimDataDocument = {
      pack: 0,
      schemas: [
        { name: 'Leaf', columns: [{ name: 'n', type: DataType.UINT16, flags: 3 }] },
        {
          name: 'Root',
          columns: [
            { name: 'leaf', type: DataType.OBJECT },
            { name: 'names', type: DataType.VECTOR },
            { name: 'pairs', type: DataType.VECTOR },
            { name: 'pick', type: DataType.VECTOR }
          ]
        }
      ],
      tables: [
        { kind: 'object', name: null, schema: 0, rows: [{ n: 7 }, { n: 8 }] },
        { kind: 'raw', name: null, type: DataType.STRING8, rows: ['a', null, 'a'] },
        { kind: 'raw', name: null, type: DataType.HASHEDSTRING8, rows: [{ text: 'h', hash: 5 }, { text: null, hash: 0x811c9dc5 }] },
        { kind: 'raw', name: null, type: DataType.VARIANT, rows: [{ ref: { table: 0, row: 1 }, typeHash: 9 }, { ref: null, typeHash: 0 }] },
        { kind: 'raw', name: null, type: DataType.UINT32, rows: [] },
        {
          kind: 'object',
          name: 'root',
          schema: 1,
          rows: [
            {
              leaf: { table: 0, row: 1 },
              names: { ref: { table: 1, row: 0 }, count: 3 },
              pairs: { ref: { table: 2, row: 0 }, count: 2 },
              pick: { ref: { table: 3, row: 0 }, count: 2 }
            }
          ]
        }
      ]
    }
    const bytes = encodeSimData(doc)
    expect(decodeSimData(bytes)).toEqual(doc)
    expect(encodeSimData(decodeSimData(bytes))).toEqual(bytes)
  })

  it('keeps a column named __proto__ as an own property', () => {
    const doc: SimDataDocument = {
      pack: 0,
      schemas: [{ name: 'P', columns: [{ name: '__proto__', type: DataType.RESOURCEKEY }] }],
      tables: [{ kind: 'object', name: 'p', schema: 0, rows: [JSON.parse('{"__proto__": 0}')] }]
    }
    ;(doc.tables[0]!.rows[0] as Record<string, unknown>)['__proto__'] = undefined
    Object.defineProperty(doc.tables[0]!.rows[0], '__proto__', {
      value: { type: 1, group: 2, instance: 3n },
      enumerable: true,
      writable: true,
      configurable: true
    })
    const decoded = decodeSimData(encodeSimData(doc))
    const row = decoded.tables[0]!.rows[0] as Record<string, unknown>
    expect(Object.getPrototypeOf(row)).toBe(Object.prototype)
    expect(Object.hasOwn(row, '__proto__')).toBe(true)
    expect(encodeSimData(decoded)).toEqual(encodeSimData(doc))
  })

  describe('malformed input', () => {
    const golden = (): Uint8Array => encodeSimData(demoDocument())
    const corrupt = (edit: (v: DataView, b: Uint8Array) => void): Uint8Array => {
      const b = golden()
      edit(view(b), b)
      return b
    }
    const cases: [string, () => Uint8Array, RegExp][] = [
      ['empty buffer', () => new Uint8Array(0), /header/],
      ['truncated header', () => golden().subarray(0, 20), /header/],
      ['bad magic', () => corrupt((_, b) => (b[0] = 0x58)), /magic/],
      ['unsupported version', () => corrupt((v) => v.setUint32(4, 0x102, true)), /version/],
      ['negative table count', () => corrupt((v) => v.setInt32(12, -1, true)), /negative/],
      ['huge table count', () => corrupt((v) => v.setInt32(12, 0x7fffffff, true)), /out of bounds/],
      ['huge schema count', () => corrupt((v) => v.setInt32(20, 1000, true)), /out of bounds/],
      ['null schema offset', () => corrupt((v) => v.setInt32(16, RELOFFSET_NULL, true)), /schema offset is null/],
      ['truncated file', () => golden().subarray(0, 0xb0), /out of bounds|NUL-terminated/],
      ['schema name hash', () => corrupt((v) => v.setUint32(0x64, 1, true)), /name hash/],
      ['schema hash', () => corrupt((v) => v.setUint32(0x68, 1, true)), /schema hash/],
      ['schema size', () => corrupt((v) => v.setUint32(0x6c, 32, true)), /size/],
      ['column hash order', () => corrupt((v) => {
        // Swap the two serialized columns so hashes descend.
        const b = new Uint8Array(v.buffer)
        const first = b.slice(0x78, 0x8c)
        const second = b.slice(0x8c, 0xa0)
        b.set(second, 0x78)
        b.set(first, 0x8c)
        v.setInt32(0x78, 0xad - 0x78, true)
        v.setInt32(0x8c, 0xa0 - 0x8c, true)
      }), /ascending hash/],
      ['column data type', () => corrupt((v) => v.setUint16(0x78 + 8, 40, true)), /invalid data type/],
      ['column offset', () => corrupt((v) => v.setUint32(0x8c + 12, 12, true)), /non-canonical|size|hash/],
      ['column name hash', () => corrupt((v) => v.setUint32(0x78 + 4, 0x1e05696a, true)), /name hash/],
      ['table name hash', () => corrupt((v) => v.setUint32(0x24, 0, true)), /table 0 name hash/],
      ['table schema pointer', () => corrupt((v) => v.setInt32(0x28, 60, true)), /schema/],
      ['table row size', () => corrupt((v) => v.setUint32(0x30, 16, true)), /row size/],
      ['table row count', () => corrupt((v) => v.setUint32(0x38, 1000, true)), /out of bounds/],
      ['table data type', () => corrupt((v) => v.setUint32(0x2c, 99, true)), /invalid data type/],
      ['unterminated name', () => corrupt((v) => v.setInt32(0x20, 0xc1 - 0x20, true)), /NUL-terminated|name hash/],
      ['name offset out of range', () => corrupt((v) => v.setInt32(0x20, 0x7fff0000, true)), /out of bounds/]
    ]
    for (const [label, bytes, message] of cases) {
      it(`refuses ${label}`, () => {
        let error: unknown
        try {
          decodeSimData(bytes())
        } catch (e) {
          error = e
        }
        expect(error).toBeInstanceOf(SimDataError)
        expect((error as Error).message).toMatch(message)
      })
    }

    it('refuses invalid UTF-8 in names and values', () => {
      const b = golden()
      b[0xbd] = 0xff // first byte of "Demo"
      expect(() => decodeSimData(b)).toThrow(/UTF-8/)
    })

    it('refuses pointers into the middle of a row or outside every table', () => {
      const bytes = encodeSimData(everyTypeDocument())
      const v = view(bytes)
      const tableRow = (t: number): number => 32 + t * 28 + 20 + v.getInt32(32 + t * 28 + 20, true)
      const childColumn = layoutSchema('EveryType', everyTypeDocument().schemas[0]!.columns).columns.find((c) => c.name === 'child')!
      const field = tableRow(0) + childColumn.offset
      const mid = new Uint8Array(bytes)
      view(mid).setInt32(field, tableRow(1) + 2 - field, true)
      expect(() => decodeSimData(mid)).toThrow(/middle of a row/)
      const nowhere = new Uint8Array(bytes)
      view(nowhere).setInt32(field, 4 - field, true)
      expect(() => decodeSimData(nowhere)).toThrow(/does not point at any table row/)
      const intoRaw = new Uint8Array(bytes)
      view(intoRaw).setInt32(field, tableRow(2) - field, true)
      expect(() => decodeSimData(intoRaw)).toThrow(/non-object table/)
    })

    it('refuses a vector that runs past its table and a bool that is not 0 or 1', () => {
      const bytes = encodeSimData(everyTypeDocument())
      const v = view(bytes)
      const rowPos = 32 + 20 + v.getInt32(32 + 20, true)
      const columns = layoutSchema('EveryType', everyTypeDocument().schemas[0]!.columns).columns
      const list = columns.find((c) => c.name === 'list')!
      const long = new Uint8Array(bytes)
      view(long).setUint32(rowPos + list.offset + 4, 4, true)
      expect(() => decodeSimData(long)).toThrow(/past the end/)
      const bool = new Uint8Array(bytes)
      bool[rowPos + columns.find((c) => c.name === 'b')!.offset] = 2
      expect(() => decodeSimData(bool)).toThrow(/0 or 1/)
    })

    it('refuses a string pointer outside the CHAR8 table', () => {
      const bytes = encodeSimData(everyTypeDocument())
      const v = view(bytes)
      const rowPos = 32 + 20 + v.getInt32(32 + 20, true)
      const s = layoutSchema('EveryType', everyTypeDocument().schemas[0]!.columns).columns.find((c) => c.name === 's')!
      view(bytes).setInt32(rowPos + s.offset, 0, true)
      expect(() => decodeSimData(bytes)).toThrow(/outside the CHAR8 table/)
    })

    it('refuses overlapping table rows (amplification) and shared column arrays', () => {
      const doc: SimDataDocument = {
        pack: 0,
        schemas: [],
        tables: [
          { kind: 'raw', name: null, type: DataType.UINT8, rows: [1, 2, 3, 4] },
          { kind: 'raw', name: null, type: DataType.UINT8, rows: [5, 6, 7, 8] }
        ]
      }
      const bytes = encodeSimData(doc)
      const v = view(bytes)
      const first = 32 + 20 + v.getInt32(32 + 20, true)
      v.setInt32(32 + 28 + 20, first - (32 + 28 + 20), true)
      expect(() => decodeSimData(bytes)).toThrow(/overlap/)

      const two: SimDataDocument = {
        pack: 0,
        schemas: [
          { name: 'A', columns: [{ name: 'x', type: DataType.UINT32 }] },
          { name: 'B', columns: [{ name: 'x', type: DataType.UINT32 }] }
        ],
        tables: []
      }
      const b2 = encodeSimData(two)
      const v2 = view(b2)
      const schemaPos = 16 + v2.getInt32(16, true)
      const firstColumns = schemaPos + 16 + v2.getInt32(schemaPos + 16, true)
      v2.setInt32(schemaPos + 24 + 16, firstColumns - (schemaPos + 24 + 16), true)
      // B now shares A's column array; B's stored hash still matches because names and types are equal.
      expect(() => decodeSimData(b2)).toThrow(/overlap/)
    })

    it('refuses shared column arrays before decoding any columns', () => {
      // A has two columns; B (one column) is pointed at A's array. B's first decoded column is not B's own,
      // so a late overlap check would report a schema hash mismatch instead of the overlap.
      const aColumns = [{ name: 'x', type: DataType.UINT32 }, { name: 'y', type: DataType.UINT32 }]
      const other = layoutSchema('A', aColumns).sorted[1]!.name
      const doc: SimDataDocument = {
        pack: 0,
        schemas: [
          { name: 'A', columns: aColumns },
          { name: 'B', columns: [{ name: other, type: DataType.UINT32 }] }
        ],
        tables: []
      }
      const bytes = encodeSimData(doc)
      const v = view(bytes)
      const schemaPos = 16 + v.getInt32(16, true)
      const firstColumns = schemaPos + 16 + v.getInt32(schemaPos + 16, true)
      v.setInt32(schemaPos + 24 + 16, firstColumns - (schemaPos + 24 + 16), true)
      expect(() => decodeSimData(bytes)).toThrow(/schema column arrays overlap/)
    })

    it('refuses a CHAR8 value that is only terminated outside the CHAR8 table, even when cached as a name', () => {
      const doc: SimDataDocument = {
        pack: 0,
        schemas: [],
        tables: [{ kind: 'raw', name: 'x', type: DataType.STRING8, rows: ['ab'] }]
      }
      const bytes = encodeSimData(doc)
      const v = view(bytes)
      const char8Info = 32 + 28
      const char8Start = char8Info + 20 + v.getInt32(char8Info + 20, true)
      expect(v.getUint32(char8Info + 24, true)).toBe(3)
      v.setUint32(char8Info + 24, 2, true) // "ab" no longer has its NUL inside the CHAR8 table
      v.setInt32(32, char8Start - 32, true) // table 0's name now reads "ab" through the whole file first
      v.setUint32(32 + 4, fnv32Utf8('ab'), true)
      expect(() => decodeSimData(bytes)).toThrow(/NUL-terminated/)
    })

    it('refuses many suffix pointers into one long string (decoded string budget)', () => {
      const long = 'a'.repeat(1000)
      const rows: (string | null)[] = [long, ...Array.from({ length: 999 }, () => null)]
      const doc: SimDataDocument = { pack: 0, schemas: [], tables: [{ kind: 'raw', name: null, type: DataType.STRING8, rows }] }
      const bytes = encodeSimData(doc)
      const v = view(bytes)
      const rowPos = 32 + 20 + v.getInt32(32 + 20, true)
      const char8Info = 32 + 28
      const char8Start = char8Info + 20 + v.getInt32(char8Info + 20, true)
      for (let r = 0; r < rows.length; r += 1) v.setInt32(rowPos + r * 4, char8Start + r - (rowPos + r * 4), true)
      expect(() => decodeSimData(bytes)).toThrow(/string bytes/)
    })

    it('refuses names and documents the encoder would refuse', () => {
      const dup: SimDataDocument = {
        pack: 0,
        schemas: [],
        tables: [
          { kind: 'raw', name: 'same', type: DataType.UINT8, rows: [1] },
          { kind: 'raw', name: 'other', type: DataType.UINT8, rows: [2] }
        ]
      }
      const bytes = encodeSimData(dup)
      const v = view(bytes)
      const nameOf = (t: number): number => 32 + t * 28 + v.getInt32(32 + t * 28, true)
      v.setInt32(32 + 28, nameOf(0) - (32 + 28), true)
      v.setUint32(32 + 28 + 4, fnv32Utf8('same'), true)
      expect(() => decodeSimData(bytes)).toThrow(/duplicate table name/)

      const char8: SimDataDocument = {
        pack: 0,
        schemas: [{ name: 'C', columns: [{ name: 'c', type: DataType.UINT8 }] }],
        tables: []
      }
      const b2 = encodeSimData(char8)
      const v2 = view(b2)
      const schemaPos = 16 + v2.getInt32(16, true)
      const col = schemaPos + 16 + v2.getInt32(schemaPos + 16, true)
      v2.setUint16(col + 8, DataType.CHAR8, true)
      v2.setUint32(schemaPos + 8, layoutSchema('C', [{ name: 'c', type: DataType.CHAR8 }]).hash, true)
      expect(() => decodeSimData(b2)).toThrow(/CHAR8/)
    })

    it('refuses a raw VARIANT table in a v0x100 resource', () => {
      const doc: SimDataDocument = {
        pack: 0,
        schemas: [],
        tables: [{ kind: 'raw', name: null, type: DataType.VARIANT, rows: [{ ref: null, typeHash: 0 }] }]
      }
      const bytes = encodeSimData(doc)
      view(bytes).setUint32(4, 0x100, true)
      expect(() => decodeSimData(bytes)).toThrow(/VARIANT requires/)
    })

    it('refuses VARIANT columns in a v0x100 resource', () => {
      const doc: SimDataDocument = {
        pack: 0,
        schemas: [{ name: 'V', columns: [{ name: 'v', type: DataType.VARIANT }] }],
        tables: [{ kind: 'object', name: 'x', schema: 0, rows: [{ v: { ref: null, typeHash: 0 } }] }]
      }
      const bytes = encodeSimData(doc)
      view(bytes).setUint32(4, 0x100, true)
      expect(() => decodeSimData(bytes)).toThrow(/VARIANT requires/)
    })

    it('refuses non-null SchemaColumn +16 word, non-null empty VECTOR offset, non-zero header reserved bytes, and overlapping header/schema sections', () => {
      // Non-null SchemaColumn +16 word
      const badCol = golden()
      view(badCol).setInt32(0x78 + 16, 0, true)
      expect(() => decodeSimData(badCol)).toThrow(/schema offset must be null/)

      // Non-zero v0x101 header reserved bytes (offset 28)
      const badPad = golden()
      view(badPad).setUint32(28, 1, true)
      expect(() => decodeSimData(badPad)).toThrow(/reserved/)

      // Non-null offset on an empty VECTOR (count === 0)
      const every = encodeSimData(everyTypeDocument())
      const ev = view(every)
      const rowPos = 32 + 20 + ev.getInt32(32 + 20, true)
      const emptyCol = layoutSchema('EveryType', everyTypeDocument().schemas[0]!.columns).columns.find((c) => c.name === 'empty')!
      ev.setInt32(rowPos + emptyCol.offset, 4, true)
      expect(() => decodeSimData(every)).toThrow(/0 elements.*non-null/)

      // Table rows overlapping the header
      const rawDoc: SimDataDocument = {
        pack: 0,
        schemas: [],
        tables: [{ kind: 'raw', name: null, type: DataType.UINT8, rows: [1, 2, 3, 4] }]
      }
      const overlap = encodeSimData(rawDoc)
      view(overlap).setInt32(32 + 20, 0 - (32 + 20), true) // points table 0 rows at byte 0 (header)
      expect(() => decodeSimData(overlap)).toThrow(/overlap/)
    })

    it('encodeSimData rejects lone surrogates in string values instead of rewriting to U+FFFD', () => {
      const badHigh: SimDataDocument = {
        pack: 0,
        schemas: [],
        tables: [{ kind: 'raw', name: null, type: DataType.STRING8, rows: ['\ud800'] }]
      }
      const badLow: SimDataDocument = {
        pack: 0,
        schemas: [],
        tables: [{ kind: 'raw', name: null, type: DataType.STRING8, rows: ['\udc00'] }]
      }
      expect(() => encodeSimData(badHigh)).toThrow(SimDataError)
      expect(() => encodeSimData(badLow)).toThrow(SimDataError)
    })
  })
})

describe('decodeSimData: CHAR8 table before a trailing raw table (live Mood layout)', () => {
  // All 17 live Mood resources store their tables as `... STRING8 CHAR8 INT32`. The encoder always puts CHAR8 last, so
  // the fixture encodes, then swaps the last two 28-byte table infos and re-bases their relative offsets.
  const doc = (): SimDataDocument => ({
    pack: 0,
    schemas: [{ name: 'MoodLike', columns: [{ name: 'label', type: DataType.STRING8 }, { name: 'pick', type: DataType.VARIANT }] }],
    tables: [
      { kind: 'object', name: 'mood_like', schema: 0, rows: [{ label: 'calm', pick: { ref: { table: 1, row: 0 }, typeHash: 0xded374d3 } }] },
      { kind: 'raw', name: null, type: DataType.INT32, rows: [7] }
    ]
  })
  const INFO = 32
  const INFO_SIZE = 28

  function char8BeforeInt32(): Uint8Array {
    const bytes = encodeSimData(doc())
    const v = view(bytes)
    expect(v.getInt32(12, true)).toBe(3)
    expect(v.getUint32(INFO + 2 * INFO_SIZE + 12, true)).toBe(DataType.CHAR8)
    const move = (from: number, to: number): Uint8Array => {
      const entry = bytes.slice(INFO + from * INFO_SIZE, INFO + (from + 1) * INFO_SIZE)
      const e = view(entry)
      for (const field of [0, 8, 20]) {
        const rel = e.getInt32(field, true)
        if (rel !== RELOFFSET_NULL) e.setInt32(field, rel - (to - from) * INFO_SIZE, true)
      }
      return entry
    }
    const int32 = move(1, 2)
    const char8 = move(2, 1)
    bytes.set(char8, INFO + INFO_SIZE)
    bytes.set(int32, INFO + 2 * INFO_SIZE)
    expect(v.getUint32(INFO + INFO_SIZE + 12, true)).toBe(DataType.CHAR8)
    expect(v.getUint32(INFO + 2 * INFO_SIZE + 12, true)).toBe(DataType.INT32)
    return bytes
  }

  it('decodes it, keeping document table indices free of the CHAR8 table', () => {
    expect(decodeSimData(char8BeforeInt32())).toEqual(doc())
  })

  it('round-trips at document level through encodeSimData (which writes CHAR8 last)', () => {
    const decoded = decodeSimData(char8BeforeInt32())
    expect(decodeSimData(encodeSimData(decoded))).toEqual(doc())
    expect(encodeSimData(decoded)).toEqual(encodeSimData(doc()))
  })

  it('still refuses a second CHAR8 table', () => {
    const bytes = char8BeforeInt32()
    const v = view(bytes)
    const at = INFO + 2 * INFO_SIZE
    v.setUint32(at + 12, DataType.CHAR8, true)
    v.setUint32(at + 16, 1, true)
    v.setUint32(at + 24, 4, true)
    expect(() => decodeSimData(bytes)).toThrow(/more than one CHAR8 table/)
  })

  it('still refuses a string pointer outside the CHAR8 table', () => {
    const bytes = char8BeforeInt32()
    const v = view(bytes)
    const rowsOf = (t: number): number => INFO + t * INFO_SIZE + 20 + v.getInt32(INFO + t * INFO_SIZE + 20, true)
    const label = layoutSchema('MoodLike', doc().schemas[0]!.columns).columns.find((c) => c.name === 'label')!
    const field = rowsOf(0) + label.offset
    v.setInt32(field, rowsOf(2) - field, true)
    expect(() => decodeSimData(bytes)).toThrow(/outside the CHAR8 table/)
  })
})

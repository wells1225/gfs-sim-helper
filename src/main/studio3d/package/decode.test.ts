// @vitest-environment node
// Fixtures are built by hand here from docs/research/studio3d-formats.md; nothing comes from the encoder.
import { deflateSync } from 'node:zlib'
import { describe, expect, it } from 'vitest'
import {
  PackageDecodeError,
  decodeBc1Block,
  decodeBc3Block,
  decodeCobj,
  decodeDbpf,
  decodeDst,
  decodeIbufChunk,
  decodeMatdChunk,
  decodeMlodChunk,
  decodeModlChunk,
  decodeMtstChunk,
  decodeObjd,
  decodeObjdKeyList,
  decodePackage,
  decodeRcol,
  decodeStbl,
  decodeVbufChunk,
  decodeVbufVertices,
  decodeVrtfChunk,
  dstBlockCount,
  findRefChunk,
  resolveChunkRef,
  unshuffleDst1,
  unshuffleDst5,
  type ResourceKey
} from './decode.ts'

// ---------------------------------------------------------------------------------------------------------------
// A tiny little-endian byte writer
// ---------------------------------------------------------------------------------------------------------------

class W {
  private readonly out: number[] = []
  private readonly scratch = new DataView(new ArrayBuffer(8))

  get length(): number {
    return this.out.length
  }

  u8(v: number): this {
    this.out.push(v & 0xff)
    return this
  }

  u16(v: number): this {
    this.scratch.setUint16(0, v & 0xffff, true)
    return this.copy(2)
  }

  i16(v: number): this {
    this.scratch.setInt16(0, v, true)
    return this.copy(2)
  }

  u32(v: number): this {
    this.scratch.setUint32(0, v >>> 0, true)
    return this.copy(4)
  }

  i32(v: number): this {
    this.scratch.setInt32(0, v, true)
    return this.copy(4)
  }

  f32(v: number): this {
    this.scratch.setFloat32(0, v, true)
    return this.copy(4)
  }

  u64(v: bigint): this {
    this.scratch.setBigUint64(0, v, true)
    return this.copy(8)
  }

  ascii(s: string): this {
    for (const ch of s) this.out.push(ch.charCodeAt(0))
    return this
  }

  bytes(b: ArrayLike<number>): this {
    for (let i = 0; i < b.length; i++) this.out.push(b[i] ?? 0)
    return this
  }

  zeros(n: number): this {
    for (let i = 0; i < n; i++) this.out.push(0)
    return this
  }

  itg(k: ResourceKey): this {
    return this.u64(k.instance).u32(k.type).u32(k.group)
  }

  build(): Uint8Array {
    return Uint8Array.from(this.out)
  }

  private copy(n: number): this {
    for (let i = 0; i < n; i++) this.out.push(this.scratch.getUint8(i))
    return this
  }
}

const fromHex = (s: string): Uint8Array => Uint8Array.from(s.replace(/[^0-9a-f]/gi, '').match(/../g) ?? [], (h) => parseInt(h, 16))

// ---------------------------------------------------------------------------------------------------------------
// Container builders (test-only, written from the spec tables)
// ---------------------------------------------------------------------------------------------------------------

interface TestResource {
  type: number
  group: number
  instance: bigint
  data: Uint8Array
  zlib?: boolean
  compression?: number
  rawSizeOverride?: number
}

const buildDbpf = (resources: TestResource[]): Uint8Array => {
  const body = new W()
  const placed = resources.map((res) => {
    const stored = res.zlib ? Uint8Array.from(deflateSync(res.data)) : res.data
    const offset = 96 + body.length
    body.bytes(stored)
    return { res, stored, offset }
  })
  const index = new W().u32(0)
  for (const { res, stored, offset } of placed) {
    index
      .u32(res.type)
      .u32(res.group)
      .u32(Number(res.instance >> 32n))
      .u32(Number(res.instance & 0xffffffffn))
      .u32(offset)
      .u32((stored.length | 0x80000000) >>> 0)
      .u32(res.rawSizeOverride ?? res.data.length)
      .u16(res.compression ?? (res.zlib ? 0x5a42 : 0))
      .u16(1)
  }
  const indexBytes = index.build()
  const indexOffset = 96 + body.length
  const header = new W().ascii('DBPF').u32(2).u32(1).zeros(24).u32(resources.length).zeros(4).u32(indexBytes.length)
  header.zeros(60 - header.length).u32(3).u64(BigInt(indexOffset))
  header.zeros(96 - header.length)
  return new W().bytes(header.build()).bytes(body.build()).bytes(indexBytes).build()
}

const buildRcol = (
  chunks: { type: number; data: Uint8Array }[],
  publicChunks: number,
  externals: ResourceKey[] = [],
  version = 3
): Uint8Array => {
  const head = new W().u32(version).i32(publicChunks).u32(0).i32(externals.length).i32(chunks.length)
  chunks.forEach((c, i) => head.itg({ type: c.type, group: 0, instance: BigInt(0x100 + i) }))
  externals.forEach((k) => head.itg(k))
  let pos = head.length + 8 * chunks.length
  const index = new W()
  const data = new W()
  for (const c of chunks) {
    while (pos % 4 !== 0) {
      pos++
      data.u8(0)
    }
    index.u32(pos).i32(c.data.length)
    data.bytes(c.data)
    pos += c.data.length
  }
  return new W().bytes(head.build()).bytes(index.build()).bytes(data.build()).build()
}

interface TestMesh {
  name: number
  material: number
  vertexFormat: number
  vertexBuffer: number
  indexBuffer: number
  primitiveType: number
  meshFlags: number
  streamOffset: number
  startIndex: number
  vertexCount: number
  primitiveCount: number
  bounds: number[]
}

const meshEntry = (m: TestMesh, version: number): Uint8Array => {
  const w = new W()
    .u32(m.name)
    .u32(m.material)
    .u32(m.vertexFormat)
    .u32(m.vertexBuffer)
    .u32(m.indexBuffer)
    .u32(m.primitiveType | (m.meshFlags << 8))
    .u32(m.streamOffset)
    .i32(0)
    .i32(m.startIndex)
    .i32(0)
    .i32(m.vertexCount)
    .i32(m.primitiveCount)
  m.bounds.forEach((b) => w.f32(b))
  w.u32(0).i32(0).u32(0).i32(0)
  if (version > 0x201) w.u32(0xabcdef01).f32(0).f32(1).f32(0).f32(0)
  if (version > 0x203) w.u32(7)
  return w.build()
}

const mlodChunk = (meshes: Uint8Array[], version = 0x202): Uint8Array => {
  const w = new W().ascii('MLOD').u32(version).i32(meshes.length)
  meshes.forEach((e) => w.u32(e.length).bytes(e))
  return w.build()
}

const vrtfChunk = (stride: number, elements: [number, number, number, number][]): Uint8Array => {
  const w = new W().ascii('VRTF').u32(2).i32(stride).i32(elements.length).u32(0)
  elements.forEach((e) => w.bytes(e))
  return w.build()
}

const vbufChunk = (payload: Uint8Array): Uint8Array => new W().ascii('VBUF').u32(0x101).u32(0).u32(0).bytes(payload).build()

const ibufChunk = (flags: number, words: number[], wide = false): Uint8Array => {
  const w = new W().ascii('IBUF').u32(3).u32(flags).u32(0)
  words.forEach((v) => (wide ? w.u32(v) : w.u16(v)))
  return w.build()
}

type TestParam = { hash: number; type: number; words: (w: W) => void; count: number }

const paramBlock = (tag: 'MTRL' | 'MTNF', params: TestParam[]): Uint8Array => {
  const values = new W()
  const offsets: number[] = []
  const valueStart = 16 + 16 * params.length
  for (const p of params) {
    offsets.push(valueStart + values.length)
    p.words(values)
  }
  const w = new W().ascii(tag).u32(0x11)
  if (tag === 'MTRL') w.u16(0x22).u16(0x33)
  else w.u32(values.length)
  w.u32(params.length)
  params.forEach((p, i) => w.u32(p.hash).u32(p.type).u32(p.count).u32(offsets[i] ?? 0))
  return w.bytes(values.build()).build()
}

const matdChunk = (block: Uint8Array, version = 0x103): Uint8Array => {
  const w = new W().ascii('MATD').u32(version).u32(0x1234).u32(0xb9105a6d).u32(block.length)
  if (version >= 0x103) w.i32(0).i32(1)
  return w.bytes(block).build()
}

const DIFFUSE_KEY: ResourceKey = { type: 0x00b2d882, group: 0, instance: 0x8000000000000abcn }
const NORMAL_KEY: ResourceKey = { type: 0x00b2d882, group: 0, instance: 0x8000000000000defn }

const diffuseParam: TestParam = { hash: 0x6cc0fd85, type: 4, count: 4, words: (w) => w.itg(DIFFUSE_KEY) }

// A triangle: Float3 position @0, Float3 normal @12, Float2 UV @24, stride 32.
const TRI_POS = [0, 0, 0, 1, 0, 0, 0, 1, 0]
const TRI_UV = [0, 0, 1, 0, 0, 1]
const triPayload = (): Uint8Array => {
  const w = new W()
  for (let v = 0; v < 3; v++) {
    for (let k = 0; k < 3; k++) w.f32(TRI_POS[v * 3 + k] ?? 0)
    w.f32(0).f32(0).f32(1)
    w.f32(TRI_UV[v * 2] ?? 0).f32(TRI_UV[v * 2 + 1] ?? 0)
  }
  return w.build()
}
const FLOAT_VRTF: [number, number, number, number][] = [
  [0, 0, 2, 0],
  [1, 0, 2, 12],
  [2, 0, 1, 24]
]

const triMesh = (over: Partial<TestMesh> = {}): TestMesh => ({
  name: 0xc0ffee,
  material: 0x10000004,
  vertexFormat: 0x10000001,
  vertexBuffer: 0x10000002,
  indexBuffer: 0x10000003,
  primitiveType: 3,
  meshFlags: 0x40,
  streamOffset: 0,
  startIndex: 0,
  vertexCount: 3,
  primitiveCount: 1,
  bounds: [0, 0, 0, 1, 1, 0],
  ...over
})

const triMlodResource = (mesh: TestMesh = triMesh(), extra: { type: number; data: Uint8Array }[] = []): Uint8Array =>
  buildRcol(
    [
      { type: 0x01d10f34, data: mlodChunk([meshEntry(mesh, 0x202)]) },
      { type: 0x01d0e723, data: vrtfChunk(32, FLOAT_VRTF) },
      { type: 0x01d0e6fb, data: vbufChunk(triPayload()) },
      // Delta indices 0, 1, 2 stored as 0, +1, +1.
      { type: 0x01d0e70f, data: ibufChunk(0x1, [0, 1, 1]) },
      { type: 0x01d0e75d, data: matdChunk(paramBlock('MTRL', [diffuseParam])) },
      ...extra
    ],
    1
  )

// ---------------------------------------------------------------------------------------------------------------
// DST helpers: the shuffle as the spec's plane tables describe it
// ---------------------------------------------------------------------------------------------------------------

const shuffle1 = (blocks: Uint8Array): Uint8Array => {
  const n = blocks.length / 8
  const out = new Uint8Array(blocks.length)
  for (let i = 0; i < n; i++) {
    out.set(blocks.subarray(8 * i, 8 * i + 4), 4 * i)
    out.set(blocks.subarray(8 * i + 4, 8 * i + 8), 4 * n + 4 * i)
  }
  return out
}

const shuffle5 = (blocks: Uint8Array): Uint8Array => {
  const n = blocks.length / 16
  const out = new Uint8Array(blocks.length)
  for (let i = 0; i < n; i++) {
    const b = blocks.subarray(16 * i, 16 * i + 16)
    out.set(b.subarray(0, 2), 2 * i)
    out.set(b.subarray(8, 12), 2 * n + 4 * i)
    out.set(b.subarray(2, 8), 6 * n + 6 * i)
    out.set(b.subarray(12, 16), 12 * n + 4 * i)
  }
  return out
}

const ddsHeader = (fourCC: string, width: number, height: number, mips: number): W => {
  const w = new W().ascii('DDS ').u32(124).u32(0xa1007).u32(height).u32(width).u32(0).u32(1).u32(mips)
  w.zeros(44).u32(32).u32(0x4).ascii(fourCC).zeros(20).u32(0x1000).zeros(16)
  return w
}

const bc1Solid = (c0: number): number[] => [c0 & 0xff, c0 >> 8, 0, 0, 0, 0, 0, 0]

// Index pattern 0,1,2,3 repeating across the 16 texels.
const BC1_INDICES_0123 = [0xe4, 0xe4, 0xe4, 0xe4]
// 3-bit indices 0..7 then 0..7: each 24-bit half is octal 76543210.
const BC3_ALPHA_INDICES_0TO7 = [0x88, 0xc6, 0xfa, 0x88, 0xc6, 0xfa]

const texel = (rgba: Uint8Array, s: number): number[] => Array.from(rgba.subarray(4 * s, 4 * s + 4))

// ---------------------------------------------------------------------------------------------------------------
// Tests
// ---------------------------------------------------------------------------------------------------------------

describe('OBJD key list (§3.3)', () => {
  it('decodes the hand-built example with the instance high half first', () => {
    const bytes = fromHex('04 00 00 00 | 44 33 22 11 | 88 77 66 55 | 33 12 66 01 | 00 00 00 00')
    expect(decodeObjdKeyList(bytes)).toEqual({
      dwordCount: 4,
      keys: [{ type: 0x01661233, group: 0, instance: 0x1122334455667788n }]
    })
  })

  it('rejects a dword count that is not 4 per key, and a truncated list', () => {
    expect(() => decodeObjdKeyList(fromHex('03 00 00 00'))).toThrow(PackageDecodeError)
    expect(() => decodeObjdKeyList(fromHex('08 00 00 00 44 33 22 11'))).toThrow(/needs 32 bytes/)
  })
})

describe('OBJD (§3)', () => {
  const buildObjd = (): Uint8Array => {
    const values = new W()
    const table: [number, number][] = []
    const at = (id: number, write: (w: W) => void): void => {
      table.push([id, 6 + values.length])
      write(values)
    }
    at(0xe7f07786, (w) => w.u32(4).ascii('cube'))
    at(0x790fa4bc, (w) => w.u32(3).ascii('lmp'))
    at(0xb994039b, (w) => w.u32(0x55667788).u32(0x11223344))
    at(0x8d20acc6, (w) => w.i32(4).u32(0x11223344).u32(0x55667788).u32(0x01661233).u32(0))
    at(0x6c737ad8, (w) => w.i32(0))
    at(0x12345678, (w) => w.bytes([0xaa, 0xbb, 0xcc]))
    at(0xe6e421fb, (w) => w.i32(2).u32(7).u32(9))
    at(0xecd5a95f, (w) => w.u32(2).ascii('mv'))
    at(0xac8e1bc0, (w) => w.u8(5))
    at(0xe4f4faa4, (w) => w.u32(25))
    at(0x7236beea, (w) => w.f32(1.5))
    at(0x44fc7512, (w) => w.f32(-0.25))
    at(0x4233f8a0, (w) => w.u32(0x77))
    at(0xec3712e6, (w) => w.u8(1))
    at(0x2172aebe, (w) => w.i32(2).u16(3).u16(4))
    at(0x2143974c, (w) => w.i32(1).u32(0x10002))
    at(0xdcd08394, (w) => w.u32(2).f32(0.5).f32(2))
    at(0x52f7f4bc, (w) => w.u64(0xdeadbeefn))
    at(0xaee67a1c, (w) => w.u8(0))
    at(0xcaded888, (w) => w.i32(0))
    at(0xe206ae4f, (w) => w.i32(4).u32(0).u32(0x99).u32(0x8eaf13de).u32(0))
    at(0x8a85aff3, (w) => w.i32(8).u32(0).u32(1).u32(0xd3044521).u32(0).u32(0).u32(2).u32(0xd3044521).u32(3))
    at(0xf3936a90, (w) => w.u32(2).u8(9).u8(8))
    const tablePosition = 6 + values.length
    const w = new W().u16(2).u32(tablePosition).bytes(values.build())
    // Table order is free; write it reversed.
    w.u16(table.length)
    for (const [id, off] of [...table].reverse()) w.u32(id).u32(off)
    return w.build()
  }

  it('decodes every known property and keeps an unknown one with its bytes', () => {
    const objd = decodeObjd(buildObjd())
    expect(objd.version).toBe(2)
    expect(objd.properties).toHaveLength(23)
    expect(objd.properties[0]?.id).toBe(0xf3936a90)
    const b = objd.byName
    expect(b.Name).toEqual({ kind: 'string', text: 'cube' })
    expect(b.Tuning).toEqual({ kind: 'string', text: 'lmp' })
    expect(b.TuningID).toMatchObject({ kind: 'u64', value: 0x1122334455667788n, swapped: 0x5566778811223344n })
    expect(b.Model).toEqual({
      kind: 'keys',
      dwordCount: 4,
      keys: [{ type: 0x01661233, group: 0, instance: 0x1122334455667788n }]
    })
    expect(b.Footprint).toEqual({ kind: 'keys', dwordCount: 0, keys: [] })
    expect(b.Icon).toEqual({ kind: 'keys', dwordCount: 0, keys: [] })
    expect(b.Rig).toEqual({ kind: 'keys', dwordCount: 4, keys: [{ type: 0x8eaf13de, group: 0, instance: 0x99n }] })
    expect(b.Slot).toEqual({
      kind: 'keys',
      dwordCount: 8,
      keys: [
        { type: 0xd3044521, group: 0, instance: 1n },
        { type: 0xd3044521, group: 3, instance: 2n }
      ]
    })
    expect(b.Components).toEqual({ kind: 'list', values: [7, 9] })
    expect(b.MaterialVariant).toEqual({ kind: 'string', text: 'mv' })
    expect(b.Unknown1).toEqual({ kind: 'number', value: 5 })
    expect(b.SimoleonPrice).toEqual({ kind: 'number', value: 25 })
    expect(b.PositiveEnvironmentScore).toEqual({ kind: 'number', value: 1.5 })
    expect(b.NegativeEnvironmentScore).toEqual({ kind: 'number', value: -0.25 })
    expect(b.ThumbnailGeometryState).toEqual({ kind: 'number', value: 0x77 })
    expect(b.Unknown2).toEqual({ kind: 'number', value: 1 })
    expect(b.EnvironmentScoreEmotionTags).toEqual({ kind: 'list', values: [3, 4] })
    expect(b.EnvironmentScoreEmotionTags_32).toEqual({ kind: 'list', values: [0x10002] })
    expect(b.EnvironmentScores).toEqual({ kind: 'list', values: [0.5, 2] })
    expect(b.Unknown3).toMatchObject({ kind: 'u64', value: 0xdeadbeefn })
    expect(b.IsBaby).toEqual({ kind: 'number', value: 0 })
    expect(b.Unknown4).toEqual({ kind: 'list', values: [9, 8] })
    expect(objd.unknownPropertyIds).toEqual([0x12345678])
    const unknown = objd.properties.find((p) => p.id === 0x12345678)
    expect(unknown?.name).toBeNull()
    expect(unknown?.value).toEqual({ kind: 'unknown', bytes: Uint8Array.from([0xaa, 0xbb, 0xcc]) })
    expect(unknown?.byteLength).toBe(3)
    expect(objd.properties.find((p) => p.name === 'Name')?.byteLength).toBe(8)
  })

  it('fails on a table past the end or a value that runs off the end', () => {
    expect(() => decodeObjd(new W().u16(2).u32(99).build())).toThrow(PackageDecodeError)
    const bad = new W().u16(2).u32(6).u16(1).u32(0xe7f07786).u32(6).build()
    // The Name value would start at 6 (the table itself) and read a huge length.
    expect(() => decodeObjd(bad)).toThrow(PackageDecodeError)
  })
})

describe('STBL v5', () => {
  const stbl = (count: number, entries: [number, number, string][], version = 5): Uint8Array => {
    const enc = new TextEncoder()
    const w = new W().ascii('STBL').u16(version).u8(0).u64(BigInt(count)).u16(0)
    const strings = entries.map(([, , t]) => enc.encode(t))
    w.u32(strings.reduce((n, s) => n + s.length + 1, 0))
    entries.forEach(([key, flags], i) => {
      const s = strings[i] ?? new Uint8Array()
      w.u32(key).u8(flags).u16(s.length).bytes(s)
    })
    return w.build()
  }

  it('decodes keys, flags and UTF-8 text', () => {
    const out = decodeStbl(stbl(2, [[0x1234abcd, 0, 'Cube'], [0x0badf00d, 1, 'Café ✓']]))
    expect(out.version).toBe(5)
    expect(out.stringLength).toBe(4 + 1 + 9 + 1)
    expect(out.entries).toEqual([
      { key: 0x1234abcd, flags: 0, text: 'Cube' },
      { key: 0x0badf00d, flags: 1, text: 'Café ✓' }
    ])
  })

  it('rejects the wrong magic, the wrong version, a truncated entry and an inflated count', () => {
    const good = stbl(1, [[1, 0, 'abc']])
    const badMagic = good.slice()
    badMagic[0] = 0x58
    expect(() => decodeStbl(badMagic)).toThrow(/STBL/)
    expect(() => decodeStbl(stbl(1, [[1, 0, 'abc']], 4))).toThrow(/version 4/)
    expect(() => decodeStbl(good.subarray(0, good.length - 1))).toThrow(PackageDecodeError)
    expect(() => decodeStbl(stbl(5, [[1, 0, 'abc']]))).toThrow(PackageDecodeError)
  })
})

describe('DBPF container', () => {
  const plain = Uint8Array.from([1, 2, 3, 4, 5])
  const big = new Uint8Array(300).fill(7)

  it('decodes uncompressed and zlib entries with 64-bit instances', () => {
    const pkg = buildDbpf([
      { type: 0x220557da, group: 0x80000000, instance: 0x0011223344556677n, data: plain },
      { type: 0xdeadbeef, group: 2, instance: 0xfedcba9876543210n, data: big, zlib: true }
    ])
    const dbpf = decodeDbpf(pkg)
    expect(dbpf.majorVersion).toBe(2)
    expect(dbpf.minorVersion).toBe(1)
    expect(dbpf.entries).toHaveLength(2)
    const [a, b] = dbpf.entries
    expect(a).toMatchObject({ type: 0x220557da, group: 0x80000000, instance: 0x0011223344556677n, compression: 0 })
    expect(a?.storedSize).toBe(5)
    expect(a?.storedSizeFlag).toBe(true)
    expect(a?.data).toEqual(plain)
    expect(b).toMatchObject({ type: 0xdeadbeef, instance: 0xfedcba9876543210n, compression: 0x5a42, rawSize: 300 })
    expect(b?.storedSize).toBeLessThan(300)
    expect(b?.data).toEqual(big)
  })

  it('rejects bad magic, a wrong version, unknown compression, size mismatches and out-of-bounds slices', () => {
    const one = (r: Partial<TestResource>): Uint8Array =>
      buildDbpf([{ type: 1, group: 0, instance: 1n, data: plain, ...r }])
    const badMagic = one({})
    badMagic[0] = 0x58
    expect(() => decodeDbpf(badMagic)).toThrow(/magic/)
    const badVersion = one({})
    badVersion[4] = 3
    expect(() => decodeDbpf(badVersion)).toThrow(/version/)
    expect(() => decodeDbpf(one({ compression: 0xffff }))).toThrow(/unknown compression/)
    expect(() => decodeDbpf(one({ rawSizeOverride: 9 }))).toThrow(/stored 5 != raw 9/)
    expect(() => decodeDbpf(one({ zlib: true, rawSizeOverride: 9 }))).toThrow(/inflated to 5/)
    expect(() => decodeDbpf(one({ zlib: true, compression: 0x5a42, data: plain }).fill(0, 96, 100))).toThrow(/zlib/)
    expect(() => decodeDbpf(new Uint8Array(40))).toThrow(/truncated/)
    // Point the entry's data offset past the end.
    const oob = one({})
    const view = new DataView(oob.buffer)
    const indexOffset = Number(view.getBigUint64(64, true))
    view.setUint32(indexOffset + 4 + 16, 10_000, true)
    expect(() => decodeDbpf(oob)).toThrow(/outside/)
    // Index past the end.
    const idxOob = one({})
    new DataView(idxOob.buffer).setBigUint64(64, 10_000n, true)
    expect(() => decodeDbpf(idxOob)).toThrow(/index/)
  })
})

describe('COBJ (§4)', () => {
  const common = (w: W, cbv: number, opts: { unused2?: number } = {}): void => {
    w.u32(cbv).u32(0xaaaa0001).u32(0xaaaa0002).u32(150).u64(0x99n).u32(0x10)
    w.u8(1).itg({ type: 0x319e4f1d, group: 0, instance: 0x42n })
    if (cbv >= 10) w.i16(-1).u8(1).bytes([1, 2, 3, 4, 5, 6, 7, 8, 9])
    else {
      w.u8(opts.unused2 ?? 0)
      if ((opts.unused2 ?? 0) > 0) w.u8(0x33)
    }
    if (cbv >= 11) w.i32(2).u32(0x10001).u32(0x10002)
    else w.u32(2).u16(0x101).u16(0x102)
    w.i32(1).u16(0x55).i32(-3)
    w.u32(0).u32(0).u16(4).u64(0x77n)
  }

  const top = (w: W, version: number, apv: number, trailing = 0): Uint8Array => {
    w.u32(1).u32(11).u32(12).u32(13).u32(apv).u32(5)
    if (apv > 1) w.u32(0x66)
    if (apv === 3) w.u64(0x1234n).u8(1)
    if (apv === 4) w.u8(9)
    w.u32(0).u32(0).u32(0).u32(0x1).u32(0x2).u64(0x3n).u8(4).u64(0xcafen).u8(6)
    w.u8(2).u32(0xffff0000).u32(0xff00ff00)
    w.u32(0).u8(1).u8(0)
    if (version >= 0x19) w.itg({ type: 0xc0db5ae7, group: 0, instance: 0xbeefn })
    w.zeros(trailing)
    return w.build()
  }

  it('reads version 0x19 with commonBlockVersion 11 and aural version 3', () => {
    const w = new W().u32(0x19)
    common(w, 11)
    const c = decodeCobj(top(w, 0x19, 3))
    expect(c.version).toBe(0x19)
    expect(c.common).toMatchObject({
      commonBlockVersion: 11,
      nameHash: 0xaaaa0001,
      descriptionHash: 0xaaaa0002,
      price: 150,
      thumbnailHash: 0x99n,
      devCategoryFlags: 0x10,
      productStyles: [{ type: 0x319e4f1d, group: 0, instance: 0x42n }],
      packId: -1,
      packFlags: 1,
      unused2: null,
      tags: [0x10001, 0x10002],
      tagWidth: 32,
      sellingPoints: [{ commodity: 0x55, amount: -3 }],
      swatchColorsSortPriority: 4,
      variantThumbImageHash: 0x77n
    })
    expect(c.common.reserved).toEqual(Uint8Array.from([1, 2, 3, 4, 5, 6, 7, 8, 9]))
    expect(c).toMatchObject({
      auralMaterials: [11, 12, 13],
      auralPropertiesVersion: 3,
      auralQuality: 5,
      auralAmbientObject: 0x66,
      ambienceFileInstanceId: 0x1234n,
      isOverrideAmbience: 1,
      unknown01: null,
      placementFlagsHigh: 1,
      placementFlagsLow: 2,
      slotTypeSet: 3n,
      slotDecoSize: 4,
      catalogGroup: 0xcafen,
      stateUsage: 6,
      colors: [0xffff0000, 0xff00ff00],
      isStackable: 1,
      fallbackObjectKey: { type: 0xc0db5ae7, group: 0, instance: 0xbeefn }
    })
    expect(c.bytesConsumed).toBe(c.totalBytes)
    expect(c.trailingBytes).toBe(0)
  })

  it('reads commonBlockVersion 9 (unused2/unused3, 16-bit tags), aural version 4 and no fallback key', () => {
    const w = new W().u32(0x18)
    common(w, 9, { unused2: 2 })
    const c = decodeCobj(top(w, 0x18, 4, 3))
    expect(c.common).toMatchObject({ packId: null, reserved: null, unused2: 2, unused3: 0x33, tags: [0x101, 0x102], tagWidth: 16 })
    expect(c).toMatchObject({ auralAmbientObject: 0x66, ambienceFileInstanceId: null, unknown01: 9, fallbackObjectKey: null })
    expect(c.trailingBytes).toBe(3)
    expect(c.bytesConsumed).toBe(c.totalBytes - 3)
  })

  it('reads commonBlockVersion 10 (pack fields, 16-bit tags) and aural version 1 (no ambient object)', () => {
    const w = new W().u32(0x19)
    common(w, 10)
    const c = decodeCobj(top(w, 0x19, 1))
    expect(c.common).toMatchObject({ packId: -1, tags: [0x101, 0x102], tagWidth: 16 })
    expect(c.auralAmbientObject).toBeNull()
    expect(c.trailingBytes).toBe(0)
  })

  it('reads commonBlockVersion 9 with unused2 0 (no unused3)', () => {
    const w = new W().u32(0x19)
    common(w, 9, { unused2: 0 })
    const c = decodeCobj(top(w, 0x19, 2))
    expect(c.common).toMatchObject({ unused2: 0, unused3: null })
    expect(c.trailingBytes).toBe(0)
  })

  // The live ClientDeltaBuild0 layout (docs/research/v070-spikes.md §1.3 item 2), built by hand from the lamp row of
  // §1.4 B: COBJ 0x1A, common block 11, aural properties 5. Numbers only, no game bytes.
  const liveLampCobj = (): Uint8Array => {
    const w = new W().u32(0x1a)
    w.u32(11).u32(0xaaaa0001).u32(0xaaaa0002).u32(175).u64(0n).u32(0xa0)
    w.u8(1).itg({ type: 0x9f5cff10, group: 0, instance: 0x9609n })
    w.i16(0).u8(0).zeros(9)
    const tags = [0x665, 0x4ed, 0x1e801, 0xcb, 0x5f, 0xc82, 0xc48, 0xc3d, 0xc65, 0x789, 0x81c, 0x3060, 0x304a, 0xc3e, 0xc00f, 0x85b]
    w.i32(tags.length)
    for (const tag of tags) w.u32(tag)
    w.i32(2).u16(2398).i32(10).u16(3166).i32(0)
    w.u32(0).u32(0).u16(65535).u64(0n)
    w.u32(1).u32(0x9375c65e).u32(0x9375c65e).u32(0x811c9dc5)
    w.u32(5).u32(0x811c9dc5).u32(0x811c9dc5).zeros(2)
    w.u32(0).u32(0x20).u32(0)
    w.u32(0).u32(0x1000).u64(0xe0e05e611f225c2bn).u8(2).u64(0xcafen).u8(0)
    w.u8(1).u32(0xffeec040)
    w.u32(1).u8(1).u8(1)
    w.itg({ type: 0, group: 0, instance: 0n })
    w.zeros(16)
    return w.build()
  }

  it('reads the live ClientDeltaBuild0 layout: version 0x1A, common block 11, aural properties 5', () => {
    const c = decodeCobj(liveLampCobj())
    expect(c.trailingBytes).toBe(0)
    expect(c.bytesConsumed).toBe(c.totalBytes)
    expect(c).toMatchObject({
      version: 0x1a,
      auralPropertiesVersion: 5,
      auralQuality: 0x811c9dc5,
      auralAmbientObject: 0x811c9dc5,
      auralV5Extra: 0,
      unused: [0, 0x20, 0],
      placementFlagsLow: 0x1000,
      slotTypeSet: 0xe0e05e611f225c2bn,
      slotDecoSize: 2,
      catalogGroup: 0xcafen,
      colors: [0xffeec040],
      fenceHeight: 1,
      isStackable: 1,
      canItemDepreciate: 1,
      fallbackObjectKey: { type: 0, group: 0, instance: 0n }
    })
    expect(c.v1aTrailer).toEqual(new Uint8Array(16))
    expect(c.common.sellingPoints).toEqual([
      { commodity: 2398, amount: 10 },
      { commodity: 3166, amount: 0 }
    ])
    expect(c.common.tags).toHaveLength(16)
  })

  it('reads no aural-5 or 0x1A extras on the older layouts', () => {
    const w = new W().u32(0x19)
    common(w, 11)
    const c = decodeCobj(top(w, 0x19, 3))
    expect(c.auralV5Extra).toBeNull()
    expect(c.v1aTrailer).toBeNull()
  })

  it('fails on truncation and negative counts', () => {
    const w = new W().u32(0x19)
    common(w, 11)
    const full = top(w, 0x19, 3)
    expect(() => decodeCobj(full.subarray(0, full.length - 1))).toThrow(PackageDecodeError)
    const neg = new W().u32(0x19).u32(11).u32(0).u32(0).u32(0).u64(0n).u32(0).u8(0).i16(0).u8(0).zeros(9).i32(-1).build()
    expect(() => decodeCobj(neg)).toThrow(/negative/)
  })
})

const MLOD_KEY_FOR_REFS: ResourceKey = { type: 0x01d10f34, group: 0, instance: 9n }

describe('chunk references (§5.2)', () => {
  it('resolves the hand check: [0] MLOD, [1] VRTF, [2] VBUF, [3] IBUF, [4] MATD', () => {
    const expected: [number, number][] = [
      [0x10000001, 1],
      [0x10000002, 2],
      [0x10000003, 3],
      [0x10000004, 4]
    ]
    for (const [raw, index] of expected) {
      const ref = resolveChunkRef(raw, 0, 1)
      expect(ref).toMatchObject({ kind: 'private', nibble: 1, n: index, s4piIndex: index, relativeIndex: index })
    }
    const rcol = decodeRcol(triMlodResource())
    expect(rcol.chunks.map((c) => c.tag)).toEqual(['MLOD', 'VRTF', 'VBUF', 'IBUF', 'MATD'])
    expect(findRefChunk(rcol, 0x10000004, 0, ['MATD'])).toMatchObject({ rule: 'both', chunk: { index: 4 } })
    expect(findRefChunk(rcol, 0x10000001, 0, ['VRTF'])?.chunk.tag).toBe('VRTF')
    expect(findRefChunk(rcol, 0x10000001, 0, ['IBUF'])).toBeNull()
  })

  it('decodes each kind and shows where the two readings split', () => {
    expect(resolveChunkRef(0, 0, 1).kind).toBe('none')
    expect(resolveChunkRef(0x00000003, 0, 1)).toMatchObject({ kind: 'public', s4piIndex: 2, relativeIndex: null })
    expect(resolveChunkRef(0x20000002, 0, 1)).toMatchObject({ kind: 'external', s4piIndex: null, externalKeyIndex: null })
    expect(resolveChunkRef(0x30000002, 0, 1)).toMatchObject({ kind: 'delayed', externalKeyIndex: 1 })
    expect(resolveChunkRef(0x40000001, 0, 1).kind).toBe('unknown')
    // Holder at chunk 2 with publicChunks 1: s4pi says chunk 1, the relative rule says chunk 3.
    expect(resolveChunkRef(0x10000001, 2, 1)).toMatchObject({ s4piIndex: 1, relativeIndex: 3 })
    // publicChunks 0: s4pi N-1, relative holder+N.
    expect(resolveChunkRef(0x10000002, 0, 0)).toMatchObject({ s4piIndex: 1, relativeIndex: 2 })
  })

  it('reports which rule landed when they disagree', () => {
    // Chunks: [0] VRTF, [1] MLOD, [2] IBUF. Ref 0x10000001 from holder 1 with publicChunks 0:
    // s4pi gives chunk 0 (VRTF), relative gives chunk 2 (IBUF).
    const rcol = decodeRcol(
      buildRcol(
        [
          { type: 0x01d0e723, data: vrtfChunk(12, [[0, 0, 2, 0]]) },
          { type: 0x01d10f34, data: mlodChunk([]) },
          { type: 0x01d0e70f, data: ibufChunk(0, []) }
        ],
        0
      )
    )
    expect(findRefChunk(rcol, 0x10000001, 1, ['VRTF'])).toMatchObject({ rule: 's4pi', chunk: { index: 0 } })
    expect(findRefChunk(rcol, 0x10000001, 1, ['IBUF'])).toMatchObject({ rule: 'relative', chunk: { index: 2 } })
  })

  it('flags a ref whose two readings land on different chunks with the same tag', () => {
    // [0] MODL, [1] MLOD, [2] MLOD, publicChunks 0: ref 0x10000002 from holder 0 gives s4pi chunk 1, relative chunk 2.
    const modl = new W().ascii('MODL').u32(0x300).i32(1).zeros(24).zeros(20).u32(0x10000002).u32(0).u32(0).f32(0).f32(1)
    const rcolBytes = buildRcol(
      [
        { type: 0x01661233, data: modl.build() },
        { type: 0x01d10f34, data: mlodChunk([]) },
        { type: 0x01d10f34, data: mlodChunk([]) }
      ],
      0
    )
    const rcol = decodeRcol(rcolBytes)
    expect(findRefChunk(rcol, 0x10000002, 0, ['MLOD'])).toMatchObject({ rule: 'ambiguous', chunk: { index: 1 }, alternateIndex: 2 })
    const out = decodePackage(buildDbpf([{ type: 0x01661233, group: 0, instance: 1n, data: rcolBytes }]))
    const d = out.resources[0]?.decoded
    if (d?.kind !== 'MODL') throw new Error('expected MODL')
    expect(d.value.lods[0]?.target).toMatchObject({ kind: 'internal', rule: 'ambiguous', chunkIndex: 1, alternateChunkIndex: 2 })
    // The same split inside an MLOD's mesh refs (holder 1, N = 1: s4pi chunk 0, relative chunk 2) becomes a mesh problem.
    const mlodBytes = buildRcol(
      [
        { type: 0x01d0e723, data: vrtfChunk(32, FLOAT_VRTF) },
        { type: 0x01d10f34, data: mlodChunk([meshEntry(triMesh({ vertexFormat: 0x10000001, vertexBuffer: 0, indexBuffer: 0, material: 0 }), 0x202)]) },
        { type: 0x01d0e723, data: vrtfChunk(32, FLOAT_VRTF) },
        { type: 0x01d0e723, data: vrtfChunk(32, FLOAT_VRTF) }
      ],
      0
    )
    const mesh = decodePackage(buildDbpf([{ ...MLOD_KEY_FOR_REFS, data: mlodBytes }])).resources[0]?.decoded
    if (mesh?.kind !== 'MLOD') throw new Error('expected MLOD')
    expect(mesh.value.lod.meshes[0]?.refRules.vertexFormat).toBe('ambiguous')
    expect(mesh.value.lod.meshes[0]?.problems).toEqual([
      'vertexFormat ref 0x10000001 is ambiguous: s4pi reading gives chunk 0, relative gives chunk 2 (using 0)'
    ])
  })
})

describe('RCOL container (§5.1)', () => {
  it('reads internal keys, external keys, the chunk index, 4-byte-aligned chunks and their tags', () => {
    const ext: ResourceKey = { type: 0x01d10f34, group: 1, instance: 0x77n }
    const bytes = buildRcol(
      [
        { type: 0x01d0e723, data: Uint8Array.from([0x56, 0x52, 0x54, 0x46, 9]) },
        { type: 0x01d0e6fb, data: Uint8Array.from([0x56, 0x42, 0x55, 0x46]) },
        { type: 0x1, data: Uint8Array.from([1, 2]) }
      ],
      1,
      [ext],
      7
    )
    const rcol = decodeRcol(bytes)
    expect(rcol).toMatchObject({ version: 7, publicChunks: 1, unused: 0, externalKeys: [ext], singleChunkMatchesS4pi: null })
    expect(rcol.chunks.map((c) => c.tag)).toEqual(['VRTF', 'VBUF', ''])
    expect(rcol.chunks.map((c) => c.key)).toEqual([
      { type: 0x01d0e723, group: 0, instance: 0x100n },
      { type: 0x01d0e6fb, group: 0, instance: 0x101n },
      { type: 0x1, group: 0, instance: 0x102n }
    ])
    // Header 20 + 3 keys + 1 external + 3 index entries = 108; chunk 1 is padded from 113 to 116.
    expect(rcol.chunks.map((c) => c.position)).toEqual([108, 116, 120])
    expect(rcol.chunks[0]?.data).toEqual(Uint8Array.from([0x56, 0x52, 0x54, 0x46, 9]))
  })

  it('checks the s4pi single-chunk position', () => {
    const one = decodeRcol(buildRcol([{ type: 0x01d10f34, data: mlodChunk([]) }], 1))
    expect(one.singleChunkMatchesS4pi).toBe(true)
    const oneExt = decodeRcol(buildRcol([{ type: 0x01d10f34, data: mlodChunk([]) }], 1, [{ type: 1, group: 2, instance: 3n }]))
    expect(oneExt.chunks[0]?.position).toBe(0x2c + 16)
    expect(oneExt.singleChunkMatchesS4pi).toBe(true)
  })

  it('rejects negative counts, truncated keys and chunks outside the resource', () => {
    expect(() => decodeRcol(new W().u32(3).i32(1).u32(0).i32(0).i32(-1).build())).toThrow(/negative/)
    expect(() => decodeRcol(new W().u32(3).i32(1).u32(0).i32(0).i32(2).zeros(10).build())).toThrow(PackageDecodeError)
    const bytes = buildRcol([{ type: 0x01d10f34, data: mlodChunk([]) }], 1)
    new DataView(bytes.buffer).setInt32(20 + 16 + 4, 9999, true)
    expect(() => decodeRcol(bytes)).toThrow(/outside/)
  })
})

describe('MODL chunk (§5.3)', () => {
  const modl = (version: number): Uint8Array => {
    const w = new W().ascii('MODL').u32(version).i32(2)
    ;[-1, -2, -3, 1, 2, 3].forEach((v) => w.f32(v))
    if (version >= 0x300) w.bytes(Array.from({ length: 20 }, (_, i) => i + 1))
    w.u32(0x10000001).u32(0).u32(0).f32(0).f32(10)
    w.u32(0x30000001).u32(0x2).u32(0x10001).f32(10).f32(100)
    return w.build()
  }

  it('reads bounds, the 20 opaque bytes and the LOD entries', () => {
    const m = decodeModlChunk(modl(0x300))
    expect(m.version).toBe(0x300)
    expect(m.lodCount).toBe(2)
    expect(m.bounds).toEqual({ min: [-1, -2, -3], max: [1, 2, 3] })
    expect(m.opaque20).toEqual(Uint8Array.from(Array.from({ length: 20 }, (_, i) => i + 1)))
    expect(m.lods).toEqual([
      { mlodRef: 0x10000001, flags: 0, lodId: 0, minZ: 0, maxZ: 10 },
      { mlodRef: 0x30000001, flags: 2, lodId: 0x10001, minZ: 10, maxZ: 100 }
    ])
    expect(m.trailingBytes).toBe(0)
  })

  it('rejects the Sims 3 layout, a wrong tag and a truncated LOD list', () => {
    expect(() => decodeModlChunk(modl(0x200))).toThrow(/Sims 3/)
    const bad = modl(0x300)
    bad[0] = 0x58
    expect(() => decodeModlChunk(bad)).toThrow(/expected tag "MODL"/)
    const full = modl(0x300)
    expect(() => decodeModlChunk(full.subarray(0, full.length - 4))).toThrow(PackageDecodeError)
  })
})

describe('MLOD chunk (§5.4)', () => {
  it('reads a 0x202 entry (108 bytes) with parentName and mirrorPlane', () => {
    const entry = meshEntry(triMesh({ streamOffset: 64, startIndex: 6 }), 0x202)
    expect(entry.length).toBe(108)
    const m = decodeMlodChunk(mlodChunk([entry]))
    const mesh = m.meshes[0]
    expect(m.version).toBe(0x202)
    expect(mesh).toMatchObject({
      entrySize: 108,
      name: 0xc0ffee,
      material: 0x10000004,
      vertexFormat: 0x10000001,
      vertexBuffer: 0x10000002,
      indexBuffer: 0x10000003,
      primitiveType: 3,
      meshFlags: 0x40,
      streamOffset: 64,
      startIndex: 6,
      vertexCount: 3,
      primitiveCount: 1
    })
    expect(mesh).toMatchObject({
      hasExtendedFields: true,
      bounds: { min: [0, 0, 0], max: [1, 1, 0] },
      skinController: 0,
      jointReferences: [],
      scaleOffset: 0,
      geometryStates: [],
      parentName: 0xabcdef01,
      mirrorPlane: [0, 1, 0, 0],
      unknown1: null
    })
    expect(mesh?.extraBytes.length).toBe(0)
  })

  it('reads a 0x204 entry (112 bytes) with joints and geometry states, and a 0x201 entry with neither extra', () => {
    const w = new W()
      .u32(1)
      .u32(0)
      .u32(0)
      .u32(0)
      .u32(0)
      .u32(3)
      .u32(0)
      .i32(0)
      .i32(0)
      .i32(0)
      .i32(4)
      .i32(2)
    ;[0, 0, 0, 1, 1, 1].forEach((v) => w.f32(v))
    w.u32(0x10000009).i32(2).u32(0xa).u32(0xb).u32(0)
    w.i32(1).u32(0x2ea8fb98).i32(3).i32(0).i32(4).i32(1)
    w.u32(0x55).f32(1).f32(0).f32(0).f32(2).u32(0x99)
    const m = decodeMlodChunk(mlodChunk([w.build()], 0x204))
    expect(m.meshes[0]).toMatchObject({
      skinController: 0x10000009,
      jointReferences: [0xa, 0xb],
      geometryStates: [{ name: 0x2ea8fb98, startIndex: 3, minVertexIndex: 0, vertexCount: 4, primitiveCount: 1 }],
      parentName: 0x55,
      mirrorPlane: [1, 0, 0, 2],
      unknown1: 0x99
    })
    expect(meshEntry(triMesh(), 0x204).length).toBe(112)
    const old = decodeMlodChunk(mlodChunk([meshEntry(triMesh(), 0x201)], 0x201))
    expect(old.meshes[0]).toMatchObject({ parentName: null, mirrorPlane: null, unknown1: null })
    expect(old.meshes[0]?.entrySize).toBe(88)
  })

  it('accepts a minimal 48-byte entry, keeps extra bytes, and rejects short entries', () => {
    const full = meshEntry(triMesh(), 0x202)
    const min = decodeMlodChunk(mlodChunk([full.subarray(0, 48)]))
    expect(min.meshes[0]).toMatchObject({ hasExtendedFields: false, bounds: null, skinController: null, jointReferences: [], parentName: null })
    expect(min.meshes[0]?.vertexCount).toBe(3)
    const padded = decodeMlodChunk(mlodChunk([new W().bytes(full).u32(0xfeed).build()]))
    expect(padded.meshes[0]?.extraBytes).toEqual(Uint8Array.from([0xed, 0xfe, 0, 0]))
    expect(() => decodeMlodChunk(new W().bytes(mlodChunk([full.subarray(0, 40)])).zeros(16).build())).toThrow(/under 48/)
    expect(() => decodeMlodChunk(new W().ascii('MLOD').u32(0x202).i32(3).build())).toThrow(PackageDecodeError)
  })
})

describe('VRTF, VBUF (§5.5, §5.6)', () => {
  it('measures element widths from offset gaps, in any element order', () => {
    const v = decodeVrtfChunk(
      vrtfChunk(20, [
        [2, 0, 6, 16],
        [0, 0, 7, 0],
        [1, 0, 5, 8],
        [5, 0, 5, 12]
      ])
    )
    expect(v).toMatchObject({ version: 2, stride: 20, elementCount: 4, extendedFormat: 0 })
    expect(v.elements.map((e) => [e.usage, e.offset, e.measuredWidth, e.formatWidth])).toEqual([
      [2, 16, 4, 4],
      [0, 0, 8, 8],
      [1, 8, 4, 4],
      [5, 12, 4, 4]
    ])
    expect(() => decodeVrtfChunk(vrtfChunk(4, [[0, 0, 2, 8]]))).toThrow(/past/)
  })

  it('decodes Float3 positions, Float3 normals and Float2 UVs at a stream offset', () => {
    const payload = new W().zeros(32).bytes(triPayload()).build()
    const vbuf = decodeVbufChunk(vbufChunk(payload))
    expect(vbuf).toMatchObject({ version: 0x101, flags: 0, swizzleInfo: 0 })
    const out = decodeVbufVertices(vbuf, decodeVrtfChunk(vrtfChunk(32, FLOAT_VRTF)), 32, 3)
    expect(Array.from(out.positions)).toEqual(TRI_POS)
    expect(Array.from(out.normals ?? [])).toEqual([0, 0, 1, 0, 0, 1, 0, 0, 1])
    expect(Array.from(out.uvs ?? [])).toEqual(TRI_UV)
    expect(out).toMatchObject({ positionEncoding: 'float3', normalEncoding: 'float3', uvEncoding: 'float2', normalsReversed: null })
  })

  it('decodes Short4 positions, 4-byte normals (both readings) and Short2 UVs', () => {
    const payload = new W()
      .i16(32767)
      .i16(-32767)
      .i16(0)
      .i16(0)
      .bytes([255, 0, 127, 255])
      .i16(32767)
      .i16(-32767)
      .i16(100)
      .i16(50)
      .i16(-200)
      .i16(200)
      .bytes([0, 255, 0, 0])
      .i16(0)
      .i16(16384)
      .build()
    const vrtf = decodeVrtfChunk(
      vrtfChunk(16, [
        [0, 0, 7, 0],
        [1, 0, 5, 8],
        [2, 0, 6, 12]
      ])
    )
    const out = decodeVbufVertices(decodeVbufChunk(vbufChunk(payload)), vrtf, 0, 2)
    expect(out).toMatchObject({ positionEncoding: 'short4', normalEncoding: 'ubyte4', uvEncoding: 'short2' })
    expect(Array.from(out.positions)).toEqual([1, -1, 0, 0.5, 0.25, -1])
    expect(Array.from(out.positionShorts ?? [])).toEqual([32767, -32767, 0, 0, 100, 50, -200, 200])
    const n = Array.from(out.normals ?? [])
    expect(n[0]).toBeCloseTo(1)
    expect(n[1]).toBeCloseTo(-1)
    expect(n[2]).toBeCloseTo(127 / 255 * 2 - 1)
    // Reversed reading: x = byte2, y = byte1, z = byte0, (b + 1) / 128 - 1, 0 -> -1.
    expect(Array.from(out.normalsReversed ?? []).slice(0, 3)).toEqual([0, -1, 1])
    expect(Array.from(out.normalsReversed ?? []).slice(3)).toEqual([-1, 1, -1])
    expect(Array.from(out.normalBytes ?? [])).toEqual([255, 0, 127, 255, 0, 255, 0, 0])
    const uv = Array.from(out.uvs ?? [])
    expect(uv[0]).toBeCloseTo(1)
    expect(uv[1]).toBeCloseTo(-1)
    expect(uv[2]).toBe(0)
    expect(uv[3]).toBeCloseTo(16384 / 32767)
  })

  it('rejects an overrun, a missing position and an unsupported width', () => {
    const vrtf = decodeVrtfChunk(vrtfChunk(32, FLOAT_VRTF))
    const vbuf = decodeVbufChunk(vbufChunk(triPayload()))
    expect(() => decodeVbufVertices(vbuf, vrtf, 4, 3)).toThrow(/overrun/)
    expect(() => decodeVbufVertices(vbuf, decodeVrtfChunk(vrtfChunk(8, [[2, 0, 1, 0]])), 0, 1)).toThrow(/no position/)
    expect(() => decodeVbufVertices(vbuf, decodeVrtfChunk(vrtfChunk(16, [[0, 0, 3, 0]])), 0, 1)).toThrow(/width 16/)
    expect(() => decodeVbufChunk(Uint8Array.from([0x56, 0x42]))).toThrow(PackageDecodeError)
  })
})

describe('IBUF (§5.7)', () => {
  it('decodes delta indices as one signed chain wrapped to 16 bits', () => {
    // 0, 40000, 5: deltas 0, +40000 (stored as -25536), -39995 (stored truncated as 25541).
    const ib = decodeIbufChunk(ibufChunk(0x1, [0, 40000 & 0xffff, -39995 & 0xffff]))
    expect(ib).toMatchObject({ version: 3, flags: 1, differenced: true, is32Bit: false, displayListUsage: 0 })
    expect(Array.from(ib.indices)).toEqual([0, 40000, 5])
    expect(Array.from(decodeIbufChunk(ibufChunk(0x1, [2, 1, 0xffff, 3])).indices)).toEqual([2, 3, 2, 5])
  })

  it('decodes raw 16-bit and 32-bit indices', () => {
    expect(Array.from(decodeIbufChunk(ibufChunk(0, [5, 0xffff, 1])).indices)).toEqual([5, 65535, 1])
    expect(Array.from(decodeIbufChunk(ibufChunk(0x2, [70000, 3], true)).indices)).toEqual([70000, 3])
    expect(Array.from(decodeIbufChunk(ibufChunk(0x3, [70000, 5], true)).indices)).toEqual([70000, 70005])
  })

  it('rejects an odd byte count and a wrong tag', () => {
    expect(() => decodeIbufChunk(new W().bytes(ibufChunk(0, [1])).u8(0).build())).toThrow(/multiple of 2/)
    expect(() => decodeIbufChunk(vbufChunk(new Uint8Array(4)))).toThrow(/expected tag "IBUF"/)
  })
})

describe('MATD and MTST (§5.8, §5.9)', () => {
  const params: TestParam[] = [
    diffuseParam,
    { hash: 0x6e56548a, type: 0x00010004, count: 5, words: (w) => w.itg(NORMAL_KEY).u32(0) },
    { hash: 0x420520e9, type: 1, count: 3, words: (w) => w.f32(0.5).f32(1).f32(2) },
    { hash: 0x11112222, type: 2, count: 1, words: (w) => w.i32(-7) },
    { hash: 0x33334444, type: 9, count: 2, words: (w) => w.u32(1).u32(2) }
  ]

  it('reads an MTRL block with float, int, texture (count 4 and 5) and raw values', () => {
    const m = decodeMatdChunk(matdChunk(paramBlock('MTRL', params)))
    expect(m).toMatchObject({
      version: 0x103,
      materialNameHash: 0x1234,
      shaderHash: 0xb9105a6d,
      isVideoSurface: 0,
      isPaintingSurface: 1,
      blockTag: 'MTRL',
      unknown1: 0x11,
      unknown2: 0x22,
      unknown3: 0x33,
      dataLength: null,
      diffuseMap: DIFFUSE_KEY,
      normalMap: NORMAL_KEY,
      specularMap: null
    })
    expect(m.parameters.map((p) => [p.name, p.value])).toEqual([
      ['DiffuseMap', { kind: 'texture', key: DIFFUSE_KEY, extra: null }],
      ['NormalMap', { kind: 'texture', key: NORMAL_KEY, extra: 0 }],
      ['UVScales', { kind: 'float', values: [0.5, 1, 2] }],
      [null, { kind: 'int', values: [-7] }],
      [null, { kind: 'raw', words: [1, 2] }]
    ])
    expect(m.parameters[1]?.dataType).toBe(0x00010004)
  })

  it('reads an MTNF block and an old version without the two bools', () => {
    const m = decodeMatdChunk(matdChunk(paramBlock('MTNF', [diffuseParam]), 0x102))
    expect(m).toMatchObject({ version: 0x102, isVideoSurface: null, blockTag: 'MTNF', dataLength: 16, unknown2: null })
    expect(m.diffuseMap).toEqual(DIFFUSE_KEY)
  })

  it('rejects an unknown block tag, a value offset past the block and an overlong length', () => {
    const block = paramBlock('MTRL', [diffuseParam])
    const badTag = block.slice()
    badTag[0] = 0x58
    expect(() => decodeMatdChunk(matdChunk(badTag))).toThrow(/MTRL or MTNF/)
    const badOffset = block.slice()
    new DataView(badOffset.buffer).setUint32(16 + 12, 500, true)
    expect(() => decodeMatdChunk(matdChunk(badOffset))).toThrow(PackageDecodeError)
    const chunk = matdChunk(block)
    new DataView(chunk.buffer).setUint32(16, 9999, true)
    expect(() => decodeMatdChunk(chunk)).toThrow(/truncated/)
  })

  it('reads MTST with 8-byte and 12-byte entries', () => {
    const v2 = new W().ascii('MTST').u32(0x200).u32(0xaa).u32(0x10000004).i32(2)
    v2.u32(0x10000004).u32(0x2ea8fb98).u32(0x10000005).u32(0xeeab4327)
    expect(decodeMtstChunk(v2.build())).toEqual({
      tag: 'MTST',
      version: 0x200,
      nameHash: 0xaa,
      defaultMaterial: 0x10000004,
      entries: [
        { material: 0x10000004, state: 0x2ea8fb98, materialVariant: null },
        { material: 0x10000005, state: 0xeeab4327, materialVariant: null }
      ],
      trailingBytes: 0
    })
    const v3 = new W().ascii('MTST').u32(0x300).u32(0).u32(0x10000004).i32(1).u32(0x10000004).u32(0x2ea8fb98).u32(0x77)
    expect(decodeMtstChunk(v3.build()).entries).toEqual([{ material: 0x10000004, state: 0x2ea8fb98, materialVariant: 0x77 }])
    expect(() => decodeMtstChunk(new W().ascii('MTST').u32(0x300).u32(0).u32(0).i32(1).u32(1).build())).toThrow(PackageDecodeError)
  })
})

describe('DST shuffle (§6.2)', () => {
  it('un-shuffles the hand-built 2-block DST1 example', () => {
    // A0 A1 A2 A3 B0 B1 B2 B3 a0 a1 a2 a3 b0 b1 b2 b3, with capital = 0xA_/0xB_, small = 0x0A_/0x0B_.
    const shuffled = Uint8Array.from([0xa0, 0xa1, 0xa2, 0xa3, 0xb0, 0xb1, 0xb2, 0xb3, 0x0a, 0x1a, 0x2a, 0x3a, 0x0b, 0x1b, 0x2b, 0x3b])
    expect(Array.from(unshuffleDst1(shuffled, 2))).toEqual([
      0xa0, 0xa1, 0xa2, 0xa3, 0x0a, 0x1a, 0x2a, 0x3a, 0xb0, 0xb1, 0xb2, 0xb3, 0x0b, 0x1b, 0x2b, 0x3b
    ])
  })

  it('un-shuffles one DST5 block into alpha endpoints, alpha indices, colour endpoints, colour indices', () => {
    // Planes for n = 1: [0,1] alpha endpoints, [2..5] colour endpoints, [6..11] alpha indices, [12..15] colour indices.
    const shuffled = Uint8Array.from([0, 1, 8, 9, 10, 11, 2, 3, 4, 5, 6, 7, 12, 13, 14, 15])
    expect(Array.from(unshuffleDst5(shuffled, 1))).toEqual(Array.from({ length: 16 }, (_, i) => i))
  })

  it('inverts the shuffle on random bytes for both formats', () => {
    let seed = 12345
    const rand = (n: number): Uint8Array =>
      Uint8Array.from({ length: n }, () => {
        seed = (seed * 1103515245 + 12345) >>> 0
        return seed >>> 24
      })
    const b1 = rand(8 * 7)
    const b5 = rand(16 * 7)
    expect(unshuffleDst1(shuffle1(b1), 7)).toEqual(b1)
    expect(unshuffleDst5(shuffle5(b5), 7)).toEqual(b5)
    expect(() => unshuffleDst1(b1, 8)).toThrow(PackageDecodeError)
    expect(() => unshuffleDst5(b5, 8)).toThrow(PackageDecodeError)
  })

  it('counts blocks over every mip, with tiny mips taking a whole block', () => {
    expect(dstBlockCount(8, 4, 1)).toBe(2)
    expect(dstBlockCount(8, 4, 4)).toBe(2 + 1 + 1 + 1)
    expect(dstBlockCount(16, 16, 5)).toBe(16 + 4 + 1 + 1 + 1)
    expect(dstBlockCount(5, 3, 1)).toBe(2)
  })
})

describe('BC1 / BC3 blocks (§6.3)', () => {
  it('BC1 with c0 > c1 uses the opaque 4-colour palette', () => {
    // c0 = pure red 0xF800, c1 = pure blue 0x001F.
    const block = Uint8Array.from([0x00, 0xf8, 0x1f, 0x00, ...BC1_INDICES_0123])
    const px = decodeBc1Block(block)
    expect(texel(px, 0)).toEqual([255, 0, 0, 255])
    expect(texel(px, 1)).toEqual([0, 0, 255, 255])
    expect(texel(px, 2)).toEqual([170, 0, 85, 255])
    expect(texel(px, 3)).toEqual([85, 0, 170, 255])
    expect(texel(px, 15)).toEqual([85, 0, 170, 255])
  })

  it('BC1 with c0 <= c1 uses 3 colours plus transparent black', () => {
    // c0 = 0 (black), c1 = r5 2 -> round(2·255/31) = 16.
    const block = Uint8Array.from([0x00, 0x00, 0x00, 0x10, ...BC1_INDICES_0123])
    const px = decodeBc1Block(block)
    expect(texel(px, 0)).toEqual([0, 0, 0, 255])
    expect(texel(px, 1)).toEqual([16, 0, 0, 255])
    expect(texel(px, 2)).toEqual([8, 0, 0, 255])
    expect(texel(px, 3)).toEqual([0, 0, 0, 0])
    // Equal endpoints are also the 3-colour mode.
    expect(texel(decodeBc1Block(Uint8Array.from([0x1f, 0, 0x1f, 0, 0xff, 0, 0, 0])), 0)).toEqual([0, 0, 0, 0])
  })

  it('expands RGB565 endpoints with rounding', () => {
    // c0 = r 1, g 1, b 1 -> 8, 4, 8; c1 = 0.
    const px = decodeBc1Block(Uint8Array.from([0x21, 0x08, 0, 0, 0, 0, 0, 0]))
    expect(texel(px, 0)).toEqual([8, 4, 8, 255])
  })

  it('BC3 with a0 > a1 uses 8 alpha values', () => {
    // a0 = 70, a1 = 0: 70, 0, 60, 50, 40, 30, 20, 10. Colour: red over blue, all index 0.
    const block = Uint8Array.from([70, 0, ...BC3_ALPHA_INDICES_0TO7, 0x00, 0xf8, 0x1f, 0x00, 0, 0, 0, 0])
    const px = decodeBc3Block(block)
    const alphas = Array.from({ length: 16 }, (_, s) => px[4 * s + 3])
    expect(alphas).toEqual([70, 0, 60, 50, 40, 30, 20, 10, 70, 0, 60, 50, 40, 30, 20, 10])
    expect(texel(px, 0).slice(0, 3)).toEqual([255, 0, 0])
  })

  it('BC3 with a0 <= a1 uses 6 values plus 0 and 255, and always reads colour in 4-colour mode', () => {
    // a0 = 0, a1 = 50: 0, 50, 10, 20, 30, 40, 0, 255. Colour c0 = blue <= c1 = red, indices 0,1,2,3.
    const block = Uint8Array.from([0, 50, ...BC3_ALPHA_INDICES_0TO7, 0x1f, 0x00, 0x00, 0xf8, ...BC1_INDICES_0123])
    const px = decodeBc3Block(block)
    const alphas = Array.from({ length: 8 }, (_, s) => px[4 * s + 3])
    expect(alphas).toEqual([0, 50, 10, 20, 30, 40, 0, 255])
    expect(texel(px, 2).slice(0, 3)).toEqual([85, 0, 170])
    // Colour index 3 is opaque in 4-colour mode; alpha index 3 is 20.
    expect(texel(px, 3)).toEqual([170, 0, 85, 20])
  })

  it('rejects a block past the end of the data', () => {
    expect(() => decodeBc1Block(new Uint8Array(8), 4)).toThrow(PackageDecodeError)
    expect(() => decodeBc3Block(new Uint8Array(15))).toThrow(PackageDecodeError)
  })
})

describe('DST image (§6)', () => {
  // 8×4 with 3 mips: 8×4 (2 blocks: red, green), 4×2 (blue), 2×1 (white).
  const mipBlocks = Uint8Array.from([...bc1Solid(0xf800), ...bc1Solid(0x07e0), ...bc1Solid(0x001f), ...bc1Solid(0xffff)])

  it('decodes a shuffled DST1 mip chain and crops small mips', () => {
    const bytes = ddsHeader('DST1', 8, 4, 3).bytes(shuffle1(mipBlocks)).build()
    const dst = decodeDst(bytes)
    expect(dst.header).toMatchObject({ dwWidth: 8, dwHeight: 4, dwMipMapCount: 3, fourCC: 'DST1', dwSize: 124, pixelFormatSize: 32 })
    expect(dst).toMatchObject({ shuffled: true, blockSize: 8, blockCount: 4, trailingBytes: 0 })
    expect(dst.blocks).toEqual(mipBlocks)
    expect(dst.mips.map((m) => [m.level, m.width, m.height, m.rgba.length])).toEqual([
      [0, 8, 4, 128],
      [1, 4, 2, 32],
      [2, 2, 1, 8]
    ])
    const [m0, m1, m2] = dst.mips
    expect(texel(m0?.rgba ?? new Uint8Array(), 0)).toEqual([255, 0, 0, 255])
    expect(texel(m0?.rgba ?? new Uint8Array(), 3)).toEqual([255, 0, 0, 255])
    expect(texel(m0?.rgba ?? new Uint8Array(), 4)).toEqual([0, 255, 0, 255])
    expect(texel(m0?.rgba ?? new Uint8Array(), 31)).toEqual([0, 255, 0, 255])
    expect(texel(m1?.rgba ?? new Uint8Array(), 7)).toEqual([0, 0, 255, 255])
    expect(Array.from(m2?.rgba ?? [])).toEqual([255, 255, 255, 255, 255, 255, 255, 255])
  })

  it('decodes plain DXT1 without un-shuffling, and treats mip count 0 as one level', () => {
    const dst = decodeDst(ddsHeader('DXT1', 8, 4, 0).bytes(mipBlocks.subarray(0, 16)).u32(0).build())
    expect(dst).toMatchObject({ shuffled: false, blockCount: 2, trailingBytes: 4 })
    expect(dst.mips).toHaveLength(1)
    expect(texel(dst.mips[0]?.rgba ?? new Uint8Array(), 4)).toEqual([0, 255, 0, 255])
  })

  it('decodes a shuffled DST5 with two mips (4×4 and 2×2)', () => {
    const blockA = [70, 0, ...BC3_ALPHA_INDICES_0TO7, 0x00, 0xf8, 0x1f, 0x00, 0, 0, 0, 0]
    const blockB = [0, 50, 0, 0, 0, 0, 0, 0, 0x1f, 0x00, 0x00, 0xf8, ...BC1_INDICES_0123]
    const plain = Uint8Array.from([...blockA, ...blockB])
    const dst = decodeDst(ddsHeader('DST5', 4, 4, 2).bytes(shuffle5(plain)).build())
    expect(dst).toMatchObject({ shuffled: true, blockSize: 16, blockCount: 2 })
    expect(dst.blocks).toEqual(plain)
    const [m0, m1] = dst.mips
    expect(texel(m0?.rgba ?? new Uint8Array(), 2)).toEqual([255, 0, 0, 60])
    expect(m1).toMatchObject({ width: 2, height: 2 })
    // Mip 1 keeps texels (0,0), (1,0), (0,1), (1,1) = slots 0, 1, 4, 5 of block B: colours idx 0,1,0,1; alpha a0 = 0.
    expect(Array.from(m1?.rgba ?? [])).toEqual([0, 0, 255, 0, 255, 0, 0, 0, 0, 0, 255, 0, 255, 0, 0, 0])
  })

  it('rejects bad magic, header sizes, FourCC and short block data', () => {
    const good = ddsHeader('DST1', 8, 4, 3).bytes(shuffle1(mipBlocks)).build()
    const mutate = (offset: number, value: number): Uint8Array => {
      const b = good.slice()
      new DataView(b.buffer).setUint32(offset, value, true)
      return b
    }
    expect(() => decodeDst(mutate(0, 0))).toThrow(/magic/)
    expect(() => decodeDst(mutate(4, 100))).toThrow(/124/)
    expect(() => decodeDst(mutate(76, 31))).toThrow(/32/)
    expect(() => decodeDst(mutate(84, 0x33545344))).toThrow(/FourCC/)
    expect(() => decodeDst(mutate(28, 17))).toThrow(/over 16/)
    expect(() => decodeDst(mutate(16, 0))).toThrow(/not valid/)
    expect(() => decodeDst(mutate(16, 8192))).toThrow(/not valid/)
    expect(() => decodeDst(good.subarray(0, good.length - 1))).toThrow(/short/)
    expect(() => decodeDst(good.subarray(0, 100))).toThrow(/truncated/)
  })
})

describe('decodePackage', () => {
  const MLOD_KEY: ResourceKey = { type: 0x01d10f34, group: 1, instance: 0x8000000000000001n }

  const modlResource = (): Uint8Array => {
    const w = new W().ascii('MODL').u32(0x300).i32(1)
    ;[0, 0, 0, 1, 1, 0].forEach((v) => w.f32(v))
    w.zeros(20).u32(0x30000001).u32(0).u32(0).f32(0).f32(1)
    return buildRcol([{ type: 0x01661233, data: w.build() }], 1, [MLOD_KEY])
  }

  it('resolves an MLOD resource into a ready mesh and follows a MODL delayed ref to it', () => {
    const pkg = buildDbpf([
      { type: 0x01661233, group: 0, instance: 0x8000000000000001n, data: modlResource(), zlib: true },
      { ...MLOD_KEY, data: triMlodResource() },
      { type: 0x12345678, group: 0, instance: 5n, data: Uint8Array.from([9, 9]) }
    ])
    const out = decodePackage(pkg)
    expect(out.resources.map((r) => r.decoded.kind)).toEqual(['MODL', 'MLOD', 'raw'])
    const modl = out.resources[0]?.decoded
    if (modl?.kind !== 'MODL') throw new Error('expected MODL')
    expect(modl.value.lods[0]?.target).toEqual({ kind: 'external', key: MLOD_KEY, entryIndex: 1 })
    const mlod = out.resources[1]?.decoded
    if (mlod?.kind !== 'MLOD') throw new Error('expected MLOD')
    const mesh = mlod.value.lod.meshes[0]
    expect(mesh?.problems).toEqual([])
    expect(Array.from(mesh?.positions ?? [])).toEqual(TRI_POS)
    expect(Array.from(mesh?.uvs ?? [])).toEqual(TRI_UV)
    expect(Array.from(mesh?.indices ?? [])).toEqual([0, 1, 2])
    expect(mesh?.bounds).toEqual({ min: [0, 0, 0], max: [1, 1, 0] })
    expect(mesh?.material).toMatchObject({ via: 'MATD', matdChunkIndex: 4, shaderHash: 0xb9105a6d, diffuseMap: DIFFUSE_KEY })
    expect(mesh?.refRules).toEqual({ vertexFormat: 'both', vertexBuffer: 'both', indexBuffer: 'both', material: 'both' })
    expect(out.resources[2]?.entry.data).toEqual(Uint8Array.from([9, 9]))
  })

  it('follows a material ref through an MTST to its default MATD', () => {
    const mtst = new W().ascii('MTST').u32(0x200).u32(0).u32(0x10000004).i32(0).build()
    const bytes = triMlodResource(triMesh({ material: 0x10000005 }), [{ type: 0x02019972, data: mtst }])
    const out = decodePackage(buildDbpf([{ ...MLOD_KEY, data: bytes }]))
    const d = out.resources[0]?.decoded
    if (d?.kind !== 'MLOD') throw new Error('expected MLOD')
    const mesh = d.value.lod.meshes[0]
    // From the MTST at chunk 5, 0x10000004 gives s4pi chunk 4 (MATD) and relative chunk 9 (none).
    expect(mesh?.material).toMatchObject({ via: 'MTST', matdChunkIndex: 4, diffuseMap: DIFFUSE_KEY })
    expect(mesh?.refRules.mtstDefault).toBe('s4pi')
  })

  // Real EA meshes point at an MTST whose default ref is 0 (v070-spikes.md §1.3 item 4): follow its first
  // state-0 entry instead of returning no material.
  it('follows an MTST whose default is 0 through its first state-0 entry, the way EA ships it', () => {
    const mtst = new W()
      .ascii('MTST').u32(0x300).u32(0).u32(0).i32(2)
      .u32(0x10000004).u32(0x2ea8fb98).u32(0x11)
      .u32(0x10000004).u32(0).u32(0x22)
      .build()
    const bytes = triMlodResource(triMesh({ material: 0x10000005 }), [{ type: 0x02019972, data: mtst }])
    const d = decodePackage(buildDbpf([{ ...MLOD_KEY, data: bytes }])).resources[0]?.decoded
    if (d?.kind !== 'MLOD') throw new Error('expected MLOD')
    const mesh = d.value.lod.meshes[0]
    expect(mesh?.problems).toEqual([])
    expect(mesh?.material).toMatchObject({ via: 'MTST', matdChunkIndex: 4, mtstEntry: 1, diffuseMap: DIFFUSE_KEY })
    expect(mesh?.refRules.mtstDefault).toBeUndefined()
  })

  it('says so when an MTST has a 0 default and no entry lands on a MATD', () => {
    const mtst = new W().ascii('MTST').u32(0x300).u32(0).u32(0).i32(0).build()
    const bytes = triMlodResource(triMesh({ material: 0x10000005 }), [{ type: 0x02019972, data: mtst }])
    const d = decodePackage(buildDbpf([{ ...MLOD_KEY, data: bytes }])).resources[0]?.decoded
    if (d?.kind !== 'MLOD') throw new Error('expected MLOD')
    const mesh = d.value.lod.meshes[0]
    expect(mesh?.material).toBeNull()
    expect(mesh?.problems.join(' ')).toMatch(/MTST/)
  })

  it('resolves an internal MLOD chunk inside a MODL resource', () => {
    const w = new W().ascii('MODL').u32(0x300).i32(1)
    ;[0, 0, 0, 1, 1, 0].forEach((v) => w.f32(v))
    w.zeros(20).u32(0x10000001).u32(0).u32(0).f32(0).f32(1)
    const rcol = buildRcol(
      [
        { type: 0x01661233, data: w.build() },
        { type: 0x01d10f34, data: mlodChunk([meshEntry(triMesh({ vertexFormat: 0, vertexBuffer: 0, indexBuffer: 0, material: 0 }), 0x202)]) }
      ],
      1
    )
    const out = decodePackage(buildDbpf([{ type: 0x01661233, group: 0, instance: 1n, data: rcol }]))
    const d = out.resources[0]?.decoded
    if (d?.kind !== 'MODL') throw new Error('expected MODL')
    const target = d.value.lods[0]?.target
    expect(target).toMatchObject({ kind: 'internal', chunkIndex: 1, rule: 'both', alternateChunkIndex: null, mlodError: null })
    if (target?.kind !== 'internal') throw new Error('expected internal')
    expect(target.mlod?.meshes[0]).toMatchObject({ positions: null, indices: null, material: null, problems: [] })
  })

  it('records mesh problems instead of throwing, and turns a broken known resource into an error entry', () => {
    const badMesh = triMlodResource(triMesh({ vertexCount: 9, primitiveCount: 4, indexBuffer: 0x10000002 }))
    const objdTooShort = Uint8Array.from([2, 0])
    const out = decodePackage(
      buildDbpf([
        { ...MLOD_KEY, data: badMesh },
        { type: 0xc0db5ae7, group: 0, instance: 2n, data: objdTooShort }
      ])
    )
    const d = out.resources[0]?.decoded
    if (d?.kind !== 'MLOD') throw new Error('expected MLOD')
    const problems = d.value.lod.meshes[0]?.problems ?? []
    expect(problems.some((p) => p.includes('overrun'))).toBe(true)
    expect(problems.some((p) => p.includes('indexBuffer ref 0x10000002'))).toBe(true)
    expect(out.resources[1]?.decoded).toMatchObject({ kind: 'error', type: 'OBJD' })
    expect(out.resources[1]?.entry.data).toEqual(objdTooShort)
  })

  it('dispatches OBJD, STBL and DST, and throws only on a broken container', () => {
    const objd = new W().u16(2).u32(6).u16(0).build()
    const stbl = new W().ascii('STBL').u16(5).u8(0).u64(0n).u16(0).u32(0).build()
    const dst = ddsHeader('DXT1', 4, 4, 1).bytes(bc1Solid(0xf800)).build()
    const out = decodePackage(
      buildDbpf([
        { type: 0xc0db5ae7, group: 0, instance: 1n, data: objd },
        { type: 0x220557da, group: 0x80000000, instance: 2n, data: stbl },
        { type: 0x00b2d882, group: 0, instance: 3n, data: dst }
      ])
    )
    expect(out.resources.map((r) => r.decoded.kind)).toEqual(['OBJD', 'STBL', 'DST'])
    expect(() => decodePackage(new Uint8Array(10))).toThrow(PackageDecodeError)
  })

  it('caps zlib inflation at rawSize so a crafted zlib bomb is stopped by maxOutputLength', () => {
    const bomb = new Uint8Array(1024 * 1024)
    const pkg = buildDbpf([
      { type: 0x220557da, group: 0x80000000, instance: 99n, data: bomb, zlib: true, rawSizeOverride: 16 }
    ])
    expect(() => decodeDbpf(pkg)).toThrow(/zlib data is corrupt/i)
  })
})

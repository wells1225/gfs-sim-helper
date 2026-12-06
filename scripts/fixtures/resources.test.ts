import { execFileSync } from 'node:child_process'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { inflateSync } from 'node:zlib'
import { afterAll, describe, expect, it } from 'vitest'
import { decodeCaspMeta } from '../../src/main/ccinspector/package/casp'
import { inspectPackageFile } from '../../src/main/ccinspector/package/index'
import { decodeDst, decodeMlodChunk, decodeModlChunk, decodeRcol } from '../../src/main/studio3d/package/decode'
import { DBPF_COMPRESSION, writeRawDbpf } from './dbpf.ts'
import { generateFixture, loadSpec } from './make-fixture.ts'
import {
  RESOURCE_TYPES,
  delayedRef,
  resourceEntryFromSpec,
  writeCasp,
  writeDst,
  writeGeomChunk,
  writeGeomResource,
  writeLrle,
  writeMlodChunk,
  writeMlodResource,
  writeModlChunk,
  writeModlResource,
  writeRcol,
  writeRle
} from './resources.ts'

const tempDirs: string[] = []
afterAll(async () => {
  for (const dir of tempDirs) await rm(dir, { recursive: true, force: true })
})

describe('writeRcol', () => {
  it('round-trips through decodeRcol, and a single chunk sits where s4pi expects it', () => {
    const external = [{ type: RESOURCE_TYPES.MLOD, group: 0, instance: 0xabcdn }]
    const bytes = writeRcol([{ data: Buffer.from('MODLxxxx', 'ascii') }], { publicChunks: 1, externalKeys: external })
    const rcol = decodeRcol(bytes)
    expect(rcol.publicChunks).toBe(1)
    expect(rcol.externalKeys).toEqual(external)
    expect(rcol.chunks).toHaveLength(1)
    expect(rcol.chunks[0]?.tag).toBe('MODL')
    expect(rcol.chunks[0]?.position).toBe(0x2c + 16)
    expect(rcol.singleChunkMatchesS4pi).toBe(true)
  })
})

describe('MLOD', () => {
  it('extended meshes at version 0x204 decode with every field the version adds', () => {
    const chunk = writeMlodChunk({
      meshes: [
        { vertexCount: 300, primitiveCount: 100, geometryStates: [{ vertexCount: 30, primitiveCount: 10 }] },
        { vertexCount: 12, primitiveCount: 4 }
      ]
    })
    const mlod = decodeMlodChunk(chunk)
    expect(mlod.version).toBe(0x204)
    expect(mlod.meshCount).toBe(2)
    expect(mlod.trailingBytes).toBe(0)
    expect(mlod.meshes.map((m) => [m.vertexCount, m.primitiveCount])).toEqual([
      [300, 100],
      [12, 4]
    ])
    for (const mesh of mlod.meshes) {
      expect(mesh.hasExtendedFields).toBe(true)
      expect(mesh.parentName).toBe(0)
      expect(mesh.unknown1).toBe(0)
      expect(mesh.extraBytes.byteLength).toBe(0)
    }
    expect(mlod.meshes[0]?.geometryStates).toHaveLength(1)
  })

  it('version 0x201 has no parent name or unknown1, and a 48-byte entry has no extended fields', () => {
    const old = decodeMlodChunk(writeMlodChunk({ version: 0x201, meshes: [{ vertexCount: 3, primitiveCount: 1 }] }))
    expect(old.meshes[0]?.parentName).toBeNull()
    expect(old.meshes[0]?.unknown1).toBeNull()
    expect(old.meshes[0]?.extraBytes.byteLength).toBe(0)
    const minimal = decodeMlodChunk(writeMlodChunk({ meshes: [{ vertexCount: 3, primitiveCount: 1, extended: false }] }))
    expect(minimal.meshes[0]?.entrySize).toBe(48)
    expect(minimal.meshes[0]?.hasExtendedFields).toBe(false)
  })

  it('the resource keeps the MLOD as its first chunk, with filler chunks after it', () => {
    const rcol = decodeRcol(writeMlodResource({ meshes: [{ vertexCount: 9, primitiveCount: 3 }], fillerChunks: 2 }))
    expect(rcol.chunks.map((c) => c.tag)).toEqual(['MLOD', 'VRTF', 'VRTF'])
    expect(decodeMlodChunk(rcol.chunks[0]!.data).meshes[0]?.vertexCount).toBe(9)
  })
})

describe('MODL', () => {
  it('version 0x300 decodes its LODs and their delayed refs to external MLOD keys', () => {
    const externalKeys = [
      { type: RESOURCE_TYPES.MLOD, group: 0, instance: 0x11n },
      { type: RESOURCE_TYPES.MLOD, group: 0, instance: 0x22n }
    ]
    const rcol = decodeRcol(
      writeModlResource({
        lods: [
          { mlodRef: delayedRef(1), lodId: 0 },
          { mlodRef: delayedRef(2), lodId: 1, flags: 1, minZ: 2, maxZ: 8 }
        ],
        externalKeys
      })
    )
    expect(rcol.externalKeys).toEqual(externalKeys)
    const modl = decodeModlChunk(rcol.chunks[0]!.data)
    expect(modl.version).toBe(0x300)
    expect(modl.opaque20?.byteLength).toBe(20)
    expect(modl.trailingBytes).toBe(0)
    expect(modl.lods).toEqual([
      { mlodRef: 0x30000001, flags: 0, lodId: 0, minZ: 0, maxZ: 0 },
      { mlodRef: 0x30000002, flags: 1, lodId: 1, minZ: 2, maxZ: 8 }
    ])
  })

  it('an old version has no opaque bytes, and the Sims 3 range is refused', () => {
    const modl = decodeModlChunk(writeModlChunk({ version: 0x100, lods: [{ mlodRef: delayedRef(1), lodId: 0 }] }))
    expect(modl.opaque20).toBeNull()
    expect(modl.lods).toHaveLength(1)
    expect(() => writeModlChunk({ version: 0x200, lods: [] })).toThrow(/Sims 3/)
  })
})

describe('DST', () => {
  it('a small full DST5 decodes with every mip', () => {
    const dst = decodeDst(writeDst({ width: 16, height: 8, mipCount: 3 }))
    expect(dst.header.dwWidth).toBe(16)
    expect(dst.header.dwHeight).toBe(8)
    expect(dst.header.dwMipMapCount).toBe(3)
    expect(dst.shuffled).toBe(true)
    expect(dst.blockSize).toBe(16)
    expect(dst.blockCount).toBe(8 + 2 + 1)
    expect(dst.trailingBytes).toBe(0)
  })

  it('a DXT1 is not shuffled and uses 8-byte blocks', () => {
    const dst = decodeDst(writeDst({ width: 8, height: 8, fourCC: 'DXT1' }))
    expect(dst.shuffled).toBe(false)
    expect(dst.blockSize).toBe(8)
  })

  it('a header-only DST for a big side holds the side and mips at the documented offsets', () => {
    const bytes = writeDst({ width: 4096, height: 2048, mipCount: 13, body: 'header-only' })
    expect(bytes.length).toBe(128)
    expect(bytes.toString('ascii', 0, 4)).toBe('DDS ')
    expect(bytes.readUInt32LE(4)).toBe(124)
    expect(bytes.readUInt32LE(12)).toBe(2048)
    expect(bytes.readUInt32LE(16)).toBe(4096)
    expect(bytes.readUInt32LE(28)).toBe(13)
    expect(bytes.readUInt32LE(76)).toBe(32)
    expect(bytes.toString('ascii', 84, 88)).toBe('DST5')
  })
})

describe('provisional layouts (GEOM, RLE2, RLES, LRLE)', () => {
  it('GEOM puts the vertex count and the key table where the layout says', () => {
    const keys = [{ type: 0x00b2d882, group: 0, instance: 0x99n }]
    const { bytes, layout } = writeGeomChunk({ vertexCount: 30, embeddedId: 0x1234, embeddedBytes: 8, keys })
    expect(bytes.toString('ascii', 0, 4)).toBe('GEOM')
    expect(bytes.readUInt32LE(4)).toBe(0x0c)
    expect(bytes.readUInt32LE(16)).toBe(0x1234)
    expect(bytes.readUInt32LE(20)).toBe(8)
    expect(layout.vertexCountAt).toBe(24 + 8 + 8)
    expect(bytes.readInt32LE(layout.vertexCountAt)).toBe(30)
    expect(bytes.readInt32LE(layout.vertexCountAt + 4)).toBe(3)
    expect(layout.headerEnd).toBe(layout.vertexCountAt + 8 + 3 * 9)
    expect(layout.bytesPerVertex).toBe(32)
    const tableStart = 12 + bytes.readUInt32LE(8)
    expect(bytes.readUInt32LE(12)).toBe(4 + 16)
    expect(tableStart + 4 + 16).toBe(bytes.length)
    expect(bytes.readInt32LE(tableStart)).toBe(1)
    expect(bytes.readBigUInt64LE(tableStart + 4)).toBe(0x99n)
  })

  it('GEOM without an embedded block has the vertex count 8 bytes earlier, and can claim more than it holds', () => {
    const full = writeGeomChunk({ vertexCount: 6 })
    const empty = writeGeomChunk({ vertexCount: 6, omitVertexData: true })
    expect(full.layout.vertexCountAt).toBe(28)
    expect(full.bytes.length - empty.bytes.length).toBe(6 * 32)
    expect(decodeRcol(writeGeomResource({ vertexCount: 6 })).chunks[0]?.tag).toBe('GEOM')
  })

  it('RLE2, RLES and LRLE hold the side and mip count at their documented offsets', () => {
    for (const kind of ['RLE2', 'RLES'] as const) {
      const bytes = writeRle(kind, { width: 2048, height: 1024, mipCount: 12 })
      expect(bytes.toString('ascii', 0, 8)).toBe(`DXT5${kind}`)
      expect([bytes.readUInt16LE(8), bytes.readUInt16LE(10), bytes.readUInt16LE(12)]).toEqual([2048, 1024, 12])
    }
    const lrle = writeLrle({ width: 1024, height: 512, mipCount: 11 })
    expect(lrle.toString('ascii', 0, 4)).toBe('LRLE')
    expect(lrle.toString('ascii', 4, 8)).toBe('V002')
    expect([lrle.readUInt16LE(8), lrle.readUInt16LE(10), lrle.readUInt32LE(12)]).toEqual([1024, 512, 11])
  })
})

describe('CASP', () => {
  it('decodes in full with its name, and the flag byte sits before the key table', () => {
    const { bytes, layout } = writeCasp({ name: 'Townie Top', flagByte: 0x44 })
    const decoded = decodeCaspMeta(bytes)
    expect(decoded.ok).toBe(true)
    if (!decoded.ok) return
    expect(decoded.value.read).toBe('full')
    expect(decoded.value.name).toBe('Townie Top')
    expect(decoded.value.version).toBe(0x2f)
    expect(layout.nameAt).toBe(12)
    expect(layout.flagAt).toBe(12 + 1 + 20 + 14)
    expect(bytes[layout.flagAt]).toBe(0x44)
    expect(layout.flagAt).toBeLessThan(8 + bytes.readUInt32LE(4))
    expect(layout.tableAt).toBe(8 + bytes.readUInt32LE(4))
  })

  it('writes the preset count, the flag position and the version it is given', () => {
    const { bytes, layout } = writeCasp({ name: 'A', version: 0x30, presetCount: 2, flagOffsetAfterName: 3, flagByte: 0x40 })
    expect(bytes.readUInt32LE(0)).toBe(0x30)
    expect(bytes.readUInt32LE(8)).toBe(2)
    expect(layout.flagAt).toBe(12 + 1 + 2 + 3)
    expect(bytes[layout.flagAt]).toBe(0x40)
    const decoded = decodeCaspMeta(bytes)
    expect(decoded.ok && decoded.value.read).toBe('full')
  })
})

describe('resourceEntryFromSpec and writeRawDbpf', () => {
  it('a package with a zlib CASP, a deleted entry and an overlap reads back through inspectPackageFile', async () => {
    const entries = [
      resourceEntryFromSpec({ kind: 'casp', key: { instance: '0x0000000000000101' }, name: 'Zipped Top', compression: 'zlib' }),
      resourceEntryFromSpec({ kind: 'casp', key: { instance: '0x0000000000000102' }, name: 'Deleted Top', deleted: true }),
      resourceEntryFromSpec({ kind: 'dst', key: { instance: '0x0000000000000103' }, width: 8, height: 8 }),
      resourceEntryFromSpec({ kind: 'raw', key: { instance: '0x0000000000000104', type: '0x00B2D882' }, hex: '00', sameBytesAs: 2 })
    ]
    const { bytes, layout } = writeRawDbpf(entries)
    expect(layout.map((l) => l.compression)).toEqual([
      DBPF_COMPRESSION.zlib,
      DBPF_COMPRESSION.deleted,
      DBPF_COMPRESSION.none,
      DBPF_COMPRESSION.none
    ])
    const zipped = layout[0]!
    expect(inflateSync(bytes.subarray(zipped.offset, zipped.offset + zipped.storedSize)).length).toBe(zipped.memSize)
    expect(layout[3]?.offset).toBe(layout[2]?.offset)
    expect(layout[3]?.storedSize).toBe(layout[2]?.storedSize)

    const dir = await mkdtemp(join(tmpdir(), 'resources-test-'))
    tempDirs.push(dir)
    const file = join(dir, 'Mixed.package')
    await writeFile(file, bytes)
    const inspected = await inspectPackageFile(file)
    expect(inspected.damaged).toBe(false)
    const names = inspected.items.map((item) => ('name' in item ? item.name : null))
    expect(names).toContain('Zipped Top')
    expect(names).not.toContain('Deleted Top')
  })

  it('a MODL spec names its MLODs as external keys behind delayed refs', () => {
    const entry = resourceEntryFromSpec({
      kind: 'modl',
      key: { instance: '0x0000000000000201' },
      lods: [{ lodId: 0, mlod: { instance: '0x0000000000000202' } }]
    })
    expect(entry.key.type).toBe(RESOURCE_TYPES.MODL)
    const rcol = decodeRcol(entry.payload)
    expect(rcol.externalKeys).toEqual([{ type: RESOURCE_TYPES.MLOD, group: 0, instance: 0x202n }])
    expect(decodeModlChunk(rcol.chunks[0]!.data).lods[0]?.mlodRef).toBe(0x30000001)
  })

  it('a raw resource without a type is refused', () => {
    expect(() => resourceEntryFromSpec({ kind: 'raw', key: { instance: '0x1' }, hex: '00' })).toThrow(/needs a type/)
  })
})

describe('make-fixture with resources', () => {
  it('a spec package with resources is written entry by entry and reads back', async () => {
    const spec = await loadSpec(resolve(__dirname, 'specs/clean.json'))
    const folder = spec.userFolders[0]!
    folder.packages = [
      {
        relPath: 'Resources/Typed.package',
        keys: [{ type: '0x0166038C', group: '0x00000000', instance: '0x0000000000000301' }],
        resources: [
          { kind: 'casp', key: { instance: '0x0000000000000302' }, name: 'Typed Top', compression: 'zlib' },
          { kind: 'rle2', key: { instance: '0x0000000000000303' }, width: 512, height: 512 },
          { kind: 'geom', key: { instance: '0x0000000000000304' }, vertexCount: 9 }
        ]
      }
    ]
    const dir = await mkdtemp(join(tmpdir(), 'resources-fixture-'))
    tempDirs.push(dir)
    await generateFixture(spec, dir)
    const file = join(dir, folder.relPath, 'Mods', 'Resources/Typed.package')
    const inspected = await inspectPackageFile(file)
    expect(inspected.damaged).toBe(false)
    expect(inspected.resourceTypes).toEqual(expect.arrayContaining([0x0166038c, RESOURCE_TYPES.CASP, RESOURCE_TYPES.RLE2, RESOURCE_TYPES.GEOM]))
    expect(inspected.items.map((item) => ('name' in item ? item.name : null))).toContain('Typed Top')
    expect(inspected.suppliedMeshes).toEqual([{ type: RESOURCE_TYPES.GEOM, instance: 0x304n }])
  })
})

describe('make-fixture refuses options that resources would drop', () => {
  it('a package with resources and a broken variant or constant flags is refused, not written as a valid package', async () => {
    for (const extra of [{ variant: 'truncated-index' as const }, { constantFlags: 1 }]) {
      const spec = await loadSpec(resolve(__dirname, 'specs/clean.json'))
      spec.userFolders[0]!.packages = [
        {
          relPath: 'Resources/Refused.package',
          keys: [],
          ...extra,
          resources: [{ kind: 'rle2', key: { instance: '0x0000000000000401' }, width: 4, height: 4 }]
        }
      ]
      const dir = await mkdtemp(join(tmpdir(), 'resources-refused-'))
      tempDirs.push(dir)
      await expect(generateFixture(spec, dir)).rejects.toThrow(/resources/)
    }
  })
})

describe('plain node', () => {
  it('imports resources.ts without a TypeScript loader (erasable syntax only)', () => {
    const file = resolve(__dirname, 'resources.ts')
    const out = execFileSync(
      process.execPath,
      ['--input-type=module', '-e', `const m = await import(${JSON.stringify('file://' + file)}); console.log(typeof m.writeCasp)`],
      { encoding: 'utf8' }
    )
    expect(out.trim()).toBe('function')
  })
})

// @vitest-environment node
import { mkdtemp, readFile, rm, truncate, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { zipSync } from 'fflate'
import { describe, expect, it } from 'vitest'
import { loadSpec } from '../../../scripts/fixtures/make-fixture.ts'
import { listScriptEntries } from './index.ts'

const THIS_DIR = dirname(fileURLToPath(import.meta.url))
const REPO_ROOT = join(THIS_DIR, '../../..')
const SPECS_DIR = join(REPO_ROOT, 'scripts/fixtures/specs')
const EXCEPTIONS_MODS = join(
  REPO_ROOT,
  'test/fixtures/exceptions/Users/Player/Documents/Electronic Arts/The Sims 4/Mods'
)

describe('listScriptEntries', () => {
  it('lists the exact entries of every .ts4script in the exceptions fixture', async () => {
    const spec = await loadSpec(join(SPECS_DIR, 'exceptions.json'))
    const scripts = spec.userFolders[0]?.scripts ?? []
    expect(scripts.length).toBe(2)

    for (const script of scripts) {
      const result = await listScriptEntries(join(EXCEPTIONS_MODS, script.relPath))
      expect(result, script.relPath).toEqual({
        status: 'ok',
        entries: script.entries
      })
    }
  })

  it('reports a cut zip as broken', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'sims-scripts-test-'))
    try {
      const validBytes = await readFile(join(EXCEPTIONS_MODS, 'MCCC/mc_cmd_center.ts4script'))
      const cutPath = join(dir, 'cut.ts4script')
      await writeFile(cutPath, validBytes.subarray(0, Math.floor(validBytes.length / 2)))

      const cutResult = await listScriptEntries(cutPath)
      expect(cutResult.status).toBe('broken')

      const garbagePath = join(dir, 'not-a-zip.ts4script')
      await writeFile(garbagePath, Buffer.from('not a zip file at all'))
      const garbageResult = await listScriptEntries(garbagePath)
      expect(garbageResult.status).toBe('broken')

      const emptyPath = join(dir, 'empty.ts4script')
      await writeFile(emptyPath, Buffer.alloc(0))
      const emptyResult = await listScriptEntries(emptyPath)
      expect(emptyResult.status).toBe('broken')
    } finally {
      await rm(dir, { recursive: true, force: true })
    }
  })

  it('reports a central directory that claims more entries than the file can hold as broken', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'sims-scripts-lying-'))
    try {
      // A bare end-of-central-directory record: 65,535 entries claimed, none present.
      const eocd = Buffer.alloc(22)
      eocd.writeUInt32LE(0x06054b50, 0)
      eocd.writeUInt16LE(0xffff, 8)
      eocd.writeUInt16LE(0xffff, 10)
      const lyingCount = join(dir, 'lying-count.ts4script')
      await writeFile(lyingCount, eocd)
      expect((await listScriptEntries(lyingCount)).status).toBe('broken')

      // A small count whose directory starts past the end of the file: every name reads as empty.
      const pastEnd = Buffer.concat([Buffer.alloc(200), eocd])
      pastEnd.writeUInt16LE(2, 200 + 8)
      pastEnd.writeUInt16LE(2, 200 + 10)
      pastEnd.writeUInt32LE(10_000, 200 + 16)
      const lyingOffset = join(dir, 'lying-offset.ts4script')
      await writeFile(lyingOffset, pastEnd)
      expect((await listScriptEntries(lyingOffset)).status).toBe('broken')
    } finally {
      await rm(dir, { recursive: true, force: true })
    }
  })

  it('calls a script over the 64 MB read cap unreadable (too large to check), not broken', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'sims-scripts-big-'))
    try {
      const big = join(dir, 'big.ts4script')
      await writeFile(big, Buffer.alloc(0))
      await truncate(big, 64 * 1024 * 1024 + 1) // sparse: no real 64 MB write
      const result = await listScriptEntries(big)
      expect(result.status).toBe('unreadable')
      expect(result.status === 'unreadable' && result.detail).toMatch(/too large to check/)
    } finally {
      await rm(dir, { recursive: true, force: true })
    }
  })

  /** Central directory entry offsets (relative to the zip start), first entry first. */
  function centralEntries(zip: Uint8Array): number[] {
    const buf = Buffer.from(zip)
    const eocd = buf.lastIndexOf(Buffer.from([0x50, 0x4b, 0x05, 0x06]))
    const count = buf.readUInt16LE(eocd + 10)
    let at = buf.readUInt32LE(eocd + 16)
    const out: number[] = []
    for (let i = 0; i < count; i += 1) {
      out.push(at)
      at += 46 + buf.readUInt16LE(at + 28) + buf.readUInt16LE(at + 30) + buf.readUInt16LE(at + 32)
    }
    return out
  }

  it('reports a script whose stored bytes fail their CRC as broken', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'sims-scripts-crc-'))
    try {
      const payload = new TextEncoder().encode('print("hello from a stored entry")\n'.repeat(4))
      const zip = Buffer.from(zipSync({ 'mod/a.pyc': [payload, { level: 0 }] }))
      const good = join(dir, 'good.ts4script')
      await writeFile(good, zip)
      expect(await listScriptEntries(good)).toEqual({ status: 'ok', entries: ['mod/a.pyc'] })

      // Flip one payload byte: the local header is 30 bytes plus the name, then the stored data.
      const bad = Buffer.from(zip)
      const dataAt = 30 + bad.readUInt16LE(26) + bad.readUInt16LE(28)
      bad[dataAt + 5] = bad[dataAt + 5]! ^ 0xff
      const badPath = join(dir, 'bad-crc.ts4script')
      await writeFile(badPath, bad)
      const result = await listScriptEntries(badPath)
      expect(result.status).toBe('broken')
      expect(result.status === 'broken' && result.detail).toMatch(/CRC/)
    } finally {
      await rm(dir, { recursive: true, force: true })
    }
  })

  it('checks deflated entries too, and catches a declared size that does not match the data', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'sims-scripts-deflate-'))
    try {
      const payload = new TextEncoder().encode('x = 1\n'.repeat(500))
      const zip = Buffer.from(zipSync({ 'mod/b.pyc': [payload, { level: 9 }] }))
      const good = join(dir, 'good.ts4script')
      await writeFile(good, zip)
      expect(await listScriptEntries(good)).toEqual({ status: 'ok', entries: ['mod/b.pyc'] })

      // The central directory says the entry inflates to 10 bytes; it really inflates to 3,000.
      const lying = Buffer.from(zip)
      const [entry] = centralEntries(lying)
      lying.writeUInt32LE(10, entry! + 24)
      const lyingPath = join(dir, 'lying-size.ts4script')
      await writeFile(lyingPath, lying)
      expect((await listScriptEntries(lyingPath)).status).toBe('broken')
    } finally {
      await rm(dir, { recursive: true, force: true })
    }
  })

  it('leaves an entry it cannot check (declared size over the cap) as ok rather than broken', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'sims-scripts-uncheckable-'))
    try {
      const zip = Buffer.from(zipSync({ 'mod/c.pyc': [new TextEncoder().encode('y = 2\n'), { level: 0 }] }))
      const [entry] = centralEntries(zip)
      zip.writeUInt32LE(0xfffffff0, entry! + 24) // claims ~4 GB uncompressed: too big to check, not proof of damage
      const file = join(dir, 'huge-claim.ts4script')
      await writeFile(file, zip)
      expect(await listScriptEntries(file)).toEqual({ status: 'ok', entries: ['mod/c.pyc'] })
    } finally {
      await rm(dir, { recursive: true, force: true })
    }
  })

  it('finds the real end record when the zip comment holds its signature', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'sims-scripts-comment-'))
    try {
      const zip = Buffer.from(zipSync({ 'mod/d.pyc': [new TextEncoder().encode('z = 3\n'.repeat(20)), { level: 0 }] }))
      const dataAt = 30 + zip.readUInt16LE(26) + zip.readUInt16LE(28)
      zip[dataAt + 2] = zip[dataAt + 2]! ^ 0xff // damaged payload
      // A comment holding the end record's signature near its end, where a plain last-match search finds it.
      const comment = Buffer.concat([Buffer.from('made by '), Buffer.from([0x50, 0x4b, 0x05, 0x06]), Buffer.from('abcd')])
      const eocd = zip.length - 22
      zip.writeUInt16LE(comment.length, eocd + 20)
      const file = join(dir, 'comment.ts4script')
      await writeFile(file, Buffer.concat([zip, comment]))
      const result = await listScriptEntries(file)
      expect(result.status).toBe('broken')
      expect(result.status === 'broken' && result.detail).toMatch(/CRC/)
    } finally {
      await rm(dir, { recursive: true, force: true })
    }
  })

  it('inflates each local entry once, however many directory entries point at it', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'sims-scripts-alias-'))
    try {
      // A deflate stream of empty stored blocks: about 5 MB of input that inflates to nothing.
      const stream = Buffer.concat([Buffer.alloc(5 * 1_000_000, 0).map((_, i) => [0x00, 0x00, 0x00, 0xff, 0xff][i % 5]!), Buffer.from([0x03, 0x00])])
      const name = Buffer.from('a.pyc')
      const local = Buffer.alloc(30)
      local.writeUInt32LE(0x04034b50, 0)
      local.writeUInt16LE(20, 4)
      local.writeUInt16LE(8, 8) // deflate
      local.writeUInt32LE(0, 14) // CRC of nothing
      local.writeUInt32LE(stream.length, 18)
      local.writeUInt32LE(0, 22)
      local.writeUInt16LE(name.length, 26)
      const aliases = 2000 // 10 GB of inflating if each alias were inflated again
      const central: Buffer[] = []
      for (let i = 0; i < aliases; i += 1) {
        const entryName = Buffer.from(`a${i}.pyc`)
        const c = Buffer.alloc(46)
        c.writeUInt32LE(0x02014b50, 0)
        c.writeUInt16LE(20, 4)
        c.writeUInt16LE(20, 6)
        c.writeUInt16LE(8, 10)
        c.writeUInt32LE(0, 16)
        c.writeUInt32LE(stream.length, 20)
        c.writeUInt32LE(0, 24)
        c.writeUInt16LE(entryName.length, 28)
        c.writeUInt32LE(0, 42) // every entry points at the one local header
        central.push(c, entryName)
      }
      const head = Buffer.concat([local, name, stream])
      const dirBytes = Buffer.concat(central)
      const eocd = Buffer.alloc(22)
      eocd.writeUInt32LE(0x06054b50, 0)
      eocd.writeUInt16LE(aliases, 8)
      eocd.writeUInt16LE(aliases, 10)
      eocd.writeUInt32LE(dirBytes.length, 12)
      eocd.writeUInt32LE(head.length, 16)
      const file = join(dir, 'aliased.ts4script')
      await writeFile(file, Buffer.concat([head, dirBytes, eocd]))
      const started = Date.now()
      await listScriptEntries(file)
      expect(Date.now() - started).toBeLessThan(5_000)
    } finally {
      await rm(dir, { recursive: true, force: true })
    }
  }, 60_000)

  it('returns unreadable when the script file cannot be opened', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'sims-scripts-missing-'))
    try {
      const result = await listScriptEntries(join(dir, 'missing.ts4script'))
      expect(result.status).toBe('unreadable')
    } finally {
      await rm(dir, { recursive: true, force: true })
    }
  })

  it('respects a shared scan-wide CRC inflation budget (Ember #2 M3)', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'sims-scripts-budget-'))
    try {
      const payload = new TextEncoder().encode('x = 1\n'.repeat(100)) // 600 bytes
      const zip = Buffer.from(zipSync({ 'mod/a.pyc': [payload, { level: 9 }] }))
      // Corrupt a payload byte so CRC would fail IF checked.
      const dataAt = 30 + zip.readUInt16LE(26) + zip.readUInt16LE(28)
      zip[dataAt + 2] = zip[dataAt + 2]! ^ 0xff
      const file = join(dir, 'damaged.ts4script')
      await writeFile(file, zip)

      // With enough budget, CRC mismatch is caught.
      const enoughBudget = { remainingOutputBytes: 10_000, remainingInputBytes: 10_000 }
      expect((await listScriptEntries(file, { crcBudget: enoughBudget })).status).toBe('broken')
      expect(enoughBudget.remainingOutputBytes).toBeLessThan(10_000)

      // With exhausted budget, inflation is skipped cleanly (leaves archive unchecked rather than inflating over budget).
      const tinyBudget = { remainingOutputBytes: 100, remainingInputBytes: 100 }
      expect(await listScriptEntries(file, { crcBudget: tinyBudget })).toEqual({ status: 'ok', entries: ['mod/a.pyc'] })
    } finally {
      await rm(dir, { recursive: true, force: true })
    }
  })
})

// @vitest-environment node
import { createHash } from 'node:crypto'
import { chmod, lstat, mkdir, mkdtemp, readdir, readFile, rm, symlink, utimes, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import type { SaveCopy } from '../../shared/model.ts'
import { classifySaveCloudState, isOnlineOnlyBlocks } from './cloud.ts'
import {
  readSaveHealth,
  SAVE_HEALTH_CAPS,
  toSaveFactSlots,
  type SaveHealthFsPort,
  type SaveHealthStatInfo
} from './index.ts'
import { classifyOddSaveName } from './list.ts'

const roots: string[] = []
afterEach(async () => {
  while (roots.length > 0) {
    const dir = roots.pop()!
    // Restore write permissions before cleanup in case a test chmod'd files read-only.
    try {
      await chmod(dir, 0o755)
      const saves = join(dir, 'saves')
      await chmod(saves, 0o755)
      for (const name of await readdir(saves)) {
        try {
          await chmod(join(saves, name), 0o644)
        } catch {
          // Ignore symlinks or already-removed entries
        }
      }
    } catch {
      // Directory may not have saves/
    }
    await rm(dir, { recursive: true, force: true })
  }
})

interface FileSnapshot {
  name: string
  isSymlink: boolean
  size: number
  mtimeMs: number
  mode: number
  sha256: string | null
}

async function snapshotDir(dir: string): Promise<FileSnapshot[]> {
  const names = (await readdir(dir)).sort()
  const out: FileSnapshot[] = []
  for (const name of names) {
    const full = join(dir, name)
    const info = await lstat(full)
    const isSymlink = info.isSymbolicLink()
    const sha256 =
      !isSymlink && info.isFile()
        ? createHash('sha256').update(await readFile(full)).digest('hex')
        : null
    out.push({
      name,
      isSymlink,
      size: info.size,
      mtimeMs: info.mtimeMs,
      mode: info.mode,
      sha256
    })
  }
  return out
}

function fakeStat(
  size: number,
  iso: string,
  opts: { blocks?: number; isFile?: boolean; isSymbolicLink?: boolean } = {}
): SaveHealthStatInfo {
  return {
    size,
    blocks: opts.blocks ?? Math.max(8, Math.ceil(size / 512)),
    mtime: new Date(iso),
    isFile: () => opts.isFile ?? true,
    isSymbolicLink: () => opts.isSymbolicLink ?? false
  }
}

function makeStrictPort(
  entries: Record<string, SaveHealthStatInfo | Error>
): { port: SaveHealthFsPort; calls: string[] } {
  const calls: string[] = []
  const target: SaveHealthFsPort = {
    async readdir() {
      calls.push('readdir')
      return Object.keys(entries)
    },
    async lstat(filePath: string) {
      const base = filePath.split(/[\\/]/).at(-1)!
      calls.push(`lstat:${base}`)
      const entry = entries[base]
      if (entry === undefined) throw Object.assign(new Error('ENOENT'), { code: 'ENOENT' })
      if (entry instanceof Error) throw entry
      return entry
    }
  }
  // Proxy ensures ONLY readdir and lstat can ever be accessed on the port.
  const port = new Proxy(target, {
    get(obj, prop) {
      if (prop === 'readdir' || prop === 'lstat') return obj[prop]
      throw new TypeError(`savehealth accessed forbidden fs port member: ${String(prop)}`)
    }
  })
  return { port, calls }
}

function makeCopy(overrides: Partial<SaveCopy> & Pick<SaveCopy, 'id' | 'at' | 'saves'>): SaveCopy {
  return {
    reason: 'by-hand',
    gameVersion: '1.130.60.1030',
    trayFiles: 4,
    bytes: overrides.saves.reduce((sum, s) => sum + s.bytes, 0),
    status: 'checked',
    ...overrides
  }
}

describe('Tier 1a Save Health read-only guarantees (§2, §5.4)', () => {
  it('uses ONLY readdir and lstat on an injected strict port and handles per-file lstat errors', async () => {
    const { port, calls } = makeStrictPort({
      'Slot_00000002.save': fakeStat(12_000_000, '2026-12-06T12:00:00.000Z'),
      'Slot_00000002.save.ver0': fakeStat(11_500_000, '2026-12-05T12:00:00.000Z'),
      'Slot_00000002.save.ver1': Object.assign(new Error('EACCES'), { code: 'EACCES' }),
      'Slot_00000002.save.ver2': fakeStat(11_000_000, '2026-12-04T12:00:00.000Z'),
      'scratch': fakeStat(0, '2026-12-06T12:00:00.000Z', { isFile: false }),
      'notes.txt': fakeStat(128, '2026-12-06T12:00:00.000Z')
    })

    const report = await readSaveHealth({
      folderPath: '/fake/The Sims 4',
      inOneDrive: false,
      gameRunning: 'not-running',
      fs: port
    })

    expect(report.status).toBe('done')
    if (report.status !== 'done') return
    expect(report.slots).toHaveLength(1)
    expect(report.slots[0]!.slot).toBe('00000002')
    expect(report.slots[0]!.versionCount).toBe(2)
    expect(report.slots[0]!.versions[0]?.bytes).toBe(11_500_000)
    expect(report.slots[0]!.versions[1]).toBeNull()
    expect(report.slots[0]!.versions[2]?.bytes).toBe(11_000_000)
    // Non-slot entries like scratch and notes.txt are not even lstat'd
    expect(calls).toEqual([
      'readdir',
      'lstat:Slot_00000002.save',
      'lstat:Slot_00000002.save.ver0',
      'lstat:Slot_00000002.save.ver1',
      'lstat:Slot_00000002.save.ver2'
    ])
  })

  it('leaves real saves/ untouched, skips symlinks, leaks zero file content strings, and works when chmod read-only', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'sims-helper-savehealth-ro-'))
    roots.push(dir)
    const saves = join(dir, 'saves')
    const outside = join(dir, 'outside.save')
    await mkdir(saves, { recursive: true })
    await mkdir(join(saves, 'scratch'), { recursive: true })

    const secretMarker = 'PRIVATE_HOUSEHOLD_MARKER_LILA_9981'
    await writeFile(join(saves, 'Slot_00000002.save'), `DBPF${secretMarker}${'x'.repeat(2048)}`)
    await writeFile(join(saves, 'Slot_00000002.save.ver0'), `DBPF${secretMarker}${'y'.repeat(1024)}`)
    await writeFile(join(saves, 'Slot_00000002 - Copy.save'), `DBPF${secretMarker}${'z'.repeat(512)}`)
    await writeFile(outside, `OUTSIDE_${secretMarker}`)
    await symlink(outside, join(saves, 'Slot_00000009.save'))

    const tLive = new Date('2026-12-06T15:00:00.000Z')
    const tVer0 = new Date('2026-12-05T15:00:00.000Z')
    await utimes(join(saves, 'Slot_00000002.save'), tLive, tLive)
    await utimes(join(saves, 'Slot_00000002.save.ver0'), tVer0, tVer0)

    const before = await snapshotDir(saves)

    // Make saves/ and its regular files read-only on POSIX so any write attempt fails loudly.
    if (process.platform !== 'win32') {
      await chmod(join(saves, 'Slot_00000002.save'), 0o444)
      await chmod(join(saves, 'Slot_00000002.save.ver0'), 0o444)
      await chmod(join(saves, 'Slot_00000002 - Copy.save'), 0o444)
      await chmod(saves, 0o555)
    }

    const report = await readSaveHealth({
      folderPath: dir,
      inOneDrive: false,
      gameRunning: 'not-running'
    })

    // Restore modes before snapshotting so modes match `before`
    if (process.platform !== 'win32') {
      await chmod(saves, 0o755)
      await chmod(join(saves, 'Slot_00000002.save'), before.find((f) => f.name === 'Slot_00000002.save')!.mode)
      await chmod(
        join(saves, 'Slot_00000002.save.ver0'),
        before.find((f) => f.name === 'Slot_00000002.save.ver0')!.mode
      )
      await chmod(
        join(saves, 'Slot_00000002 - Copy.save'),
        before.find((f) => f.name === 'Slot_00000002 - Copy.save')!.mode
      )
    }

    const after = await snapshotDir(saves)
    expect(after).toEqual(before)

    expect(report.status).toBe('done')
    if (report.status !== 'done') return
    // Symlink Slot_00000009.save was skipped via lstat
    expect(report.slots.map((s) => s.slot)).toEqual(['00000002'])
    expect(report.oddNames).toHaveLength(1)
    expect(report.oddNames[0]!.kind).toBe('copy-suffix')
    // Zero file content leaked anywhere in serialized output
    expect(JSON.stringify(report)).not.toContain(secretMarker)
  })

  it('returns empty totals when saves/ does not exist and off:error on unexpected readdir failure', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'sims-helper-savehealth-empty-'))
    roots.push(dir)

    const empty = await readSaveHealth({
      folderPath: dir,
      inOneDrive: false,
      gameRunning: 'not-running'
    })
    expect(empty.status).toBe('done')
    if (empty.status === 'done') {
      expect(empty.slots).toEqual([])
      expect(empty.oddNames).toEqual([])
      expect(empty.totals.slots).toBe(0)
    }

    const failed = await readSaveHealth({
      folderPath: '/boom',
      inOneDrive: false,
      gameRunning: 'not-running',
      fs: {
        readdir: async () => {
          throw Object.assign(new Error('EACCES'), { code: 'EACCES' })
        },
        lstat: async () => fakeStat(0, '2026-12-06T00:00:00.000Z')
      }
    })
    expect(failed).toEqual({ status: 'off', why: 'error' })
  })
})

describe('Tier 1a Save Health series, size notes, .ver health, odd names, and cloud state (§3.2)', () => {
  it.each(['Slot_00000002.save', 'Slot_00000002.save.ver0'])(
    'keeps a fresh saved copy visible when its size and date match %s',
    async (fileName) => {
      const bytes = 20_000_000
      const savedAt = '2026-12-06T12:00:00.000Z'
      const { port } = makeStrictPort({ [fileName]: fakeStat(bytes, savedAt) })
      const copy = makeCopy({
        id: 'copy-fresh',
        at: '2026-12-06T12:01:00.000Z',
        saves: [{ name: 'Slot_00000002.save', bytes, savedAt, sha256: 'a'.repeat(64) }]
      })
      const report = await readSaveHealth({
        folderPath: '/sims',
        inOneDrive: false,
        gameRunning: 'not-running',
        copies: [copy],
        fs: port
      })

      expect(toSaveFactSlots(report)[0]?.copies).toEqual([{ bytes, modifiedAt: savedAt }])
      if (report.status !== 'done') return
      expect(report.slots[0]!.series).toHaveLength(1)
    }
  )

  it('ignores broken copies both as backup evidence and as a baseline for save-size warnings', async () => {
    const name = 'Slot_00000002.save'
    const savedAt = '2026-12-06T12:00:00.000Z'
    const current = { name, bytes: 12_000_000, savedAt, sha256: 'a'.repeat(64) }
    const older = { ...current, bytes: 80_000_000, savedAt: '2026-12-05T12:00:00.000Z' }
    const { port } = makeStrictPort({ [name]: fakeStat(current.bytes, savedAt) })
    const copies = [current, older].map((row, i) =>
      makeCopy({ id: 'broken-' + i, at: row.savedAt, saves: [row], status: 'broken' })
    )
    const input = { folderPath: '/sims', inOneDrive: false, gameRunning: 'not-running', fs: port } as const
    const report = await readSaveHealth({ ...input, copies })
    expect(toSaveFactSlots(report)[0]?.copies).toBeUndefined()
    expect(report).toMatchObject({
      status: 'done',
      slots: [{ series: [{ source: 'live', copyId: null, gameVersion: null }], sizeNotes: [] }]
    })

    const checked = makeCopy({ id: 'checked', at: savedAt, saves: [current], gameVersion: '1.130.1' })
    const mixed = await readSaveHealth({ ...input, copies: [...copies, checked] })
    expect(toSaveFactSlots(mixed)[0]?.copies).toEqual([{ bytes: current.bytes, modifiedAt: savedAt }])
    expect(mixed).toMatchObject({
      status: 'done',
      slots: [{ series: [{ source: 'live', copyId: checked.id, gameVersion: checked.gameVersion }], sizeNotes: [] }]
    })
  })

  it('combines live + .ver0..4 + save-copy rows newest first, de-duplicating by (savedAt, bytes)', async () => {
    const { port } = makeStrictPort({
      'Slot_00000002.save': fakeStat(20_000_000, '2026-12-06T12:00:00.000Z'),
      'Slot_00000002.save.ver0': fakeStat(18_000_000, '2026-12-05T12:00:00.000Z'),
      'Slot_00000002.save.ver1': fakeStat(16_000_000, '2026-12-04T12:00:00.000Z')
    })

    const copies: SaveCopy[] = [
      // Exact duplicate of live save (same savedAt and bytes) -> merged onto live point
      makeCopy({
        id: 'copy-new',
        at: '2026-12-06T13:00:00.000Z',
        gameVersion: '1.130.60.1030',
        saves: [
          {
            name: 'Slot_00000002.save',
            bytes: 20_000_000,
            sha256: 'a'.repeat(64),
            savedAt: '2026-12-06T12:00:00Z' // non-millisecond ISO still dedups
          }
        ]
      }),
      // Duplicate older copy rows across two copies -> kept once
      makeCopy({
        id: 'copy-old-2',
        at: '2026-11-15T10:00:00.000Z',
        gameVersion: '1.129.10.1030',
        saves: [
          {
            name: 'Slot_00000002.save',
            bytes: 12_000_000,
            sha256: 'b'.repeat(64),
            savedAt: '2026-11-10T09:00:00.000Z'
          }
        ]
      }),
      makeCopy({
        id: 'copy-old-1',
        at: '2026-11-10T10:00:00.000Z',
        gameVersion: '1.129.10.1030',
        saves: [
          {
            name: 'Slot_00000002.save',
            bytes: 12_000_000,
            sha256: 'b'.repeat(64),
            savedAt: '2026-11-10T09:00:00.000Z'
          }
        ]
      })
    ]

    const report = await readSaveHealth({
      folderPath: '/sims',
      inOneDrive: false,
      gameRunning: 'not-running',
      copies,
      fs: port
    })

    expect(report.status).toBe('done')
    if (report.status !== 'done') return
    const slot = report.slots[0]!
    expect(slot.series).toEqual([
      {
        source: 'live',
        bytes: 20_000_000,
        savedAt: '2026-12-06T12:00:00.000Z',
        verIndex: null,
        copyId: 'copy-new',
        gameVersion: '1.130.60.1030'
      },
      {
        source: 'ver',
        bytes: 18_000_000,
        savedAt: '2026-12-05T12:00:00.000Z',
        verIndex: 0,
        copyId: null,
        gameVersion: null
      },
      {
        source: 'ver',
        bytes: 16_000_000,
        savedAt: '2026-12-04T12:00:00.000Z',
        verIndex: 1,
        copyId: null,
        gameVersion: null
      },
      {
        source: 'copy',
        bytes: 12_000_000,
        savedAt: '2026-11-10T09:00:00.000Z',
        verIndex: null,
        copyId: 'copy-old-2',
        gameVersion: '1.129.10.1030'
      }
    ])

    // Adapter produces clean SaveFactSlot[] for SaveFacts.tsx
    const factSlots = toSaveFactSlots(report)
    expect(factSlots).toHaveLength(1)
    expect(factSlots[0]!.now).toEqual({ bytes: 20_000_000, modifiedAt: '2026-12-06T12:00:00.000Z' })
    expect(factSlots[0]!.earlier).toHaveLength(5)
    expect(factSlots[0]!.earlier[0]).toEqual({ bytes: 18_000_000, modifiedAt: '2026-12-05T12:00:00.000Z' })
    expect(factSlots[0]!.earlier[2]).toBeNull()
    expect(factSlots[0]!.copies).toEqual([
      { bytes: 20_000_000, modifiedAt: '2026-12-06T12:00:00.000Z' },
      { bytes: 12_000_000, modifiedAt: '2026-11-10T09:00:00.000Z' }
    ])
  })

  it('computes empty, drop, jump, and slow-growth notes when game is closed, and suppresses live notes when game is open', async () => {
    const MiB = 1024 * 1024
    const { port } = makeStrictPort({
      // Slot 2: sudden drop (10 MiB -> 3 MiB)
      'Slot_00000002.save': fakeStat(3 * MiB, '2026-12-06T12:00:00.000Z'),
      'Slot_00000002.save.ver0': fakeStat(10 * MiB, '2026-12-05T12:00:00.000Z'),
      // Slot 3: sudden jump (20 MiB -> 50 MiB, >= 1.5x and >= +25 MiB) AND slow growth over 40 days (10 -> 50)
      'Slot_00000003.save': fakeStat(50 * MiB, '2026-12-06T10:00:00.000Z'),
      'Slot_00000003.save.ver0': fakeStat(20 * MiB, '2026-12-05T10:00:00.000Z'),
      // Slot 4: empty 0-byte live save
      'Slot_00000004.save': fakeStat(0, '2026-12-06T09:00:00.000Z')
    })

    const copies: SaveCopy[] = [
      makeCopy({
        id: 'copy-oct',
        at: '2026-10-20T10:00:00.000Z',
        saves: [
          {
            name: 'Slot_00000003.save',
            bytes: 10 * MiB,
            sha256: 'c'.repeat(64),
            savedAt: '2026-10-20T10:00:00.000Z'
          }
        ]
      })
    ]

    const closed = await readSaveHealth({
      folderPath: '/sims',
      inOneDrive: false,
      gameRunning: 'not-running',
      copies,
      fs: port
    })
    expect(closed.status).toBe('done')
    if (closed.status !== 'done') return

    const s2 = closed.slots.find((s) => s.slot === '00000002')!
    expect(s2.sizeNotes.map((n) => n.kind)).toEqual(['drop'])

    const s3 = closed.slots.find((s) => s.slot === '00000003')!
    expect(s3.sizeNotes.map((n) => n.kind)).toEqual(['jump', 'slow-growth'])

    const s4 = closed.slots.find((s) => s.slot === '00000004')!
    expect(s4.sizeNotes).toEqual([{ kind: 'empty', bytes: 0 }])

    // While the game is running (or unknown), notes involving the live file are suppressed
    for (const state of ['running', 'unknown'] as const) {
      const whileOpen = await readSaveHealth({
        folderPath: '/sims',
        inOneDrive: false,
        gameRunning: state,
        copies,
        fs: port
      })
      expect(whileOpen.status).toBe('done')
      if (whileOpen.status !== 'done') return
      expect(whileOpen.slots.find((s) => s.slot === '00000002')!.sizeNotes).toEqual([])
      expect(whileOpen.slots.find((s) => s.slot === '00000004')!.sizeNotes).toEqual([])
      // Slot 3 still has historical ver0 (20 MiB) vs oct copy (10 MiB, 46 days) -> slow-growth only (no live jump)
      expect(whileOpen.slots.find((s) => s.slot === '00000003')!.sizeNotes.map((n) => n.kind)).toEqual([
        'slow-growth'
      ])
    }
  })

  it('detects .ver health (orphan, empty-version, gap, out-of-order) and odd filenames', async () => {
    const { port } = makeStrictPort({
      // Slot 2: gap (missing ver1), empty ver2, out-of-order ver3 newer than ver0
      'Slot_00000002.save': fakeStat(8_000_000, '2026-12-06T12:00:00.000Z'),
      'Slot_00000002.save.ver0': fakeStat(7_000_000, '2026-12-04T12:00:00.000Z'),
      'Slot_00000002.save.ver2': fakeStat(0, '2026-12-03T12:00:00.000Z'),
      'Slot_00000002.save.ver3': fakeStat(6_000_000, '2026-12-05T12:00:00.000Z'),
      // Slot 7: orphan .ver0 with no live Slot_00000007.save
      'Slot_00000007.save.ver0': fakeStat(5_000_000, '2026-12-01T12:00:00.000Z'),
      // Odd names
      'Slot_00000002 - Copy.save': fakeStat(7_000_000, '2026-12-05T08:00:00.000Z'),
      'Slot_00000002 (1).save': fakeStat(7_000_000, '2026-12-05T07:00:00.000Z'),
      'Slot_00000002-DESKTOP-ABC.save': fakeStat(7_000_000, '2026-12-05T06:00:00.000Z'),
      'Slot_00000002.save.bak': fakeStat(7_000_000, '2026-12-05T05:00:00.000Z'),
      'Slot_00000002.save.tmp': fakeStat(1024, '2026-12-05T04:00:00.000Z'),
      'Slot_00000002.save.ver5': fakeStat(6_000_000, '2026-12-05T03:00:00.000Z')
    })

    const report = await readSaveHealth({
      folderPath: '/sims',
      inOneDrive: true,
      gameRunning: 'not-running',
      platform: 'win32',
      fs: port
    })

    expect(report.status).toBe('done')
    if (report.status !== 'done') return

    const s2 = report.slots.find((s) => s.slot === '00000002')!
    expect(s2.verHealth).toEqual([
      { kind: 'empty-version', verIndices: [2] },
      { kind: 'gap', verIndices: [1] },
      { kind: 'out-of-order', verIndices: [3] }
    ])

    const s7 = report.slots.find((s) => s.slot === '00000007')!
    expect(s7.live).toBeNull()
    expect(s7.verHealth).toEqual([{ kind: 'older-versions-without-save', verIndices: [0] }])

    expect(report.oddNames.map((o) => [o.fileName, o.kind])).toEqual([
      ['Slot_00000002 (1).save', 'copy-suffix'],
      ['Slot_00000002 - Copy.save', 'copy-suffix'],
      ['Slot_00000002-DESKTOP-ABC.save', 'device-conflict'],
      ['Slot_00000002.save.bak', 'temp-or-backup'],
      ['Slot_00000002.save.tmp', 'temp-or-backup'],
      ['Slot_00000002.save.ver5', 'other']
    ])

    expect(classifyOddSaveName('Slot_00000002 - Copy.save')).toBe('copy-suffix')
    expect(report.totals.slots).toBe(1)
    expect(report.totals.slotsWithVersions).toBe(1)
    expect(report.totals.versionFiles).toBe(4)
    expect(report.totals.oddNameFiles).toBe(6)
  })

  it('classifies OneDrive online-only files strictly via size >= 65536 && blocks === 0 on Windows in OneDrive', async () => {
    expect(isOnlineOnlyBlocks(SAVE_HEALTH_CAPS.cloudMinBytes, 0)).toBe(true)
    expect(isOnlineOnlyBlocks(SAVE_HEALTH_CAPS.cloudMinBytes - 1, 0)).toBe(false)
    expect(isOnlineOnlyBlocks(SAVE_HEALTH_CAPS.cloudMinBytes, 128)).toBe(false)
    expect(classifySaveCloudState(100_000, 0, { inOneDrive: false, platform: 'win32' })).toBe('not-checked')
    expect(classifySaveCloudState(100_000, 0, { inOneDrive: true, platform: 'darwin' })).toBe('not-checked')
    expect(classifySaveCloudState(100_000, 0, { inOneDrive: true, platform: 'win32' })).toBe('online-only')
    expect(classifySaveCloudState(100_000, 16, { inOneDrive: true, platform: 'win32' })).toBe('local')

    const { port } = makeStrictPort({
      'Slot_00000002.save': fakeStat(100_000, '2026-12-06T12:00:00.000Z', { blocks: 0 }),
      'Slot_00000002.save.ver0': fakeStat(100_000, '2026-12-05T12:00:00.000Z', { blocks: 200 }),
      'Slot_00000003.save': fakeStat(40_000, '2026-12-06T11:00:00.000Z', { blocks: 0 })
    })

    const report = await readSaveHealth({
      folderPath: '/OneDrive/The Sims 4',
      inOneDrive: true,
      gameRunning: 'not-running',
      platform: 'win32',
      fs: port
    })

    expect(report.status).toBe('done')
    if (report.status !== 'done') return
    expect(report.slots.find((s) => s.slot === '00000002')!.live?.onlineOnly).toBe(true)
    expect(report.slots.find((s) => s.slot === '00000002')!.hasOnlineOnly).toBe(true)
    expect(report.slots.find((s) => s.slot === '00000003')!.live?.onlineOnly).toBe(false)
    expect(report.totals.onlineOnlyFiles).toBe(1)
  })

  it('spots duplicate live slots using only current checked SaveCopy manifests (zero file reads)', async () => {
    const sharedHash = 'd'.repeat(64)
    const { port } = makeStrictPort({
      'Slot_00000002.save': fakeStat(15_000_000, '2026-12-06T12:00:00.000Z'),
      'Slot_00000003.save': fakeStat(15_000_000, '2026-12-06T11:00:00.000Z'),
      'Slot_00000004.save': fakeStat(15_000_000, '2026-12-06T10:00:00.000Z')
    })

    const copies: SaveCopy[] = [
      makeCopy({
        id: 'copy-current',
        at: '2026-12-06T12:30:00.000Z',
        saves: [
          {
            name: 'Slot_00000002.save',
            bytes: 15_000_000,
            sha256: sharedHash,
            savedAt: '2026-12-06T12:00:00.000Z'
          },
          {
            name: 'Slot_00000003.save',
            bytes: 15_000_000,
            sha256: sharedHash,
            savedAt: '2026-12-06T11:00:00.000Z'
          },
          // Stale mtime for slot 4 -> must not be matched
          {
            name: 'Slot_00000004.save',
            bytes: 15_000_000,
            sha256: sharedHash,
            savedAt: '2026-12-01T10:00:00.000Z'
          }
        ]
      })
    ]

    const report = await readSaveHealth({
      folderPath: '/sims',
      inOneDrive: false,
      gameRunning: 'not-running',
      copies,
      fs: port
    })

    expect(report.status).toBe('done')
    if (report.status !== 'done') return
    expect(report.duplicateSlotGroups).toEqual([['00000002', '00000003']])
  })
})

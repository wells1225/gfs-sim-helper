// @vitest-environment node
import { mkdir, mkdtemp, rm, utimes, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { CORE_CAPS } from '../../shared/corebundle.ts'
import type { Inventory, LogReport, ModFile, SimsFolder } from '../../shared/model.ts'
import { sampleScan } from '../../shared/testing/sample.ts'
import { checkCloudFiles } from './cloud.ts'
import { findEaErrors } from './ea-errors.ts'
import { readSaveSafety } from './index.ts'
import { countVerBackups } from './ver.ts'

const roots: string[] = []
afterEach(async () => {
  while (roots.length > 0) await rm(roots.pop()!, { recursive: true, force: true })
})

function makeFolder(path: string, inOneDrive = false): SimsFolder {
  return {
    path,
    inOneDrive,
    newestFileAt: new Date('2026-12-05T12:00:00.000Z')
  }
}

function makeModFile(relPath: string, bytes: number): ModFile {
  return {
    relPath,
    kind: 'package',
    bytes,
    modifiedAt: '2026-12-05T12:00:00.000Z',
    depth: 0,
    groupId: `file:${relPath}`,
    hash: { status: 'not-needed' },
    dbpf: { status: 'ok', keyCount: 1 }
  }
}

function makeInventory(files: ModFile[] = []): Inventory {
  return {
    ...sampleScan().inventory,
    files,
    groups: []
  }
}

function makeLog(file: string, fileModifiedAt = '2026-12-05T12:00:00.000Z'): LogReport {
  return {
    file,
    kind: 'exception',
    fileModifiedAt,
    createdLocal: null,
    gameVersion: '1.130.60.1030',
    categoryId: null,
    message: 'error',
    count: 1,
    frames: [],
    modHints: [],
    completeness: 'complete'
  }
}

describe('checkCloudFiles (§5.3.2)', () => {
  it('returns not-checked on non-Windows or outside OneDrive', async () => {
    const inv = makeInventory()
    expect(
      await checkCloudFiles({ folder: makeFolder('/sims', true), inventory: inv, platform: 'darwin' })
    ).toEqual({ status: 'not-checked', why: 'not-windows' })

    expect(
      await checkCloudFiles({ folder: makeFolder('/sims', false), inventory: inv, platform: 'win32' })
    ).toEqual({ status: 'not-checked', why: 'not-in-onedrive' })
  })

  it('samples Slot_*.save and Mods files >= cloudMinBytes, counting size >= cloudMinBytes && blocks === 0', async () => {
    const bigBytes = CORE_CAPS.cloudMinBytes + 1024
    const smallBytes = CORE_CAPS.cloudMinBytes - 1
    const inv = makeInventory([
      makeModFile('Hair/cloud_hair.package', bigBytes),
      makeModFile('Hair/local_hair.package', bigBytes),
      makeModFile('Hair/tiny.package', smallBytes),
      makeModFile('CAS/cloud_dress.package', bigBytes),
      makeModFile('CAS/cloud_shoes.package', bigBytes)
    ])

    const statMap: Record<string, { size: number; blocks: number }> = {
      'Slot_00000002.save': { size: bigBytes, blocks: 0 }, // online-only #1
      'Slot_00000003.save': { size: bigBytes, blocks: 128 }, // local
      'cloud_hair.package': { size: bigBytes, blocks: 0 }, // online-only #2
      'local_hair.package': { size: bigBytes, blocks: 256 }, // local
      'cloud_dress.package': { size: bigBytes, blocks: 0 }, // online-only #3
      'cloud_shoes.package': { size: bigBytes, blocks: 0 } // online-only #4 (capped at 3 examples)
    }

    const result = await checkCloudFiles({
      folder: makeFolder('/OneDrive/The Sims 4', true),
      inventory: inv,
      platform: 'win32',
      readdir: async () => ['Slot_00000002.save', 'Slot_00000003.save', 'Slot_00000002.save.ver0'],
      stat: async (p) => {
        const base = p.split(/[\\/]/).at(-1)!
        const entry = statMap[base]
        if (!entry) throw Object.assign(new Error('ENOENT'), { code: 'ENOENT' })
        return { isFile: () => true, size: entry.size, blocks: entry.blocks }
      }
    })

    expect(result).toEqual({
      status: 'checked',
      sampled: 6,
      onlineOnly: 4,
      examples: ['saves/Slot_00000002.save', 'Mods/Hair/cloud_hair.package', 'Mods/CAS/cloud_dress.package']
    })
  })

  it('returns not-checked: error when every candidate fails stat instead of reporting checked with 0 sampled', async () => {
    const bigBytes = CORE_CAPS.cloudMinBytes + 1024
    const inv = makeInventory([makeModFile('Hair/cloud_hair.package', bigBytes)])
    const result = await checkCloudFiles({
      folder: makeFolder('/OneDrive/The Sims 4', true),
      inventory: inv,
      platform: 'win32',
      readdir: async () => ['Slot_00000002.save'],
      stat: async () => {
        throw Object.assign(new Error('EACCES'), { code: 'EACCES' })
      }
    })
    expect(result).toEqual({ status: 'not-checked', why: 'error' })
  })

  it('reserves sampling headroom for Mods files so >200 saves cannot starve Mods cloud detection', async () => {
    const bigBytes = CORE_CAPS.cloudMinBytes + 1024
    const saveNames = Array.from(
      { length: CORE_CAPS.cloudSampleFiles + 20 },
      (_, i) => `Slot_${(i + 2).toString(16).padStart(8, '0')}.save`
    )
    const inv = makeInventory([makeModFile('CAS/cloud_only.package', bigBytes)])

    const result = await checkCloudFiles({
      folder: makeFolder('/OneDrive/The Sims 4', true),
      inventory: inv,
      platform: 'win32',
      readdir: async () => saveNames,
      stat: async (p) => {
        const isMod = p.endsWith('cloud_only.package')
        return { isFile: () => true, size: bigBytes, blocks: isMod ? 0 : 128 }
      }
    })

    expect(result).toEqual({
      status: 'checked',
      sampled: CORE_CAPS.cloudSampleFiles,
      onlineOnly: 1,
      examples: ['Mods/CAS/cloud_only.package']
    })
  })
})

describe('countVerBackups (§5.3.3)', () => {
  it('counts Slot_*.save slots, how many have .ver0..4 backups, and newestBackupAt', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'sims-helper-ver-'))
    roots.push(dir)
    const saves = join(dir, 'saves')
    await mkdir(saves, { recursive: true })

    await writeFile(join(saves, 'Slot_00000002.save'), 's2')
    await writeFile(join(saves, 'Slot_00000002.save.ver0'), 's2v0')
    await writeFile(join(saves, 'Slot_00000002.save.ver1'), 's2v1')
    await writeFile(join(saves, 'Slot_00000005.save'), 's5')
    await writeFile(join(saves, 'Slot_00000009.save'), 's9')
    await writeFile(join(saves, 'Slot_00000009.save.ver4'), 's9v4')
    // Orphan ver file (no matching .save) does not inflate slotsWithBackups
    await writeFile(join(saves, 'Slot_0000000a.save.ver0'), 'orphan')
    // Out-of-range .ver5 ignored
    await writeFile(join(saves, 'Slot_00000005.save.ver5'), 'ignored')

    const older = new Date('2026-12-01T10:00:00.000Z')
    const newer = new Date('2026-12-04T18:30:00.000Z')
    await utimes(join(saves, 'Slot_00000002.save.ver0'), older, older)
    await utimes(join(saves, 'Slot_00000002.save.ver1'), older, older)
    await utimes(join(saves, 'Slot_00000009.save.ver4'), newer, newer)
    await utimes(join(saves, 'Slot_0000000a.save.ver0'), older, older)

    const result = await countVerBackups(dir)
    expect(result).toEqual({
      slots: 3,
      slotsWithBackups: 2,
      newestBackupAt: newer
    })
  })

  it('returns zeros when saves/ does not exist', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'sims-helper-ver-empty-'))
    roots.push(dir)
    expect(await countVerBackups(dir)).toEqual({
      slots: 0,
      slotsWithBackups: 0,
      newestBackupAt: null
    })
  })
})

describe('findEaErrors (§5.3.4)', () => {
  it('finds 85262c58 in decoded log text and deduplicates by id', async () => {
    const logs = [
      makeLog('lastException_old.txt', '2026-12-04T10:00:00.000Z'),
      makeLog('lastException_new.txt', '2026-12-05T12:00:00.000Z')
    ]
    const texts: Record<string, string> = {
      'lastException_old.txt': 'Launch failed with 85262c58:29f00e76:00000000',
      'lastException_new.txt': 'Failed to load marketplace data (85262C58)'
    }
    const sightings = await findEaErrors('/sims', logs, async (_dir, report) => texts[report.file] ?? null)
    expect(sightings).toEqual([
      {
        id: 'corrupt-marketplace-data',
        code: '85262c58',
        logFile: 'lastException_new.txt'
      }
    ])
  })

  it('does not false-match 85262c58 inside a longer hex string', async () => {
    const logs = [makeLog('lastException.txt')]
    const sightings = await findEaErrors('/sims', logs, async () => 'instance 0xdead85262c58beef')
    expect(sightings).toEqual([])
  })
})

describe('readSaveSafety orchestrator', () => {
  it('returns off: not-ready when disabled and runs all three checks when enabled', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'sims-helper-ss-'))
    roots.push(dir)
    await mkdir(join(dir, 'saves'), { recursive: true })
    await writeFile(join(dir, 'saves', 'Slot_00000002.save'), 'save')
    await writeFile(join(dir, 'saves', 'Slot_00000002.save.ver0'), 'ver0')

    const folder = makeFolder(dir, false)
    const inv = makeInventory()
    const logs = [makeLog('lastException.txt')]

    expect(await readSaveSafety({ folder, inventory: inv, logs, enabled: false })).toEqual({
      status: 'off',
      why: 'not-ready'
    })

    const facts = await readSaveSafety({
      folder,
      inventory: inv,
      logs,
      enabled: true,
      platform: 'win32',
      readLogText: async () => 'Error 85262c58:29f00e76'
    })
    expect(facts.status).toBe('done')
    if (facts.status !== 'done') return
    expect(facts.cloud).toEqual({ status: 'not-checked', why: 'not-in-onedrive' })
    expect(facts.ver?.slots).toBe(1)
    expect(facts.ver?.slotsWithBackups).toBe(1)
    expect(facts.eaErrors).toEqual([
      { id: 'corrupt-marketplace-data', code: '85262c58', logFile: 'lastException.txt' }
    ])
  })
})

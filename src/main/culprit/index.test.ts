// @vitest-environment node
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { CORE_CAPS, type CulpritReport } from '../../shared/corebundle.ts'
import type { Inventory, LogKind, LogReport, ModFile, ModGroup } from '../../shared/model.ts'
import * as reader from '../ccinspector/package/reader.ts'
import { MAKER_FOLDER_PREFIX } from '../maker/install.ts'
import { packDbpf } from '../maker/pack.ts'
import { findCulprits, HELPER_FOLDER_PREFIX } from './index.ts'
import { clearLookupCache } from './lookup.ts'

const LOG_AT = '2026-11-20T20:00:00.000Z'
const OLDER = '2026-11-10T00:00:00.000Z'
const NEWER = '2026-11-25T00:00:00.000Z'
const KEY_TYPE = 0x545ac67a
const INSTANCE = 0x8e6a3f0c1a2b3c4dn

let folderPath = ''
let modsDir = ''

beforeEach(async () => {
  clearLookupCache()
  folderPath = await mkdtemp(join(tmpdir(), 'culprit-find-'))
  modsDir = join(folderPath, 'Mods')
  await mkdir(modsDir, { recursive: true })
})

afterEach(async () => {
  vi.restoreAllMocks()
  await rm(folderPath, { recursive: true, force: true })
})

type FileSpec = { relPath: string; groupId?: string; modifiedAt?: string; keys?: { type: number; instance: bigint }[] }

async function inventoryOf(specs: FileSpec[]): Promise<Inventory> {
  const files: ModFile[] = []
  for (const spec of specs) {
    const groupId = spec.groupId ?? `file:${spec.relPath.toLowerCase()}`
    const base = { relPath: spec.relPath, bytes: 100, modifiedAt: spec.modifiedAt ?? OLDER, hash: { status: 'not-needed' as const }, groupId, depth: spec.relPath.split('/').length - 1 }
    const full = join(modsDir, ...spec.relPath.split('/'))
    await mkdir(dirname(full), { recursive: true })
    if (spec.relPath.endsWith('.package')) {
      const bytes = packDbpf((spec.keys ?? []).map((k) => ({ ...k, group: 0, data: new Uint8Array([7]) })))
      await writeFile(full, bytes)
      files.push({ ...base, bytes: bytes.length, kind: 'package', dbpf: { status: 'ok', keyCount: spec.keys?.length ?? 0 } })
    } else {
      await writeFile(full, 'zip')
      files.push({ ...base, kind: 'script', script: { status: 'ok', entries: [] } })
    }
  }
  const groups = new Map<string, ModGroup>()
  for (const f of files) {
    const g = groups.get(f.groupId) ?? { id: f.groupId, label: f.groupId, source: 'folder' as const, files: [], bytes: 0, hasScript: false, curseForge: null }
    g.files.push(f.relPath)
    groups.set(f.groupId, g)
  }
  return { modsDir, modsDirState: 'present', files, groups: [...groups.values()], resourceCfg: { status: 'missing' }, curseForge: { status: 'not-found' }, skipped: [] }
}

function logReport(file: string, kind: LogKind = 'exception', at = LOG_AT, modHints: string[] = []): LogReport {
  return { file, kind, fileModifiedAt: at, createdLocal: null, gameVersion: null, categoryId: null, message: null, count: 1, frames: [], modHints, completeness: 'complete' }
}

function textsOf(map: Record<string, string>) {
  return async (_folder: string, report: LogReport) => map[report.file] ?? null
}

async function run(inventory: Inventory, logs: LogReport[], texts: Record<string, string>, extra: { now?: () => number } = {}): Promise<CulpritReport> {
  return findCulprits({ folderPath, inventory, logs }, { enabled: true, readText: textsOf(texts), ...extra })
}

function done(report: CulpritReport): Extract<CulpritReport, { status: 'done' }> {
  if (report.status !== 'done') throw new Error(`expected done, got ${JSON.stringify(report)}`)
  return report
}

const KEY_TEXT = `missing resource ${KEY_TYPE.toString(16)}!00000000!${INSTANCE.toString(16)}`

describe('findCulprits gates and off states', () => {
  it('is off: not-ready when enabled is false', async () => {
    const inventory = await inventoryOf([])
    expect(await findCulprits({ folderPath, inventory, logs: [logReport('a.txt')] }, { enabled: false })).toEqual({
      status: 'off',
      why: 'not-ready'
    })
  })

  it('is off: no-logs without error logs (a crash log carries no clue)', async () => {
    const inventory = await inventoryOf([])
    expect(await run(inventory, [], {})).toEqual({ status: 'off', why: 'no-logs' })
    expect(await run(inventory, [logReport('lastCrash.txt', 'crash')], {})).toEqual({ status: 'off', why: 'no-logs' })
  })

  it('is off: no-clues when the logs hold nothing to look for, or could not be re-read', async () => {
    const inventory = await inventoryOf([{ relPath: 'a.package' }])
    expect(await run(inventory, [logReport('a.txt')], { 'a.txt': 'RefName: 136725 line 433' })).toEqual({ status: 'off', why: 'no-clues' })
    expect(await run(inventory, [logReport('gone.txt')], {})).toEqual({ status: 'off', why: 'no-clues' })
  })

  it('is off: too-many-clues past CORE_CAPS.maxClues', async () => {
    const inventory = await inventoryOf([])
    const ids = Array.from({ length: CORE_CAPS.maxClues + 1 }, (_, i) => `0x${(0x100000000n + BigInt(i)).toString(16)}`)
    expect(await run(inventory, [logReport('a.txt')], { 'a.txt': ids.join(' ') })).toEqual({ status: 'off', why: 'too-many-clues' })
  })

  it('reads only the newest CORE_CAPS.maxClueLogs error log files, once each', async () => {
    const inventory = await inventoryOf([])
    const logs = Array.from({ length: CORE_CAPS.maxClueLogs + 3 }, (_, i) =>
      logReport(`lastException_${i}.txt`, 'exception', new Date(Date.parse(OLDER) + i * 60_000).toISOString())
    )
    logs.push({ ...logs[logs.length - 1]! }) // two reports in one file
    const read: string[] = []
    await findCulprits({ folderPath, inventory, logs }, {
      enabled: true,
      readText: async (_f, r) => (read.push(r.file), '')
    })
    expect(read).toHaveLength(CORE_CAPS.maxClueLogs)
    expect(read[0]).toBe(`lastException_${CORE_CAPS.maxClueLogs + 2}.txt`)
    expect(read).not.toContain('lastException_0.txt')
  })
})

describe('findCulprits hits', () => {
  it('names a file the error report names (named-in-log), with lookup not-needed', async () => {
    const inventory = await inventoryOf([{ relPath: 'Hair/long_hair.package', groupId: 'dir:hair' }, { relPath: 'b.package' }])
    const report = done(await run(inventory, [logReport('BE-ExceptionReport.html', 'betterExceptions')], {
      'BE-ExceptionReport.html': 'Possible Cause (Confidence: 90%): long_hair.package'
    }))
    expect(report.hits).toEqual([
      {
        relPath: 'Hair/long_hair.package',
        groupId: 'dir:hair',
        match: 'named-in-log',
        clues: [{ kind: 'file-name', text: 'long_hair.package', logFile: 'BE-ExceptionReport.html', logKind: 'betterExceptions' }],
        logFileModifiedAt: new Date(LOG_AT)
      }
    ])
    expect(report).toMatchObject({ ambiguous: 0, cluesSeen: 1, lookup: 'not-needed', packagesRead: 0 })
  })

  it('names the one package that holds a resource key (holds-resource)', async () => {
    const inventory = await inventoryOf([
      { relPath: 'Tuning/override.package', groupId: 'dir:tuning', keys: [{ type: KEY_TYPE, instance: INSTANCE }] },
      { relPath: 'other.package', keys: [{ type: 1, instance: 0x1234567890n }] }
    ])
    const report = done(await run(inventory, [logReport('a.txt')], { 'a.txt': KEY_TEXT }))
    expect(report.hits.map((h) => [h.relPath, h.match])).toEqual([['Tuning/override.package', 'holds-resource']])
    expect(report).toMatchObject({ lookup: 'done', packagesRead: 2, packagesSkipped: 0, ambiguous: 0 })
  })

  it('caps hits at CORE_CAPS.maxHits and clues per hit at 5', async () => {
    const specs: FileSpec[] = Array.from({ length: CORE_CAPS.maxHits + 2 }, (_, i) => ({
      relPath: `p${i}.package`,
      keys: Array.from({ length: 7 }, (_, k) => ({ type: 1, instance: 0x100000000n + BigInt(i * 10 + k) }))
    }))
    const inventory = await inventoryOf(specs)
    const text = specs.flatMap((_, i) => Array.from({ length: 7 }, (_, k) => `0x${(0x100000000n + BigInt(i * 10 + k)).toString(16)}`)).join(' ')
    const report = done(await run(inventory, [logReport('a.txt')], { 'a.txt': text }))
    expect(report.hits).toHaveLength(CORE_CAPS.maxHits)
    for (const hit of report.hits) expect(hit.clues).toHaveLength(5)
  })
})

describe('never a false alarm (§5.1.3)', () => {
  it('rule 1: two files with the same base name raise nothing and count as ambiguous', async () => {
    const inventory = await inventoryOf([{ relPath: 'A/hair.package' }, { relPath: 'B/hair.package' }])
    const report = done(await run(inventory, [logReport('a.txt')], { 'a.txt': 'Mods\\X\\hair.package failed' }))
    expect(report.hits).toEqual([])
    expect(report.ambiguous).toBe(1)
  })

  it('rule 1: prose words that also match another file make the name ambiguous', async () => {
    const inventory = await inventoryOf([{ relPath: 'cozy sofa.package' }, { relPath: 'sofa.package' }])
    const report = done(await run(inventory, [logReport('a.txt')], { 'a.txt': 'could not load cozy sofa.package' }))
    expect(report.hits).toEqual([])
    expect(report.ambiguous).toBe(1)
  })

  it('rule 1: single-word prose suffix never blames an unrelated file when the intended multi-word file is absent (Ember #3 M1)', async () => {
    const inventory = await inventoryOf([{ relPath: 'sofa.package' }])
    const report = done(await run(inventory, [logReport('a.txt')], { 'a.txt': 'Error loading Cozy Sofa.package failed' }))
    expect(report.hits).toEqual([])
  })

  it('rule 1: a key held by packages in two groups raises nothing and counts as ambiguous', async () => {
    const inventory = await inventoryOf([
      { relPath: 'A/one.package', groupId: 'dir:a', keys: [{ type: KEY_TYPE, instance: INSTANCE }] },
      { relPath: 'B/two.package', groupId: 'dir:b', keys: [{ type: KEY_TYPE, instance: INSTANCE }] }
    ])
    const report = done(await run(inventory, [logReport('a.txt')], { 'a.txt': KEY_TEXT }))
    expect(report.hits).toEqual([])
    expect(report.ambiguous).toBe(1)
  })

  it('rule 1: a package that may load but could not be read makes a key hit unprovable', async () => {
    const inventory = await inventoryOf([
      { relPath: 'one.package', keys: [{ type: KEY_TYPE, instance: INSTANCE }] },
      { relPath: 'huge.package', keys: [1, 2, 3].map((i) => ({ type: 1, instance: 0x1234567890n + BigInt(i) })) }
    ])
    const hugeSize = inventory.files.find((f) => f.relPath === 'huge.package')!.bytes
    const real = reader.scanPackageIndexFromHandle
    vi.spyOn(reader, 'scanPackageIndexFromHandle').mockImplementation(async (fh, onEntry, max) =>
      fh.size === hugeSize ? { status: 'too-big', entryCount: CORE_CAPS.maxIndexEntries + 1 } : real(fh, onEntry, max)
    )
    const report = done(await run(inventory, [logReport('a.txt')], { 'a.txt': KEY_TEXT }))
    expect(report.hits).toEqual([])
    expect(report.ambiguous).toBe(1)
    expect(report.packagesSkipped).toBe(1)
  })

  it('rule 2: a file newer than the log raises nothing', async () => {
    const inventory = await inventoryOf([{ relPath: 'long_hair.package', modifiedAt: NEWER }])
    const report = done(await run(inventory, [logReport('a.txt')], { 'a.txt': 'Mods\\long_hair.package' }))
    expect(report.hits).toEqual([])
  })

  it('rule 2: a bad file date never counts', async () => {
    const inventory = await inventoryOf([{ relPath: 'long_hair.package', modifiedAt: 'not a date' }])
    expect(done(await run(inventory, [logReport('a.txt')], { 'a.txt': 'Mods\\long_hair.package' })).hits).toEqual([])
  })

  it('rule 3: a file the log names that is not in this scan raises nothing', async () => {
    const inventory = await inventoryOf([{ relPath: 'present.package' }])
    const report = done(await run(inventory, [logReport('a.txt')], { 'a.txt': 'Mods\\removed.package' }))
    expect(report.hits).toEqual([])
    expect(report.ambiguous).toBe(0)
  })

  it('rule 4: a group logNamesMod already names gets no second card', async () => {
    const inventory = await inventoryOf([{ relPath: 'Wicked/wicked.ts4script', groupId: 'dir:wicked' }])
    const script = inventory.files[0]!
    if (script.kind === 'script') script.script = { status: 'ok', entries: ['wicked_wardrobe/outfit_picker.pyc'] }
    const log = logReport('a.txt', 'exception', LOG_AT, ['c:/users/modauthor/projects/wicked_wardrobe/outfit_picker'])
    const report = done(await run(inventory, [log], { 'a.txt': 'Mods\\Wicked\\wicked.ts4script\\wicked_wardrobe\\outfit_picker.py' }))
    expect(report.hits).toEqual([])
  })

  it('rule 5: a file inside a Sims Helper folder the app installed raises nothing', async () => {
    expect(HELPER_FOLDER_PREFIX).toBe(MAKER_FOLDER_PREFIX)
    const inventory = await inventoryOf([{ relPath: 'Sims Helper - Fast Homework/fast_homework.ts4script' }])
    const report = done(await run(inventory, [logReport('a.txt')], { 'a.txt': 'Mods\\Sims Helper - Fast Homework\\fast_homework.ts4script\\x.py' }))
    expect(report.hits).toEqual([])
  })
})

describe('time and size caps', () => {
  it('over CORE_CAPS.maxLookupMs drops every holds-resource hit and reports out-of-time, keeping name hits', async () => {
    const inventory = await inventoryOf([
      { relPath: 'named.package' },
      ...Array.from({ length: 4 }, (_, i) => ({ relPath: `k${i}.package`, keys: [{ type: KEY_TYPE, instance: INSTANCE + BigInt(i) }] }))
    ])
    let clock = 0
    const now = () => (clock += CORE_CAPS.maxLookupMs / 3)
    const text = `Mods\\named.package\n${[0, 1, 2, 3].map((i) => `${KEY_TYPE.toString(16)}!00000000!${(INSTANCE + BigInt(i)).toString(16)}`).join('\n')}`
    const report = done(await run(inventory, [logReport('a.txt')], { 'a.txt': text }, { now }))
    expect(report.lookup).toBe('out-of-time')
    expect(report.hits.map((h) => h.match)).toEqual(['named-in-log'])
  })

  it('over CORE_CAPS.maxLookupPackages gives too-many-packages with name clues only', async () => {
    const inventory = await inventoryOf([
      { relPath: 'named.package' },
      { relPath: 'holder.package', keys: [{ type: KEY_TYPE, instance: INSTANCE }] }
    ])
    const template = inventory.files.find((f) => f.relPath === 'holder.package')!
    const filler = Array.from({ length: CORE_CAPS.maxLookupPackages }, (_, i) => ({ ...template, relPath: `filler/${i}.package` }))
    const spy = vi.spyOn(reader, 'withPackageFile')
    const report = done(await run({ ...inventory, files: [...inventory.files, ...filler] }, [logReport('a.txt')], {
      'a.txt': `Mods\\named.package\n${KEY_TEXT}`
    }))
    expect(report.lookup).toBe('too-many-packages')
    expect(report.hits.map((h) => h.relPath)).toEqual(['named.package'])
    expect(spy).not.toHaveBeenCalled()
  })
})

// @vitest-environment node
// Unit tests for broken DBPF, zero-byte, truncated, and unreadable package classification.
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { writeDbpf } from '../../../../scripts/fixtures/dbpf.ts'
import type { ModFile, ModGroup } from '../../../shared/model.ts'
import type { InspectedPackage } from '../../ccinspector/package/index.ts'
import { classifyUnreadablePackages, inspectPackageReadability } from './unreadable.ts'

const tempDirs: string[] = []

afterEach(async () => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!
    await rm(dir, { recursive: true, force: true })
  }
})

function makePkgFile(overrides: Partial<Extract<ModFile, { kind: 'package' }>> & { relPath: string }): ModFile {
  return {
    kind: 'package',
    bytes: 512,
    modifiedAt: '2026-01-15T00:00:00.000Z',
    hash: { status: 'not-needed' },
    groupId: 'file:' + overrides.relPath.toLowerCase(),
    depth: overrides.relPath.split('/').length - 1,
    dbpf: { status: 'ok', keyCount: 2 },
    ...overrides
  }
}

function makeInspected(read: InspectedPackage['read'], damaged: boolean): InspectedPackage {
  return {
    read,
    damaged,
    itemsTruncated: false,
    allItemsDecoded: false,
    resourceTypes: [],
    definedItemKeys: [],
    suppliedMeshes: [],
    items: [],
    perf: null
  }
}

describe('classifyUnreadablePackages & inspectPackageReadability', () => {
  it('classifies zero-byte, truncated, broken-dbpf, wrong-game, unreadable, and skips valid/too-big packages', () => {
    const groups: ModGroup[] = [
      {
        id: 'dir:scriptmod',
        label: 'ScriptMod',
        source: 'folder',
        files: ['ScriptMod/broken-addon.package'],
        bytes: 128,
        hasScript: true,
        curseForge: null
      }
    ]
    const files: ModFile[] = [
      makePkgFile({ relPath: 'empty.package', bytes: 0, dbpf: { status: 'broken', problem: 'too-short', detail: '0 bytes' } }),
      makePkgFile({ relPath: 'cut.package', bytes: 32, dbpf: { status: 'broken', problem: 'too-short', detail: 'Package is 32 bytes' } }),
      makePkgFile({ relPath: 'bad-magic.package', bytes: 256, dbpf: { status: 'broken', problem: 'bad-magic', detail: 'Bad magic' } }),
      makePkgFile({ relPath: 'ScriptMod/broken-addon.package', groupId: 'dir:scriptmod', bytes: 128, dbpf: { status: 'broken', problem: 'bad-index', detail: 'Bad flags' } }),
      makePkgFile({ relPath: 'sims3.package', bytes: 512, dbpf: { status: 'wrong-game', major: 2, minor: 0, game: 'sims3' } }),
      makePkgFile({ relPath: 'locked.package', bytes: 512, dbpf: { status: 'unreadable', detail: 'EBUSY' } }),
      makePkgFile({ relPath: 'zlib-damaged.package', bytes: 1024, dbpf: { status: 'ok', keyCount: 3 } }),
      makePkgFile({ relPath: 'huge-merged.package', bytes: 100_000_000, dbpf: { status: 'ok', keyCount: 250_000 } }),
      makePkgFile({ relPath: 'healthy.package', bytes: 2048, dbpf: { status: 'ok', keyCount: 5 } })
    ]

    const inspected = new Map<string, InspectedPackage>([
      ['zlib-damaged.package', makeInspected('broken', true)],
      ['huge-merged.package', makeInspected('too-big', false)],
      ['healthy.package', makeInspected('ok', false)]
    ])

    const res = classifyUnreadablePackages({ files, groups, inspectedByRelPath: inspected })
    expect(res.skippedByCapCount).toBe(1)
    expect(res.counts).toEqual({
      'zero-byte': 1,
      truncated: 1,
      'broken-dbpf': 3,
      'wrong-game': 1,
      unreadable: 1
    })

    const byRel = new Map(res.items.map((item) => [item.relPath, item]))
    expect(byRel.get('empty.package')).toMatchObject({ kind: 'zero-byte', provenDamaged: true, batchEligible: true, preselected: true })
    expect(byRel.get('cut.package')).toMatchObject({ kind: 'truncated', provenDamaged: true, batchEligible: true, preselected: true })
    expect(byRel.get('bad-magic.package')).toMatchObject({ kind: 'broken-dbpf', provenDamaged: true, batchEligible: true, preselected: true })
    // Script mod broken package is eligible, but never pre-selected.
    expect(byRel.get('ScriptMod/broken-addon.package')).toMatchObject({
      kind: 'broken-dbpf',
      partOfScriptMod: true,
      batchEligible: true,
      preselected: false
    })
    expect(byRel.get('zlib-damaged.package')).toMatchObject({ kind: 'broken-dbpf', provenDamaged: true, batchEligible: true })
    // Unreadable and wrong-game are NEVER marked provenDamaged or batchEligible.
    expect(byRel.get('locked.package')).toMatchObject({ kind: 'unreadable', provenDamaged: false, batchEligible: false, preselected: false })
    expect(byRel.get('sims3.package')).toMatchObject({ kind: 'wrong-game', provenDamaged: false, batchEligible: false, preselected: false })
    expect(byRel.has('huge-merged.package')).toBe(false)
    expect(byRel.has('healthy.package')).toBe(false)
  })

  it('probes real files on disk via openForRead without writing or throwing', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'sims-cleanup-unreadable-'))
    tempDirs.push(dir)

    const keys = [{ type: 0x034aeecb, group: 0, instance: 1n }]
    const zeroPath = join(dir, 'zero.package')
    const truncHdrPath = join(dir, 'trunc-hdr.package')
    const truncIdxPath = join(dir, 'trunc-idx.package')
    const badMagicPath = join(dir, 'bad-magic.package')
    const sims3Path = join(dir, 'sims3.package')
    const validPath = join(dir, 'valid.package')

    await writeFile(zeroPath, Buffer.alloc(0))
    await writeFile(truncHdrPath, writeDbpf({ keys, variant: 'truncated-header' }))
    await writeFile(truncIdxPath, writeDbpf({ keys, variant: 'truncated-index' }))
    await writeFile(badMagicPath, writeDbpf({ keys, variant: 'bad-magic' }))
    await writeFile(sims3Path, writeDbpf({ keys, variant: 'sims3' }))
    await writeFile(validPath, writeDbpf({ keys, variant: 'valid' }))

    expect((await inspectPackageReadability(zeroPath)).status).toBe('zero-byte')
    expect((await inspectPackageReadability(truncHdrPath)).status).toBe('truncated')
    expect((await inspectPackageReadability(truncIdxPath)).status).toBe('truncated')
    expect((await inspectPackageReadability(badMagicPath)).status).toBe('broken-dbpf')
    expect((await inspectPackageReadability(sims3Path)).status).toBe('wrong-game')
    expect(await inspectPackageReadability(validPath)).toEqual({ status: 'ok', entryCount: 1 })
    expect((await inspectPackageReadability(join(dir, 'missing.package'))).status).toBe('unreadable')
  })
})

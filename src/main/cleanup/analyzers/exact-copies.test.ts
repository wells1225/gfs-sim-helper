// @vitest-environment node
// Unit tests for exact byte-duplicate grouping and CurseForge-first keep order (Opus #4 §1).
import { describe, expect, it } from 'vitest'
import type { ModFile, ModGroup } from '../../../shared/model.ts'
import { analyzeExactCopies, isBackupFolderName, isBackupFolderPath } from './exact-copies.ts'

function makePackageFile(overrides: Partial<Extract<ModFile, { kind: 'package' }>> & { relPath: string }): ModFile {
  const depth = overrides.relPath.split('/').length - 1
  return {
    kind: 'package',
    bytes: 4096,
    modifiedAt: '2026-01-10T00:00:00.000Z',
    hash: { status: 'not-needed' },
    groupId: 'file:' + overrides.relPath.toLowerCase(),
    depth,
    dbpf: { status: 'ok', keyCount: 4 },
    ...overrides
  }
}

function makeScriptFile(overrides: Partial<Extract<ModFile, { kind: 'script' }>> & { relPath: string }): ModFile {
  const depth = overrides.relPath.split('/').length - 1
  return {
    kind: 'script',
    bytes: 2048,
    modifiedAt: '2026-01-10T00:00:00.000Z',
    hash: { status: 'not-needed' },
    groupId: 'file:' + overrides.relPath.toLowerCase(),
    depth,
    script: { status: 'ok', entries: ['mod.pyc'] },
    ...overrides
  }
}

describe('analyzeExactCopies', () => {
  it('detects backup folder tokens accurately without false positives on normal words', () => {
    expect(isBackupFolderName('Old Backup')).toBe(true)
    expect(isBackupFolderName('BackupCopy')).toBe(true)
    expect(isBackupFolderName('my_old_mods')).toBe(true)
    expect(isBackupFolderName('Household')).toBe(false)
    expect(isBackupFolderName('Gold')).toBe(false)
    expect(isBackupFolderPath('Old/hair.package')).toBe(true)
    expect(isBackupFolderPath('OldBackup.package')).toBe(false) // filename itself, not folder
  })

  it('orders CurseForge copy first even when a loose copy in Old Backup has a later modifiedAt', () => {
    const sha = 'a'.repeat(64)
    const groups: ModGroup[] = [
      {
        id: 'cf:101',
        label: 'Creator Hair',
        source: 'curseforge',
        files: ['CurseForge/Deep/hair.package'],
        bytes: 4096,
        hasScript: false,
        curseForge: { addonId: 101, fileId: 555, fileDate: '2025-11-01T12:00:00.000Z' }
      },
      {
        id: 'dir:old backup',
        label: 'Old Backup',
        source: 'folder',
        files: ['Old Backup/hair.package'],
        bytes: 4096,
        hasScript: false,
        curseForge: null
      }
    ]
    const files: ModFile[] = [
      makePackageFile({
        relPath: 'Old Backup/hair.package',
        modifiedAt: '2026-02-20T00:00:00.000Z',
        hash: { status: 'hashed', sha256: sha },
        groupId: 'dir:old backup'
      }),
      makePackageFile({
        relPath: 'CurseForge/Deep/hair.package',
        modifiedAt: '2025-11-01T12:00:00.000Z',
        hash: { status: 'hashed', sha256: sha },
        groupId: 'cf:101'
      })
    ]
    const pkgIds = new Map([
      ['CurseForge/Deep/hair.package', 'p1'],
      ['Old Backup/hair.package', 'p2']
    ])

    const res = analyzeExactCopies({ files, groups, packageIdByRelPath: pkgIds })
    expect(res.sets).toHaveLength(1)
    expect(res.totalExtraCopies).toBe(1)
    expect(res.totalReclaimableBytes).toBe(4096)
    expect(res.unreadableHashCount).toBe(0)

    const set = res.sets[0]!
    expect(set.suggestedKeepRelPath).toBe('CurseForge/Deep/hair.package')
    expect(set.extraRelPaths).toEqual(['Old Backup/hair.package'])
    expect(set.copies[0]!.suggestedKeep).toBe(true)
    expect(set.copies[0]!.curseForgeFileDate).toBe('2025-11-01T12:00:00.000Z')
    expect(set.copies[0]!.canKeepDifferentCopy).toBe(true)
    expect(set.copies[1]!.extraCopy).toBe(true)
    expect(set.copies[1]!.inBackupFolder).toBe(true)
  })

  it('applies full keep-order tie-breakers: non-backup -> shallower depth -> name', () => {
    const sha = 'b'.repeat(64)
    const files: ModFile[] = [
      makePackageFile({ relPath: 'Backup/a.package', hash: { status: 'hashed', sha256: sha } }),
      makePackageFile({ relPath: 'Sub/Deep/a.package', hash: { status: 'hashed', sha256: sha } }),
      makePackageFile({ relPath: 'Sub/z.package', hash: { status: 'hashed', sha256: sha } }),
      makePackageFile({ relPath: 'Sub/b.package', hash: { status: 'hashed', sha256: sha } })
    ]
    const res = analyzeExactCopies({ files, groups: [] })
    expect(res.sets[0]!.copies.map((c) => c.relPath)).toEqual([
      'Sub/b.package',
      'Sub/z.package',
      'Sub/Deep/a.package',
      'Backup/a.package'
    ])
  })

  it('excludes non-hashed files, archives, and unreadable hashes while counting unreadable hashes', () => {
    const sha = 'c'.repeat(64)
    const files: ModFile[] = [
      makePackageFile({ relPath: 'a.package', hash: { status: 'hashed', sha256: sha } }),
      makePackageFile({ relPath: 'b.package', hash: { status: 'unreadable', detail: 'EACCES' } }),
      makePackageFile({ relPath: 'c.package', hash: { status: 'not-needed' } }),
      {
        kind: 'archive',
        relPath: 'pack.zip',
        bytes: 4096,
        modifiedAt: '2026-01-01T00:00:00.000Z',
        hash: { status: 'hashed', sha256: sha },
        groupId: 'file:pack.zip',
        depth: 0
      },
      makeScriptFile({ relPath: 'ModA/script.ts4script', hash: { status: 'hashed', sha256: 'd'.repeat(64) } }),
      makeScriptFile({ relPath: 'ModB/script.ts4script', hash: { status: 'hashed', sha256: 'd'.repeat(64) } })
    ]

    const res = analyzeExactCopies({ files, groups: [] })
    // a.package has only 1 hashed mod copy (archive excluded, b.package unreadable), so no package set.
    expect(res.sets).toHaveLength(1)
    expect(res.sets[0]!.scriptsOnly).toBe(true)
    expect(res.sets[0]!.copies.every((c) => c.packageId === null && !c.canKeepDifferentCopy)).toBe(true)
    expect(res.unreadableHashCount).toBe(1)
  })
})

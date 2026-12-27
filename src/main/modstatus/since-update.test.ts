// @vitest-environment node
import { describe, expect, it } from 'vitest'
import type { ModFile, ModGroup, Scan } from '../../shared/model.ts'
import { sampleScan } from '../../shared/testing/sample.ts'
import { KNOWN_MODS, KNOWN_PATCHES, type KnownModSignature } from './catalog.ts'
import { isClearedForCopy, patchAtOf, sinceUpdateOf } from './since-update.ts'

function makeScript(relPath: string, groupId: string, modifiedAt: string): ModFile {
  return {
    relPath,
    bytes: 4096,
    modifiedAt,
    hash: { status: 'not-needed' },
    groupId,
    depth: 1,
    kind: 'script',
    script: { status: 'ok', entries: [] }
  }
}

function makePkg(relPath: string, groupId: string, modifiedAt: string): ModFile {
  return {
    relPath,
    bytes: 2048,
    modifiedAt,
    hash: { status: 'not-needed' },
    groupId,
    depth: 1,
    kind: 'package',
    dbpf: { status: 'ok', keyCount: 4 }
  }
}

describe('modstatus/since-update', () => {
  it('patchAtOf prefers KNOWN_PATCHES release day when app noticed the update late', () => {
    const base = sampleScan()
    const scan: Scan = {
      ...base,
      game: { ...base.game!, version: '1.130.60.1030' },
      facts: { ...base.facts, gameUpdatedAt: '2026-12-04T12:00:00.000Z' }
    }
    const result = patchAtOf(scan, KNOWN_PATCHES)
    expect(result).toEqual({
      ms: Date.parse('2026-12-01T00:00:00Z'),
      source: 'known-patch'
    })
  })

  it('patchAtOf falls back to app-noticed for unknown versions and returns null when neither exists', () => {
    const base = sampleScan()
    const unknownPatch: Scan = {
      ...base,
      game: { ...base.game!, version: '1.131.15.1020' },
      facts: { ...base.facts, gameUpdatedAt: '2026-12-05T18:00:00.000Z' }
    }
    expect(patchAtOf(unknownPatch, KNOWN_PATCHES)).toEqual({
      ms: Date.parse('2026-12-05T18:00:00.000Z'),
      source: 'app-noticed'
    })

    const neither: Scan = {
      ...base,
      game: null,
      facts: { ...base.facts, gameUpdatedAt: null }
    }
    expect(patchAtOf(neither, KNOWN_PATCHES)).toBeNull()
  })

  it('sinceUpdateOf treats CurseForge fileDate >= patchMs as yes and 1ms earlier as no (ignoring disk mtime)', () => {
    const patchMs = Date.parse('2026-12-01T00:00:00.000Z')
    const atBoundary: ModGroup = {
      id: 'cf:100',
      label: 'Test Mod',
      source: 'curseforge',
      files: ['Mod/test.ts4script'],
      bytes: 4096,
      hasScript: true,
      curseForge: { addonId: 100, fileId: 1, fileDate: '2026-12-01T00:00:00.000Z' }
    }
    const files = [makeScript('Mod/test.ts4script', 'cf:100', '2026-11-01T00:00:00.000Z')]
    expect(sinceUpdateOf(atBoundary, files, null, patchMs, false)).toEqual({
      newSinceUpdate: 'yes',
      evidence: 'curseforge-file-date',
      modDateMs: patchMs
    })

    // 1 ms before patch: CurseForge fileDate wins even when the local file has a fresh install mtime.
    const oneMsEarly: ModGroup = {
      ...atBoundary,
      curseForge: { addonId: 100, fileId: 1, fileDate: new Date(patchMs - 1).toISOString() }
    }
    const freshDisk = [makeScript('Mod/test.ts4script', 'cf:100', '2026-12-05T00:00:00.000Z')]
    expect(sinceUpdateOf(oneMsEarly, freshDisk, null, patchMs, false)).toEqual({
      newSinceUpdate: 'no',
      evidence: 'curseforge-file-date',
      modDateMs: patchMs - 1
    })
  })

  it('catalog cleared with fit checked gives catalog-cleared, while not-checked-yet does not', () => {
    const patchMs = Date.parse('2026-12-01T00:00:00.000Z')
    const mccc: KnownModSignature = KNOWN_MODS.find((m) => m.id === 'mccc')!
    const group: ModGroup = {
      id: 'cf:200',
      label: 'MCCC',
      source: 'curseforge',
      files: ['MCCC/mc_cmd_center.ts4script'],
      bytes: 4096,
      hasScript: true,
      curseForge: { addonId: 200, fileId: 2, fileDate: '2026-10-25T00:00:00.000Z' }
    }
    const files = [makeScript('MCCC/mc_cmd_center.ts4script', 'cf:200', '2026-10-25T00:00:00.000Z')]

    const cleared = isClearedForCopy(group, files, mccc, 'checked')
    expect(cleared).toBe(true)
    const missingRelease = { ...mccc, check: { ...mccc.check!, goodSince: undefined } }
    expect(isClearedForCopy(group, files, missingRelease, 'checked')).toBe(false)
    expect(sinceUpdateOf(group, files, mccc, patchMs, cleared)).toEqual({
      newSinceUpdate: 'no',
      evidence: 'catalog-cleared',
      modDateMs: Date.parse('2026-10-25T00:00:00.000Z')
    })

    const reset = isClearedForCopy(group, files, mccc, 'not-checked-yet')
    expect(reset).toBe(false)
    expect(sinceUpdateOf(group, files, mccc, patchMs, reset)).toEqual({
      newSinceUpdate: 'no',
      evidence: 'curseforge-file-date',
      modDateMs: Date.parse('2026-10-25T00:00:00.000Z')
    })
  })

  it('uses local file-dates for folder groups (old UI package beside fresh CC stays no) and returns unknown on NaN patch', () => {
    const patchMs = Date.parse('2026-12-01T00:00:00.000Z')
    const moreCols = KNOWN_MODS.find((m) => m.id === 'more-columns')!
    const group: ModGroup = {
      id: 'dir:cas',
      label: 'CAS',
      source: 'folder',
      files: ['CAS/more_cas_columns.package', 'CAS/fresh_hair.package'],
      bytes: 4096,
      hasScript: false,
      curseForge: null
    }
    const files = [
      makePkg('CAS/more_cas_columns.package', 'dir:cas', '2026-11-10T00:00:00.000Z'),
      makePkg('CAS/fresh_hair.package', 'dir:cas', '2026-12-04T00:00:00.000Z')
    ]

    expect(sinceUpdateOf(group, files, moreCols, patchMs, false)).toMatchObject({
      newSinceUpdate: 'no',
      evidence: 'file-dates'
    })
    expect(sinceUpdateOf(group, files, moreCols, Number.NaN, false)).toEqual({
      newSinceUpdate: 'unknown',
      evidence: null,
      modDateMs: Number.NaN
    })
  })
})

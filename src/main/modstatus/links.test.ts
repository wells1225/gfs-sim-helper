// @vitest-environment node
import { readFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'
import type { ModFile, ModGroup, Scan } from '../../shared/model.ts'
import { sampleScan } from '../../shared/testing/sample.ts'
import { safeWebLink } from '../share/links.ts'
import { isAllowedStatusUrl, KNOWN_MODS, type KnownModSignature, type PerUpdateNote } from './catalog.ts'
import {
  canOpenKindsFor,
  curseForgePageFor,
  curseForgeProjectUrl,
  curseForgeSearchUrl,
  resolveStatusPage,
  resolveUpdateNotePage
} from './links.ts'

const THIS_DIR = dirname(fileURLToPath(import.meta.url))

function makeScript(relPath: string, groupId: string, entries: string[] = []): ModFile {
  return {
    relPath,
    bytes: 4096,
    modifiedAt: '2026-11-20T00:00:00.000Z',
    hash: { status: 'not-needed' },
    groupId,
    depth: 1,
    kind: 'script',
    script: { status: 'ok', entries }
  }
}

describe('modstatus/links', () => {
  it('builds CurseForge project URLs only for valid positive integer addon ids', () => {
    expect(curseForgeProjectUrl(123456)).toBe('https://www.curseforge.com/projects/123456')
    for (const bad of [0, -1, 1.5, Number.NaN, Number.POSITIVE_INFINITY, 2 ** 53, 2_000_000_001, '123', null, undefined, {}]) {
      expect(curseForgeProjectUrl(bad), String(bad)).toBeNull()
    }
  })

  it('builds CurseForge search URLs only from clean reviewed search terms', () => {
    expect(curseForgeSearchUrl('UI Cheats Extension')).toBe(
      'https://www.curseforge.com/sims4/search?search=UI%20Cheats%20Extension'
    )
    expect(curseForgeSearchUrl('  Lot 51  Core  ')).toBe('https://www.curseforge.com/sims4/search?search=Lot%2051%20Core')
    for (const bad of ['a', 'x'.repeat(61), 'x<script>', 'foo/bar', 'a?b=c', '名前', '', null, 42]) {
      expect(curseForgeSearchUrl(bad), String(bad)).toBeNull()
    }
  })

  it('every non-null URL from 500 generated ids and terms passes safeWebLink and isAllowedStatusUrl', () => {
    for (let i = 1; i <= 250; i++) {
      const id = i * 7919
      const url = curseForgeProjectUrl(id)
      expect(url).not.toBeNull()
      expect(safeWebLink(url!)).not.toBeNull()
      expect(isAllowedStatusUrl(url!)).toBe(url)
    }
    const chars = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789 .'-\t/<>?"
    let seed = 1337
    const next = () => {
      seed = (seed * 1103515245 + 12345) & 0x7fffffff
      return seed
    }
    for (let i = 0; i < 250; i++) {
      const len = 1 + (next() % 70)
      let term = ''
      for (let j = 0; j < len; j++) term += chars[next() % chars.length]!
      const url = curseForgeSearchUrl(term)
      if (url !== null) {
        expect(safeWebLink(url)).not.toBeNull()
        expect(isAllowedStatusUrl(url)).toBe(url)
      }
    }
  })

  it('respects project, search, and off modes in curseForgePageFor without using folder file names', () => {
    const cfGroup: ModGroup = {
      id: 'cf:901234',
      label: 'Wicked Wardrobe',
      source: 'curseforge',
      files: ['Wicked/wardrobe.ts4script'],
      bytes: 4096,
      hasScript: true,
      curseForge: { addonId: 901234, fileId: 1, fileDate: '2026-12-01T00:00:00.000Z' }
    }
    const folderGroup: ModGroup = {
      id: 'dir:custom',
      label: 'My Secret Folder Name',
      source: 'folder',
      files: ['My Secret Folder Name/custom.ts4script'],
      bytes: 4096,
      hasScript: true,
      curseForge: null
    }
    const s4cl = KNOWN_MODS.find((m) => m.id === 'sims4communitylib')!

    expect(curseForgePageFor(cfGroup, null, 'project')).toBe('https://www.curseforge.com/projects/901234')
    expect(curseForgePageFor(cfGroup, null, 'search')).toBe('https://www.curseforge.com/sims4/search?search=Wicked%20Wardrobe')
    expect(curseForgePageFor(cfGroup, null, 'off')).toBeNull()

    // Folder group never searches by its local folder/file name; only a reviewed sig.curseForgeSearch works.
    expect(curseForgePageFor(folderGroup, null, 'project')).toBeNull()
    expect(curseForgePageFor(folderGroup, null, 'search')).toBeNull()
    expect(curseForgePageFor(folderGroup, s4cl, 'search')).toBe(
      'https://www.curseforge.com/sims4/search?search=Sims%204%20Community%20Library'
    )
  })

  it('resolves catalog, curseforge, removal-source, and update-note pages by id only', () => {
    const group: ModGroup = {
      id: 'cf:110101',
      label: 'MCCC',
      source: 'curseforge',
      files: ['MCCC/mc_cmd_center.ts4script', 'MCCC/lot51_core.ts4script'],
      bytes: 8192,
      hasScript: true,
      curseForge: { addonId: 110101, fileId: 6001, fileDate: '2026-12-03T08:00:00.000Z' }
    }
    const files = [
      makeScript('MCCC/mc_cmd_center.ts4script', group.id, ['mc_cmd_center/main.pyc']),
      makeScript('MCCC/lot51_core.ts4script', group.id, ['lot51_core/__init__.pyc'])
    ]
    const base = sampleScan()
    const scan: Scan = {
      ...base,
      game: { ...base.game!, version: '1.130.60.1030' },
      inventory: { ...base.inventory, groups: [group], files }
    }

    const withRisk: KnownModSignature[] = KNOWN_MODS.map((m) =>
      m.id === 'mccc'
        ? {
            ...m,
            removalRisk: {
              note: 'Removing this mod mid-save may reset custom settings.',
              sourceUrl: 'https://forums.ea.com/discussions/the-sims-4-mods-and-custom-content-en/info-how-to-use-mods-and-cc/9360653/replies/9360657',
              checkedOn: '2026-12-02'
            }
          }
        : m
    )
    const notes: PerUpdateNote[] = [
      {
        versionPrefix: '1.130',
        kind: 'heads-up',
        title: 'Patch 1.130 heads-up',
        body: 'Check script mods.',
        sourceUrl: 'https://forums.ea.com/discussions/the-sims-4-mods-and-custom-content-en/broken-and-updated-sims-4-mods-and-cc-patch-1-130-dec-1-2026/13826347',
        checkedOn: '2026-12-02'
      }
    ]

    // Primary match (lot51-core appears before mccc in KNOWN_MODS) and explicit knownModId on split folder
    expect(resolveStatusPage(scan, group.id, 'catalog', 'mccc', { catalog: withRisk })).toBe('https://deaderpool-mccc.com/')
    expect(resolveStatusPage(scan, group.id, 'catalog', 'lot51-core', { catalog: withRisk })).toBe('https://lot51.cc/core')
    expect(resolveStatusPage(scan, group.id, 'curseforge', 'mccc', { catalog: withRisk })).toBe(
      'https://www.curseforge.com/projects/110101'
    )
    expect(resolveStatusPage(scan, group.id, 'removal-source', 'mccc', { catalog: withRisk })).toBe(
      'https://forums.ea.com/discussions/the-sims-4-mods-and-custom-content-en/info-how-to-use-mods-and-cc/9360653/replies/9360657'
    )
    expect(resolveStatusPage(scan, null, 'update-note', undefined, { notes })).toBe(notes[0]!.sourceUrl)
    expect(resolveUpdateNotePage('1.130.60.1030', notes)).toBe(notes[0]!.sourceUrl)

    // Invalid inputs all return null
    expect(resolveStatusPage(null, group.id, 'catalog')).toBeNull()
    expect(resolveStatusPage(scan, 'dir:missing', 'catalog')).toBeNull()
    expect(resolveStatusPage(scan, 123, 'catalog')).toBeNull()
    expect(resolveStatusPage(scan, group.id, 'evil')).toBeNull()
    expect(resolveStatusPage(scan, group.id, 'catalog', 'ui-cheats')).toBeNull() // not matched in this group
    expect(resolveStatusPage(scan, group.id, 'curseforge', 'mccc', { mode: 'off' })).toBeNull()
    expect(resolveStatusPage(scan, group.id, 'removal-source', 'lot51-core', { catalog: withRisk })).toBeNull()

    // canOpenKindsFor lists every valid kind and omits unavailable ones
    const mcccWithRisk = withRisk.find((m) => m.id === 'mccc')!
    expect(canOpenKindsFor(group, mcccWithRisk)).toEqual(['catalog', 'curseforge', 'removal-source'])
    expect(canOpenKindsFor(group, null)).toEqual(['curseforge'])
  })

  it('contract check: links.ts constructs only the two documented CurseForge URL shapes', async () => {
    const source = await readFile(join(THIS_DIR, 'links.ts'), 'utf8')
    const code = source.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:])\/\/[^\n]*/g, '$1')
    const urls = [...code.matchAll(/https:\/\/[^\s`'"\\]+/g)].map((m) => m[0])
    expect(urls).toEqual([
      'https://www.curseforge.com/projects/${addonId}',
      'https://www.curseforge.com/sims4/search?search=${encodeURIComponent(trimmed)}'
    ])
  })
})

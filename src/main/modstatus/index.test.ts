// @vitest-environment node
import { describe, expect, it, vi } from 'vitest'
import type { ModFile, ModGroup, Scan } from '../../shared/model.ts'
import { sampleFinding, sampleScan } from '../../shared/testing/sample.ts'
import { isAllowedStatusUrl, KNOWN_MODS, matchKnownMod, SCARLETS_REALM_URL } from './catalog.ts'
import type { AppContext } from '../ports.ts'
import { modStatusHandlers } from './handlers.ts'
import { buildLocalModStatusReport, checkModStatus } from './index.ts'

function makeScriptFile(relPath: string, groupId: string, modifiedAt: string, entries: string[] = []): ModFile {
  return {
    relPath,
    bytes: 4096,
    modifiedAt,
    hash: { status: 'not-needed' },
    groupId,
    depth: relPath.split('/').length - 1,
    kind: 'script',
    script: { status: 'ok', entries }
  }
}

function makePkgFile(relPath: string, groupId: string, modifiedAt: string): ModFile {
  return {
    relPath,
    bytes: 2048,
    modifiedAt,
    hash: { status: 'not-needed' },
    groupId,
    depth: relPath.split('/').length - 1,
    kind: 'package',
    dbpf: { status: 'ok', keyCount: 4 }
  }
}

function makeScan(groups: ModGroup[], files: ModFile[], patchDate = '2026-11-20T00:00:00.000Z'): Scan {
  const base = sampleScan()
  return {
    ...base,
    facts: { ...base.facts, gameUpdatedAt: patchDate },
    inventory: { ...base.inventory, groups, files },
    findings: [],
    logs: []
  }
}

describe('modstatus catalog & URL allowlist', () => {
  it('matches known UI, core-library, and script mods case-insensitively', () => {
    const uiGroup: ModGroup = {
      id: 'dir:uicheats',
      label: 'UI Cheats Extension',
      source: 'folder',
      files: ['UI_Cheats_Extension/UI_Cheats_Extension_v1.45.package', 'UI_Cheats_Extension/UI_Cheats_Extension.ts4script'],
      bytes: 6000,
      hasScript: true,
      curseForge: null
    }
    const uiFiles = [
      makePkgFile(uiGroup.files[0]!, uiGroup.id, '2026-10-01T00:00:00.000Z'),
      makeScriptFile(uiGroup.files[1]!, uiGroup.id, '2026-10-01T00:00:00.000Z', ['ui_cheats/main.py'])
    ]
    expect(matchKnownMod(uiGroup, uiFiles)?.id).toBe('ui-cheats')
    expect(matchKnownMod(uiGroup, uiFiles)?.category).toBe('ui')

    const coreGroup: ModGroup = {
      id: 'dir:lot51',
      label: 'Lot51 Core',
      source: 'folder',
      files: ['Lot51/lot51_core.ts4script'],
      bytes: 4096,
      hasScript: true,
      curseForge: null
    }
    const coreFiles = [makeScriptFile('Lot51/lot51_core.ts4script', coreGroup.id, '2026-10-01T00:00:00.000Z', ['lot51_core/boot.py'])]
    expect(matchKnownMod(coreGroup, coreFiles)?.id).toBe('lot51-core')
  })

  it('never takes a "UI Cheats" folder holding only unrelated CC for UI Cheats Extension', () => {
    const group: ModGroup = {
      id: 'dir:ui cheats',
      label: 'UI Cheats',
      source: 'folder',
      files: ['UI Cheats/CuteDress.package'],
      bytes: 2048,
      hasScript: false,
      curseForge: null
    }
    const files = [makePkgFile('UI Cheats/CuteDress.package', group.id, '2026-11-25T00:00:00.000Z')]
    expect(matchKnownMod(group, files)).toBeNull()
    const report = buildLocalModStatusReport(makeScan([group], files), '2026-11-26T00:00:00.000Z')
    expect(report.entries.find((e) => e.knownModId === 'ui-cheats')).toBeUndefined()
    expect(report.entries.some((e) => e.status === 'updated')).toBe(false)
  })

  it('accepts only clean HTTPS URLs on allowlisted creator/Scarlets Realm hosts', () => {
    expect(isAllowedStatusUrl(SCARLETS_REALM_URL)).toBe(SCARLETS_REALM_URL)
    expect(isAllowedStatusUrl('https://www.patreon.com/weerbesu')).toBe('https://www.patreon.com/weerbesu')
    expect(isAllowedStatusUrl('http://scarletsrealm.com/the-mod-list/')).toBeNull()
    expect(isAllowedStatusUrl('https://evil.example.com/phish')).toBeNull()
    expect(isAllowedStatusUrl('https://user:pass@scarletsrealm.com/the-mod-list/')).toBeNull()
    expect(isAllowedStatusUrl('https://scarletsrealm.com:8443/the-mod-list/')).toBeNull()
    expect(isAllowedStatusUrl('https://scarletsrealm.com:443/the-mod-list/')).toBeNull()
    expect(isAllowedStatusUrl('javascript:alert(1)')).toBeNull()
  })
})

describe('patch-day catalog (EA 1.129.39.1030, checked 2026-11-29)', () => {
  const byId = (id: string) => KNOWN_MODS.find((m) => m.id === id)!

  it('every creator page in the catalog passes the status URL allow-list', () => {
    for (const mod of KNOWN_MODS) {
      expect(isAllowedStatusUrl(mod.checkUrl), mod.id).toBe(mod.checkUrl)
    }
  })

  it('opens the TurboDriver itch.io pages, which list the supported game versions', () => {
    expect(byId('wickedwhims').checkUrl).toBe('https://turbodriver.itch.io/wickedwhims')
    expect(byId('wonderfulwhims').checkUrl).toBe('https://turbodriver.itch.io/wonderfulwhims')
  })

  it('allows only the exact turbodriver.itch.io host, never other itch.io pages', () => {
    expect(isAllowedStatusUrl('https://turbodriver.itch.io/wickedwhims')).toBe('https://turbodriver.itch.io/wickedwhims')
    expect(isAllowedStatusUrl('https://itch.io/profile/turbodriver')).toBeNull()
    expect(isAllowedStatusUrl('https://www.itch.io/turbodriver')).toBeNull()
    expect(isAllowedStatusUrl('https://other.itch.io/wickedwhims')).toBeNull()
    expect(isAllowedStatusUrl('https://turbodriver.itch.io.evil.com/wickedwhims')).toBeNull()
    expect(isAllowedStatusUrl('http://turbodriver.itch.io/wickedwhims')).toBeNull()
  })

  it('opens the Sacrificial downloads page, where the patch status is posted', () => {
    expect(byId('sacrificial').checkUrl).toBe('https://www.sacrificialmods.com/downloads.html')
  })

  it('never says SimRealist mods all update together', () => {
    expect(byId('simrealist').patchNote).not.toMatch(/update together/i)
  })

  describe('thepancake1 mods are marked as paused', () => {
    const pancake = (id: string, label: string, file: string): { group: ModGroup; files: ModFile[] } => {
      const group: ModGroup = {
        id: `dir:${id}`,
        label,
        source: 'folder',
        files: [`${label}/${file}`],
        bytes: 2048,
        hasScript: false,
        curseForge: null
      }
      return { group, files: [makePkgFile(group.files[0]!, group.id, '2026-11-25T00:00:00.000Z')] }
    }

    it('both catalog entries carry the hiatus note', () => {
      for (const id of ['color-sliders', 'more-traits-cas']) {
        expect(byId(id).hiatusNote, id).toMatch(/paused .*November 2, 2026/)
      }
      expect(KNOWN_MODS.filter((m) => m.hiatusNote).map((m) => m.id).sort()).toEqual(['color-sliders', 'more-traits-cas'])
    })

    it('the report line says so, whatever the status', () => {
      const colors = pancake('colors', 'ColorSliders', 'ColorSliders.package')
      const traits = pancake('traits', 'MoreTraitsInCAS', 'more_traits_in_cas.package')
      const scan = makeScan([colors.group, traits.group], [...colors.files, ...traits.files])
      const report = buildLocalModStatusReport(scan, '2026-11-28T12:00:00.000Z')
      for (const id of ['color-sliders', 'more-traits-cas']) {
        const entry = report.entries.find((e) => e.knownModId === id)
        expect(entry?.note, id).toMatch(/paused .*November 2, 2026/)
      }
    })

    it('an error log naming the mod still says the creator paused updates', () => {
      const colors = pancake('colors', 'ColorSliders', 'ColorSliders.package')
      const base = makeScan([colors.group], colors.files)
      const scan: Scan = { ...base, findings: [
          sampleFinding({
            id: 'log-names-mod:dir:colors',
            rule: 'log-names-mod',
            groupIds: [colors.group.id],
            files: [colors.group.files[0]!],
            fixes: [{ fix: 'disable-group', groupId: colors.group.id }]
          })
        ]
      }
      const entry = buildLocalModStatusReport(scan, '2026-11-28T12:00:00.000Z').entries.find((e) => e.knownModId === 'color-sliders')
      expect(entry?.status).toBe('broken')
      expect(entry?.note).toMatch(/paused .*November 2, 2026/)
    })
  })
})

describe('modstatus local & online report', () => {
  it('flags outdated known UI/script mods and counts unknown mods honestly', () => {
    const groups: ModGroup[] = [
      {
        id: 'dir:morecols',
        label: 'More_CAS_Columns',
        source: 'folder',
        files: ['More_CAS_Columns/More_CAS_Columns_(4_Columns).package'],
        bytes: 2048,
        hasScript: false,
        curseForge: null
      },
      {
        id: 'dir:mccc',
        label: 'MCCC',
        source: 'folder',
        files: ['MCCC/mc_cmd_center.ts4script'],
        bytes: 4096,
        hasScript: true,
        curseForge: null
      },
      {
        id: 'dir:mystery',
        label: 'MyCustomScript',
        source: 'folder',
        files: ['MyCustomScript/custom.ts4script'],
        bytes: 4096,
        hasScript: true,
        curseForge: null
      }
    ]
    const files: ModFile[] = [
      makePkgFile(groups[0]!.files[0]!, groups[0]!.id, '2026-11-01T00:00:00.000Z'), // older than patch
      makeScriptFile(groups[1]!.files[0]!, groups[1]!.id, '2026-11-25T00:00:00.000Z'), // newer than patch
      makeScriptFile(groups[2]!.files[0]!, groups[2]!.id, 'not-a-date') // unknown
    ]
    const scan = makeScan(groups, files, '2026-11-20T00:00:00.000Z')
    const report = buildLocalModStatusReport(scan, '2026-11-28T12:00:00.000Z')

    expect(report.source).toBe('local-only')
    expect(report.entries.find((e) => e.groupId === 'dir:morecols')?.status).toBe('update-needed')
    expect(report.entries.find((e) => e.groupId === 'dir:mccc')?.status).toBe('updated')
    expect(report.entries.find((e) => e.groupId === 'dir:mystery')?.status).toBe('unknown')
    expect(report.unknownCount).toBe(1)
  })

  it('checks strictly on this PC: never touches the network, even when an old caller asks for online (re-check 8)', async () => {
    const group: ModGroup = {
      id: 'dir:uicheats',
      label: 'UI Cheats Extension',
      source: 'folder',
      files: ['UI_Cheats_Extension/UI_Cheats_Extension.ts4script'],
      bytes: 4096,
      hasScript: true,
      curseForge: null
    }
    const scan = makeScan(
      [group],
      [makeScriptFile(group.files[0]!, group.id, '2026-11-25T00:00:00.000Z')],
      '2026-11-20T00:00:00.000Z'
    )
    const ctx = {
      session: { scan },
      clock: { now: () => new Date('2026-11-28T12:00:00.000Z') },
      openWeb: async () => 'opened' as const
    } as unknown as AppContext
    const report = await modStatusHandlers(ctx)['modstatus:check']({ includeOnline: true })
    expect(report).toEqual(buildLocalModStatusReport(scan, '2026-11-28T12:00:00.000Z'))
    expect(report).toMatchObject({ source: 'local-only', onlineStatus: 'idle' })
    expect(report.entries[0]?.status).toBe('updated')
    expect(await checkModStatus(scan, { checkedAt: '2026-11-28T12:00:00.000Z' })).toEqual(report)
  })

  it('re-check 22: a check asked for from the check-up of folder A never reads folder B in the session', async () => {
    const group: ModGroup = {
      id: 'dir:uicheats',
      label: 'UI Cheats Extension',
      source: 'folder',
      files: ['UI_Cheats_Extension/UI_Cheats_Extension.ts4script'],
      bytes: 4096,
      hasScript: true,
      curseForge: null
    }
    const scanB = {
      ...makeScan([group], [makeScriptFile(group.files[0]!, group.id, '2026-11-01T00:00:00.000Z')]),
      id: 'scan-B'
    }
    const ctx = {
      session: { scan: scanB },
      clock: { now: () => new Date('2026-11-28T12:00:00.000Z') },
      openWeb: async () => 'opened' as const
    } as unknown as AppContext
    const check = modStatusHandlers(ctx)['modstatus:check']
    expect((await check({ scanId: 'scan-B' })).entries.length).toBeGreaterThan(0)
    const report = await check({ scanId: 'scan-A' })
    expect(report).toMatchObject({ entries: [], unknownCount: 0, gameVersion: null })
  })

  it('a fresh CC file in the same folder never hides an old script', () => {
    const group: ModGroup = {
      id: 'dir:uicheats',
      label: 'UI Cheats Extension',
      source: 'folder',
      files: ['UI_Cheats_Extension/UI_Cheats_Extension.ts4script', 'UI_Cheats_Extension/NewHair.package'],
      bytes: 6144,
      hasScript: true,
      curseForge: null
    }
    const scan = makeScan(
      [group],
      [
        makeScriptFile(group.files[0]!, group.id, '2026-11-01T00:00:00.000Z', ['ui_cheats/main.pyc']),
        makePkgFile(group.files[1]!, group.id, '2026-11-25T00:00:00.000Z')
      ],
      '2026-11-20T00:00:00.000Z'
    )
    expect(buildLocalModStatusReport(scan, '2026-11-28T12:00:00.000Z').entries[0]?.status).toBe('update-needed')
  })

  it('a package-only UI mod is watched by its own files, not by fresh CC beside it', () => {
    const group: ModGroup = {
      id: 'dir:cas',
      label: 'CAS Stuff',
      source: 'folder',
      files: ['CAS Stuff/more_cas_columns.package', 'CAS Stuff/NewHair.package'],
      bytes: 4096,
      hasScript: false,
      curseForge: null
    }
    const scan = makeScan(
      [group],
      [makePkgFile(group.files[0]!, group.id, '2026-11-01T00:00:00.000Z'), makePkgFile(group.files[1]!, group.id, '2026-11-25T00:00:00.000Z')],
      '2026-11-20T00:00:00.000Z'
    )
    const entry = buildLocalModStatusReport(scan, '2026-11-28T12:00:00.000Z').entries[0]
    expect(entry?.knownModId).toBe('more-columns')
    expect(entry?.status).toBe('update-needed')
  })
  it('an old UI package beside a fresh unrelated script still needs an update', () => {
    const group: ModGroup = {
      id: 'dir:cas',
      label: 'CAS Stuff',
      source: 'folder',
      files: ['CAS Stuff/more_cas_columns.package', 'CAS Stuff/helper.ts4script'],
      bytes: 6144,
      hasScript: true,
      curseForge: null
    }
    const scan = makeScan(
      [group],
      [
        makePkgFile(group.files[0]!, group.id, '2026-11-01T00:00:00.000Z'),
        makeScriptFile(group.files[1]!, group.id, '2026-11-25T00:00:00.000Z', ['helper/main.pyc'])
      ],
      '2026-11-20T00:00:00.000Z'
    )
    const entry = buildLocalModStatusReport(scan, '2026-11-28T12:00:00.000Z').entries[0]
    expect(entry?.knownModId).toBe('more-columns')
    expect(entry?.status).toBe('update-needed')
  })

  it('fresh UI Cheats files never hide an old More Columns package in the same folder', () => {
    const group: ModGroup = {
      id: 'dir:ui',
      label: 'UI Mods',
      source: 'folder',
      files: ['UI Mods/UI_Cheats_Extension.ts4script', 'UI Mods/UI_Cheats_Extension.package', 'UI Mods/more_cas_columns.package'],
      bytes: 8192,
      hasScript: true,
      curseForge: null
    }
    const scan = makeScan(
      [group],
      [
        makeScriptFile(group.files[0]!, group.id, '2026-11-25T00:00:00.000Z', ['ui_cheats/main.pyc']),
        makePkgFile(group.files[1]!, group.id, '2026-11-25T00:00:00.000Z'),
        makePkgFile(group.files[2]!, group.id, '2026-11-01T00:00:00.000Z')
      ],
      '2026-11-20T00:00:00.000Z'
    )
    const report = buildLocalModStatusReport(scan, '2026-11-28T12:00:00.000Z')
    expect(report.entries.map((e) => [e.knownModId, e.status])).toEqual([
      ['more-columns', 'update-needed'],
      ['ui-cheats', 'updated']
    ])
  })

  it('a mod still in its zip beside installed UI Cheats never gets a line of its own (re-check 7)', () => {
    const group: ModGroup = {
      id: 'dir:ui',
      label: 'UI Mods',
      source: 'folder',
      files: ['UI Mods/UI_Cheats_Extension.package', 'UI Mods/BetterBuildBuy.zip'],
      bytes: 8192,
      hasScript: false,
      curseForge: null
    }
    const zip: ModFile = {
      relPath: group.files[1]!,
      bytes: 4096,
      modifiedAt: '2026-11-01T00:00:00.000Z',
      hash: { status: 'not-needed' },
      groupId: group.id,
      depth: 1,
      kind: 'archive'
    }
    const scan: Scan = {
      ...makeScan([group], [makePkgFile(group.files[0]!, group.id, '2026-11-25T00:00:00.000Z'), zip]),
      symptom: 'broken-ui'
    }
    const report = buildLocalModStatusReport(scan, '2026-11-28T12:00:00.000Z')
    expect(report.entries.map((e) => e.knownModId)).toEqual(['ui-cheats'])
    // Callers that pass only the group's file list read installed mod files too, never the zip.
    expect(matchKnownMod({ ...group, files: [group.files[1]!] }, [])).toBeNull()
  })

  it('a fresh known mod beside an old unclaimed script gets two lines, each read by its own files', () => {
    const group: ModGroup = {
      id: 'dir:mix',
      label: 'Mixed',
      source: 'folder',
      files: ['Mixed/BetterBuildBuy.package', 'Mixed/unrelated.ts4script'],
      bytes: 6144,
      hasScript: true,
      curseForge: null
    }
    const scan = makeScan(
      [group],
      [
        makePkgFile(group.files[0]!, group.id, '2026-11-25T00:00:00.000Z'),
        makeScriptFile(group.files[1]!, group.id, '2026-11-01T00:00:00.000Z', ['unrelated/main.pyc'])
      ],
      '2026-11-20T00:00:00.000Z'
    )
    const entries = buildLocalModStatusReport(scan, '2026-11-28T12:00:00.000Z').entries
    expect(entries).toHaveLength(2)
    expect(entries.find((e) => e.knownModId === 'better-buildbuy')).toMatchObject({
      label: 'Better BuildBuy',
      status: 'updated',
      checkUrl: 'https://www.patreon.com/TwistedMexi'
    })
    expect(entries.find((e) => e.knownModId === null)).toMatchObject({
      label: 'Mixed',
      category: 'script',
      status: 'update-needed',
      checkUrl: SCARLETS_REALM_URL
    })
  })

  describe('a folder with fresh UI Cheats beside an old Better BuildBuy', () => {
    const group: ModGroup = {
      id: 'dir:ui',
      label: 'UI Mods',
      source: 'folder',
      files: ['UI Mods/UI_Cheats_Extension.ts4script', 'UI Mods/UI_Cheats_Extension.package', 'UI Mods/tmex-BetterBuildBuy.package'],
      bytes: 8192,
      hasScript: true,
      curseForge: null
    }
    const scan: Scan = {
      ...makeScan(
        [group],
        [
          makeScriptFile(group.files[0]!, group.id, '2026-11-25T00:00:00.000Z', ['ui_cheats/main.pyc']),
          makePkgFile(group.files[1]!, group.id, '2026-11-25T00:00:00.000Z'),
          makePkgFile(group.files[2]!, group.id, '2026-11-01T00:00:00.000Z')
        ],
        '2026-11-20T00:00:00.000Z'
      ),
      symptom: 'closes'
    }

    it('gives each UI mod its own line, with its own status, note and creator page', () => {
      const report = buildLocalModStatusReport(scan, '2026-11-28T12:00:00.000Z')
      expect(report.entries).toHaveLength(2)
      const bbb = report.entries.find((e) => e.knownModId === 'better-buildbuy')
      const cheats = report.entries.find((e) => e.knownModId === 'ui-cheats')
      expect(bbb).toMatchObject({
        groupId: 'dir:ui',
        label: 'Better BuildBuy',
        status: 'update-needed',
        checkUrl: 'https://www.patreon.com/TwistedMexi'
      })
      expect(bbb?.note).toContain('Better BuildBuy')
      expect(cheats).toMatchObject({
        groupId: 'dir:ui',
        label: 'UI Cheats Extension',
        status: 'updated',
        checkUrl: 'https://www.patreon.com/weerbesu'
      })
    })

    it('an error log naming UI Cheats marks only UI Cheats broken', () => {
      const logged: Scan = {
        ...scan,
        findings: [
          sampleFinding({
            id: 'log-names-mod:dir:ui',
            rule: 'log-names-mod',
            groupIds: ['dir:ui'],
            files: ['UI Mods/UI_Cheats_Extension.ts4script'],
            fixes: [{ fix: 'disable-group', groupId: 'dir:ui' }]
          })
        ]
      }
      const local = buildLocalModStatusReport(logged, '2026-11-28T12:00:00.000Z')
      expect(local.entries.find((e) => e.knownModId === 'ui-cheats')?.status).toBe('broken')
      expect(local.entries.find((e) => e.knownModId === 'better-buildbuy')?.status).toBe('update-needed')
    })
  })

  it('a fresh MCCC script beside an old More Columns package gets a line of its own, with its own creator page', () => {
    const group: ModGroup = {
      id: 'dir:mods',
      label: 'My Mods',
      source: 'folder',
      files: ['My Mods/mc_cmd_center.ts4script', 'My Mods/more_cas_columns.package'],
      bytes: 6144,
      hasScript: true,
      curseForge: null
    }
    const scan = makeScan(
      [group],
      [
        makeScriptFile(group.files[0]!, group.id, '2026-11-25T00:00:00.000Z', ['mc_cmd_center/main.pyc']),
        makePkgFile(group.files[1]!, group.id, '2026-11-01T00:00:00.000Z')
      ],
      '2026-11-20T00:00:00.000Z'
    )
    const report = buildLocalModStatusReport(scan, '2026-11-28T12:00:00.000Z')
    expect(report.entries.map((e) => [e.knownModId, e.status, e.checkUrl])).toEqual([
      ['more-columns', 'update-needed', 'https://www.patreon.com/weerbesu'],
      ['mccc', 'updated', 'https://deaderpool-mccc.com/']
    ])
  })

  it('a fresh MCCC script never hides an old More Columns package in the same folder', () => {
    const group: ModGroup = {
      id: 'dir:mods',
      label: 'My Mods',
      source: 'folder',
      files: ['My Mods/mc_cmd_center.ts4script', 'My Mods/more_cas_columns.package'],
      bytes: 6144,
      hasScript: true,
      curseForge: null
    }
    const scan = makeScan(
      [group],
      [
        makeScriptFile(group.files[0]!, group.id, '2026-11-25T00:00:00.000Z', ['mc_cmd_center/main.pyc']),
        makePkgFile(group.files[1]!, group.id, '2026-11-01T00:00:00.000Z')
      ],
      '2026-11-20T00:00:00.000Z'
    )
    const entry = buildLocalModStatusReport(scan, '2026-11-28T12:00:00.000Z').entries[0]
    expect(entry?.status).toBe('update-needed')
  })

  it('a fresh script mod beside fresh unrelated CC stays updated', () => {
    const group: ModGroup = {
      id: 'dir:ui',
      label: 'UI Mods',
      source: 'folder',
      files: ['UI Mods/UI_Cheats_Extension.ts4script', 'UI Mods/NewHair.package'],
      bytes: 4096,
      hasScript: true,
      curseForge: null
    }
    const scan = makeScan(
      [group],
      [
        makeScriptFile(group.files[0]!, group.id, '2026-11-25T00:00:00.000Z', ['ui_cheats/main.pyc']),
        makePkgFile(group.files[1]!, group.id, '2026-11-26T00:00:00.000Z')
      ],
      '2026-11-20T00:00:00.000Z'
    )
    const entry = buildLocalModStatusReport(scan, '2026-11-28T12:00:00.000Z').entries[0]
    expect(entry?.status).toBe('updated')
  })

  it('a folder she named after a mod never lends that mod\'s name or status to an unrelated script in it', () => {
    const group: ModGroup = {
      id: 'dir:ui cheats extension',
      label: 'UI Cheats Extension',
      source: 'folder',
      files: ['UI Cheats Extension/unrelated.ts4script'],
      bytes: 4096,
      hasScript: true,
      curseForge: null
    }
    const scan = makeScan(
      [group],
      [makeScriptFile(group.files[0]!, group.id, '2026-11-25T00:00:00.000Z', ['unrelated/main.pyc'])],
      '2026-11-20T00:00:00.000Z'
    )
    const report = buildLocalModStatusReport({ ...scan, symptom: 'broken-ui' }, '2026-11-28T12:00:00.000Z')
    expect(report.entries[0]?.knownModId).toBeNull()
    expect(report.entries[0]?.status).toBe('updated')
    expect(report.entries[0]?.source).toBe('local-rules')
  })

  it('a CurseForge group whose only file is its zip gets no status line (re-check 8)', () => {
    const group: ModGroup = {
      id: 'cf:555',
      label: 'Better BuildBuy',
      source: 'curseforge',
      files: ['BetterBuildBuy.zip'],
      bytes: 4096,
      hasScript: false,
      curseForge: { addonId: 555, fileId: 556, fileDate: '2026-11-01T00:00:00.000Z' }
    }
    const zip: ModFile = {
      relPath: 'BetterBuildBuy.zip',
      bytes: 4096,
      modifiedAt: '2026-11-01T00:00:00.000Z',
      hash: { status: 'not-needed' },
      groupId: group.id,
      depth: 0,
      kind: 'archive'
    }
    const scan: Scan = { ...makeScan([group], [zip]), symptom: 'broken-ui' }
    expect(buildLocalModStatusReport(scan, '2026-11-28T12:00:00.000Z').entries).toEqual([])
    expect(matchKnownMod(group, [])).toBeNull()
  })

  it('MCCC and Lot 51 Core in one Scripts folder each get their own line (re-check 8)', () => {
    const group: ModGroup = {
      id: 'dir:scripts',
      label: 'Scripts',
      source: 'folder',
      files: ['Scripts/mc_cmd_center.ts4script', 'Scripts/lot51_core.ts4script'],
      bytes: 8192,
      hasScript: true,
      curseForge: null
    }
    const scan = makeScan(
      [group],
      [
        makeScriptFile(group.files[0]!, group.id, '2026-11-01T00:00:00.000Z', ['mc_cmd_center/main.pyc']),
        makeScriptFile(group.files[1]!, group.id, '2026-11-25T00:00:00.000Z', ['lot51_core/__init__.pyc'])
      ],
      '2026-11-20T00:00:00.000Z'
    )
    const report = buildLocalModStatusReport(scan, '2026-11-28T12:00:00.000Z')
    expect(report.entries.map((e) => [e.knownModId, e.status, e.checkUrl])).toEqual([
      ['mccc', 'update-needed', 'https://deaderpool-mccc.com/'],
      ['lot51-core', 'updated', expect.stringContaining('lot51.cc')]
    ])
  })

  describe('a snippet .package named after a shared library is a mod that needs it, never the library', () => {
    const folder = (id: string, paths: string[]): ModGroup => ({
      id,
      label: id.replace(/^dir:/, ''),
      source: 'folder',
      files: paths,
      bytes: 4096 * paths.length,
      hasScript: paths.some((p) => p.endsWith('.ts4script')),
      curseForge: null
    })

    it('MCCC beside an XML Injector snippet never gets an XML Injector line', () => {
      const group = folder('dir:Mods', ['Mods/mc_cmd_center.ts4script', 'Mods/lms_autodress_xmlinjector_snippet.package'])
      const scan = makeScan(
        [group],
        [
          makeScriptFile(group.files[0]!, group.id, '2026-11-01T00:00:00.000Z', ['mc_cmd_center/main.pyc']),
          makePkgFile(group.files[1]!, group.id, '2026-11-01T00:00:00.000Z')
        ]
      )
      const ids = buildLocalModStatusReport(scan, '2026-11-28T12:00:00.000Z').entries.map((e) => e.knownModId)
      expect(ids).not.toContain('xml-injector')
      expect(ids).toContain('mccc')
    })

    it('a folder holding only the snippet never gets an XML Injector line', () => {
      const group = folder('dir:LMS', ['LMS/lms_autodress_xmlinjector_snippet.package'])
      const files = [makePkgFile(group.files[0]!, group.id, '2026-11-01T00:00:00.000Z')]
      const scan = makeScan([group], files)
      const ids = buildLocalModStatusReport(scan, '2026-11-28T12:00:00.000Z').entries.map((e) => e.knownModId)
      expect(ids).not.toContain('xml-injector')
      expect(matchKnownMod(group, files)?.id).not.toBe('xml-injector')
    })

    it.each([
      ['lms_autodress_xmlinjector_snippet.package', 'xml-injector'],
      ['something_lot51_core_tuning.package', 'lot51-core'],
      ['my_s4cl_addon.package', 'sims4communitylib']
    ])('%s never matches %s', (name, libraryId) => {
      const group = folder('dir:Snips', [`Snips/${name}`])
      const files = [makePkgFile(group.files[0]!, group.id, '2026-11-01T00:00:00.000Z')]
      expect(matchKnownMod(group, files)?.id).not.toBe(libraryId)
      expect(matchKnownMod(group, [])?.id).not.toBe(libraryId)
      const ids = buildLocalModStatusReport(makeScan([group], files), '2026-11-28T12:00:00.000Z').entries.map((e) => e.knownModId)
      expect(ids).not.toContain(libraryId)
    })

    it('a script that only mentions a library in its name is not the library', () => {
      const group = folder('dir:Needs', ['Needs/needs_xml_injector_addon.ts4script'])
      const files = [makeScriptFile(group.files[0]!, group.id, '2026-11-01T00:00:00.000Z', ['my_addon/main.pyc'])]
      expect(matchKnownMod(group, files)?.id).not.toBe('xml-injector')
    })

    it.each([
      ['XmlInjector_Script_AddOn.ts4script', 'xml-injector'],
      ['lot51_core_v1_addon.ts4script', 'lot51-core'],
      ['s4cl_v2_addon.ts4script', 'sims4communitylib']
    ])('the add-on script %s is not %s', (name, libraryId) => {
      const group = folder('dir:Addons', [`Addons/${name}`])
      const files = [makeScriptFile(group.files[0]!, group.id, '2026-11-01T00:00:00.000Z', ['my_addon/main.pyc'])]
      expect(matchKnownMod(group, files)?.id).not.toBe(libraryId)
      expect(matchKnownMod(group, [])?.id).not.toBe(libraryId)
    })

    it.each([
      ['XmlInjector_Script_v4.ts4script', 'xml-injector'],
      ['Scumbumbo_XmlInjector_Script_v4_2.ts4script', 'xml-injector'],
      ['lot51_core_library_v1.28.0.ts4script', 'lot51-core'],
      ['sims4communitylib_v3.2.ts4script', 'sims4communitylib']
    ])('the versioned library script %s is %s', (name, libraryId) => {
      const group = folder('dir:Libs', [`Libs/${name}`])
      const files = [makeScriptFile(group.files[0]!, group.id, '2026-11-01T00:00:00.000Z', ['my_addon/main.pyc'])]
      expect(matchKnownMod(group, files)?.id).toBe(libraryId)
      expect(matchKnownMod(group, [])?.id).toBe(libraryId)
    })

    it('a CurseForge "XML Injector" group with only a snippet package never matches by its label', () => {
      const group: ModGroup = { ...folder('cf:1', ['XML/lms_snippet.package']), label: 'XML Injector', source: 'curseforge' }
      const files = [makePkgFile(group.files[0]!, group.id, '2026-11-01T00:00:00.000Z')]
      expect(matchKnownMod(group, files)?.id).not.toBe('xml-injector')
    })

    it('the real libraries still get their own lines', () => {
      const group = folder('dir:Scripts', [
        'Scripts/XmlInjector_Script_v4.ts4script',
        'Scripts/lot51_core.ts4script',
        'Scripts/sims4communitylib.ts4script',
        'Scripts/oddly_named.ts4script'
      ])
      const scan = makeScan(
        [group],
        [
          makeScriptFile(group.files[0]!, group.id, '2026-11-01T00:00:00.000Z', ['xml_injector/__init__.pyc']),
          makeScriptFile(group.files[1]!, group.id, '2026-11-01T00:00:00.000Z', []),
          makeScriptFile(group.files[2]!, group.id, '2026-11-01T00:00:00.000Z', []),
          makeScriptFile(group.files[3]!, group.id, '2026-11-01T00:00:00.000Z', ['sims4communitylib/utils.pyc'])
        ]
      )
      const report = buildLocalModStatusReport(scan, '2026-11-28T12:00:00.000Z')
      expect(report.entries.map((e) => e.knownModId).sort()).toEqual(['lot51-core', 'sims4communitylib', 'xml-injector'])
      expect(report.entries.every((e) => e.category === 'core-library')).toBe(true)
    })

    it('a CurseForge "XML Injector add-on" group with only a script that needs it is a plain script mod', () => {
      const group: ModGroup = {
        ...folder('cf:3', ['XML Addon/needs_xmlinjector.ts4script']),
        label: 'XML Injector add-on',
        source: 'curseforge'
      }
      const files = [makeScriptFile(group.files[0]!, group.id, '2026-11-01T00:00:00.000Z', ['my_addon/main.pyc'])]
      expect(matchKnownMod(group, files)?.id).not.toBe('xml-injector')
      expect(matchKnownMod(group, [])?.id).not.toBe('xml-injector')
      const entries = buildLocalModStatusReport(makeScan([group], files), '2026-11-28T12:00:00.000Z').entries
      expect(entries.map((e) => e.knownModId)).not.toContain('xml-injector')
      expect(entries).toEqual([expect.objectContaining({ label: 'XML Injector add-on', knownModId: null, category: 'script' })])
    })

    it('a CurseForge "XML Injector" group with its script still matches', () => {
      const group: ModGroup = { ...folder('cf:2', ['XML/xmlinjector_script_v4.ts4script']), label: 'XML Injector', source: 'curseforge' }
      const files = [makeScriptFile(group.files[0]!, group.id, '2026-11-01T00:00:00.000Z', [])]
      expect(matchKnownMod(group, files)?.id).toBe('xml-injector')
      expect(matchKnownMod(group, [])?.id).toBe('xml-injector')
    })
  })

  it('drops label-only split UI mod units with zero own files so absent mods never emit phantom entries (Ember #4 M3)', () => {
    const group: ModGroup = {
      id: 'cf:999',
      label: 'UI Cheats & More Columns in CAS Bundle',
      source: 'curseforge',
      files: ['Bundle/UI_Cheats_Extension.package', 'Bundle/UI_Cheats_Extension.ts4script'],
      bytes: 6144,
      hasScript: true,
      curseForge: { addonId: 999, fileId: 1000, fileDate: '2026-11-25T00:00:00.000Z' }
    }
    const files = [
      makePkgFile(group.files[0]!, group.id, '2026-11-25T00:00:00.000Z'),
      makeScriptFile(group.files[1]!, group.id, '2026-11-25T00:00:00.000Z', ['ui_cheats/main.pyc'])
    ]
    const scan: Scan = { ...makeScan([group], files, '2026-11-20T00:00:00.000Z'), symptom: 'broken-ui' }
    const report = buildLocalModStatusReport(scan, '2026-11-28T12:00:00.000Z')
    expect(report.entries.map((e) => e.knownModId)).toEqual(['ui-cheats'])
    expect(report.entries.some((e) => e.knownModId === 'more-columns')).toBe(false)

    // Single-mod label-only CurseForge group still keeps its one line.
    const singleLabelGroup: ModGroup = {
      id: 'cf:998',
      label: 'UI Cheats Extension',
      source: 'curseforge',
      files: ['Custom/renamed_mod.package'],
      bytes: 2048,
      hasScript: false,
      curseForge: { addonId: 998, fileId: 1001, fileDate: '2026-11-25T00:00:00.000Z' }
    }
    const singleFiles = [makePkgFile(singleLabelGroup.files[0]!, singleLabelGroup.id, '2026-11-25T00:00:00.000Z')]
    const singleReport = buildLocalModStatusReport(
      makeScan([singleLabelGroup], singleFiles, '2026-11-20T00:00:00.000Z'),
      '2026-11-28T12:00:00.000Z'
    )
    expect(singleReport.entries.map((e) => e.knownModId)).toEqual(['ui-cheats'])
  })

  it('anchors short catalog patterns (mccc, lms_, snb_) so unrelated CC filenames never false-match (Ember #4 L7)', () => {
    const unrelatedCases = [
      { id: 'dir:hat', label: 'Hat', path: 'Hat/summer_lms_sunhat.package' },
      { id: 'dir:palm', label: 'Palm', path: 'Palm/palms_tree.package' },
      { id: 'dir:chair', label: 'Chair', path: 'Chair/simccc_chair.package' }
    ]
    for (const c of unrelatedCases) {
      const group: ModGroup = {
        id: c.id,
        label: c.label,
        source: 'folder',
        files: [c.path],
        bytes: 2048,
        hasScript: false,
        curseForge: null
      }
      const files = [makePkgFile(c.path, c.id, '2026-11-01T00:00:00.000Z')]
      expect(matchKnownMod(group, files), c.path).toBeNull()
    }

    // Legitimate prefix/delimited names still match
    const lmsGroup: ModGroup = {
      id: 'dir:lms',
      label: 'LMS',
      source: 'folder',
      files: ['LMS/lms_better_butler.package'],
      bytes: 2048,
      hasScript: false,
      curseForge: null
    }
    expect(matchKnownMod(lmsGroup, [makePkgFile(lmsGroup.files[0]!, lmsGroup.id, '2026-11-01T00:00:00.000Z')])?.id).toBe(
      'littlemssam'
    )

    const mcccGroup: ModGroup = {
      id: 'dir:mccc2',
      label: 'Scripts',
      source: 'folder',
      files: ['Scripts/mccc_2026.ts4script'],
      bytes: 4096,
      hasScript: true,
      curseForge: null
    }
    expect(matchKnownMod(mcccGroup, [makeScriptFile(mcccGroup.files[0]!, mcccGroup.id, '2026-11-01T00:00:00.000Z')])?.id).toBe(
      'mccc'
    )
  })
})

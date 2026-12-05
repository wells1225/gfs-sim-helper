// @vitest-environment node
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { generateFixture, loadSpec } from '../../../../scripts/fixtures/make-fixture.ts'
import type { CulpritHit, CulpritReport } from '../../../shared/corebundle.ts'
import type { Scan } from '../../../shared/model.ts'
import { sampleScan } from '../../../shared/testing/sample.ts'
import { findCulprits } from '../../culprit/index.ts'
import { planFix } from '../../fixes/index.ts'
import { buildInventory } from '../../inventory/index.ts'
import { readClueText } from '../../logs/clue-text.ts'
import { readLogs } from '../../logs/read-logs.ts'
import { runAllRules } from '../rules.ts'
import { culpritPackage } from './culprit.ts'

type ScanInput = Omit<Scan, 'findings'>

function scanWith(culprit: CulpritReport, overrides: Partial<Scan> = {}): ScanInput {
  const { findings: _f, ...scan } = sampleScan(overrides)
  return { ...scan, culprit }
}

function hit(overrides: Partial<CulpritHit> = {}): CulpritHit {
  return {
    relPath: 'Hair/cozy_braids.package',
    groupId: 'dir:hair',
    match: 'named-in-log',
    clues: [{ kind: 'file-name', text: 'cozy_braids.package', logFile: 'BE-ExceptionReport.html', logKind: 'betterExceptions' }],
    logFileModifiedAt: new Date('2026-11-20T20:00:00.000Z'),
    ...overrides
  }
}

function doneReport(hits: CulpritHit[]): CulpritReport {
  return { status: 'done', hits, ambiguous: 0, cluesSeen: hits.length, lookup: 'not-needed', packagesRead: 0, packagesSkipped: 0, tookMs: 1 }
}

describe('culpritPackage', () => {
  it('returns [] when enabled is false', () => {
    expect(culpritPackage(scanWith(doneReport([hit()])), { enabled: false })).toEqual([])
  })

  it('returns [] when the report is off or has no hits', () => {
    expect(culpritPackage(scanWith({ status: 'off', why: 'no-logs' }), { enabled: true })).toEqual([])
    expect(culpritPackage(scanWith(doneReport([])), { enabled: true })).toEqual([])
  })

  it('makes one likely finding for a named-in-log hit, with a one-file set-aside fix', () => {
    const [finding, ...rest] = culpritPackage(scanWith(doneReport([hit()])), { enabled: true })
    expect(rest).toEqual([])
    expect(finding).toEqual({
      id: 'culprit-package:Hair/cozy_braids.package',
      rule: 'culprit-package',
      severity: 'warn',
      certainty: 'likely',
      title: 'An error report points to “cozy_braids.package” in your “Hair” folder',
      detail: expect.stringContaining('The error report names this file.'),
      evidence: ['BE-ExceptionReport.html: cozy_braids.package (names the file)'],
      files: ['Hair/cozy_braids.package'],
      groupIds: ['dir:hair'],
      fixes: [{ fix: 'set-aside-files', files: ['Hair/cozy_braids.package'] }],
      next: 'none'
    })
  })

  it('makes a worth-testing finding for a holds-resource hit', () => {
    const [finding] = culpritPackage(scanWith(doneReport([hit({ match: 'holds-resource' })])), { enabled: true })
    expect(finding!.certainty).toBe('worth-testing')
    expect(finding!.detail).toContain('This file changes the part of the game the error mentions.')
  })

  it('skips a hit whose file is gone from the scan, and a group log-names-mod already names', () => {
    const scan = scanWith(
      doneReport([
        hit({ relPath: 'gone.package', groupId: 'file:gone.package' }),
        hit({ relPath: 'Gameplay/WickedWardrobe/Scripts/wardrobe.ts4script', groupId: 'cf:901234' })
      ])
    )
    const named = {
      ...scan,
      logs: [
        {
          file: 'lastException.txt',
          kind: 'exception' as const,
          fileModifiedAt: '2026-11-20T20:00:00.000Z',
          createdLocal: null,
          gameVersion: null,
          categoryId: null,
          message: null,
          count: 1,
          frames: [],
          modHints: ['c:/users/author/wicked_wardrobe/outfit_picker'],
          completeness: 'complete' as const
        }
      ]
    }
    expect(culpritPackage(named, { enabled: true })).toEqual([])
  })

  it('is registered in RULES and runs there with the shipped flag on', () => {
    const scan = scanWith(doneReport([hit()]))
    const fromRules = runAllRules(scan).filter((f) => f.rule === 'culprit-package')
    expect(fromRules).toHaveLength(1)
    expect(fromRules).toEqual(culpritPackage(scan, { enabled: true }))
  })
})

describe('culprit finding to planFix round trip on the v09-culprit fixture', () => {
  let root = ''
  let scan: ScanInput

  beforeAll(async () => {
    root = await mkdtemp(join(tmpdir(), 'v09-culprit-'))
    const specPath = join(import.meta.dirname, '../../../../scripts/fixtures/specs/v09-culprit.json')
    await generateFixture(await loadSpec(specPath), root)
    const folderPath = join(root, 'Users', 'Player', 'Documents', 'Electronic Arts', 'The Sims 4')
    const inventory = await buildInventory({ modsDir: join(folderPath, 'Mods'), curseForgeInstanceFile: null })
    const logs = await readLogs({ folderPath })
    const culprit = await findCulprits({ folderPath, inventory, logs }, { enabled: true })
    const { findings: _f, ...base } = sampleScan()
    scan = { ...base, folder: { ...base.folder, path: folderPath }, inventory, logs, culprit }
  })

  afterAll(async () => {
    await rm(root, { recursive: true, force: true })
  })

  it('finds the named file and the one key holder, and stays silent on the ambiguous key and the newer file', () => {
    const report = scan.culprit
    expect(report?.status).toBe('done')
    if (report?.status !== 'done') return
    expect(report.hits.map((h) => [h.relPath, h.match])).toEqual([
      ['CAS/Hair/long_wavy_hair.package', 'named-in-log'],
      ['Gameplay/loot_override.package', 'holds-resource']
    ])
    expect(report.lookup).toBe('done')
    expect(report.ambiguous).toBe(1) // the key held by two groups
  })

  it('never puts her Windows user name into a clue', async () => {
    const text = await readClueText(scan.folder.path, scan.logs.find((l) => l.kind === 'betterExceptions')!)
    expect(text).toContain('Player') // the log holds it…
    expect(JSON.stringify(scan.culprit)).not.toContain('Player') // …the report does not
  })

  it('each finding plans a one-file set-aside through planFix', async () => {
    const findings = culpritPackage(scan, { enabled: true })
    expect(findings).toHaveLength(2)
    for (const finding of findings) {
      const plan = planFix(scan as Scan, finding.fixes[0]!, { holdingDir: join(root, 'holding'), entryId: 'e1' })
      expect(plan.status).toBe('planned')
      if (plan.status !== 'planned') continue
      expect(plan.plan.action).toBe('set-aside-files')
      expect(plan.plan.steps).toEqual([
        {
          kind: 'move',
          from: join(scan.inventory.modsDir, ...finding.files[0]!.split('/')),
          to: join(root, 'holding', 'e1', 'Mods', ...finding.files[0]!.split('/'))
        }
      ])
    }
    // The fixture is real bytes on disk: the planned source exists.
    await expect(readFile(join(scan.inventory.modsDir, 'Gameplay', 'loot_override.package'))).resolves.toBeTruthy()
  })
})

// @vitest-environment node
import { describe, expect, it } from 'vitest'
import type { LogReport } from '../../shared/model.ts'
import { DIAG_CAPS, foldIncidents } from './incidents.ts'

function makeReport(overrides: Partial<LogReport> = {}): LogReport {
  return {
    file: 'lastException.txt',
    kind: 'exception',
    fileModifiedAt: '2026-12-07T19:51:12.000Z',
    createdLocal: '2026-12-07 19:51:12',
    gameVersion: '1.130.10.1030',
    categoryId: 'outfit_picker.py:142',
    message: 'AttributeError: boom',
    count: 1,
    frames: [
      { path: 'T:\\InGame\\Gameplay\\Scripts\\Server\\scheduling.py', line: 219, origin: 'game' },
      { path: 'C:\\Users\\ModAuthor\\Projects\\wicked_wardrobe\\outfit_picker.py', line: 142, origin: 'mod' }
    ],
    modHints: ['c:/users/modauthor/projects/wicked_wardrobe/outfit_picker'],
    completeness: 'complete',
    ...overrides
  }
}

describe('foldIncidents', () => {
  it('returns [] for empty input', () => {
    expect(foldIncidents([])).toEqual([])
  })

  it('folds triple report (lastException + BE + MCCC) into one incident with primary exception and max count (H4)', () => {
    const gameLe = makeReport({
      file: 'lastException_63887259912.txt',
      kind: 'exception',
      fileModifiedAt: '2026-12-07T19:51:12.000Z',
      createdLocal: '2026-12-07 19:51:12',
      categoryId: 'outfit_picker.py:142',
      count: 2
    })
    const be = makeReport({
      file: 'BE-ExceptionReport.html',
      kind: 'betterExceptions',
      fileModifiedAt: '2026-12-07T19:51:15.000Z',
      createdLocal: '2026-12-07 19:51:12',
      categoryId: 'OUTFIT_PICKER.PY:142',
      count: 3
    })
    const mccc = makeReport({
      file: 'Mods/MCCC/mc_lastexception.html',
      kind: 'mccc',
      fileModifiedAt: '2026-12-07T19:51:18.000Z',
      createdLocal: '2026-12-07 19:51:12',
      categoryId: null,
      count: 1,
      frames: [
        { path: 'T:/InGame/Gameplay/Scripts/Server/scheduling.py', line: 219, origin: 'game' },
        { path: 'c:/users/modauthor/projects/wicked_wardrobe/outfit_picker.py', line: 142, origin: 'mod' }
      ]
    })

    // Shuffle input order to verify deterministic primary selection.
    const incidents = foldIncidents([mccc, be, gameLe])
    expect(incidents).toHaveLength(1)

    const incident = incidents[0]!
    expect(incident.primary).toBe(gameLe)
    expect(incident.sources.map((s) => s.kind)).toEqual(['exception', 'betterExceptions', 'mccc'])
    expect(incident.sources.map((s) => s.file)).toEqual([
      'lastException_63887259912.txt',
      'BE-ExceptionReport.html',
      'Mods/MCCC/mc_lastexception.html'
    ])
    expect(incident.count).toBe(3) // max, never sum (2 + 3 + 1)
    expect(incident.at).toBe('2026-12-07T19:51:12.000Z')
    expect(incident.gameVersion).toBe('1.130.10.1030')
    expect(incident.fresh).toBeUndefined()
  })

  it('prefers betterExceptions over mccc when no game lastException is present', () => {
    const be = makeReport({
      file: 'BE-ExceptionReport.html',
      kind: 'betterExceptions',
      fileModifiedAt: '2026-12-07T19:51:15.000Z'
    })
    const mccc = makeReport({
      file: 'Mods/MCCC/mc_lastexception.html',
      kind: 'mccc',
      categoryId: null,
      fileModifiedAt: '2026-12-07T19:51:18.000Z'
    })

    const incidents = foldIncidents([mccc, be])
    expect(incidents).toHaveLength(1)
    expect(incidents[0]!.primary).toBe(be)
    expect(incidents[0]!.sources.map((s) => s.kind)).toEqual(['betterExceptions', 'mccc'])
  })

  it('respects the DIAG_CAPS.sameIncidentSeconds (120s) boundary', () => {
    expect(DIAG_CAPS.sameIncidentSeconds).toBe(120)

    const base = makeReport({
      file: 'lastException.txt',
      createdLocal: '2026-12-07 19:50:00',
      fileModifiedAt: '2026-12-07T19:50:00.000Z'
    })
    const atBoundary = makeReport({
      file: 'BE-ExceptionReport.html',
      kind: 'betterExceptions',
      createdLocal: '2026-12-07 19:52:00',
      fileModifiedAt: '2026-12-07T19:52:00.000Z'
    })
    const pastBoundary = makeReport({
      file: 'BE-ExceptionReport-2.html',
      kind: 'betterExceptions',
      createdLocal: '2026-12-07 19:52:01',
      fileModifiedAt: '2026-12-07T19:52:01.000Z'
    })

    expect(foldIncidents([base, atBoundary])).toHaveLength(1)
    expect(foldIncidents([base, pastBoundary])).toHaveLength(2)
  })

  it('falls back to fileModifiedAt when either report lacks a valid createdLocal', () => {
    const gameLe = makeReport({
      file: 'lastException.txt',
      createdLocal: '2026-12-07 12:00:00', // local clock differs from UTC by 7h
      fileModifiedAt: '2026-12-07T19:00:00.000Z'
    })
    const mccc = makeReport({
      file: 'Mods/MCCC/mc_lastexception.html',
      kind: 'mccc',
      categoryId: null,
      createdLocal: null,
      fileModifiedAt: '2026-12-07T19:00:30.000Z'
    })

    const incidents = foldIncidents([gameLe, mccc])
    expect(incidents).toHaveLength(1)
    expect(incidents[0]!.sources).toHaveLength(2)
  })

  it('never folds crash reports, even with identical timestamps and categoryIds', () => {
    const crash1 = makeReport({
      file: 'lastCrash.txt',
      kind: 'crash',
      categoryId: '0x1234',
      frames: [],
      modHints: [],
      message: null
    })
    const crash2 = makeReport({
      file: 'lastCrash_2.txt',
      kind: 'crash',
      categoryId: '0x1234',
      frames: [],
      modHints: [],
      message: null
    })

    const incidents = foldIncidents([crash1, crash2])
    expect(incidents).toHaveLength(2)
    expect(incidents.every((i) => i.sources.length === 1)).toBe(true)
  })

  it('never folds when uncertain: missing categoryId + empty frames, different categoryIds, different game versions, or UI vs Python', () => {
    const noInfoA = makeReport({ file: 'a.txt', categoryId: null, frames: [], modHints: [] })
    const noInfoB = makeReport({ file: 'b.txt', kind: 'mccc', categoryId: null, frames: [], modHints: [] })
    expect(foldIncidents([noInfoA, noInfoB])).toHaveLength(2)

    const diffCatA = makeReport({ file: 'a.txt', categoryId: 'a.py:10' })
    const diffCatB = makeReport({ file: 'b.txt', kind: 'betterExceptions', categoryId: 'b.py:20' })
    expect(foldIncidents([diffCatA, diffCatB])).toHaveLength(2)

    const diffVerA = makeReport({ file: 'a.txt', gameVersion: '1.129.39.1030' })
    const diffVerB = makeReport({ file: 'b.txt', kind: 'betterExceptions', gameVersion: '1.130.10.1030' })
    expect(foldIncidents([diffVerA, diffVerB])).toHaveLength(2)

    const uiReport = makeReport({
      file: 'lastUIException.txt',
      kind: 'uiException',
      categoryId: 'same.py:10',
      frames: [{ path: 'widgets.Example::Panel/onUpdate', line: null, origin: 'game' }],
      modHints: []
    })
    const pyReport = makeReport({
      file: 'lastException.txt',
      kind: 'exception',
      categoryId: 'same.py:10'
    })
    expect(foldIncidents([uiReport, pyReport])).toHaveLength(2)

    // Missing line number on innermost Python frame -> uncertain, do not fold.
    const noLineA = makeReport({
      file: 'a.txt',
      categoryId: null,
      frames: [{ path: 'C:\\Mods\\a\\x.py', line: null, origin: 'mod' }]
    })
    const noLineB = makeReport({
      file: 'b.txt',
      kind: 'mccc',
      categoryId: null,
      frames: [{ path: 'C:\\Mods\\a\\x.py', line: null, origin: 'mod' }]
    })
    expect(foldIncidents([noLineA, noLineB])).toHaveLength(2)
  })

  it('prevents transitive time chaining beyond sameIncidentSeconds', () => {
    const r1 = makeReport({
      file: 'lastException_1.txt',
      createdLocal: '2026-12-07 19:00:00',
      fileModifiedAt: '2026-12-07T19:00:00.000Z'
    })
    const r2 = makeReport({
      file: 'lastException_2.txt',
      createdLocal: '2026-12-07 19:01:40', // +100s from r1
      fileModifiedAt: '2026-12-07T19:01:40.000Z'
    })
    const r3 = makeReport({
      file: 'lastException_3.txt',
      createdLocal: '2026-12-07 19:03:20', // +100s from r2, +200s from r1
      fileModifiedAt: '2026-12-07T19:03:20.000Z'
    })

    const incidents = foldIncidents([r1, r2, r3])
    expect(incidents).toHaveLength(2)
  })

  it('populates fresh and borrows gameVersion from another source when primary has null gameVersion', () => {
    const gameLe = makeReport({
      file: 'lastException.txt',
      gameVersion: null,
      fileModifiedAt: '2026-12-07T19:51:12.000Z'
    })
    const mccc = makeReport({
      file: 'Mods/MCCC/mc_lastexception.html',
      kind: 'mccc',
      categoryId: null,
      gameVersion: '1.129.39.1030',
      fileModifiedAt: '2026-12-07T19:51:18.000Z'
    })

    const incidents = foldIncidents([gameLe, mccc], {
      freshness: {
        gameVersion: '1.130.10.1030',
        gameUpdatedAt: '2026-12-01T00:00:00.000Z',
        scanAt: '2026-12-08T12:00:00.000Z'
      }
    })
    expect(incidents).toHaveLength(1)
    expect(incidents[0]!.gameVersion).toBe('1.129.39.1030')
    expect(incidents[0]!.fresh).toBe(false)
  })

  it('orders returned incidents newest first without mutating the input array', () => {
    const older = makeReport({
      file: 'lastException_old.txt',
      categoryId: 'old.py:1',
      createdLocal: '2026-12-06 10:00:00',
      fileModifiedAt: '2026-12-06T10:00:00.000Z'
    })
    const newer = makeReport({
      file: 'lastException_new.txt',
      categoryId: 'new.py:2',
      createdLocal: '2026-12-07 10:00:00',
      fileModifiedAt: '2026-12-07T10:00:00.000Z'
    })

    const input = [older, newer]
    const incidents = foldIncidents(input)
    expect(input).toEqual([older, newer])
    expect(incidents.map((i) => i.primary.file)).toEqual(['lastException_new.txt', 'lastException_old.txt'])
  })
})

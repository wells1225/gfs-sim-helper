// @vitest-environment node
import { describe, expect, it } from 'vitest'
import type { LogFrame } from '../../shared/model.ts'
import { classifyExceptionVerdict, runRules } from './index.ts'
import { cleanScan, crashLog, log, other, pkg, script, type ScanInput } from './testing.ts'

/** The scan as runScan hands it over: with its findings. */
function verdictOf(scan: ScanInput) {
  return classifyExceptionVerdict({ ...scan, findings: runRules(scan) })
}

const GAME_FRAMES: LogFrame[] = [
  { path: 'T:/InGame/Gameplay/Scripts/Server/zone.py', line: 12, origin: 'game' },
  { path: 'T:/InGame/Gameplay/Scripts/Server/sims/sim_info.py', line: 80, origin: 'game' }
]

/** Fresh mods: none older than the game update, so nothing looks outdated. */
const FRESH = '2026-11-16T10:00:00.000Z'

describe('classifyExceptionVerdict', () => {
  it('is null when the game wrote no logs', () => {
    expect(verdictOf(cleanScan())).toBeNull()
  })

  it('set-aside: a log names a mod', () => {
    const scan = cleanScan({ logs: [log({ modHints: ['c:/users/modauthor/projects/wicked_wardrobe/outfit_picker'] })] })
    const verdict = verdictOf(scan)
    expect(verdict).toMatchObject({
      kind: 'set-aside',
      headline: 'We spotted a mod that may be behind these errors',
      suspectGroupIds: ['cf:901234'],
      suspectLabels: ['Wicked Wardrobe'],
      logFiles: ['lastException_63887259912.txt']
    })
    expect(verdict!.summary).toContain('“Wicked Wardrobe”')
    expect(verdict!.summary).not.toMatch(/cf:|ts4script|\//)
  })

  it('set-aside: a known UI mod beside a UI error log', () => {
    const files = [
      script('UI_Cheats/ui_cheats_extension.ts4script', ['ui_cheats/__init__.pyc'], { modifiedAt: FRESH }),
      pkg('UI_Cheats/ui_cheats_extension.package', { modifiedAt: FRESH })
    ]
    const scan = cleanScan({ files, logs: [log({ file: 'lastUIException_1.txt', kind: 'uiException' })] })
    expect(verdictOf(scan)).toMatchObject({ kind: 'set-aside', suspectGroupIds: ['dir:ui_cheats'], suspectLabels: ['UI_Cheats'] })
  })

  it('update-mod: nothing named, but a script mod is older than the game update', () => {
    const files = [script('OldMod/old.ts4script', ['old_mod/main.pyc'], { modifiedAt: '2026-10-01T00:00:00.000Z' }), pkg('Hair/hair.package', { modifiedAt: FRESH })]
    const scan = cleanScan({ files, symptom: 'world-select-loop', logs: [log({ count: 4 })] })
    const verdict = verdictOf(scan)
    expect(verdict).toMatchObject({
      kind: 'update-mod',
      headline: 'An outdated script or UI mod likely needs an update',
      suspectGroupIds: ['dir:oldmod'],
      suspectLabels: ['OldMod']
    })
    expect(verdict!.summary).toContain('“OldMod”')
  })

  it('update-mod: an old known UI mod with a UI error log that names nothing', () => {
    const files = [pkg('MoreColumns/weerbesu_more_cas_columns.package', { modifiedAt: '2026-10-01T00:00:00.000Z' })]
    // known-ui-mod fires (ui-log), so the verdict names it as the one to set aside: that is the stronger call.
    const withLog = cleanScan({ files, logs: [log({ kind: 'uiException', file: 'lastUIException_2.txt' })] })
    expect(verdictOf(withLog)!.kind).toBe('set-aside')
    // Without the finding (an older scan), the age alone says update.
    const findingsFree = { ...withLog, findings: [] }
    expect(classifyExceptionVerdict(findingsFree)).toMatchObject({ kind: 'update-mod', suspectGroupIds: ['dir:morecolumns'] })
  })

  it('update-mod: a crash with fresh UI Cheats beside an old More Columns package in one folder, as Mod status says', () => {
    const files = [
      script('UI_Mods/UI_Cheats_Extension.ts4script', ['ui_cheats/__init__.pyc'], { modifiedAt: FRESH }),
      pkg('UI_Mods/UI_Cheats_Extension.package', { modifiedAt: FRESH }),
      pkg('UI_Mods/more_cas_columns.package', { modifiedAt: '2026-10-01T00:00:00.000Z' })
    ]
    const scan = cleanScan({ files, symptom: 'closes', logs: [crashLog()] })
    expect(verdictOf(scan)).toMatchObject({ kind: 'update-mod', suspectGroupIds: ['dir:ui_mods'] })
  })

  it('run-fifty-fifty: fresh UI Cheats beside old unrelated CC is not called outdated', () => {
    const files = [
      script('UI_Mods/UI_Cheats_Extension.ts4script', ['ui_cheats/__init__.pyc'], { modifiedAt: FRESH }),
      pkg('UI_Mods/UI_Cheats_Extension.package', { modifiedAt: FRESH }),
      pkg('UI_Mods/hair.package', { modifiedAt: '2026-10-01T00:00:00.000Z' })
    ]
    const scan = cleanScan({ files, symptom: 'closes', logs: [crashLog()] })
    expect(verdictOf(scan)!.kind).toBe('run-fifty-fifty')
  })

  it('names three mods at most in the sentence, and keeps every suspect in the lists', () => {
    const files = Array.from({ length: 200 }, (_, i) =>
      script(`Folder${String(i).padStart(3, '0')}/mod${i}.ts4script`, [`mod${i}/main.pyc`], { modifiedAt: '2026-10-01T00:00:00.000Z' })
    )
    const verdict = verdictOf(cleanScan({ files, logs: [log({ count: 3 })] }))!
    expect(verdict.kind).toBe('update-mod')
    expect(verdict.suspectGroupIds).toHaveLength(200)
    expect(verdict.suspectLabels).toHaveLength(200)
    expect(verdict.summary).toContain('“Folder000”, “Folder001”, “Folder002” and 197 more')
    expect(verdict.summary).not.toContain('Folder003')
  })

  it('likely-game-bug: errors only mention base-game code', () => {
    const files = [script('Fresh/fresh.ts4script', ['fresh/main.pyc'], { modifiedAt: FRESH }), pkg('Hair/hair.package', { modifiedAt: FRESH })]
    const scan = cleanScan({ files, logs: [log({ frames: GAME_FRAMES, count: 3 }), log({ file: 'lastException_2.txt', frames: GAME_FRAMES })] })
    const verdict = verdictOf(scan)
    expect(verdict).toMatchObject({ kind: 'likely-game-bug', headline: 'This looks like a Sims 4 game bug, not your mods', suspectGroupIds: [] })
    expect(verdict!.summary).toContain('You do not need to delete your mods')
  })

  it('likely-game-bug: she has no mods at all, even with a crash', () => {
    const scan = cleanScan({ files: [other('readme.txt')], logs: [crashLog()] })
    const verdict = verdictOf(scan)
    expect(verdict).toMatchObject({ kind: 'likely-game-bug', suspectGroupIds: [], logFiles: ['lastCrash.txt'] })
    expect(verdict!.summary).toContain('no mods')
  })

  it('a Mods folder that could not be read is never "no mods": it is inconclusive, not a game bug', () => {
    const base = cleanScan({ files: [], logs: [crashLog()] })
    const scan = { ...base, inventory: { ...base.inventory, skipped: [{ relPath: '', detail: 'unreadable' }] } }
    const verdict = verdictOf(scan)
    expect(verdict?.kind).not.toBe('likely-game-bug')
    expect(verdict!.summary).not.toContain('no mods')
    expect(verdict).toMatchObject({
      kind: 'run-fifty-fifty',
      headline: 'Your Mods folder could not be checked completely',
      suspectGroupIds: []
    })
  })

  it('an unreadable Mods folder with only base-game errors is inconclusive, not a game bug', () => {
    const base = cleanScan({ files: [], logs: [log({ frames: GAME_FRAMES, count: 3 })] })
    const scan = { ...base, inventory: { ...base.inventory, skipped: [{ relPath: '', detail: 'unreadable' }] } }
    expect(verdictOf(scan)).toMatchObject({ kind: 'run-fifty-fifty', headline: 'Your Mods folder could not be checked completely' })
  })

  it('an unreadable Mods folder with one quiet error is inconclusive, not safe to ignore', () => {
    const base = cleanScan({ files: [], symptom: 'not-sure', logs: [log()] })
    const scan = { ...base, inventory: { ...base.inventory, skipped: [{ relPath: '', detail: 'unreadable' }] } }
    expect(verdictOf(scan)).toMatchObject({ kind: 'run-fifty-fifty', headline: 'Your Mods folder could not be checked completely' })
  })

  it('likely-game-bug: a complete empty inventory with a crash is still a game bug', () => {
    const base = cleanScan({ files: [], logs: [crashLog()] })
    const scan = { ...base, inventory: { ...base.inventory, skipped: [] } }
    expect(verdictOf(scan)).toMatchObject({ kind: 'likely-game-bug' })
  })

  it('is not a game bug when a crash log sits beside game-only errors', () => {
    const files = [pkg('Hair/hair.package', { modifiedAt: FRESH })]
    const scan = cleanScan({ files, logs: [log({ frames: GAME_FRAMES }), crashLog()] })
    expect(verdictOf(scan)!.kind).toBe('run-fifty-fifty')
  })

  it('safe-to-ignore: one quiet one-off error, nothing named, nothing old', () => {
    const files = [pkg('Hair/hair.package', { modifiedAt: FRESH })]
    const scan = cleanScan({ files, symptom: 'not-sure', logs: [log()] })
    expect(verdictOf(scan)).toMatchObject({
      kind: 'safe-to-ignore',
      headline: 'This one-off error is likely safe to ignore',
      suspectGroupIds: [],
      suspectLabels: []
    })
  })

  it('is not safe to ignore when the error repeats, she picked a symptom, or it is a UI error', () => {
    const files = [pkg('Hair/hair.package', { modifiedAt: FRESH })]
    const symptom = 'not-sure' as const
    expect(verdictOf(cleanScan({ files, symptom, logs: [log({ count: 2 })] }))!.kind).toBe('run-fifty-fifty')
    expect(verdictOf(cleanScan({ files, symptom: 'closes', logs: [log()] }))!.kind).toBe('run-fifty-fifty')
    expect(verdictOf(cleanScan({ files, symptom, logs: [log({ kind: 'uiException' })] }))!.kind).toBe('run-fifty-fifty')
    expect(verdictOf(cleanScan({ files, symptom, logs: [log(), log({ file: 'lastException_2.txt' })] }))!.kind).toBe('run-fifty-fifty')
  })

  it('safe-to-ignore: one quiet one-off error stays calm even when an older script mod is installed', () => {
    const files = [
      script('OldMod/old.ts4script', ['old_mod/main.pyc'], { modifiedAt: '2026-10-01T00:00:00.000Z' }),
      pkg('Hair/hair.package', { modifiedAt: FRESH })
    ]
    const scan = cleanScan({ files, symptom: 'not-sure', logs: [log()] })
    expect(verdictOf(scan)).toMatchObject({
      kind: 'safe-to-ignore',
      headline: 'This one-off error is likely safe to ignore',
      suspectGroupIds: [],
      suspectLabels: []
    })
  })

  it('run-fifty-fifty: crashes with mods installed and no culprit named', () => {
    const files = [script('Fresh/fresh.ts4script', ['fresh/main.pyc'], { modifiedAt: FRESH }), pkg('Hair/hair.package', { modifiedAt: FRESH })]
    const scan = cleanScan({ files, symptom: 'closes', logs: [crashLog(), crashLog({ file: 'lastCrash_2.txt' })] })
    expect(verdictOf(scan)).toMatchObject({
      kind: 'run-fifty-fifty',
      headline: 'The logs did not name which mod caused this',
      suspectGroupIds: [],
      logFiles: ['lastCrash.txt', 'lastCrash_2.txt']
    })
  })

  it('set-aside: a culprit-package hit overrides likely-game-bug on game-only frames (Ember #3 M6)', () => {
    const files = [pkg('Tuning/bad_tuning.package', { modifiedAt: FRESH })]
    const scan = cleanScan({
      files,
      logs: [log({ frames: GAME_FRAMES, count: 2 })],
      culprit: {
        status: 'done',
        hits: [
          {
            relPath: 'Tuning/bad_tuning.package',
            groupId: 'dir:tuning',
            match: 'holds-resource',
            clues: [{ kind: 'tuning-name', text: 'sims4.tuning.instances.bad_buff', logFile: 'lastException_63887259912.txt', logKind: 'exception' }],
            logFileModifiedAt: new Date('2026-11-20T20:00:00.000Z')
          }
        ],
        ambiguous: 0,
        cluesSeen: 1,
        lookup: 'done',
        packagesRead: 1,
        packagesSkipped: 0,
        tookMs: 2
      }
    })
    const verdict = verdictOf(scan)
    expect(verdict).toMatchObject({
      kind: 'set-aside',
      headline: 'We spotted a mod that may be behind these errors',
      suspectGroupIds: ['dir:tuning'],
      suspectLabels: ['Tuning']
    })
  })
})

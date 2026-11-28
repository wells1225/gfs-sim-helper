// @vitest-environment node
import { link, mkdir, mkdtemp, realpath, rm, stat, symlink, utimes, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterEach, describe, expect, it } from 'vitest'
import type { LogReport } from '../../shared/model.ts'
import { generateFixture, loadSpec } from '../../../scripts/fixtures/make-fixture.ts'
import { createFixtureHost } from '../locate/fixture-host.ts'
import { locate } from '../locate/index.ts'
import { makeRedactor } from '../redact.ts'
import { collectUserNames } from '../requests/names.ts'
import { findRelevantExceptionLog, MAX_TRACEBACK_CHARS, type MakerLogProject } from './logs.ts'

const ENV = { USERNAME: 'Lila', USERPROFILE: 'C:\\Users\\Lila' }
const redact = makeRedactor(ENV)
const userNames = collectUserNames(ENV)

const roots: string[] = []
afterEach(async () => {
  while (roots.length > 0) await rm(roots.pop()!, { recursive: true, force: true })
})

const PROJECT: MakerLogProject = {
  slug: 'fast_homework',
  installedFolder: 'Mods/Sims Helper - Fast Homework',
  files: [{ name: 'sims_helper_fast_homework.ts4script' }]
}

const HOME = 'C:\\Users\\Lila\\Documents\\Electronic Arts\\The Sims 4'

function escapeXml(text: string): string {
  return text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;')
}

function traceback(modFrame: boolean): string {
  return [
    `[lila@example.com] Error invoking command in ${HOME}\\Saves\\Slot_00000002.save`,
    'Traceback (most recent call last):',
    '  File "T:\\InGame\\Gameplay\\Scripts\\Server\\sims4\\commands.py", line 210, in invoke',
    modFrame
      ? `  File "${HOME}\\Mods\\Sims Helper - Fast Homework\\sims_helper_fast_homework.ts4script\\sims_helper_fast_homework\\__init__.py", line 14, in toggle_fast_homework`
      : '  File "T:\\InGame\\Gameplay\\Scripts\\Server\\careers\\career_base.py", line 99, in on_homework',
    `AttributeError: 'NoneType' object has no attribute 'enabled' (C:\\Users\\Lila\\Desktop\\notes.txt)`
  ].join('\n')
}

function lastException(body: string): string {
  return `<?xml version="1.0"?>\n<root>\n<report>\n<version>2</version>\n<type>desync</type>\n<createtime>2026-11-27 20:01:02</createtime>\n<buildsignature>Local.Unknown.Unknown.1.110.311.1020-1.200.000.000.Release</buildsignature>\n<categoryid>commands.py:210</categoryid>\n<desyncdata>${escapeXml(body)}</desyncdata>\n</report>\n</root>\n`
}

function beReport(body: string): string {
  // Better Exceptions puts the raw report into a div, encoded once more on top of the XML encoding.
  return `<html><body><h1>BE report</h1><div id="beRawLEData" style="display:none">${escapeXml(lastException(body))}</div></body></html>`
}

function mcccReport(body: string): string {
  return `<html><body><p>MC Command Center exception</p><p>Game Version: 1.110.311.1020</p><pre>${escapeXml(body)}</pre></body></html>`
}

async function simsFolder(): Promise<string> {
  const base = await realpath(await mkdtemp(join(tmpdir(), 'sims-helper-maker-logs-')))
  roots.push(base)
  const root = join(base, 'Users', 'Lila', 'Documents', 'Electronic Arts', 'The Sims 4')
  await mkdir(join(root, 'Mods', 'MCCC'), { recursive: true })
  await mkdir(join(root, 'Saves'), { recursive: true })
  await writeFile(join(root, 'Saves', 'Slot_00000001.save'), 'SAVE BYTES Lila')
  return root
}

async function put(root: string, rel: string, text: string, minutesAgo: number): Promise<void> {
  const file = join(root, ...rel.split('/'))
  await writeFile(file, text)
  const when = new Date(Date.now() - minutesAgo * 60_000)
  await utimes(file, when, when)
}

function expectClean(text: string): void {
  expect(text).not.toMatch(/lila/i)
  expect(text).not.toMatch(/<user>/i)
  expect(text).not.toMatch(/@example\.com/)
  expect(text).not.toMatch(/[A-Za-z]:[\\/]/)
  expect(text).not.toMatch(/\\\\/)
  expect(text).not.toMatch(/(?:^|[^\w.])\/(?:Users|home|private|var|tmp)\//i)
  expect(text).not.toMatch(/(?:^|[\s/"'])(?:Saves|Tray)[\\/]/i)
  expect(text).not.toMatch(/Slot_0000000/)
  expect(text).not.toMatch(/Documents|Electronic Arts|The Sims 4/)
}

describe('findRelevantExceptionLog', () => {
  it('picks the log that names the mod over a newer one that does not', async () => {
    const root = await simsFolder()
    await put(root, 'lastException.txt', lastException(traceback(true)), 30)
    await put(root, 'lastException_2.txt', lastException(traceback(false)), 1)

    const match = await findRelevantExceptionLog({ simsFolderPath: root, project: PROJECT, redact, userNames })
    expect(match?.logFile).toBe('lastException.txt')
    expect(match?.redactedTraceback).toContain(
      'File "Mods/Sims Helper - Fast Homework/sims_helper_fast_homework.ts4script/sims_helper_fast_homework/__init__.py", line 14, in toggle_fast_homework'
    )
    expect(match?.redactedTraceback).toContain('File "sims4/commands.py", line 210, in invoke')
    expect(match?.summary).toContain("AttributeError: 'NoneType' object has no attribute 'enabled'")
    expect(Date.parse(match!.fileModifiedAt)).toBeLessThan(Date.now() - 20 * 60_000)
    expectClean(match!.redactedTraceback)
    expectClean(match!.summary)
  })

  it('reads a Better Exceptions report and an MCCC report', async () => {
    const root = await simsFolder()
    await put(root, 'BE-ExceptionReport_1.html', beReport(traceback(true)), 5)
    const be = await findRelevantExceptionLog({ simsFolderPath: root, project: PROJECT, redact, userNames })
    expect(be?.logFile).toBe('BE-ExceptionReport_1.html')
    expect(be?.redactedTraceback).toContain('sims_helper_fast_homework/__init__.py", line 14')
    expect(be?.redactedTraceback).not.toMatch(/&lt;|&amp;|<div/)
    expectClean(be!.redactedTraceback)

    await put(root, 'Mods/MCCC/mc_lastexception.html', mcccReport(traceback(true)), 1)
    const mccc = await findRelevantExceptionLog({ simsFolderPath: root, project: PROJECT, redact, userNames })
    expect(mccc?.logFile).toBe('Mods/MCCC/mc_lastexception.html')
    expect(mccc?.redactedTraceback.startsWith('Traceback (most recent call last):')).toBe(true)
    expect(mccc?.redactedTraceback).toContain('sims_helper_fast_homework/__init__.py", line 14')
    expectClean(mccc!.redactedTraceback)
    expectClean(mccc!.summary)
  })

  it('falls back to the newest exception log when none names the mod, and never to a crash log', async () => {
    const root = await simsFolder()
    await put(root, 'lastException.txt', lastException(traceback(false)), 20)
    await put(root, 'lastUIException.txt', lastException('UI error\n  at Foo()'), 10)
    await put(root, 'lastCrash.txt', lastException('crash'), 1)

    const match = await findRelevantExceptionLog({ simsFolderPath: root, project: PROJECT, redact, userNames })
    expect(match?.logFile).toBe('lastUIException.txt')
    expect(match?.redactedTraceback).toContain('UI error')
  })

  it('uses the scan reports to choose, and ignores their crash logs and unsafe paths', async () => {
    const root = await simsFolder()
    await put(root, 'lastException.txt', lastException(traceback(true)), 30)
    await put(root, 'lastException_2.txt', lastException(traceback(false)), 1)
    const report = (file: string, kind: LogReport['kind'], at: number, hints: string[]): LogReport => ({
      file,
      kind,
      fileModifiedAt: new Date(Date.now() - at * 60_000).toISOString(),
      createdLocal: null,
      gameVersion: null,
      categoryId: null,
      message: null,
      count: 1,
      frames: [],
      modHints: hints,
      completeness: 'complete'
    })
    const scanLogs = [
      report('lastCrash.txt', 'crash', 0, []),
      report('../Saves/Slot_00000001.save', 'exception', 0, ['sims_helper_fast_homework']),
      report('lastException_2.txt', 'exception', 1, []),
      report('lastException.txt', 'exception', 30, ['mods/sims helper - fast homework/x'])
    ]
    const match = await findRelevantExceptionLog({ simsFolderPath: root, scanLogs, project: PROJECT, redact, userNames })
    expect(match?.logFile).toBe('lastException.txt')
  })

  it('reads the log she picked, and refuses one outside the exception logs', async () => {
    const root = await simsFolder()
    await put(root, 'lastException.txt', lastException(traceback(true)), 30)
    await put(root, 'lastException_2.txt', lastException(traceback(false)), 1)

    const picked = await findRelevantExceptionLog({
      simsFolderPath: root,
      project: PROJECT,
      requestedLogFile: 'lastException_2.txt',
      redact,
      userNames
    })
    expect(picked?.logFile).toBe('lastException_2.txt')

    for (const requestedLogFile of [
      '../Saves/Slot_00000001.save',
      'Saves/Slot_00000001.save',
      'Saves/lastException.txt',
      'Tray/lastException.txt',
      '..\\lastException.txt',
      join(root, 'lastException.txt'),
      'C:\\lastException.txt',
      'Mods/../lastException.txt',
      'Options.ini',
      'lastCrash.txt',
      'missing/lastException.txt',
      'lastException_404.txt'
    ]) {
      expect(
        await findRelevantExceptionLog({ simsFolderPath: root, project: PROJECT, requestedLogFile, redact, userNames }),
        requestedLogFile
      ).toBeNull()
    }
  })

  it('refuses a log that is a link out of the Sims folder or into Saves', async () => {
    const root = await simsFolder()
    const outside = join(root, '..', 'outside.txt')
    await writeFile(outside, lastException(traceback(true)))
    try {
      await symlink(outside, join(root, 'lastException.txt'))
      await symlink(join(root, 'Saves', 'Slot_00000001.save'), join(root, 'lastException_2.txt'))
    } catch (error) {
      // Windows without the right to make links: nothing to test here.
      if ((error as NodeJS.ErrnoException).code === 'EPERM') return
      throw error
    }
    for (const requestedLogFile of ['lastException.txt', 'lastException_2.txt']) {
      expect(
        await findRelevantExceptionLog({ simsFolderPath: root, project: PROJECT, requestedLogFile, redact, userNames })
      ).toBeNull()
    }
    expect(await findRelevantExceptionLog({ simsFolderPath: root, project: PROJECT, redact, userNames })).toBeNull()
  })

  it('returns null when there is no exception log', async () => {
    const root = await simsFolder()
    expect(await findRelevantExceptionLog({ simsFolderPath: root, project: PROJECT, redact, userNames })).toBeNull()
    expect(
      await findRelevantExceptionLog({ simsFolderPath: join(root, 'nope'), project: PROJECT, redact, userNames })
    ).toBeNull()
  })

  it('caps a long traceback and keeps its innermost end', async () => {
    const root = await simsFolder()
    const frames = Array.from(
      { length: 400 },
      (_, i) => `  File "T:\\InGame\\Gameplay\\Scripts\\Server\\sims4\\deep${i}.py", line ${i}, in step${i}`
    )
    const body = ['Traceback (most recent call last):', ...frames, traceback(true)].join('\n')
    await put(root, 'lastException.txt', lastException(body), 1)
    const match = await findRelevantExceptionLog({ simsFolderPath: root, project: PROJECT, redact, userNames })
    expect(match!.redactedTraceback.length).toBeLessThanOrEqual(MAX_TRACEBACK_CHARS)
    expect(match!.redactedTraceback.split('\n').length).toBeLessThanOrEqual(121)
    expect(match!.redactedTraceback.startsWith('(earlier lines cut)')).toBe(true)
    expect(match!.redactedTraceback).toContain("AttributeError: 'NoneType'")
    expectClean(match!.redactedTraceback)
  })

  it('refuses a symlink to Options.ini inside the Sims folder, a hard link to Saves, and a symlinked Mods/MCCC folder', async () => {
    const root = await simsFolder()
    await writeFile(join(root, 'Options.ini'), '[options]\nsecret = Lila\n')

    // (a) symlink named lastException.txt pointing to Options.ini inside the same Sims folder
    try {
      await symlink(join(root, 'Options.ini'), join(root, 'lastException.txt'))
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'EPERM') return
      throw error
    }
    expect(
      await findRelevantExceptionLog({
        simsFolderPath: root,
        project: PROJECT,
        requestedLogFile: 'lastException.txt',
        redact,
        userNames
      })
    ).toBeNull()
    expect(await findRelevantExceptionLog({ simsFolderPath: root, project: PROJECT, redact, userNames })).toBeNull()
    await rm(join(root, 'lastException.txt'))

    // (b) hard link named lastException.txt pointing to Saves/Slot_00000001.save
    await link(join(root, 'Saves', 'Slot_00000001.save'), join(root, 'lastException.txt'))
    expect(
      await findRelevantExceptionLog({
        simsFolderPath: root,
        project: PROJECT,
        requestedLogFile: 'lastException.txt',
        redact,
        userNames
      })
    ).toBeNull()
    expect(await findRelevantExceptionLog({ simsFolderPath: root, project: PROJECT, redact, userNames })).toBeNull()
    await rm(join(root, 'lastException.txt'))

    // (c) symlinked Mods/MCCC folder
    const outsideDir = join(root, '..', 'outside_mccc')
    await mkdir(outsideDir, { recursive: true })
    await writeFile(join(outsideDir, 'mc_lastexception.html'), mcccReport(traceback(true)))
    await rm(join(root, 'Mods', 'MCCC'), { recursive: true, force: true })
    await symlink(outsideDir, join(root, 'Mods', 'MCCC'))
    expect(
      await findRelevantExceptionLog({
        simsFolderPath: root,
        project: PROJECT,
        requestedLogFile: 'Mods/MCCC/mc_lastexception.html',
        redact,
        userNames
      })
    ).toBeNull()
    expect(await findRelevantExceptionLog({ simsFolderPath: root, project: PROJECT, redact, userNames })).toBeNull()
  })

  it('prefers newer disk logs over stale scanLogs and still finds disk logs when scanLogs points to a deleted log', async () => {
    const root = await simsFolder()
    await put(root, 'lastException_old.txt', lastException(traceback(false)), 30)
    await put(root, 'lastException_new.txt', lastException(traceback(false)), 1)

    const report = (file: string, at: number): LogReport => ({
      file,
      kind: 'exception',
      fileModifiedAt: new Date(Date.now() - at * 60_000).toISOString(),
      createdLocal: null,
      gameVersion: null,
      categoryId: null,
      message: null,
      count: 1,
      frames: [],
      modHints: [],
      completeness: 'complete'
    })

    // (a) scanLogs only knows about the older log, disk has a newer log created after the scan
    const newerMatch = await findRelevantExceptionLog({
      simsFolderPath: root,
      scanLogs: [report('lastException_old.txt', 30)],
      project: PROJECT,
      redact,
      userNames
    })
    expect(newerMatch?.logFile).toBe('lastException_new.txt')

    // (b) scanLogs points only to a deleted log, disk still has live logs
    const liveMatch = await findRelevantExceptionLog({
      simsFolderPath: root,
      scanLogs: [report('lastException_deleted.txt', 0)],
      project: PROJECT,
      redact,
      userNames
    })
    expect(liveMatch?.logFile).toBe('lastException_new.txt')
  })

  it('trusts a scan hint only for the log file as the scan saw it, not one the game wrote again since', async () => {
    const root = await simsFolder()
    await put(root, 'lastException_old.txt', lastException(traceback(true)), 30)
    await put(root, 'lastException.txt', lastException(traceback(false)), 1)
    const scannedAt = (await stat(join(root, 'lastException_old.txt'))).mtime.toISOString()
    const hint = (file: string, fileModifiedAt: string): LogReport => ({
      file,
      kind: 'exception',
      fileModifiedAt,
      createdLocal: null,
      gameVersion: null,
      categoryId: null,
      message: null,
      count: 1,
      frames: [],
      modHints: ['mods/sims helper - fast homework/sims_helper_fast_homework'],
      completeness: 'complete'
    })
    // The scan read lastException.txt at the older time, when it named the mod; the game has since rewritten it.
    const stale = await findRelevantExceptionLog({
      simsFolderPath: root,
      scanLogs: [hint('lastException.txt', scannedAt)],
      project: PROJECT,
      redact,
      userNames
    })
    expect(stale?.logFile).toBe('lastException_old.txt')

    // A hint for the file as it is now still counts, even when its text does not name the mod.
    const now = (await stat(join(root, 'lastException.txt'))).mtime.toISOString()
    const fresh = await findRelevantExceptionLog({
      simsFolderPath: root,
      scanLogs: [hint('lastException.txt', now)],
      project: PROJECT,
      redact,
      userNames
    })
    expect(fresh?.logFile).toBe('lastException.txt')
  })

  it('trusts a scan hint for a log whose date has a fraction of a millisecond, as the scanner reads it', async () => {
    const root = await simsFolder()
    await put(root, 'lastException_old.txt', lastException(traceback(true)), 30)
    const file = join(root, 'lastException.txt')
    await writeFile(file, lastException(traceback(false)))
    const seconds = Math.floor(Date.now() / 1000) - 60 + 0.1237
    await utimes(file, seconds, seconds)
    const hint: LogReport = {
      file: 'lastException.txt',
      kind: 'exception',
      fileModifiedAt: (await stat(file)).mtime.toISOString(),
      createdLocal: null,
      gameVersion: null,
      categoryId: null,
      message: null,
      count: 1,
      frames: [],
      modHints: ['mods/sims helper - fast homework/sims_helper_fast_homework'],
      completeness: 'complete'
    }
    const match = await findRelevantExceptionLog({ simsFolderPath: root, scanLogs: [hint], project: PROJECT, redact, userNames })
    expect(match?.logFile).toBe('lastException.txt')
  })

  it('reads a big log of many reports and blank lines in linear time', async () => {
    const root = await simsFolder()
    const blocks = Array.from({ length: 11_000 }, (_, i) => `<desyncdata>KeyError: ${i}</desyncdata>`)
    const last = `<report><desyncdata>${'\n'.repeat(5_000)}${escapeXml(traceback(true))}${'\n'.repeat(5_000)}</desyncdata></report>`
    const text = `<?xml version="1.0"?>\n<root>\n${blocks.join('\n')}\n${last}\n</root>\n`
    expect(text.length).toBeGreaterThan(300_000)
    expect(text.length).toBeLessThan(500_000)
    await put(root, 'lastException.txt', text, 1)

    const t0 = performance.now()
    const match = await findRelevantExceptionLog({ simsFolderPath: root, project: PROJECT, redact, userNames })
    const elapsed = performance.now() - t0
    expect(match?.logFile).toBe('lastException.txt')
    expect(match!.redactedTraceback).toContain('toggle_fast_homework')
    expect(match!.redactedTraceback.startsWith('\n')).toBe(false)
    expect(elapsed).toBeLessThan(100)
  })

  it('cuts a report at its own closing tag when a letter before it grows when lowered', async () => {
    const root = await simsFolder()
    // 'İ' is one UTF-16 unit and lowers to two.
    await put(root, 'lastException.txt', '<root><report><createtime>İpek</createtime><desyncdata>Error A</desyncdata></report></root>', 1)
    const match = await findRelevantExceptionLog({ simsFolderPath: root, project: PROJECT, redact, userNames })
    expect(match?.redactedTraceback).toBe('Error A')
  })

  it('discards oversized single lines in scrubbedTraceback without stalling or leaking private suffixes', async () => {
    const root = await simsFolder()
    const hugeLine = `${'z'.repeat(10_000)} C:\\Users\\Lila\\secret.txt lila@example.com`
    const body = `Traceback (most recent call last):\n${hugeLine}\nAttributeError: boom`
    await put(root, 'lastException.txt', lastException(body), 1)

    const t0 = performance.now()
    const match = await findRelevantExceptionLog({ simsFolderPath: root, project: PROJECT, redact, userNames })
    const elapsed = performance.now() - t0
    expect(elapsed).toBeLessThan(200)
    expect(match).not.toBeNull()
    expect(match!.redactedTraceback).toContain('<line omitted>')
    expect(match!.redactedTraceback).toContain('AttributeError: boom')
    expectClean(match!.redactedTraceback)
  })
})

describe('findRelevantExceptionLog on the exceptions fixture', () => {
  it('reads the traceback of each log format the scanner reads', async () => {
    const workDir = await realpath(await mkdtemp(join(tmpdir(), 'sims-helper-maker-fixture-')))
    roots.push(workDir)
    const specs = join(dirname(fileURLToPath(import.meta.url)), '../../../scripts/fixtures/specs')
    await generateFixture(await loadSpec(join(specs, 'exceptions.json')), workDir)
    const simsFolderPath = (await locate(createFixtureHost(workDir))).userFolders[0]!.path
    const project: MakerLogProject = { slug: 'wicked_wardrobe', installedFolder: null, files: [] }
    const env = { USERNAME: 'Player', USERPROFILE: 'C:\\Users\\Player' }

    for (const requestedLogFile of ['lastException_63887259912.txt', 'BE-ExceptionReport.html', 'Mods/MCCC/mc_lastexception.html']) {
      const match = await findRelevantExceptionLog({
        simsFolderPath,
        project,
        requestedLogFile,
        redact: makeRedactor(env),
        userNames: collectUserNames(env)
      })
      expect(match?.logFile, requestedLogFile).toBe(requestedLogFile)
      expect(match!.redactedTraceback, requestedLogFile).toMatch(/File "wicked_wardrobe\/outfit_picker\.py", line 142/)
      expect(match!.redactedTraceback, requestedLogFile).not.toMatch(/ModAuthor|Player|[A-Za-z]:[\\/]|&lt;|&amp;/)
    }

    const named = await findRelevantExceptionLog({ simsFolderPath, project, redact: (t) => t })
    expect(named!.redactedTraceback).toContain('wicked_wardrobe/outfit_picker.py')
  })
})

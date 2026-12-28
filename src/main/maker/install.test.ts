// @vitest-environment node
// Real integration: the real gate, safety, fixes, inventory, rules, prune and recovery, against a temp Sims folder.
import { createHash } from 'node:crypto'
import { copyFile, mkdir, mkdtemp, readdir, readFile, realpath, rename, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join, relative } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import type { FixOutcome, MakerProject, Scan } from '../../shared/model.ts'
import { appPaths } from '../app-paths.ts'
import type { Host } from '../locate/host.ts'
import { locate } from '../locate/index.ts'
import type { AppContext, MakerMessage, MakerReply } from '../ports.ts'
import { brokenPackage, scriptTooDeep, wrongGamePackage } from '../rules/rules.ts'
import { runScan } from '../scan/index.ts'
import { createContext } from '../services.ts'
import { makerHandlers } from './handlers.ts'
import { oneAtATime } from '../safety/lock.ts'
import { readJournalStrict, reconcileProjectInstall, safeMakerFolderName } from './install.ts'
import { createMakerStore } from './store.ts'

const USER = 'LilaSecretUser'
const INIT_PY = 'def tick():\n    return True\n'
const FIXED_PY = 'def tick():\n    return False\n'
const BUFF_XML = `<?xml version="1.0" encoding="utf-8"?>
<I c="Buff" i="buff" m="buffs.buff" n="sims_helper_fast_homework_buff" s="9614580197348505502">
  <T n="visible">True</T>
</I>
`

function mixedReply(source = INIT_PY): string {
  return JSON.stringify({
    title: 'Fast Homework',
    summary: 'Your Sims finish homework twice as fast.',
    kind: 'mixed',
    slug: 'fast_homework',
    pythonFiles: [{ path: 'sims_helper_fast_homework/__init__.py', source }],
    tuningFiles: [{ path: 'sims_helper_fast_homework_buff.xml', xml: BUFF_XML, resourceType: 'buff' }],
    stblStrings: [{ keyName: 'sims_helper_fast_homework_title', text: 'Fast Homework' }]
  })
}

const USED = { inputTokens: 100, outputTokens: 100, cacheCreationInputTokens: 0, cacheReadInputTokens: 0 }

interface World {
  root: string
  simsFolder: string
  stateDir: string
  holdingDir: string
  journalDir: string
  ctx: AppContext
  handlers: ReturnType<typeof makerHandlers>
  replies: (MakerReply | (() => Promise<MakerReply>))[]
  calls: MakerMessage[]
  processes: string[] | null // null: listing the processes fails
  refuseInstall: boolean // ctx.safety.runAction refuses install-mod plans
  journalFails: boolean // ctx.safety.listJournal rejects
  statusPause: (() => Promise<void>) | null // one-shot: the next keyStore.status() waits on it
}

// Every install test does real file IO under a temp Mods folder. On a slow Windows CI runner this file took 27-54 s,
// and three different tests (an install, an install during a fix, crash recovery) hit the 5 s default. 15 s each.
const FILE_IO_TEST = { timeout: 15_000 }

const roots: string[] = []
afterEach(async () => {
  while (roots.length > 0) await rm(roots.pop()!, { recursive: true, force: true })
})

async function makeWorld(): Promise<World> {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'sims-helper-maker-install-')))
  roots.push(root)
  const userHome = join(root, 'Users', USER)
  const documentsDir = join(userHome, 'Documents')
  const simsFolder = join(documentsDir, 'Electronic Arts', 'The Sims 4')
  await mkdir(join(simsFolder, 'Mods'), { recursive: true })
  await mkdir(join(simsFolder, 'saves'), { recursive: true })
  await mkdir(join(simsFolder, 'Tray'), { recursive: true })
  await writeFile(join(simsFolder, 'Options.ini'), '[options]\nmodsdisabled = 0\nscriptmodsenabled = 1\n')
  await writeFile(join(simsFolder, 'saves', 'Slot_00000002.save'), 'precious save data')
  await writeFile(join(simsFolder, 'Tray', 'house.trayitem'), 'precious tray data')
  const paths = appPaths({
    localAppData: join(userHome, 'AppData', 'Local'),
    appData: join(userHome, 'AppData', 'Roaming'),
    desktopDir: join(userHome, 'Desktop'),
    env: {}
  })
  const world = {
    root,
    simsFolder,
    stateDir: paths.stateDir,
    holdingDir: paths.holdingDir,
    journalDir: paths.journalDir,
    replies: [],
    calls: [],
    processes: [],
    refuseInstall: false,
    journalFails: false,
    statusPause: null
  } as unknown as World
  const host: Host = {
    documentsDir,
    env: { USERNAME: USER, USERPROFILE: userHome },
    readRegistry: async () => undefined,
    listProcesses: async () => {
      if (world.processes === null) throw new Error('cannot list')
      return world.processes
    },
    fileVersion: async () => undefined
  }
  let seq = 0
  let tick = 0
  const base = createContext({
    host,
    paths,
    clock: { now: () => new Date(Date.UTC(2026, 10, 26, 14, 30, tick++)) },
    newId: () => `20261126-143000-${String(++seq).padStart(4, '0')}`,
    safeStorage: {
      isEncryptionAvailable: () => false,
      encryptString: (t) => Buffer.from(t, 'utf8'),
      decryptString: (b) => Buffer.from(b).toString('utf8')
    },
    emit: () => {},
    reveal: () => {},
    pickFolder: async () => null
  })
  world.ctx = {
    ...base,
    safety: {
      ...base.safety,
      listJournal: async () => {
        if (world.journalFails) throw new Error('journal unreadable')
        return await base.safety.listJournal()
      },
      runAction: async (plan, onProgress) =>
        world.refuseInstall && plan.action === 'install-mod'
          ? { status: 'refused', refusal: { why: 'not-started' } }
          : await base.safety.runAction(plan, onProgress)
    },
    keyStore: {
      ...base.keyStore,
      status: async () => {
        const pause = world.statusPause
        world.statusPause = null
        if (pause !== null) await pause()
        return 'set'
      },
      generate: async (message) => {
        world.calls.push(message)
        const next = world.replies.shift()
        if (next === undefined) throw new Error('no reply queued')
        return typeof next === 'function' ? await next() : next
      }
    }
  }
  world.handlers = makerHandlers(world.ctx)
  return world
}

async function buildMixed(w: World): Promise<MakerProject> {
  const preview = await w.handlers['maker:preview']({ prompt: 'Make homework go twice as fast' })
  w.replies.push({ status: 'text', text: mixedReply(), usage: USED })
  const built = await w.handlers['maker:build']({ previewId: preview.id })
  if (built.status !== 'ready') throw new Error(`not built: ${JSON.stringify(built)}`)
  return built.project
}

async function fixToV2(w: World, projectId: string, source = FIXED_PY): Promise<MakerProject> {
  return await fixWith(w, projectId, mixedReply(source))
}

async function fixWith(w: World, projectId: string, reply: string): Promise<MakerProject> {
  const home = w.simsFolder
  const body = `Traceback (most recent call last):\n  File "${home}\\Mods\\Sims Helper - Fast Homework\\sims_helper_fast_homework.ts4script\\sims_helper_fast_homework\\__init__.py", line 2, in tick\nAttributeError: boom`
  await writeFile(join(w.simsFolder, 'lastException_1.txt'), `<root><report><desyncdata>${body}</desyncdata></report></root>`)
  const preview = await w.handlers['maker:fix-preview']({ projectId })
  if (preview === null) throw new Error('no fix preview')
  w.replies.push({ status: 'text', text: reply, usage: USED })
  const fixed = await w.handlers['maker:fix']({ previewId: preview.id })
  if (fixed.status !== 'ready') throw new Error(`not fixed: ${JSON.stringify(fixed)}`)
  return fixed.project
}

async function filesUnder(dir: string): Promise<string[]> {
  const out: string[] = []
  async function walk(at: string): Promise<void> {
    let entries
    try {
      entries = await readdir(at, { withFileTypes: true })
    } catch {
      return
    }
    for (const entry of entries) {
      const path = join(at, entry.name)
      if (entry.isDirectory()) await walk(path)
      else out.push(relative(dir, path).split('\\').join('/'))
    }
  }
  await walk(dir)
  return out.sort()
}

async function savesAndTray(w: World): Promise<string[]> {
  return [
    await readFile(join(w.simsFolder, 'saves', 'Slot_00000002.save'), 'utf8'),
    await readFile(join(w.simsFolder, 'Tray', 'house.trayitem'), 'utf8'),
    ...(await filesUnder(join(w.simsFolder, 'saves'))),
    ...(await filesUnder(join(w.simsFolder, 'Tray')))
  ]
}

/** A real scan of the folder, and the three findings a bad install would raise. */
async function expectCleanScan(w: World): Promise<void> {
  const located = await locate(w.ctx.host)
  const folder = located.userFolders[0]!
  const result = await runScan(w.ctx.scan, {
    folders: located.userFolders,
    game: located.gameInstall,
    gameRunning: located.gameRunning,
    folder,
    symptom: 'not-sure'
  })
  expect(result.status).toBe('done')
  if (result.status !== 'done') return
  const { scan } = result
  for (const file of scan.inventory.files.filter((f) => f.relPath.startsWith('Sims Helper - '))) expect(file.depth).toBe(1)
  expect(scriptTooDeep(scan)).toEqual([])
  expect(brokenPackage(scan)).toEqual([])
  expect(wrongGamePackage(scan)).toEqual([])
  const bad = scan.findings.filter((f) => ['script-too-deep', 'broken-package', 'wrong-game-package'].includes(f.rule))
  expect(bad).toEqual([])
}

/**
 * Prune reads every journal entry strictly and answers 'unsafe-state' when one fails isValidJournalEntry. With
 * more verified backups than it keeps, a 'done' means it accepted the maker entries and pruned around them.
 */
async function expectPruneRuns(w: World): Promise<void> {
  for (let i = 0; i < 3; i += 1) expect((await w.ctx.safety.createBackup(w.simsFolder)).status).toBe('verified')
  const pruned = await w.ctx.safety.pruneBackups(w.simsFolder)
  expect(pruned.status).toBe('done')
  if (pruned.status === 'done') expect(pruned.removedBackups).toBeGreaterThan(0)
}

function expectDone(outcome: FixOutcome): asserts outcome is Extract<FixOutcome, { status: 'done' }> {
  expect(outcome.status).toBe('done')
}

describe('maker:install', FILE_IO_TEST, () => {
  it('installs a mixed mod one folder deep, passes the real scan and prune, and undoes cleanly', async () => {
    const w = await makeWorld()
    const before = await savesAndTray(w)
    const project = await buildMixed(w)
    expect(project.files.map((f) => f.kind)).toEqual(['ts4script', 'package'])

    const outcome = await w.handlers['maker:install']({ projectId: project.id })
    expectDone(outcome)
    expect(outcome.entry).toMatchObject({ action: 'install-mod', groupId: `maker:${project.id}`, status: 'done' })
    expect(await filesUnder(join(w.simsFolder, 'Mods'))).toEqual([
      'Sims Helper - Fast Homework/sims_helper_fast_homework.package',
      'Sims Helper - Fast Homework/sims_helper_fast_homework.ts4script'
    ])
    await expectCleanScan(w)

    const listed = (await w.handlers['maker:list']())[0]!
    expect(listed).toMatchObject({ status: 'installed', installedFolder: 'Sims Helper - Fast Homework', lastEntryId: outcome.entry.id })

    // Installing the same version again does nothing.
    expect(await w.handlers['maker:install']({ projectId: project.id })).toEqual({
      status: 'refused',
      refusal: { why: 'out-of-date', detail: 'nothing-to-do' }
    })

    await expectPruneRuns(w)

    const undone = await w.ctx.safety.undo(outcome.entry.id)
    expect(undone.status).toBe('done')
    expect(await filesUnder(join(w.simsFolder, 'Mods'))).toEqual([])
    expect(await savesAndTray(w)).toEqual(before)

    const afterUndo = (await w.handlers['maker:list']())[0]!
    expect(afterUndo).toMatchObject({ status: 'ready', installedFolder: null })

    // She can install it again.
    expectDone(await w.handlers['maker:install']({ projectId: project.id }))
    expect(await filesUnder(join(w.simsFolder, 'Mods'))).toHaveLength(2)
  })

  it('replaces v1 with v2 in one action: one Undo brings v1 back and takes v2 out', async () => {
    const w = await makeWorld()
    const before = await savesAndTray(w)
    const v1 = await buildMixed(w)
    const first = await w.handlers['maker:install']({ projectId: v1.id })
    expectDone(first)
    const v1Files = await filesUnder(join(w.simsFolder, 'Mods'))

    const v2 = await fixToV2(w, v1.id)
    expect(v2.version).toBe(2)
    expect((await w.handlers['maker:list']())[0]).toMatchObject({ installedFolder: 'Sims Helper - Fast Homework', status: 'ready' })

    const second = await w.handlers['maker:install']({ projectId: v1.id })
    expectDone(second)
    expect(await filesUnder(join(w.simsFolder, 'Mods'))).toEqual([
      'Sims Helper - Fast Homework v2/sims_helper_fast_homework.package',
      'Sims Helper - Fast Homework v2/sims_helper_fast_homework.ts4script'
    ])
    // One entry, and no separate set-aside.
    const journal = await w.ctx.safety.listJournal()
    expect(journal.filter((e) => e.groupId === `maker:${v1.id}`).map((e) => e.action)).toEqual(['install-mod', 'install-mod'])
    // v1 is in this entry's holding folder, byte for byte, never overwritten.
    const replaced = join(w.holdingDir, second.entry.id, 'replaced')
    expect(await filesUnder(replaced)).toEqual(v1Files)
    for (const spec of v1.files) {
      const bytes = await readFile(join(replaced, 'Sims Helper - Fast Homework', spec.name))
      expect(createHash('sha256').update(bytes).digest('hex')).toBe(spec.sha256)
    }
    await expectCleanScan(w)
    expect((await w.handlers['maker:list']())[0]).toMatchObject({ version: 2, status: 'installed', installedFolder: 'Sims Helper - Fast Homework v2' })

    await expectPruneRuns(w)

    // The old version in holding is never offered as a set-aside group to turn back on.
    expect(await w.ctx.fixes.disabledGroups(w.simsFolder)).toEqual([])

    expect((await w.ctx.safety.undo(second.entry.id)).status).toBe('done')
    expect(await filesUnder(join(w.simsFolder, 'Mods'))).toEqual(v1Files)
    expect(await savesAndTray(w)).toEqual(before)
    await expectPruneRuns(w)
    // v1 is in Mods again, and v2 is ready to install.
    expect((await w.handlers['maker:list']())[0]).toMatchObject({ version: 2, status: 'ready', installedFolder: 'Sims Helper - Fast Homework' })

    // Installing v2 again replaces v1 again: never two versions side by side.
    expectDone(await w.handlers['maker:install']({ projectId: v1.id }))
    expect(await filesUnder(join(w.simsFolder, 'Mods'))).toEqual([
      'Sims Helper - Fast Homework v2/sims_helper_fast_homework.package',
      'Sims Helper - Fast Homework v2/sims_helper_fast_homework.ts4script'
    ])
  })

  it('leaves v1 in Mods when the new version could not be installed', async () => {
    const w = await makeWorld()
    const v1 = await buildMixed(w)
    expectDone(await w.handlers['maker:install']({ projectId: v1.id }))
    const v1Files = await filesUnder(join(w.simsFolder, 'Mods'))
    await fixToV2(w, v1.id)
    const holdingBefore = await readdir(w.holdingDir)

    w.refuseInstall = true
    expect(await w.handlers['maker:install']({ projectId: v1.id })).toEqual({ status: 'refused', refusal: { why: 'not-started' } })
    expect(await filesUnder(join(w.simsFolder, 'Mods'))).toEqual(v1Files)
    expect((await readdir(w.holdingDir)).filter((name) => !holdingBefore.includes(name))).toEqual([])
    expect((await w.handlers['maker:list']())[0]).toMatchObject({ version: 2, status: 'ready', installedFolder: 'Sims Helper - Fast Homework' })

    w.refuseInstall = false
    expectDone(await w.handlers['maker:install']({ projectId: v1.id }))
    expect((await filesUnder(join(w.simsFolder, 'Mods'))).every((f) => f.startsWith('Sims Helper - Fast Homework v2/'))).toBe(true)
  })

  it('a second fix replaces v2 with v3, and Undo of v3 brings v2 back', async () => {
    const w = await makeWorld()
    const v1 = await buildMixed(w)
    expectDone(await w.handlers['maker:install']({ projectId: v1.id }))
    await fixToV2(w, v1.id)
    expectDone(await w.handlers['maker:install']({ projectId: v1.id }))
    const v2Files = await filesUnder(join(w.simsFolder, 'Mods'))
    const v3 = await fixToV2(w, v1.id, 'def tick():\n    return None\n')
    expect(v3.version).toBe(3)
    const third = await w.handlers['maker:install']({ projectId: v1.id })
    expectDone(third)
    expect(await filesUnder(join(w.simsFolder, 'Mods'))).toEqual([
      'Sims Helper - Fast Homework v3/sims_helper_fast_homework.package',
      'Sims Helper - Fast Homework v3/sims_helper_fast_homework.ts4script'
    ])
    const entries = (await w.ctx.safety.listJournal()).filter((e) => e.groupId === `maker:${v1.id}`)
    expect(entries.map((e) => [e.action, e.status])).toEqual([
      ['install-mod', 'done'],
      ['install-mod', 'done'],
      ['install-mod', 'done']
    ])
    await expectCleanScan(w)
    expect((await w.ctx.safety.undo(third.entry.id)).status).toBe('done')
    expect(await filesUnder(join(w.simsFolder, 'Mods'))).toEqual(v2Files)
    expect((await w.handlers['maker:list']())[0]).toMatchObject({ version: 3, status: 'ready', installedFolder: 'Sims Helper - Fast Homework v2' })
  })

  it.each([
    ['after v1 was moved out and before v2 went in', 2],
    ['part way through moving v2 in', 1]
  ])('recovery after a crash %s brings v1 back', async (_name, v2FilesNotYetIn) => {
    const w = await makeWorld()
    const v1 = await buildMixed(w)
    expectDone(await w.handlers['maker:install']({ projectId: v1.id }))
    const v1Files = await filesUnder(join(w.simsFolder, 'Mods'))
    await fixToV2(w, v1.id)
    const second = await w.handlers['maker:install']({ projectId: v1.id })
    expectDone(second)

    // Put the disk back as the crash left it: v1 in replaced/, some v2 files still staged in holding.
    const installMoves = second.entry.steps.filter((step) => step.kind === 'move' && step.from.startsWith(join(w.holdingDir, second.entry.id, 'Mods')))
    expect(installMoves).toHaveLength(2)
    for (const step of installMoves.slice(0, v2FilesNotYetIn)) if (step.kind === 'move') await rename(step.to, step.from)
    const file = join(w.journalDir, `${second.entry.id}.json`)
    const entry = JSON.parse(await readFile(file, 'utf8')) as { steps: { state: string }[] }
    await writeFile(file, JSON.stringify({ ...entry, status: 'in-progress', steps: entry.steps.map((step) => ({ ...step, state: 'pending' })) }))

    const touched = await w.ctx.safety.recover()
    expect(touched.map((e) => [e.id, e.status])).toEqual([[second.entry.id, 'undone']])
    expect(await filesUnder(join(w.simsFolder, 'Mods'))).toEqual(v1Files)
    expect((await w.handlers['maker:list']())[0]).toMatchObject({ status: 'ready', installedFolder: 'Sims Helper - Fast Homework' })
  })

  it('never moves a file she swapped in where this mod was, and never calls it installed', async () => {
    const w = await makeWorld()
    const v1 = await buildMixed(w)
    expectDone(await w.handlers['maker:install']({ projectId: v1.id }))
    const swapped = join(w.simsFolder, 'Mods', 'Sims Helper - Fast Homework', 'sims_helper_fast_homework.package')
    const ours = await readFile(swapped)
    await writeFile(swapped, 'another mod of hers')
    expect(await w.handlers['maker:install']({ projectId: v1.id })).toEqual({ status: 'refused', refusal: { why: 'out-of-date', detail: 'file-changed' } })

    // A folder missing one of its files is no version, so Fix this mod runs while it is whole.
    await writeFile(swapped, ours)
    await fixToV2(w, v1.id)
    await writeFile(swapped, 'another mod of hers')
    const entriesBefore = (await w.ctx.safety.listJournal()).length
    expect(await w.handlers['maker:install']({ projectId: v1.id })).toEqual({ status: 'refused', refusal: { why: 'out-of-date', detail: 'file-changed' } })
    expect(await readFile(swapped, 'utf8')).toBe('another mod of hers')
    expect((await w.ctx.safety.listJournal()).length).toBe(entriesBefore)
  })

  it('never touches a file in another Sims folder that sits where this mod was in the first one', async () => {
    const w = await makeWorld()
    const v1 = await buildMixed(w)
    expectDone(await w.handlers['maker:install']({ projectId: v1.id }))

    const other = join(w.root, 'Other', 'The Sims 4')
    const theirs = join(other, 'Mods', 'Sims Helper - Fast Homework', 'sims_helper_fast_homework.ts4script')
    await mkdir(dirname(theirs), { recursive: true })
    await mkdir(join(other, 'saves'), { recursive: true })
    await writeFile(join(other, 'Options.ini'), '[options]\nmodsdisabled = 0\nscriptmodsenabled = 1\n')
    await writeFile(theirs, 'unrelated')
    await writeFile(join(w.stateDir, 'settings.json'), JSON.stringify({ folderPath: other }))

    expectDone(await w.handlers['maker:install']({ projectId: v1.id }))
    expect(await readFile(theirs, 'utf8')).toBe('unrelated')
    expect(await filesUnder(join(w.simsFolder, 'Mods'))).toHaveLength(2) // the first folder's install is left as it is
    expect((await filesUnder(join(other, 'Mods'))).filter((f) => f.startsWith(`Sims Helper - Fast Homework-${v1.id.slice(-4)}/`))).toHaveLength(2)
  })

  it('sets aside an older version found beside the newest one, and leaves the newest in place', async () => {
    const w = await makeWorld()
    const v1 = await buildMixed(w)
    const first = await w.handlers['maker:install']({ projectId: v1.id })
    expectDone(first)
    await fixToV2(w, v1.id)
    const second = await w.handlers['maker:install']({ projectId: v1.id })
    expectDone(second)
    // v1 comes back beside v2 (copied back by hand, say).
    const replaced = join(w.holdingDir, second.entry.id, 'replaced', 'Sims Helper - Fast Homework')
    await mkdir(join(w.simsFolder, 'Mods', 'Sims Helper - Fast Homework'), { recursive: true })
    for (const spec of v1.files) await copyFile(join(replaced, spec.name), join(w.simsFolder, 'Mods', 'Sims Helper - Fast Homework', spec.name))
    expect((await w.handlers['maker:list']())[0]).toMatchObject({ status: 'ready' })

    expectDone(await w.handlers['maker:install']({ projectId: v1.id }))
    expect(await filesUnder(join(w.simsFolder, 'Mods'))).toEqual([
      'Sims Helper - Fast Homework v2/sims_helper_fast_homework.package',
      'Sims Helper - Fast Homework v2/sims_helper_fast_homework.ts4script'
    ])
    expect((await w.handlers['maker:list']())[0]).toMatchObject({ status: 'installed', installedFolder: 'Sims Helper - Fast Homework v2' })
    expect(await w.handlers['maker:install']({ projectId: v1.id })).toEqual({ status: 'refused', refusal: { why: 'out-of-date', detail: 'nothing-to-do' } })
  })

  it('finds an install the list could not save from History, and does not install it twice', async () => {
    const w = await makeWorld()
    const v1 = await buildMixed(w)
    const outcome = await w.handlers['maker:install']({ projectId: v1.id })
    expectDone(outcome)
    // As if the list could not be saved after the files went in.
    const file = join(w.stateDir, 'maker-projects.json')
    const raw = JSON.parse(await readFile(file, 'utf8'))
    Object.assign(raw.projects[0], { installedVersion: null, installedSimsFolder: null, installedFiles: [], installedFileSpecs: [] })
    Object.assign(raw.projects[0].project, { status: 'ready', installedFolder: null, installedGroupId: null, lastEntryId: null })
    await writeFile(file, JSON.stringify(raw))

    expect((await w.handlers['maker:list']())[0]).toMatchObject({
      status: 'installed',
      installedFolder: 'Sims Helper - Fast Homework',
      installedGroupId: `maker:${v1.id}`,
      lastEntryId: outcome.entry.id
    })
    expect(await w.handlers['maker:install']({ projectId: v1.id })).toEqual({ status: 'refused', refusal: { why: 'out-of-date', detail: 'nothing-to-do' } })
    expect(await filesUnder(join(w.simsFolder, 'Mods'))).toHaveLength(2)
    const saved = JSON.parse(await readFile(file, 'utf8'))
    expect(saved.projects[0]).toMatchObject({ installedVersion: 1, project: { lastEntryId: outcome.entry.id } })
  })

  it('an install started during a fix waits for it, then installs the new version', async () => {
    const w = await makeWorld()
    const v1 = await buildMixed(w)
    const body = `Traceback (most recent call last):\n  File "x/sims_helper_fast_homework/__init__.py", line 2, in tick\nAttributeError: boom`
    await writeFile(join(w.simsFolder, 'lastException_1.txt'), `<root><report><desyncdata>${body}</desyncdata></report></root>`)
    const preview = await w.handlers['maker:fix-preview']({ projectId: v1.id })
    if (preview === null) throw new Error('no fix preview')
    let release!: () => void
    const gate = new Promise<void>((resolve) => (release = resolve))
    w.replies.push(async () => {
      await gate
      return { status: 'text', text: mixedReply(FIXED_PY), usage: USED }
    })
    const fixing = w.handlers['maker:fix']({ previewId: preview.id })
    while (w.calls.length === 0) await new Promise((resolve) => setTimeout(resolve, 5))
    let installDone = false
    const installing = w.handlers['maker:install']({ projectId: v1.id }).then((outcome) => {
      installDone = true
      return outcome
    })
    await new Promise((resolve) => setTimeout(resolve, 200))
    expect(installDone).toBe(false)
    expect(await filesUnder(join(w.simsFolder, 'Mods'))).toEqual([])
    release()
    expect((await fixing).status).toBe('ready')
    expectDone(await installing)
    expect(await filesUnder(join(w.simsFolder, 'Mods'))).toEqual([
      'Sims Helper - Fast Homework v2/sims_helper_fast_homework.package',
      'Sims Helper - Fast Homework v2/sims_helper_fast_homework.ts4script'
    ])
  })

  it.each([
    ['another group id', (p: Record<string, any>) => void (p['project'].installedGroupId = 'maker:m-20261126-143000-zzzz')],
    ['no entry id', (p: Record<string, any>) => void (p['project'].lastEntryId = null)],
    ['a file spec missing', (p: Record<string, any>) => void (p['installedFileSpecs'] = p['installedFileSpecs'].slice(1))],
    ['a file outside its folder', (p: Record<string, any>) => void (p['installedFiles'][0] = `Elsewhere/${p['installedFileSpecs'][0].name}`)],
    ['a version newer than built', (p: Record<string, any>) => void (p['installedVersion'] = 2)],
    ['no Sims folder', (p: Record<string, any>) => void (p['installedSimsFolder'] = null)],
    ['an installed file hash that is not the built file', (p: Record<string, any>) => void (p['installedFileSpecs'][0].sha256 = 'a'.repeat(64))],
    ['an installed file size that is not the built file', (p: Record<string, any>) => void (p['installedFileSpecs'][0].bytes += 1)]
  ])('reads an installed project with %s as damaged', async (_name, spoil) => {
    const w = await makeWorld()
    const v1 = await buildMixed(w)
    expectDone(await w.handlers['maker:install']({ projectId: v1.id }))
    const file = join(w.stateDir, 'maker-projects.json')
    const raw = JSON.parse(await readFile(file, 'utf8'))
    spoil(raw.projects[0])
    await writeFile(file, JSON.stringify(raw))
    expect(await w.handlers['maker:list']()).toEqual([])
    expect(await w.handlers['maker:install']({ projectId: v1.id })).toEqual({ status: 'refused', refusal: { why: 'not-started' } })
  })

  it('moves nothing when History cannot be read', async () => {
    const w = await makeWorld()
    const v1 = await buildMixed(w)
    w.journalFails = true
    expect(await w.handlers['maker:install']({ projectId: v1.id })).toEqual({ status: 'refused', refusal: { why: 'not-started' } })
    expect(await filesUnder(join(w.simsFolder, 'Mods'))).toEqual([])
  })

  it('answers stopped-part-way while an older set-aside of the mod needs attention', async () => {
    const w = await makeWorld()
    const project = await buildMixed(w)
    const outcome = await w.handlers['maker:install']({ projectId: project.id })
    expectDone(outcome)
    const entry = JSON.parse(await readFile(join(w.journalDir, `${outcome.entry.id}.json`), 'utf8')) as Record<string, unknown>
    const asideId = '20261126-143000-9999'
    await writeFile(
      join(w.journalDir, `${asideId}.json`),
      JSON.stringify({ ...entry, id: asideId, action: 'disable-group', status: 'needs-attention', steps: [] })
    )
    const again = await w.handlers['maker:install']({ projectId: project.id })
    expect(again.status).toBe('stopped-part-way')
    if (again.status === 'stopped-part-way') expect(again.entry.id).toBe(asideId)
  })

  it('Fix this mod sends the version that is in Mods, not a newer one she undid', async () => {
    const w = await makeWorld()
    const v1 = await buildMixed(w)
    expectDone(await w.handlers['maker:install']({ projectId: v1.id }))
    await fixToV2(w, v1.id)
    const second = await w.handlers['maker:install']({ projectId: v1.id })
    expectDone(second)
    expect((await w.ctx.safety.undo(second.entry.id)).status).toBe('done')
    const preview = await w.handlers['maker:fix-preview']({ projectId: v1.id })
    expect(preview).not.toBeNull()
    expect(preview!.text).toContain('return True')
    expect(preview!.text).not.toContain('return False')
  })

  it('never puts a file over one already in Mods', async () => {
    const w = await makeWorld()
    const project = await buildMixed(w)
    const taken = join(w.simsFolder, 'Mods', 'Sims Helper - Fast Homework')
    await mkdir(taken, { recursive: true })
    await writeFile(join(taken, 'sims_helper_fast_homework.ts4script'), 'someone else')
    const outcome = await w.handlers['maker:install']({ projectId: project.id })
    expectDone(outcome)
    expect(await readFile(join(taken, 'sims_helper_fast_homework.ts4script'), 'utf8')).toBe('someone else')
    const folder = `Sims Helper - Fast Homework-${project.id.slice(-4)}`
    expect(await filesUnder(join(w.simsFolder, 'Mods', folder))).toHaveLength(2)
  })

  it('refuses a packed file that changed in app data before touching Mods', async () => {
    const w = await makeWorld()
    const project = await buildMixed(w)
    await writeFile(join(w.stateDir, 'maker-artifacts', project.id, 'v1', 'sims_helper_fast_homework.package'), 'tampered')
    expect(await w.handlers['maker:install']({ projectId: project.id })).toEqual({
      status: 'refused',
      refusal: { why: 'out-of-date', detail: 'file-changed' }
    })
    expect(await filesUnder(join(w.simsFolder, 'Mods'))).toEqual([])
    expect(await filesUnder(w.holdingDir)).toEqual([])
  })

  it('refuses while 50/50 runs, while the game runs or its state is unknown, and for an unknown project', async () => {
    const w = await makeWorld()
    const before = await savesAndTray(w)
    const project = await buildMixed(w)

    await mkdir(w.stateDir, { recursive: true })
    await writeFile(join(w.stateDir, 'fiftyfifty.json'), JSON.stringify({ phase: 'ready-to-test' }))
    expect(await w.handlers['maker:install']({ projectId: project.id })).toEqual({
      status: 'refused',
      refusal: { why: 'fifty-fifty-running' }
    })
    await rm(join(w.stateDir, 'fiftyfifty.json'))

    w.processes = ['TS4_x64.exe']
    expect(await w.handlers['maker:install']({ projectId: project.id })).toEqual({
      status: 'refused',
      refusal: { why: 'backup', reason: 'game-running' }
    })
    w.processes = null
    expect(await w.handlers['maker:install']({ projectId: project.id })).toEqual({
      status: 'refused',
      refusal: { why: 'backup', reason: 'game-state-unknown' }
    })
    w.processes = []

    expect(await w.handlers['maker:install']({ projectId: 'm-20261126-143000-none' })).toMatchObject({ status: 'refused' })
    expect(await w.handlers['maker:install']({ projectId: '../../saves' })).toMatchObject({ status: 'refused' })
    expect(await w.handlers['maker:install'](null as unknown as { projectId: string })).toMatchObject({ status: 'refused' })

    expect(await filesUnder(join(w.simsFolder, 'Mods'))).toEqual([])
    expect(await savesAndTray(w)).toEqual(before)
  })

  it('answers stopped-part-way while an earlier install of the mod needs attention', async () => {
    const w = await makeWorld()
    const project = await buildMixed(w)
    const outcome = await w.handlers['maker:install']({ projectId: project.id })
    expectDone(outcome)
    const file = join(w.journalDir, `${outcome.entry.id}.json`)
    const entry = JSON.parse(await readFile(file, 'utf8')) as Record<string, unknown>
    await writeFile(file, JSON.stringify({ ...entry, status: 'needs-attention' }))
    const again = await w.handlers['maker:install']({ projectId: project.id })
    expect(again.status).toBe('stopped-part-way')
    if (again.status === 'stopped-part-way') expect(again.entry.id).toBe(outcome.entry.id)
  })

  it('an install cut off by a crash is put back by recovery, and the mod can be installed again', async () => {
    const w = await makeWorld()
    const project = await buildMixed(w)
    const outcome = await w.handlers['maker:install']({ projectId: project.id })
    expectDone(outcome)
    const file = join(w.journalDir, `${outcome.entry.id}.json`)
    const entry = JSON.parse(await readFile(file, 'utf8')) as Record<string, unknown>
    await writeFile(file, JSON.stringify({ ...entry, status: 'in-progress' }))

    const touched = await w.ctx.safety.recover()
    expect(touched.map((e) => e.id)).toEqual([outcome.entry.id])
    expect(touched[0]!.status).toBe('undone')
    expect(await filesUnder(join(w.simsFolder, 'Mods'))).toEqual([])
    expect((await w.handlers['maker:list']())[0]).toMatchObject({ status: 'ready', installedFolder: null })
    expectDone(await w.handlers['maker:install']({ projectId: project.id }))
  })
})

function scriptOnlyReply(): string {
  return JSON.stringify({
    title: 'Fast Homework',
    summary: 'Your Sims finish homework twice as fast.',
    kind: 'script',
    slug: 'fast_homework',
    pythonFiles: [{ path: 'sims_helper_fast_homework/__init__.py', source: INIT_PY }],
    tuningFiles: [],
    stblStrings: []
  })
}

async function monthlySpent(w: World): Promise<number> {
  return (await w.handlers['maker:status']()).budget.monthlySpentCents
}

describe('maker:install after the R2 re-check', FILE_IO_TEST, () => {

  it('refuses to install when one History file cannot be read, before staging or touching Mods', async () => {
    const w = await makeWorld()
    const v1 = await buildMixed(w)
    expectDone(await w.handlers['maker:install']({ projectId: v1.id }))
    await fixToV2(w, v1.id)
    const modsBefore = await filesUnder(join(w.simsFolder, 'Mods'))
    const holdingBefore = await filesUnder(w.holdingDir)
    await writeFile(join(w.journalDir, '20261126-143000-8888.json'), '{broken json')

    expect(await w.handlers['maker:install']({ projectId: v1.id })).toEqual({ status: 'refused', refusal: { why: 'not-started' } })
    expect(await filesUnder(join(w.simsFolder, 'Mods'))).toEqual(modsBefore)
    expect(await filesUnder(w.holdingDir)).toEqual(holdingBefore)
  })

  it('reads a project with a gap in its version history as damaged', async () => {
    const w = await makeWorld()
    const v1 = await buildMixed(w)
    await fixToV2(w, v1.id)
    const file = join(w.stateDir, 'maker-projects.json')
    const raw = JSON.parse(await readFile(file, 'utf8'))
    delete raw.projects[0].versionPayloads['1']
    delete raw.projects[0].versionFiles['1']
    await writeFile(file, JSON.stringify(raw))
    expect(await w.handlers['maker:list']()).toEqual([])
    expect(await w.handlers['maker:install']({ projectId: v1.id })).toEqual({ status: 'refused', refusal: { why: 'not-started' } })
    expect(await filesUnder(join(w.simsFolder, 'Mods'))).toEqual([])
  })

  it('matches the files in a folder to the one version they are, not a newer one with more files', async () => {
    const w = await makeWorld()
    const preview = await w.handlers['maker:preview']({ prompt: 'Make homework go twice as fast' })
    w.replies.push({ status: 'text', text: scriptOnlyReply(), usage: USED })
    const built = await w.handlers['maker:build']({ previewId: preview.id })
    if (built.status !== 'ready') throw new Error('not built')
    const v1 = built.project
    expectDone(await w.handlers['maker:install']({ projectId: v1.id }))
    // v2 keeps the very same script and adds a package.
    const v2 = await fixToV2(w, v1.id, INIT_PY)
    expect(v2.files).toHaveLength(2)
    expect(v2.files.find((f) => f.kind === 'ts4script')).toEqual(v1.files[0])

    const got = await createMakerStore({ gate: w.ctx.gate, paths: w.ctx.paths }).get(v1.id)
    if (!got.ok || got.stored === null) throw new Error('no project')
    const onDisk = await reconcileProjectInstall(w.simsFolder, await w.ctx.safety.listJournal(), got.stored)
    expect(onDisk).toMatchObject({ ok: true, activeVersion: 1, activeFolder: 'Sims Helper - Fast Homework', latestFolder: null })

    const fixPreview = await w.handlers['maker:fix-preview']({ projectId: v1.id })
    expect(fixPreview).not.toBeNull()
    expect(fixPreview!.text).not.toContain('sims_helper_fast_homework_buff')
    expect(fixPreview!.text).toContain('"tuningFiles": []')
  })

  it('a fix previewed for v2 is not sent after Undo put v1 back, and nothing is spent', async () => {
    const w = await makeWorld()
    const v1 = await buildMixed(w)
    expectDone(await w.handlers['maker:install']({ projectId: v1.id }))
    await fixToV2(w, v1.id)
    const second = await w.handlers['maker:install']({ projectId: v1.id })
    expectDone(second)
    const preview = await w.handlers['maker:fix-preview']({ projectId: v1.id })
    if (preview === null) throw new Error('no fix preview')
    expect(preview.text).toContain('return False')

    expect((await w.ctx.safety.undo(second.entry.id)).status).toBe('done')
    const calls = w.calls.length
    const spentBefore = await monthlySpent(w)
    w.replies.push({ status: 'text', text: mixedReply('def tick():\n    return None\n'), usage: USED })
    const result = await w.handlers['maker:fix']({ previewId: preview.id })
    expect(result).toMatchObject({ status: 'failed', projectId: v1.id, why: 'error' })
    if (result.status === 'failed') expect(result.detail).toMatch(/Preview expired/)
    expect(w.calls).toHaveLength(calls)
    expect(await monthlySpent(w)).toBe(spentBefore)
  })

  it('a fix is not sent when one History file cannot be read, and nothing is spent', async () => {
    const w = await makeWorld()
    const v1 = await buildMixed(w)
    expectDone(await w.handlers['maker:install']({ projectId: v1.id }))
    await fixToV2(w, v1.id)
    const preview = await w.handlers['maker:fix-preview']({ projectId: v1.id })
    if (preview === null) throw new Error('no fix preview')
    await writeFile(join(w.journalDir, '20261126-143000-8888.json'), '{broken json')
    const calls = w.calls.length
    const spentBefore = await monthlySpent(w)
    w.replies.push({ status: 'text', text: mixedReply('def tick():\n    return None\n'), usage: USED })
    const result = await w.handlers['maker:fix']({ previewId: preview.id })
    expect(result).toMatchObject({ status: 'failed', projectId: v1.id, why: 'error' })
    expect(w.calls).toHaveLength(calls)
    expect(await monthlySpent(w)).toBe(spentBefore)
    expect(await w.handlers['maker:fix-preview']({ projectId: v1.id })).toBeNull()
  })

  it('lists the folder, group and entry of what is in Mods together, and clears them together', async () => {
    const w = await makeWorld()
    const v1 = await buildMixed(w)
    const e1 = await w.handlers['maker:install']({ projectId: v1.id })
    expectDone(e1)
    await fixToV2(w, v1.id)
    const e2 = await w.handlers['maker:install']({ projectId: v1.id })
    expectDone(e2)
    expect((await w.handlers['maker:list']())[0]).toMatchObject({
      status: 'installed',
      installedFolder: 'Sims Helper - Fast Homework v2',
      installedGroupId: `maker:${v1.id}`,
      lastEntryId: e2.entry.id
    })

    expect((await w.ctx.safety.undo(e2.entry.id)).status).toBe('done')
    expect((await w.handlers['maker:list']())[0]).toMatchObject({
      status: 'ready',
      installedFolder: 'Sims Helper - Fast Homework',
      installedGroupId: `maker:${v1.id}`,
      lastEntryId: e1.entry.id
    })

    expect((await w.ctx.safety.undo(e1.entry.id)).status).toBe('done')
    expect(await filesUnder(join(w.simsFolder, 'Mods'))).toEqual([])
    expect((await w.handlers['maker:list']())[0]).toMatchObject({
      status: 'ready',
      installedFolder: null,
      installedGroupId: null,
      lastEntryId: null
    })
  })
})

describe('maker:install after the R3 re-check', FILE_IO_TEST, () => {
  const NOT_STARTED = { status: 'refused', refusal: { why: 'not-started' } }
  const flush = async (): Promise<void> => {
    for (let i = 0; i < 50; i += 1) await new Promise((resolve) => setImmediate(resolve))
  }

  async function buildScriptOnly(w: World): Promise<MakerProject> {
    const preview = await w.handlers['maker:preview']({ prompt: 'Make homework go twice as fast' })
    w.replies.push({ status: 'text', text: scriptOnlyReply(), usage: USED })
    const built = await w.handlers['maker:build']({ previewId: preview.id })
    if (built.status !== 'ready') throw new Error(`not built: ${JSON.stringify(built)}`)
    return built.project
  }

  async function storedOf(w: World, id: string) {
    const got = await createMakerStore({ gate: w.ctx.gate, paths: w.ctx.paths }).get(id)
    if (!got.ok || got.stored === null) throw new Error('no project')
    return got.stored
  }

  it('refuses install and fix when one History entry parses but is not a whole entry', async () => {
    const w = await makeWorld()
    const v1 = await buildMixed(w)
    expectDone(await w.handlers['maker:install']({ projectId: v1.id }))
    await fixToV2(w, v1.id)
    const preview = await w.handlers['maker:fix-preview']({ projectId: v1.id })
    if (preview === null) throw new Error('no fix preview')
    const id = '20261126-143000-8888'
    await writeFile(join(w.journalDir, `${id}.json`), JSON.stringify({ id, steps: [], status: 'bogus' }))
    const modsBefore = await filesUnder(join(w.simsFolder, 'Mods'))
    const holdingBefore = await filesUnder(w.holdingDir)

    expect(await w.handlers['maker:install']({ projectId: v1.id })).toEqual(NOT_STARTED)
    expect(await filesUnder(join(w.simsFolder, 'Mods'))).toEqual(modsBefore)
    expect(await filesUnder(w.holdingDir)).toEqual(holdingBefore)

    const calls = w.calls.length
    const spentBefore = await monthlySpent(w)
    w.replies.push({ status: 'text', text: mixedReply('def tick():\n    return None\n'), usage: USED })
    expect(await w.handlers['maker:fix']({ previewId: preview.id })).toMatchObject({ status: 'failed', projectId: v1.id, why: 'error' })
    expect(w.calls).toHaveLength(calls)
    expect(await monthlySpent(w)).toBe(spentBefore)
    expect(await w.handlers['maker:fix-preview']({ projectId: v1.id })).toBeNull()
  })

  it('a folder missing a file its install put there is partial, never the older version with fewer files', async () => {
    const w = await makeWorld()
    const v1 = await buildScriptOnly(w)
    expectDone(await w.handlers['maker:install']({ projectId: v1.id }))
    // v2 keeps the very same script and adds a package.
    const v2 = await fixToV2(w, v1.id, INIT_PY)
    expect(v2.files.find((f) => f.kind === 'ts4script')).toEqual(v1.files[0])
    expectDone(await w.handlers['maker:install']({ projectId: v1.id }))
    const package2 = v2.files.find((f) => f.kind === 'package')!
    await rm(join(w.simsFolder, 'Mods', 'Sims Helper - Fast Homework v2', package2.name))

    const onDisk = await reconcileProjectInstall(w.simsFolder, await w.ctx.safety.listJournal(), await storedOf(w, v1.id))
    expect(onDisk).toMatchObject({ ok: true, activeVersion: null, partialFolders: ['Sims Helper - Fast Homework v2'], latestFolder: null })
    expect(await w.handlers['maker:fix-preview']({ projectId: v1.id })).toBeNull()
  })

  it('installs a v2 with fewer files into its own folder and sets all of v1 aside, even when the list cannot record it', async () => {
    const w = await makeWorld()
    const v1 = await buildMixed(w)
    expect(v1.files).toHaveLength(2)
    expectDone(await w.handlers['maker:install']({ projectId: v1.id }))
    // v2 drops the package and keeps the very same script.
    const v2 = await fixWith(w, v1.id, scriptOnlyReply())
    expect(v2.files).toEqual([v1.files.find((f) => f.kind === 'ts4script')])
    const file = join(w.stateDir, 'maker-projects.json')
    const beforeRecord = await readFile(file, 'utf8')

    const second = await w.handlers['maker:install']({ projectId: v1.id })
    expectDone(second)
    expect(await filesUnder(join(w.simsFolder, 'Mods'))).toEqual(['Sims Helper - Fast Homework v2/sims_helper_fast_homework.ts4script'])
    expect(await filesUnder(join(w.holdingDir, second.entry.id, 'replaced'))).toEqual([
      'Sims Helper - Fast Homework/sims_helper_fast_homework.package',
      'Sims Helper - Fast Homework/sims_helper_fast_homework.ts4script'
    ])
    const expected = { status: 'installed', installedFolder: 'Sims Helper - Fast Homework v2', lastEntryId: second.entry.id }
    expect((await w.handlers['maker:list']())[0]).toMatchObject(expected)

    // As if the list could not be saved after the files went in.
    await writeFile(file, beforeRecord)
    expect((await w.handlers['maker:list']())[0]).toMatchObject(expected)
    expect(await w.handlers['maker:install']({ projectId: v1.id })).toEqual({ status: 'refused', refusal: { why: 'out-of-date', detail: 'nothing-to-do' } })

    // One Undo brings all of v1 back.
    expect((await w.ctx.safety.undo(second.entry.id)).status).toBe('done')
    expect(await filesUnder(join(w.simsFolder, 'Mods'))).toEqual([
      'Sims Helper - Fast Homework/sims_helper_fast_homework.package',
      'Sims Helper - Fast Homework/sims_helper_fast_homework.ts4script'
    ])
  })

  async function installedTwice(w: World): Promise<{ id: string; second: string; previewId: string }> {
    const v1 = await buildMixed(w)
    expectDone(await w.handlers['maker:install']({ projectId: v1.id }))
    await fixToV2(w, v1.id)
    const second = await w.handlers['maker:install']({ projectId: v1.id })
    expectDone(second)
    const preview = await w.handlers['maker:fix-preview']({ projectId: v1.id })
    if (preview === null) throw new Error('no fix preview')
    return { id: v1.id, second: second.entry.id, previewId: preview.id }
  }

  it('an Undo in History waits while a fix makes its last check and reserves, then runs', async () => {
    const w = await makeWorld()
    const { id, second, previewId } = await installedTwice(w)
    const events: string[] = []
    let release!: () => void
    const held = new Promise<void>((resolve) => {
      release = resolve
    })
    let reached!: () => void
    const atKeyCheck = new Promise<void>((resolve) => {
      reached = resolve
    })
    const calls = w.calls.length
    const spentBefore = await monthlySpent(w)
    w.statusPause = async () => {
      events.push('key-check')
      reached()
      await held
    }
    w.replies.push({ status: 'text', text: mixedReply('def tick():\n    return None\n'), usage: USED })

    const fixing = w.handlers['maker:fix']({ previewId })
    await atKeyCheck
    // What journal:undo does: one safety action at a time on the app context.
    const undoing = oneAtATime(w.ctx, async () => {
      events.push('undo-start')
      return await w.ctx.safety.undo(second)
    })
    await flush()
    expect(events).toEqual(['key-check'])
    expect(await filesUnder(join(w.simsFolder, 'Mods'))).toEqual([
      'Sims Helper - Fast Homework v2/sims_helper_fast_homework.package',
      'Sims Helper - Fast Homework v2/sims_helper_fast_homework.ts4script'
    ])

    release()
    const [fixed, undone] = await Promise.all([fixing, undoing])
    expect(fixed).toMatchObject({ status: 'ready', project: { id, version: 3 } })
    expect(undone.status).toBe('done')
    expect(events).toEqual(['key-check', 'undo-start'])
    expect(w.calls).toHaveLength(calls + 1)
    expect(await monthlySpent(w)).toBeGreaterThan(spentBefore)
  })

  it('a fix that waits for an Undo already running sees what it changed, and nothing is sent or spent', async () => {
    const w = await makeWorld()
    const { id, second, previewId } = await installedTwice(w)
    let release!: () => void
    const held = new Promise<void>((resolve) => {
      release = resolve
    })
    const undoing = oneAtATime(w.ctx, async () => {
      await held
      return await w.ctx.safety.undo(second)
    })
    const calls = w.calls.length
    const spentBefore = await monthlySpent(w)
    w.replies.push({ status: 'text', text: mixedReply('def tick():\n    return None\n'), usage: USED })

    const fixing = w.handlers['maker:fix']({ previewId })
    await flush()
    expect(w.calls).toHaveLength(calls)
    release()
    const [fixed, undone] = await Promise.all([fixing, undoing])
    expect(undone.status).toBe('done')
    expect(fixed).toMatchObject({ status: 'failed', projectId: id, why: 'error' })
    if (fixed.status === 'failed') expect(fixed.detail).toMatch(/Preview expired/)
    expect(w.calls).toHaveLength(calls)
    expect(await monthlySpent(w)).toBe(spentBefore)
  })

  it('refuses install and fix when a real History entry lacks groupId or has non-integer bytes or invalid sha256', async () => {
    const w = await makeWorld()
    const v1 = await buildMixed(w)
    const first = await w.handlers['maker:install']({ projectId: v1.id })
    expectDone(first)

    const entryFile = join(w.journalDir, `${first.entry.id}.json`)
    const originalText = await readFile(entryFile, 'utf8')
    const baseEntry = JSON.parse(originalText) as Record<string, unknown>

    // 1) Real entry with ONLY groupId removed and status set to needs-attention
    const missingGroup: Record<string, unknown> = { ...baseEntry, status: 'needs-attention' }
    delete missingGroup.groupId
    await writeFile(entryFile, JSON.stringify(missingGroup))
    expect(await w.handlers['maker:install']({ projectId: v1.id })).toEqual({
      status: 'refused',
      refusal: { why: 'not-started' }
    })

    // 2) Real entry with fractional bytes and malformed sha256
    const badSteps = (baseEntry.steps as Record<string, unknown>[]).map((step, idx) =>
      idx === 0 ? { ...step, bytes: 0.5, sha256: 'bad' } : step
    )
    await writeFile(entryFile, JSON.stringify({ ...baseEntry, steps: badSteps }))
    expect(await w.handlers['maker:install']({ projectId: v1.id })).toEqual({
      status: 'refused',
      refusal: { why: 'not-started' }
    })

    // 3) Real entry with invalid origin
    await writeFile(entryFile, JSON.stringify({ ...baseEntry, origin: { by: 'unknown' } }))
    expect(await w.handlers['maker:install']({ projectId: v1.id })).toEqual({
      status: 'refused',
      refusal: { why: 'not-started' }
    })

    // Restore original entry and confirm install sees it cleanly again
    await writeFile(entryFile, originalText)
    expect(await w.handlers['maker:install']({ projectId: v1.id })).toEqual({
      status: 'refused',
      refusal: { why: 'out-of-date', detail: 'nothing-to-do' }
    })
  })

  it('does not treat a folder with an unrecognized extra file as latestFolder, preserves the extra file, and installs into a clean folder', async () => {
    const w = await makeWorld()
    const v1 = await buildMixed(w)
    expectDone(await w.handlers['maker:install']({ projectId: v1.id }))

    const extraPath = join(w.simsFolder, 'Mods', 'Sims Helper - Fast Homework', 'extra.package')
    await writeFile(extraPath, 'player extra mod bytes')

    // Reinstalling v1 must NOT return nothing-to-do: the extra file disqualifies that folder as a clean latestFolder.
    const reinstall = await w.handlers['maker:install']({ projectId: v1.id })
    expectDone(reinstall)

    // The player's unrecognized file stays untouched in the original folder; the mod moves into a clean folder.
    expect(await readFile(extraPath, 'utf8')).toBe('player extra mod bytes')
    const modFiles = await filesUnder(join(w.simsFolder, 'Mods'))
    expect(modFiles).toContain('Sims Helper - Fast Homework/extra.package')
    expect(modFiles).not.toContain('Sims Helper - Fast Homework/sims_helper_fast_homework.ts4script')
    expect(modFiles).not.toContain('Sims Helper - Fast Homework/sims_helper_fast_homework.package')
    const cleanFolder = `Sims Helper - Fast Homework-${v1.id.slice(-4)}`
    expect(modFiles).toContain(`${cleanFolder}/sims_helper_fast_homework.ts4script`)
    expect(modFiles).toContain(`${cleanFolder}/sims_helper_fast_homework.package`)
  })

  it('maker:list returns stored projects instead of throwing when a History entry has steps: [null]', async () => {
    const w = await makeWorld()
    const v1 = await buildMixed(w)
    const first = await w.handlers['maker:install']({ projectId: v1.id })
    expectDone(first)

    const entryFile = join(w.journalDir, `${first.entry.id}.json`)
    const parsed = JSON.parse(await readFile(entryFile, 'utf8')) as Record<string, unknown>
    await writeFile(entryFile, JSON.stringify({ ...parsed, steps: [null] }))

    const listed = await w.handlers['maker:list']()
    expect(listed).toHaveLength(1)
    expect(listed[0]?.id).toBe(v1.id)
  })
})

describe('maker:install after the rebase onto auto-fix', FILE_IO_TEST, () => {
  async function installedEntry(w: World): Promise<{ file: string; base: Record<string, unknown> }> {
    const v1 = await buildMixed(w)
    const first = await w.handlers['maker:install']({ projectId: v1.id })
    expectDone(first)
    const file = join(w.journalDir, `${first.entry.id}.json`)
    return { file, base: JSON.parse(await readFile(file, 'utf8')) as Record<string, unknown> }
  }

  it('reads a whole repair-resource-cfg entry and a whole auto-fix origin as whole History', async () => {
    const w = await makeWorld()
    const { file, base } = await installedEntry(w)
    await writeFile(file, JSON.stringify({ ...base, action: 'repair-resource-cfg', groupId: null, groupLabel: null }))
    expect((await readJournalStrict(w.journalDir)).ok).toBe(true)
    for (const issue of ['crashing', 'broken-ui', 'mods-not-showing', 'world-select-loop', 'other', 'after-update']) {
      await writeFile(file, JSON.stringify({ ...base, origin: { by: 'auto-fix', runId: 'run-1', issue } }))
      expect((await readJournalStrict(w.journalDir)).ok).toBe(true)
    }
  })

  it('reads a malformed auto-fix origin as damaged History', async () => {
    const w = await makeWorld()
    const { file, base } = await installedEntry(w)
    const bad: unknown[] = [
      { by: 'auto-fix', runId: '', issue: 'crashing' },
      { by: 'auto-fix', runId: 7, issue: 'crashing' },
      { by: 'auto-fix', issue: 'crashing' },
      { by: 'auto-fix', runId: 'run-1', issue: 'lagging' },
      { by: 'auto-fix', runId: 'run-1', issue: 'toString' },
      { by: 'auto-fix', runId: 'run-1' }
    ]
    for (const origin of bad) {
      await writeFile(file, JSON.stringify({ ...base, origin }))
      expect((await readJournalStrict(w.journalDir)).ok).toBe(false)
    }
  })

  function scanOf(path: string): Scan {
    return { folder: { path } } as unknown as Scan
  }

  it('ignores a defunct scan only for a valid saved folder, never a different auto-detected folder', async () => {
    const w = await makeWorld()
    const project = await buildMixed(w)
    const stale = join(w.root, 'Old game')
    await mkdir(join(stale, 'Options.ini'), { recursive: true }) // a directory is not the game's settings file
    w.ctx.session.scan = scanOf(stale)
    const install = () => w.handlers['maker:install']({ projectId: project.id })
    expect(await install()).toEqual({ status: 'refused', refusal: { why: 'backup', reason: 'sims-folder-missing' } })
    expect(await w.ctx.safety.listJournal()).toEqual([])
    expect(await readdir(stale)).toEqual(['Options.ini'])
    expect(await readdir(join(w.simsFolder, 'Mods'))).toEqual([])
    await writeFile(join(w.stateDir, 'settings.json'), JSON.stringify({ folderPath: w.simsFolder }))
    expectDone(await install())
    expect(await filesUnder(join(w.simsFolder, 'Mods'))).toHaveLength(2)
  })

  const writes = (w: World): number =>
    [...(w.ctx.session.activeFolderWrites?.values() ?? [])].reduce((sum, slot) => sum + slot.count, 0)
  const epoch = (w: World): number => [...(w.ctx.session.folderWriteEpochs?.values() ?? [])].reduce((a, b) => a + b, 0)

  it('an install counts as a write to her folder and forgets the check-up of that folder only', async () => {
    const w = await makeWorld()
    const v1 = await buildMixed(w)
    const before = epoch(w)
    let writingDuring = -1
    const run = w.ctx.safety.runAction
    w.ctx.safety.runAction = async (plan, onProgress) => {
      writingDuring = writes(w)
      // A check-up of another Sims folder lands while the install runs (set here: the install resolves its folder
      // from the check-up first).
      w.ctx.session.scan = scanOf(join(w.root, 'Another Sims 4'))
      return await run(plan, onProgress)
    }
    expectDone(await w.handlers['maker:install']({ projectId: v1.id }))
    expect(writingDuring).toBe(1)
    expect(writes(w)).toBe(0)
    expect(epoch(w)).toBe(before + 2)
    expect(w.ctx.session.scan).not.toBeNull()
  })

  it('a done install forgets the check-up of the same folder, however its path is spelled', async () => {
    const w = await makeWorld()
    const v1 = await buildMixed(w)
    const run = w.ctx.safety.runAction
    w.ctx.safety.runAction = async (plan, onProgress) => {
      w.ctx.session.scan = scanOf(w.simsFolder.replaceAll('/', '\\').toUpperCase() + '\\')
      return await run(plan, onProgress)
    }
    expectDone(await w.handlers['maker:install']({ projectId: v1.id }))
    expect(w.ctx.session.scan).toBeNull()
  })

  it('a refused install keeps the check-up and moves the epoch only for its start', async () => {
    const w = await makeWorld()
    const v1 = await buildMixed(w)
    const scan = scanOf(w.simsFolder)
    w.ctx.session.scan = scan
    w.refuseInstall = true
    const before = epoch(w)
    expect(await w.handlers['maker:install']({ projectId: v1.id })).toEqual({ status: 'refused', refusal: { why: 'not-started' } })
    expect(writes(w)).toBe(0)
    expect(epoch(w)).toBe(before + 1)
    expect(w.ctx.session.scan).toBe(scan)
  })

  it('an install that throws releases the write, forgets the check-up, and keeps holding', async () => {
    const w = await makeWorld()
    const v1 = await buildMixed(w)
    w.ctx.session.scan = scanOf(w.simsFolder)
    const before = epoch(w)
    w.ctx.safety.runAction = async () => {
      throw new Error('cut off')
    }
    expect(await w.handlers['maker:install']({ projectId: v1.id })).toEqual({ status: 'refused', refusal: { why: 'not-started' } })
    expect(writes(w)).toBe(0)
    expect(epoch(w)).toBe(before + 2)
    expect(w.ctx.session.scan).toBeNull()
    expect((await filesUnder(w.holdingDir)).length).toBeGreaterThan(0)
  })
})

describe('safeMakerFolderName', () => {
  it('is one safe Windows folder name, versioned after v1', () => {
    expect(safeMakerFolderName('Fast Homework', 'm-20261126-143000-abcd', 1)).toBe('Sims Helper - Fast Homework')
    expect(safeMakerFolderName('Fast Homework', 'm-20261126-143000-abcd', 3)).toBe('Sims Helper - Fast Homework v3')
    expect(safeMakerFolderName('../..\\Saves', 'm-20261126-143000-abcd', 1)).not.toMatch(/[\\/]|\.\./)
    expect(safeMakerFolderName('CON', 'm-20261126-143000-abcd', 1)).toBe('Sims Helper - m-20261126-143000-abcd')
    expect(safeMakerFolderName('a<b>:c"d|e?f*g\u0007', 'm-20261126-143000-abcd', 1)).toBe('Sims Helper - a b c d e f g')
    const long = safeMakerFolderName(`${'x'.repeat(200)}. `, 'm-20261126-143000-abcd', 2)
    expect([...long.replace('Sims Helper - ', '').replace(/ v2$/, '')]).toHaveLength(70)
    expect(long).not.toMatch(/[. ]$/)
  })
})
